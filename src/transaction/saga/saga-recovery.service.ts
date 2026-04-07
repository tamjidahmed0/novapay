import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { PrismaService } from '../../prisma/prisma.service';
import { TransferSaga } from './transfer.saga';

/**
 * Crash recovery for Scenario C.
 *
 * Runs every 30 seconds.
 * Finds transactions stuck at DEBIT_COMPLETE for more than 2 minutes
 * (allowing normal in-flight transactions to complete first).
 * Re-runs Phase 2 of the saga for each stuck transaction.
 *
 * Phase 2 is idempotent:
 *   - creditWallet increments balance — if already credited, a second
 *     run would over-credit. To prevent this, Phase 2 only runs when
 *     status = DEBIT_COMPLETE. Once COMPLETED, it never runs again.
 *   - The status transition to COMPLETED is atomic with the credit
 *     inside a Prisma transaction, so there is no window for double credit.
 */
@Injectable()
export class SagaRecoveryService {
  private readonly logger = new Logger(SagaRecoveryService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly saga: TransferSaga,
  ) {}

  @Cron(CronExpression.EVERY_30_SECONDS)
  async recoverStuckTransactions() {
    const stuckTransactions = await this.prisma.transaction.findMany({
      where: {
        status: 'DEBIT_COMPLETE',
        // Only recover those stuck for more than 2 minutes
        updatedAt: { lt: new Date(Date.now() - 2 * 60 * 1000) },
      },
      select: { id: true, updatedAt: true },
    });

    if (stuckTransactions.length === 0) return;

    this.logger.warn({
      event: 'saga.recovery.found',
      count: stuckTransactions.length,
      ids: stuckTransactions.map((t) => t.id),
    });

    for (const tx of stuckTransactions) {
      try {
        this.logger.log({
          event: 'saga.recovery.attempt',
          transactionId: tx.id,
          stuckSince: tx.updatedAt,
        });

        await this.saga.execute(tx.id);

        this.logger.log({
          event: 'saga.recovery.success',
          transactionId: tx.id,
        });
      } catch (err:any) {
        this.logger.error({
          event: 'saga.recovery.failed',
          transactionId: tx.id,
          error: err.message,
        });
        // Continue with next — one failure doesn't block others
      }
    }
  }
}