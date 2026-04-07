import {
    Injectable,
    Logger,
    NotFoundException,
    BadRequestException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { IdempotencyService } from './idempotency.service';
import { TransferSaga } from './saga/transfer.saga';
import { CreateInternalTransferDto } from './dto/create-transfer.dto';
import { CreateInternationalTransferDto } from './dto/create-international-transfer.dto';

@Injectable()
export class TransactionService {
    private readonly logger = new Logger(TransactionService.name);

    constructor(
        private readonly prisma: PrismaService,
        private readonly idempotency: IdempotencyService,
        private readonly saga: TransferSaga,
    ) { }

    /**
     * Internal transfer — same currency, between two wallets in the system.
     *
     * Flow:
     *   1. Acquire idempotency slot (or replay cached response)
     *   2. Validate both wallets exist and currencies match
     *   3. Create transaction record (status=PENDING)
     *   4. Run transfer saga (PENDING → DEBIT_COMPLETE → COMPLETED)
     *   5. Cache response in idempotency record
     */
    async createInternalTransfer(
        dto: CreateInternalTransferDto,
        requestId: string,
    ) {
        // Step 1: Idempotency check
        const idempotencyResult = await this.idempotency.acquireOrReplay(
            dto.idempotencyKey,
            dto.senderUserId,
            dto,
        );

        // Replay — return cached response, no processing
        if (!idempotencyResult.isNew) {
            this.logger.log({
                requestId,
                event: 'transaction.replay',
                key: dto.idempotencyKey,
            });
            return idempotencyResult.cachedResponse;
        }

        try {
            // Step 2: Validate wallets
            const [senderWallet, recipientWallet] = await Promise.all([
                this.prisma.wallet.findUnique({ where: { id: dto.senderWalletId } }),
                this.prisma.wallet.findUnique({ where: { id: dto.recipientWalletId } }),
            ]);


            if (!senderWallet) {
                throw new NotFoundException({ error: 'SENDER_WALLET_NOT_FOUND' });
            }
            if (!recipientWallet) {
                throw new NotFoundException({ error: 'RECIPIENT_WALLET_NOT_FOUND' });
            }

            console.log(senderWallet.isActive)

            if (!senderWallet.isActive) {
                throw new BadRequestException({ error: 'SENDER_WALLET_INACTIVE' });
            }
            if (!recipientWallet.isActive) {
                throw new BadRequestException({ error: 'RECIPIENT_WALLET_INACTIVE' });
            }

            if (senderWallet.currency !== dto.currency) {
                throw new BadRequestException({ error: 'SENDER_CURRENCY_MISMATCH' });
            }
            if (recipientWallet.currency !== dto.currency) {
                throw new BadRequestException({ error: 'RECIPIENT_CURRENCY_MISMATCH' });
            }
            if (dto.senderWalletId === dto.recipientWalletId) {
                throw new BadRequestException({ error: 'SELF_TRANSFER_NOT_ALLOWED' });
            }

            // Step 3: Create transaction record
            const transaction = await this.prisma.transaction.create({
                data: {
                    type: 'INTERNAL_TRANSFER',
                    status: 'PENDING',
                    senderWalletId: dto.senderWalletId,
                    senderUserId: dto.senderUserId,
                    recipientWalletId: dto.recipientWalletId,
                    recipientUserId: dto.recipientUserId,
                    amount: dto.amount,
                    currency: dto.currency,
                    metadata: dto.note ? { note: dto.note } : undefined,
                },
            });

            this.logger.log({
                requestId,
                userId: dto.senderUserId,
                transactionId: transaction.id,
                event: 'transaction.created',
                type: 'INTERNAL_TRANSFER',
                amount: dto.amount,
                currency: dto.currency,
            });

            // Step 4: Execute saga
            await this.saga.execute(transaction.id);

            // Fetch final state
            const completed = await this.prisma.transaction.findUniqueOrThrow({
                where: { id: transaction.id },
            });

            const response = this.formatTransaction(completed);

            // Step 5: Cache response for future replays
            await this.idempotency.markCompleted(
                dto.idempotencyKey,
                transaction.id,
                response,
                201,
            );

            return response;
        } catch (err: any) {
            await this.idempotency.markFailed(dto.idempotencyKey, err.message);
            throw err;
        }
    }

    /**
     * International transfer — cross-currency, requires a valid locked FX quote.
     *
     * Flow:
     *   1. Acquire idempotency slot
     *   2. Validate and atomically consume the FX quote
     *      (quote must be ACTIVE and not expired — 60s TTL)
     *   3. Validate wallets and currency alignment
     *   4. Create transaction with locked rate
     *   5. Run saga
     *
     * FX quote is single-use: the atomic UPDATE with WHERE status='ACTIVE'
     * ensures only one transfer can ever consume a given quote.
     * If provider was down when the quote was issued, the quote was never created.
     * Stale rates are impossible — the rate was locked at quote time.
     */
    async createInternationalTransfer(
        dto: CreateInternationalTransferDto,
        requestId: string,
    ) {
        const idempotencyResult = await this.idempotency.acquireOrReplay(
            dto.idempotencyKey,
            dto.senderUserId,
            dto,
        );

        if (!idempotencyResult.isNew) {
            return idempotencyResult.cachedResponse;
        }

        try {
            // Step 2: Consume FX quote atomically
            // Uses a raw UPDATE with WHERE clause — only one request can consume
            //         const consumeResult = await this.prisma.$executeRaw`
            //     UPDATE "FXQuote"
            //     SET status = 'USED', "usedAt" = NOW()
            //     WHERE id = ${dto.fxQuoteId}
            //       AND status = 'ACTIVE'
            //       AND "expiresAt" > NOW()
            //   `;


            const now = new Date();
            const consumeResult = await this.prisma.fXQuote.updateMany({
                where: {
                    id: dto.fxQuoteId,
                    status: 'ACTIVE',
                    expiresAt: { gt: now },
                },
                data: {
                    status: 'USED',
                    usedAt: new Date(),
                },
            });

            if (consumeResult.count === 0) {
                // Zero rows updated — quote expired, already used, or not found
                const quote = await this.prisma.fXQuote.findUnique({
                    where: { id: dto.fxQuoteId },
                });

                if (!quote) {
                    throw new NotFoundException({
                        error: 'FX_QUOTE_NOT_FOUND',
                        message: 'FX quote not found.',
                    });
                }
                if (quote.status === 'USED') {
                    throw new BadRequestException({
                        error: 'FX_QUOTE_ALREADY_USED',
                        message: 'This FX quote has already been used for another transfer.',
                    });
                }
                // status=ACTIVE but expiresAt passed, or status=EXPIRED
                throw new BadRequestException({
                    error: 'FX_QUOTE_EXPIRED',
                    message: 'FX quote has expired. Request a new quote and retry.',
                    expiredAt: quote.expiresAt,
                });
            }

            // Fetch the consumed quote for rate details
            const quote = await this.prisma.fXQuote.findUniqueOrThrow({
                where: { id: dto.fxQuoteId },
            });

            // Validate currency alignment with the quote
            if (quote.fromCurrency !== dto.fromCurrency) {
                throw new BadRequestException({ error: 'QUOTE_CURRENCY_MISMATCH' });
            }
            if (quote.toCurrency !== dto.toCurrency) {
                throw new BadRequestException({ error: 'QUOTE_CURRENCY_MISMATCH' });
            }
            if (parseFloat(quote.fromAmount.toString()) !== dto.amount) {
                throw new BadRequestException({
                    error: 'QUOTE_AMOUNT_MISMATCH',
                    message: 'Transfer amount does not match the quoted amount.',
                    quotedAmount: quote.fromAmount.toString(),
                    requestedAmount: dto.amount,
                });
            }

            // Step 3: Validate wallets
            const [senderWallet, recipientWallet] = await Promise.all([
                this.prisma.wallet.findUnique({ where: { id: dto.senderWalletId } }),
                this.prisma.wallet.findUnique({ where: { id: dto.recipientWalletId } }),
            ]);

            if (!senderWallet) throw new NotFoundException({ error: 'SENDER_WALLET_NOT_FOUND' });
            if (!recipientWallet) throw new NotFoundException({ error: 'RECIPIENT_WALLET_NOT_FOUND' });
            if (senderWallet.currency !== dto.fromCurrency) {
                throw new BadRequestException({ error: 'SENDER_WALLET_CURRENCY_MISMATCH' });
            }
            if (recipientWallet.currency !== dto.toCurrency) {
                throw new BadRequestException({ error: 'RECIPIENT_WALLET_CURRENCY_MISMATCH' });
            }

            // Step 4: Create transaction with locked rate recorded
            const transaction = await this.prisma.transaction.create({
                data: {
                    type: 'INTERNATIONAL_TRANSFER',
                    status: 'PENDING',
                    senderWalletId: dto.senderWalletId,
                    senderUserId: dto.senderUserId,
                    recipientWalletId: dto.recipientWalletId,
                    recipientUserId: dto.recipientUserId,
                    amount: dto.amount,
                    currency: dto.fromCurrency,
                    fxQuoteId: quote.id,
                    fxRate: quote.rate,       // exact locked rate — on ledger entry too
                    fromCurrency: dto.fromCurrency,
                    toCurrency: dto.toCurrency,
                    toAmount: quote.toAmount, // recipient gets exactly this
                    metadata: dto.note ? { note: dto.note } : undefined,
                },
            });

            this.logger.log({
                requestId,
                userId: dto.senderUserId,
                transactionId: transaction.id,
                event: 'transaction.created',
                type: 'INTERNATIONAL_TRANSFER',
                amount: dto.amount,
                fromCurrency: dto.fromCurrency,
                toCurrency: dto.toCurrency,
                // Rate logged for audit — not a sensitive field
                fxRate: quote.rate.toString(),
            });

            // Step 5: Execute saga
            await this.saga.execute(transaction.id);

            const completed = await this.prisma.transaction.findUniqueOrThrow({
                where: { id: transaction.id },
            });

            const response = this.formatTransaction(completed);

            await this.idempotency.markCompleted(
                dto.idempotencyKey,
                transaction.id,
                response,
                201,
            );

            return response;
        } catch (err: any) {
            await this.idempotency.markFailed(dto.idempotencyKey, err.message);
            throw err;
        }
    }

    /**
     * Get a transaction by ID.
     * Returns the full transaction record with status.
     */
    async getTransaction(transactionId: string) {
        const transaction = await this.prisma.transaction.findUnique({
            where: { id: transactionId },
        });

        if (!transaction) {
            throw new NotFoundException({
                error: 'TRANSACTION_NOT_FOUND',
                message: `Transaction ${transactionId} not found.`,
            });
        }

        return this.formatTransaction(transaction);
    }

    /**
     * Get transaction history for a user.
     * Paginated — cursor-based to avoid offset scans on large tables.
     * This directly fixes the original NovaPay outage:
     *   No more live aggregation across 40M rows on every request.
     *   Wallet balance is a pre-computed column (O(1) read).
     *   Transaction history is paginated with index on userId.
     */
    async getUserTransactions(
        userId: string,
        cursor?: string,
        limit = 20,
    ) {
        const transactions = await this.prisma.transaction.findMany({
            where: {
                OR: [{ senderUserId: userId }, { recipientUserId: userId }],
            },
            orderBy: { createdAt: 'desc' },
            take: limit + 1,
            ...(cursor && {
                cursor: { id: cursor },
                skip: 1,
            }),
        });

        const hasNextPage = transactions.length > limit;
        const items = hasNextPage ? transactions.slice(0, limit) : transactions;

        return {
            items: items.map(this.formatTransaction),
            nextCursor: hasNextPage ? items[items.length - 1].id : null,
            hasNextPage,
        };
    }


    private formatTransaction(tx: any) {
        const meta = (tx.metadata as any) ?? {};

        return {
            id: tx.id,
            type: tx.type,
            status: tx.status,
            senderWalletId: tx.senderWalletId,
            recipientWalletId: tx.recipientWalletId,
            amount: tx.amount?.toString(),
            currency: tx.currency,
            fxRate: tx.fxRate?.toString() ?? null,
            fromCurrency: tx.fromCurrency ?? null,
            toCurrency: tx.toCurrency ?? null,
            toAmount: tx.toAmount?.toString() ?? null,
            fee: meta.feeAmount != null
                ? {
                    amount: meta.feeAmount.toString(),
                    currency: meta.feeCurrency ?? tx.currency,
                    accountCode: meta.feeAccountCode ?? null,
                }
                : null,
            totalDebited: meta.totalDebited != null
                ? meta.totalDebited.toString()
                : tx.amount?.toString(),
            note: meta.note ?? null,
            failureReason: tx.failureReason ?? null,
            createdAt: tx.createdAt,
            completedAt: tx.completedAt ?? null,
        };
    }


}