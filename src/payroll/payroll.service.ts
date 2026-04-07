import {
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { PayrollProcessor } from './payroll.processor';
import { CreatePayrollJobDto } from './dto/create-payroll-job.dto';

@Injectable()
export class PayrollService {
  private readonly logger = new Logger(PayrollService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly processor: PayrollProcessor,
  ) {}

  /**
   * Create and enqueue a payroll job.
   *
   * Idempotent at the job level:
   *   Same idempotencyKey → return the existing job, no duplicate.
   *
   * Each disbursement gets its own idempotencyKey ("{jobId}:{index}").
   * On crash recovery, TransactionService replays completed
   * disbursements and skips them, continuing from the checkpoint.
   */
  async createJob(dto: CreatePayrollJobDto, requestId: string) {
    // Top-level idempotency — entire batch
    const existing = await this.prisma.payrollJob.findUnique({
      where: { idempotencyKey: dto.idempotencyKey },
    });

    if (existing) {
      this.logger.log({
        requestId,
        event: 'payroll.job.replay',
        jobId: existing.id,
        status: existing.status,
      });
      return this.formatJob(existing);
    }

    // Validate employer wallet exists
    const employerWallet = await this.prisma.wallet.findUnique({
      where: { id: dto.employerWalletId },
    });

    if (!employerWallet) {
      throw new NotFoundException({ error: 'EMPLOYER_WALLET_NOT_FOUND' });
    }

    if (employerWallet.currency !== dto.currency) {
      throw new BadRequestException({
        error: 'CURRENCY_MISMATCH',
        message: `Employer wallet is in ${employerWallet.currency}, job currency is ${dto.currency}.`,
      });
    }

    const totalAmount = dto.disbursements.reduce(
      (sum, d) => sum + d.amount,
      0,
    );

    // Pre-check balance — not a hard guarantee (balance checked again per debit)
    // but catches obvious failures early before creating 14,000 records
    const walletBalance = parseFloat(employerWallet.balance.toString());
    if (walletBalance < totalAmount) {
      throw new BadRequestException({
        error: 'INSUFFICIENT_FUNDS_FOR_PAYROLL',
        message: 'Employer wallet balance is insufficient for this payroll job.',
        required: totalAmount.toFixed(8),
        available: walletBalance.toFixed(8),
        currency: dto.currency,
      });
    }

    // Create job + all disbursement records atomically
    const job = await this.prisma.$transaction(async (tx) => {
      const payrollJob = await tx.payrollJob.create({
        data: {
          employerId: dto.employerId,
          employerWalletId: dto.employerWalletId,
          idempotencyKey: dto.idempotencyKey,
          totalAmount,
          currency: dto.currency,
          totalCount: dto.disbursements.length,
          status: 'PENDING',
        },
      });

      // Create all disbursement rows upfront with their index
      // This gives us the full picture for checkpoint-based recovery
      await tx.payrollDisbursement.createMany({
        data: dto.disbursements.map((d, index) => ({
          jobId: payrollJob.id,
          employeeId: d.employeeId,
          recipientWalletId: d.recipientWalletId,
          amount: d.amount,
          currency: dto.currency,
          index,
          status: 'PENDING',
          // "{jobId}:{index}" — unique, stable, idempotent key per disbursement
          idempotencyKey: `${payrollJob.id}:${index}`,
        })),
      });

      return payrollJob;
    });

    this.logger.log({
      requestId,
      event: 'payroll.job.created',
      jobId: job.id,
      employerId: dto.employerId,
      totalCount: dto.disbursements.length,
      totalAmount,
      currency: dto.currency,
    });

    // Process asynchronously — do not await
    // In production this would be a BullMQ job
    // For now: setImmediate keeps the HTTP response fast
    setImmediate(() => {
      this.processor.processJob(job.id).catch((err) => {
        this.logger.error({
          event: 'payroll.job.processor.error',
          jobId: job.id,
          error: err.message,
        });
      });
    });

    return this.formatJob(job);
  }

  async getJob(jobId: string) {
    const job = await this.prisma.payrollJob.findUnique({
      where: { id: jobId },
      include: {
        disbursements: {
          orderBy: { index: 'asc' },
        },
      },
    });

    if (!job) {
      throw new NotFoundException({
        error: 'PAYROLL_JOB_NOT_FOUND',
        message: `Payroll job ${jobId} not found.`,
      });
    }

    return {
      ...this.formatJob(job),
      disbursements: job.disbursements.map((d) => ({
        id: d.id,
        index: d.index,
        employeeId: d.employeeId,
        amount: d.amount.toString(),
        currency: d.currency,
        status: d.status,
        transactionId: d.transactionId ?? null,
        failureReason: d.failureReason ?? null,
        retryCount: d.retryCount,
        processedAt: d.processedAt ?? null,
      })),
    };
  }

  async getEmployerJobs(employerId: string, cursor?: string, limit = 20) {
    const jobs = await this.prisma.payrollJob.findMany({
      where: { employerId },
      orderBy: { createdAt: 'desc' },
      take: limit + 1,
      ...(cursor && { cursor: { id: cursor }, skip: 1 }),
    });

    const hasNextPage = jobs.length > limit;
    const items = hasNextPage ? jobs.slice(0, limit) : jobs;

    return {
      items: items.map(this.formatJob),
      nextCursor: hasNextPage ? items[items.length - 1].id : null,
      hasNextPage,
    };
  }

  /**
   * Retry all failed disbursements in a job.
   * Only allowed if job is PARTIALLY_COMPLETE.
   * Creates a new processing run from the current checkpoint.
   */
  async retryFailedDisbursements(jobId: string, requestId: string) {
    const job = await this.prisma.payrollJob.findUnique({
      where: { id: jobId },
    });

    if (!job) throw new NotFoundException({ error: 'PAYROLL_JOB_NOT_FOUND' });

    if (job.status !== 'PARTIALLY_COMPLETE') {
      throw new BadRequestException({
        error: 'JOB_NOT_RETRYABLE',
        message: `Job status is ${job.status}. Only PARTIALLY_COMPLETE jobs can be retried.`,
      });
    }

    // Reset failed disbursements to PENDING
    const resetResult = await this.prisma.payrollDisbursement.updateMany({
      where: { jobId, status: 'FAILED' },
      data: { status: 'PENDING', failureReason: null },
    });

    await this.prisma.payrollJob.update({
      where: { id: jobId },
      data: {
        status: 'PROCESSING',
        failedCount: 0,
      },
    });

    this.logger.log({
      requestId,
      event: 'payroll.job.retry',
      jobId,
      resetCount: resetResult.count,
    });

    setImmediate(() => {
      this.processor.processJob(jobId).catch((err) => {
        this.logger.error({
          event: 'payroll.job.retry.error',
          jobId,
          error: err.message,
        });
      });
    });

    return { jobId, retriedCount: resetResult.count };
  }

  private formatJob(job: any) {
    return {
      id: job.id,
      employerId: job.employerId,
      status: job.status,
      totalAmount: job.totalAmount.toString(),
      currency: job.currency,
      totalCount: job.totalCount,
      processedCount: job.processedCount,
      failedCount: job.failedCount,
      checkpointIndex: job.checkpointIndex,
      createdAt: job.createdAt,
      updatedAt: job.updatedAt,
      completedAt: job.completedAt ?? null,
    };
  }
}