import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { TransactionService } from '../transaction/transaction.service';

@Injectable()
export class PayrollProcessor {
    private readonly logger = new Logger(PayrollProcessor.name);

    constructor(
        private readonly prisma: PrismaService,
        private readonly transactionService: TransactionService,
    ) { }

    async processJob(jobId: string): Promise<void> {
        const payrollJob = await this.prisma.payrollJob.findUniqueOrThrow({
            where: { id: jobId },
        });

        await this.prisma.payrollJob.update({
            where: { id: jobId },
            data: { status: 'PROCESSING' },
        });

        this.logger.log({
            event: 'payroll.job.started',
            jobId,
            employerId: payrollJob.employerId,
            totalCount: payrollJob.totalCount,
            resumingFrom: payrollJob.checkpointIndex + 1,
        });

        // Only fetch disbursements after the checkpoint — skip completed ones
        const pendingDisbursements = await this.prisma.payrollDisbursement.findMany({
            where: {
                jobId,
                index: { gt: payrollJob.checkpointIndex },
                status: { in: ['PENDING', 'FAILED'] },
            },
            orderBy: { index: 'asc' },
        });

        for (const disbursement of pendingDisbursements) {
            await this.processDisbursement(payrollJob, disbursement);
        }

        // Final status
        const counts = await this.prisma.payrollDisbursement.groupBy({
            by: ['status'],
            where: { jobId },
            _count: true,
        });

        const failedCount =
            counts.find((c) => c.status === 'FAILED')?._count ?? 0;

        const finalStatus = failedCount === 0 ? 'COMPLETED' : 'PARTIALLY_COMPLETE';

        await this.prisma.payrollJob.update({
            where: { id: jobId },
            data: {
                status: finalStatus,
                completedAt: new Date(),
            },
        });

        this.logger.log({
            event: 'payroll.job.finished',
            jobId,
            finalStatus,
            failedCount,
        });
    }

    private async processDisbursement(payrollJob: any, disbursement: any) {
        const requestId = `payroll:${payrollJob.id}:${disbursement.index}`;

        try {
            await this.prisma.payrollDisbursement.update({
                where: { id: disbursement.id },
                data: { status: 'PROCESSING' },
            });

            // Per-disbursement idempotency key — safe to retry on crash
            // TransactionService will replay if this key was already processed
            const result = await this.transactionService.createInternalTransfer(
                {
                    idempotencyKey: disbursement.idempotencyKey,
                    senderWalletId: payrollJob.employerWalletId,
                    recipientWalletId: disbursement.recipientWalletId,
                    senderUserId: payrollJob.employerId,
                    recipientUserId: disbursement.employeeId,
                    amount: parseFloat(disbursement.amount.toString()),
                    currency: disbursement.currency,
                    note: `Payroll job ${payrollJob.id} — disbursement ${disbursement.index}`,
                },
                requestId,
            );

            await this.prisma.payrollDisbursement.update({
                where: { id: disbursement.id },
                data: {
                    status: 'COMPLETED',
                    transactionId: result.id,
                    processedAt: new Date(),
                },
            });

            // Advance checkpoint — crash after this line means recovery
            // resumes from next index, not this one
            await this.prisma.payrollJob.update({
                where: { id: payrollJob.id },
                data: {
                    checkpointIndex: disbursement.index,
                    processedCount: { increment: 1 },
                },
            });

            this.logger.log({
                event: 'payroll.disbursement.success',
                jobId: payrollJob.id,
                disbursementId: disbursement.id,
                index: disbursement.index,
                amount: disbursement.amount.toString(),
            });
        } catch (err: any) {
            this.logger.error({
                event: 'payroll.disbursement.failed',
                jobId: payrollJob.id,
                disbursementId: disbursement.id,
                index: disbursement.index,
                error: err.message,
            });

            await this.prisma.payrollDisbursement.update({
                where: { id: disbursement.id },
                data: {
                    status: 'FAILED',
                    failureReason: err.message,
                    retryCount: { increment: 1 },
                },
            });

            await this.prisma.payrollJob.update({
                where: { id: payrollJob.id },
                data: { failedCount: { increment: 1 } },
            });

            // Do NOT rethrow — one failure must not stop the rest of the batch
        }
    }
}