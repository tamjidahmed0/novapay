import { Injectable, Logger, BadRequestException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { FeeService } from '../fee.service';
import { createHash, randomUUID } from 'crypto';

@Injectable()
export class TransferSaga {
    private readonly logger = new Logger(TransferSaga.name);

    constructor(
        private readonly prisma: PrismaService,
        private readonly feeService: FeeService,
    ) { }

    async execute(transactionId: string): Promise<void> {
        const tx = await this.prisma.transaction.findUniqueOrThrow({
            where: { id: transactionId },
        });

        // ── Phase 1: Debit sender (transfer amount + fee) ──────
        if (tx.status === 'PENDING') {
            try {

                await this.prisma.$transaction(
                    async (prismaTx) => {
                        //  Lock sender wallet by reading inside transaction
                        const wallet = await prismaTx.wallet.findUnique({
                            where: { id: tx.senderWalletId! },
                            select: { id: true, balance: true, currency: true, isActive: true },
                        });

                        if (!wallet) {
                            throw new BadRequestException({ error: 'SENDER_WALLET_NOT_FOUND' });
                        }

                        if (!wallet.isActive) {
                            throw new BadRequestException({ error: 'SENDER_WALLET_INACTIVE' });
                        }

                        const balance = parseFloat(wallet.balance.toString());
                        const transferAmount = parseFloat(tx.amount.toString());

                        // Fee calculation
                        const txType =
                            tx.type === 'INTERNATIONAL_TRANSFER'
                                ? 'INTERNATIONAL'
                                : tx.type === 'PAYROLL_DISBURSEMENT'
                                    ? 'PAYROLL'
                                    : 'INTERNAL';

                        const fee = this.feeService.calculateFee(txType, transferAmount, tx.currency);

                        // Check total funds
                        const totalRequired = transferAmount + fee.feeAmount;

                        if (balance < totalRequired) {
                            throw new BadRequestException({
                                error: 'INSUFFICIENT_FUNDS',
                                available: balance.toFixed(8),
                                required: totalRequired.toFixed(8),
                                breakdown: {
                                    transferAmount: transferAmount.toFixed(8),
                                    feeAmount: fee.feeAmount.toFixed(8),
                                },
                            });
                        }

                        // Debit total amount
                        await prismaTx.wallet.update({
                            where: { id: tx.senderWalletId! },
                            data: { balance: { decrement: totalRequired } },
                        });

                        const existingMetadata = typeof tx.metadata === 'object' && tx.metadata !== null ? tx.metadata : {};

                        // Persist fee info on transaction
                        await prismaTx.transaction.update({
                            where: { id: transactionId },
                            data: {
                                status: 'DEBIT_COMPLETE',
                                metadata: {
                                    ...existingMetadata,
                                    feeAmount: fee.feeAmount,
                                    feeCurrency: fee.feeCurrency,
                                    feeAccountCode: fee.feeAccountCode,
                                    totalDebited: totalRequired,
                                },
                            },
                        });
                    },
                    {
                        isolationLevel: 'Serializable',
                        timeout: 15_000,
                    },
                );
            } catch (err: any) {
                await this.prisma.transaction.update({
                    where: { id: transactionId },
                    data: {
                        status: 'FAILED',
                        failureReason: err.message ?? 'Phase 1 debit failed',
                    },
                });
                throw err;
            }
        }

        const txAfterDebit = await this.prisma.transaction.findUniqueOrThrow({
            where: { id: transactionId },
        });

        // ── Phase 2: Credit recipient + write ledger entries ───
        if (txAfterDebit.status === 'DEBIT_COMPLETE') {
            try {
                await this.prisma.$transaction(async (prismaTx) => {
                    // Credit recipient — only the transfer amount, not the fee
                    await prismaTx.wallet.update({
                        where: { id: txAfterDebit.recipientWalletId! },
                        data: {
                            balance: {
                                increment: txAfterDebit.toAmount ?? txAfterDebit.amount,
                            },
                        },
                    });

                    await prismaTx.transaction.update({
                        where: { id: transactionId },
                        data: { status: 'COMPLETED', completedAt: new Date() },
                    });

                    // Write all ledger entries (transfer + fee)
                    await this.writeLedgerEntries(prismaTx, txAfterDebit);
                }, { timeout: 15_000 });
            } catch (err: any) {
                this.logger.error({
                    event: 'saga.phase2.failed',
                    transactionId,
                    error: err.message,
                });
                await this.reverseDebit(transactionId, txAfterDebit);
                throw err;
            }
        }
    }

    private async writeLedgerEntries(prismaTx: any, tx: any) {
        const meta = (tx.metadata as any) ?? {};
        const feeAmount: number = meta.feeAmount ?? 0;
        const feeAccountCode: string =
            meta.feeAccountCode ?? `novapay:fees:${tx.currency}`;

        const [senderAccount, recipientAccount, feeAccount] = await Promise.all([
            prismaTx.ledgerAccount.upsert({
                where: { code: `user:${tx.senderUserId}:${tx.currency}` },
                create: {
                    code: `user:${tx.senderUserId}:${tx.currency}`,
                    currency: tx.currency,
                    type: 'ASSET',
                },
                update: {},
            }),
            prismaTx.ledgerAccount.upsert({
                where: {
                    code: `user:${tx.recipientUserId}:${tx.toCurrency ?? tx.currency}`,
                },
                create: {
                    code: `user:${tx.recipientUserId}:${tx.toCurrency ?? tx.currency}`,
                    currency: tx.toCurrency ?? tx.currency,
                    type: 'ASSET',
                },
                update: {},
            }),
            prismaTx.ledgerAccount.upsert({
                where: { code: feeAccountCode },
                create: {
                    code: feeAccountCode,
                    currency: tx.currency,
                    type: 'REVENUE',
                },
                update: {},
            }),
        ]);

        const lastEntry = await prismaTx.ledgerEntry.findFirst({
            orderBy: { sequence: 'desc' },
            select: { hash: true },
        });

        const now = new Date();
        const transferAmount = parseFloat(tx.amount.toString());
        const creditCurrency = tx.toCurrency ?? tx.currency;

        // ── Entry 1: DEBIT sender for transfer amount ──────────
        const debitId = randomUUID();
        const debitHash = createHash('sha256')
            .update(
                [
                    lastEntry?.hash ?? '',
                    debitId,
                    tx.id,
                    transferAmount.toString(),
                    'DEBIT',
                    now.toISOString(),
                ].join('|'),
            )
            .digest('hex');

        // ── Entry 2: CREDIT recipient ──────────────────────────
        const creditId = randomUUID();
        const creditAmount = parseFloat(
            (tx.toAmount ?? tx.amount).toString(),
        );
        const creditHash = createHash('sha256')
            .update(
                [
                    debitHash,
                    creditId,
                    tx.id,
                    creditAmount.toString(),
                    'CREDIT',
                    now.toISOString(),
                ].join('|'),
            )
            .digest('hex');

        // ── Entry 3: DEBIT sender for fee ─────────────────────
        const feeDebitId = randomUUID();
        const feeDebitHash = createHash('sha256')
            .update(
                [
                    creditHash,
                    feeDebitId,
                    tx.id,
                    feeAmount.toString(),
                    'DEBIT',
                    now.toISOString(),
                ].join('|'),
            )
            .digest('hex');

        // ── Entry 4: CREDIT novapay fee account ───────────────
        const feeCreditId = randomUUID();
        const feeCreditHash = createHash('sha256')
            .update(
                [
                    feeDebitHash,
                    feeCreditId,
                    tx.id,
                    feeAmount.toString(),
                    'CREDIT',
                    now.toISOString(),
                ].join('|'),
            )
            .digest('hex');

        /**
         * Double-entry summary:
         *
         * User sends $100, fee $1.50:
         *   DEBIT  user:sender:USD      $100.00   (transfer)
         *   CREDIT user:recipient:USD   $100.00   (transfer)
         *   DEBIT  user:sender:USD      $1.50     (fee)
         *   CREDIT novapay:fees:USD     $1.50     (fee)
         *
         * Total debits = Total credits = $101.50 
         * Money neither created nor destroyed 
         */
        await Promise.all([
            prismaTx.ledgerEntry.create({
                data: {
                    id: debitId,
                    transactionId: tx.id,
                    accountId: senderAccount.id,
                    entryType: 'DEBIT',
                    amount: transferAmount,
                    currency: tx.currency,
                    fxRate: tx.fxRate ?? null,
                    description: 'Transfer — sender debit',
                    previousHash: lastEntry?.hash ?? null,
                    hash: debitHash,
                    createdAt: now,
                },
            }),
            prismaTx.ledgerEntry.create({
                data: {
                    id: creditId,
                    transactionId: tx.id,
                    accountId: recipientAccount.id,
                    entryType: 'CREDIT',
                    amount: creditAmount,
                    currency: creditCurrency,
                    fxRate: tx.fxRate ?? null,
                    description: 'Transfer — recipient credit',
                    previousHash: debitHash,
                    hash: creditHash,
                    createdAt: now,
                },
            }),
            prismaTx.ledgerEntry.create({
                data: {
                    id: feeDebitId,
                    transactionId: tx.id,
                    accountId: senderAccount.id,
                    entryType: 'DEBIT',
                    amount: feeAmount,
                    currency: tx.currency,
                    description: 'Fee — sender debit',
                    previousHash: creditHash,
                    hash: feeDebitHash,
                    createdAt: now,
                },
            }),
            prismaTx.ledgerEntry.create({
                data: {
                    id: feeCreditId,
                    transactionId: tx.id,
                    accountId: feeAccount.id,
                    entryType: 'CREDIT',
                    amount: feeAmount,
                    currency: tx.currency,
                    description: 'Fee — NovaPay revenue',
                    previousHash: feeDebitHash,
                    hash: feeCreditHash,
                    createdAt: now,
                },
            }),
        ]);
    }

    private async reverseDebit(transactionId: string, tx: any) {
        try {
            const meta = (tx.metadata as any) ?? {};
            // Reverse the full amount that was debited (transfer + fee)
            const totalDebited =
                meta.totalDebited ?? parseFloat(tx.amount.toString());

            await this.prisma.$transaction(async (prismaTx) => {
                await prismaTx.wallet.update({
                    where: { id: tx.senderWalletId },
                    data: { balance: { increment: totalDebited } },
                });

                await prismaTx.transaction.update({
                    where: { id: transactionId },
                    data: {
                        status: 'REVERSED',
                        failureReason: 'Phase 2 failed — full debit (transfer + fee) reversed.',
                    },
                });
            });

            this.logger.warn({
                event: 'saga.debit.reversed',
                transactionId,
                totalDebited,
            });
        } catch (reverseErr: any) {
            this.logger.error({
                event: 'saga.reversal.failed',
                transactionId,
                error: reverseErr.message,
                alert: 'MANUAL_INTERVENTION_REQUIRED',
            });
        }
    }
}

