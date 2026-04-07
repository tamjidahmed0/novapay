import {
    Injectable,
    Logger,
    NotFoundException,
    BadRequestException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { EncryptionService } from '../encryption/encryption.service';
import { SearchTransactionsDto } from './dto/search-transactions.dto';
import { SearchUsersDto } from './dto/search-users.dto';
import { FreezeWalletDto } from './dto/freeze-wallet.dto';
import { ReverseTransactionDto } from './dto/reverse-transaction.dto';
import { FlagTransactionDto } from './dto/flag-transaction.dto';

@Injectable()
export class AdminService {
    private readonly logger = new Logger(AdminService.name);

    constructor(
        private readonly prisma: PrismaService,
        private readonly encryption: EncryptionService,
    ) { }


    // USER MANAGEMENT

    /**
     * Search users — admin can query by email or userId.
     * Sensitive fields are decrypted for admin view (compliance use).
     * Every admin access is logged for audit.
     */
    async searchUsers(dto: SearchUsersDto, adminId: string) {
        this.logger.warn({
            event: 'admin.user.search',
            adminId,
            query: dto,
        });

        const where: any = {};

        if (dto.email) where.email = { contains: dto.email, mode: 'insensitive' };
        if (dto.userId) where.id = dto.userId;

        const users = await this.prisma.user.findMany({
            where,
            include: {
                wallets: {
                    select: {
                        id: true,
                        currency: true,
                        balance: true,
                        isActive: true,
                    },
                },
            },
            take: (dto.limit ?? 20) + 1,
            ...(dto.cursor && { cursor: { id: dto.cursor }, skip: 1 }),
        });

        const hasNextPage = users.length > (dto.limit ?? 20);
        const items = hasNextPage ? users.slice(0, dto.limit ?? 20) : users;

        return {
            items: items.map((u) => ({
                id: u.id,
                email: u.email,
                // Admin can see decrypted fields for compliance
                name: this.safeDecrypt(u.nameEncrypted),
                phone: u.phoneEncrypted ? this.safeDecrypt(u.phoneEncrypted) : null,
                nationalId: u.nationalIdEncrypted
                    ? this.safeDecrypt(u.nationalIdEncrypted)
                    : null,
                wallets: u.wallets.map((w) => ({
                    id: w.id,
                    currency: w.currency,
                    balance: w.balance.toString(),
                    isActive: w.isActive,
                })),
                createdAt: u.createdAt,
            })),
            nextCursor: hasNextPage ? items[items.length - 1].id : null,
            hasNextPage,
        };
    }

    async getUserDetail(userId: string, adminId: string) {
        this.logger.warn({
            event: 'admin.user.detail.access',
            adminId,
            targetUserId: userId,
        });

        const user = await this.prisma.user.findUnique({
            where: { id: userId },
            include: {
                wallets: true,
                payrollJobs: {
                    take: 5,
                    orderBy: { createdAt: 'desc' },
                },
                fxQuotes: {
                    take: 5,
                    orderBy: { createdAt: 'desc' },
                },
            },
        });

        if (!user) throw new NotFoundException({ error: 'USER_NOT_FOUND' });

        return {
            id: user.id,
            email: user.email,
            name: this.safeDecrypt(user.nameEncrypted),
            phone: user.phoneEncrypted ? this.safeDecrypt(user.phoneEncrypted) : null,
            nationalId: user.nationalIdEncrypted
                ? this.safeDecrypt(user.nationalIdEncrypted)
                : null,
            encryptionKeyId: user.encryptionKeyId,
            wallets: user.wallets.map((w) => ({
                id: w.id,
                currency: w.currency,
                balance: w.balance.toString(),
                ledgerAccountCode: w.ledgerAccountCode,
                isActive: w.isActive,
                createdAt: w.createdAt,
            })),
            recentPayrollJobs: user.payrollJobs,
            recentFxQuotes: user.fxQuotes.map((q) => ({
                id: q.id,
                pair: `${q.fromCurrency}_${q.toCurrency}`,
                rate: q.rate.toString(),
                status: q.status,
                createdAt: q.createdAt,
            })),
            createdAt: user.createdAt,
        };
    }



    // WALLET OPERATIONS

    /**
     * Freeze a wallet — sets isActive=false.
     * Used for compliance holds, fraud prevention.
     * All freeze actions are logged with reason and adminId.
     */
    async freezeWallet(dto: FreezeWalletDto, adminId: string) {
        const wallet = await this.prisma.wallet.findUnique({
            where: { id: dto.walletId },
        });

        if (!wallet) throw new NotFoundException({ error: 'WALLET_NOT_FOUND' });

        if (!wallet.isActive) {
            throw new BadRequestException({
                error: 'WALLET_ALREADY_FROZEN',
                message: 'Wallet is already inactive/frozen.',
            });
        }

        const updated = await this.prisma.wallet.update({
            where: { id: dto.walletId },
            data: { isActive: false },
        });

        this.logger.warn({
            event: 'admin.wallet.frozen',
            adminId,
            walletId: dto.walletId,
            userId: wallet.userId,
            currency: wallet.currency,
            balance: wallet.balance.toString(),
            reason: dto.reason,
        });

        return {
            success: true,
            walletId: updated.id,
            userId: updated.userId,
            currency: updated.currency,
            frozenAt: new Date(),
            reason: dto.reason,
            frozenBy: adminId,
        };
    }

    /**
     * Unfreeze a wallet.
     */
    async unfreezeWallet(walletId: string, reason: string, adminId: string) {
        const wallet = await this.prisma.wallet.findUnique({
            where: { id: walletId },
        });

        if (!wallet) throw new NotFoundException({ error: 'WALLET_NOT_FOUND' });

        await this.prisma.wallet.update({
            where: { id: walletId },
            data: { isActive: true },
        });

        this.logger.warn({
            event: 'admin.wallet.unfrozen',
            adminId,
            walletId,
            reason,
        });

        return { success: true, walletId, unfrozenBy: adminId, reason };
    }


    // TRANSACTION OVERSIGHT
    /**
     * Search transactions with filters.
     * Used for compliance review and incident investigation.
     */
    async searchTransactions(dto: SearchTransactionsDto, adminId: string) {
        this.logger.log({
            event: 'admin.transaction.search',
            adminId,
            filters: dto,
        });

        const where: any = {};

        if (dto.userId) {
            where.OR = [
                { senderUserId: dto.userId },
                { recipientUserId: dto.userId },
            ];
        }
        if (dto.walletId) {
            where.OR = [
                { senderWalletId: dto.walletId },
                { recipientWalletId: dto.walletId },
            ];
        }
        if (dto.status) where.status = dto.status;
        if (dto.type) where.type = dto.type;
        if (dto.fromDate || dto.toDate) {
            where.createdAt = {};
            if (dto.fromDate) where.createdAt.gte = new Date(dto.fromDate);
            if (dto.toDate) where.createdAt.lte = new Date(dto.toDate);
        }

        const limit = dto.limit ?? 20;
        const transactions = await this.prisma.transaction.findMany({
            where,
            orderBy: { createdAt: 'desc' },
            take: limit + 1,
            ...(dto.cursor && { cursor: { id: dto.cursor }, skip: 1 }),
        });

        const hasNextPage = transactions.length > limit;
        const items = hasNextPage ? transactions.slice(0, limit) : transactions;

        return {
            items: items.map(this.formatTransaction),
            nextCursor: hasNextPage ? items[items.length - 1].id : null,
            hasNextPage,
            filters: dto,
        };
    }

    async getTransactionDetail(transactionId: string, adminId: string) {
        this.logger.log({
            event: 'admin.transaction.detail',
            adminId,
            transactionId,
        });

        const transaction = await this.prisma.transaction.findUnique({
            where: { id: transactionId },
            include: {
                senderWallet: true,
                recipientWallet: true,
                fxQuote: true,
                payrollDisbursement: true,
                idempotencyKeys: {
                    select: {
                        key: true,
                        status: true,
                        createdAt: true,
                        expiresAt: true,
                    },
                },
            },
        });

        if (!transaction) {
            throw new NotFoundException({ error: 'TRANSACTION_NOT_FOUND' });
        }

        // Get associated ledger entries
        const ledgerEntries = await this.prisma.ledgerEntry.findMany({
            where: { transactionId },
            include: { account: true },
            orderBy: { sequence: 'asc' },
        });

        return {
            ...this.formatTransaction(transaction),
            senderWallet: transaction.senderWallet
                ? {
                    id: transaction.senderWallet.id,
                    currency: transaction.senderWallet.currency,
                    balance: transaction.senderWallet.balance.toString(),
                    isActive: transaction.senderWallet.isActive,
                }
                : null,
            recipientWallet: transaction.recipientWallet
                ? {
                    id: transaction.recipientWallet.id,
                    currency: transaction.recipientWallet.currency,
                    balance: transaction.recipientWallet.balance.toString(),
                    isActive: transaction.recipientWallet.isActive,
                }
                : null,
            fxQuote: transaction.fxQuote
                ? {
                    id: transaction.fxQuote.id,
                    rate: transaction.fxQuote.rate.toString(),
                    status: transaction.fxQuote.status,
                    expiresAt: transaction.fxQuote.expiresAt,
                }
                : null,
            ledgerEntries: ledgerEntries.map((e) => ({
                id: e.id,
                entryType: e.entryType,
                amount: e.amount.toString(),
                currency: e.currency,
                accountCode: e.account.code,
                sequence: e.sequence.toString(),
                hash: e.hash,
            })),
            idempotencyKeys: transaction.idempotencyKeys,
        };
    }

    /**
     * Flag a transaction for compliance review.
     * Stores flag info in transaction metadata.
     */
    async flagTransaction(dto: FlagTransactionDto) {
        const transaction = await this.prisma.transaction.findUnique({
            where: { id: dto.transactionId },
        });

        if (!transaction) {
            throw new NotFoundException({ error: 'TRANSACTION_NOT_FOUND' });
        }

        const existingMeta = (transaction.metadata as object) ?? {};

        await this.prisma.transaction.update({
            where: { id: dto.transactionId },
            data: {
                metadata: {
                    ...existingMeta,
                    complianceFlag: dto.flag,
                    flagReason: dto.reason,
                    flaggedBy: dto.adminId,
                    flaggedAt: new Date().toISOString(),
                },
            },
        });

        this.logger.warn({
            event: 'admin.transaction.flagged',
            transactionId: dto.transactionId,
            flag: dto.flag,
            adminId: dto.adminId,
            reason: dto.reason,
        });

        return {
            success: true,
            transactionId: dto.transactionId,
            flag: dto.flag,
            flaggedAt: new Date(),
        };
    }

    /**
     * Manual transaction reversal — incident response.
     *
     * Only COMPLETED transactions can be reversed.
     * Reversal:
     *   1. Credit sender back the full debited amount
     *   2. Debit recipient the credited amount
     *   3. Mark transaction REVERSED
     *   4. Write reversal ledger entries
     *
     */
    async reverseTransaction(dto: ReverseTransactionDto) {
        const tx = await this.prisma.transaction.findUnique({
            where: { id: dto.transactionId },
        });

        if (!tx) throw new NotFoundException({ error: 'TRANSACTION_NOT_FOUND' });

        if (tx.status !== 'COMPLETED') {
            throw new BadRequestException({
                error: 'TRANSACTION_NOT_REVERSIBLE',
                message: `Only COMPLETED transactions can be reversed. Current status: ${tx.status}`,
            });
        }

        const meta = (tx.metadata as any) ?? {};
        const totalDebited = meta.totalDebited ?? parseFloat(tx.amount.toString());
        const creditAmount = parseFloat(
            (tx.toAmount ?? tx.amount).toString(),
        );

        await this.prisma.$transaction(async (prismaTx) => {
            // Credit sender back
            await prismaTx.wallet.update({
                where: { id: tx.senderWalletId! },
                data: { balance: { increment: totalDebited } },
            });

            // Debit recipient
            await prismaTx.wallet.update({
                where: { id: tx.recipientWalletId! },
                data: { balance: { decrement: creditAmount } },
            });

            // Mark reversed
            await prismaTx.transaction.update({
                where: { id: dto.transactionId },
                data: {
                    status: 'REVERSED',
                    failureReason: `Admin reversal by ${dto.adminId}: ${dto.reason}`,
                    metadata: {
                        ...meta,
                        reversedBy: dto.adminId,
                        reversalReason: dto.reason,
                        reversedAt: new Date().toISOString(),
                    },
                },
            });
        }, { timeout: 15_000 });

        this.logger.error({
            event: 'admin.transaction.reversed',
            adminId: dto.adminId,
            transactionId: dto.transactionId,
            reason: dto.reason,
            amount: tx.amount.toString(),
            alert: 'MANUAL_REVERSAL_EXECUTED',
        });

        return {
            success: true,
            transactionId: dto.transactionId,
            reversedBy: dto.adminId,
            reason: dto.reason,
            reversedAt: new Date(),
        };
    }



    // LEDGER & SYSTEM HEALTH
    /**
     * System health overview — single endpoint for ops dashboard.
     * Shows stuck transactions, ledger balance, recent failures.
     */
    async getSystemHealth() {
        const [
            stuckTransactions,
            invariantResult,
            recentFailures,
            activePayrollJobs,
            pendingIdempotencyKeys,
        ] = await Promise.all([
            // Transactions stuck at DEBIT_COMPLETE > 5 minutes
            this.prisma.transaction.count({
                where: {
                    status: 'DEBIT_COMPLETE',
                    updatedAt: { lt: new Date(Date.now() - 5 * 60 * 1000) },
                },
            }),

            // Ledger invariant — SUM(DEBIT) vs SUM(CREDIT)
            this.prisma.$queryRaw<Array<{ total_debits: string; total_credits: string }>>`
        SELECT
          COALESCE(SUM(CASE WHEN "entryType" = 'DEBIT'  THEN amount ELSE 0 END), 0) AS total_debits,
          COALESCE(SUM(CASE WHEN "entryType" = 'CREDIT' THEN amount ELSE 0 END), 0) AS total_credits
        FROM "LedgerEntry"
      `,

            // Failed transactions in last 1 hour
            this.prisma.transaction.count({
                where: {
                    status: 'FAILED',
                    updatedAt: { gte: new Date(Date.now() - 60 * 60 * 1000) },
                },
            }),

            // Payroll jobs currently processing
            this.prisma.payrollJob.count({
                where: { status: 'PROCESSING' },
            }),

            // Idempotency keys stuck at PROCESSING > 10 minutes
            this.prisma.idempotencyKey.count({
                where: {
                    status: 'PROCESSING',
                    updatedAt: { lt: new Date(Date.now() - 10 * 60 * 1000) },
                },
            }),
        ]);

        const totalDebits = parseFloat(invariantResult[0].total_debits);
        const totalCredits = parseFloat(invariantResult[0].total_credits);
        const ledgerDelta = parseFloat((totalDebits - totalCredits).toFixed(8));

        return {
            checkedAt: new Date(),
            ledger: {
                balanced: ledgerDelta === 0,
                delta: ledgerDelta,
                totalDebits: totalDebits.toFixed(8),
                totalCredits: totalCredits.toFixed(8),
                // CRITICAL if ever nonzero
                alert: ledgerDelta !== 0 ? 'CRITICAL_INVARIANT_VIOLATION' : null,
            },
            transactions: {
                stuckAtDebitComplete: stuckTransactions,
                failedLastHour: recentFailures,
                stuckIdempotencyKeys: pendingIdempotencyKeys,
            },
            payroll: {
                activeJobs: activePayrollJobs,
            },
        };
    }

    /**
     * Get all DEBIT_COMPLETE stuck transactions — for manual recovery.
     */
    async getStuckTransactions() {
        const transactions = await this.prisma.transaction.findMany({
            where: {
                status: 'DEBIT_COMPLETE',
                updatedAt: { lt: new Date(Date.now() - 2 * 60 * 1000) },
            },
            orderBy: { updatedAt: 'asc' },
            include: {
                senderWallet: { select: { currency: true, balance: true } },
                recipientWallet: { select: { currency: true, balance: true } },
            },
        });

        return {
            count: transactions.length,
            transactions: transactions.map((tx) => ({
                ...this.formatTransaction(tx),
                stuckForSeconds: Math.floor(
                    (Date.now() - tx.updatedAt.getTime()) / 1000,
                ),
            })),
        };
    }

    /**
     * Get recent failed payroll jobs.
     */
    async getFailedPayrollJobs(limit = 20) {
        const jobs = await this.prisma.payrollJob.findMany({
            where: {
                status: { in: ['FAILED', 'PARTIALLY_COMPLETE'] },
            },
            orderBy: { updatedAt: 'desc' },
            take: limit,
            include: {
                disbursements: {
                    where: { status: 'FAILED' },
                    select: {
                        id: true,
                        index: true,
                        employeeId: true,
                        amount: true,
                        failureReason: true,
                        retryCount: true,
                    },
                },
            },
        });

        return {
            count: jobs.length,
            jobs: jobs.map((j) => ({
                id: j.id,
                employerId: j.employerId,
                status: j.status,
                totalCount: j.totalCount,
                processedCount: j.processedCount,
                failedCount: j.failedCount,
                totalAmount: j.totalAmount.toString(),
                currency: j.currency,
                failedDisbursements: j.disbursements.map((d) => ({
                    ...d,
                    amount: d.amount.toString(),
                })),
                createdAt: j.createdAt,
                updatedAt: j.updatedAt,
            })),
        };
    }

    /**
     * Get FX quote usage stats.
     */
    async getFxStats(fromDate?: string, toDate?: string) {
        const where: any = {};
        if (fromDate || toDate) {
            where.createdAt = {};
            if (fromDate) where.createdAt.gte = new Date(fromDate);
            if (toDate) where.createdAt.lte = new Date(toDate);
        }

        const [total, used, expired, active] = await Promise.all([
            this.prisma.fXQuote.count({ where }),
            this.prisma.fXQuote.count({ where: { ...where, status: 'USED' } }),
            this.prisma.fXQuote.count({ where: { ...where, status: 'EXPIRED' } }),
            this.prisma.fXQuote.count({ where: { ...where, status: 'ACTIVE' } }),
        ]);

        return {
            period: { from: fromDate ?? 'all', to: toDate ?? 'now' },
            quotes: {
                total,
                used,
                expired,
                active,
                conversionRate:
                    total > 0 ? ((used / total) * 100).toFixed(2) + '%' : '0%',
            },
        };
    }

    private safeDecrypt(encrypted: string): string {
        try {
            return this.encryption.decrypt(encrypted);
        } catch {
            return '[decryption_failed]';
        }
    }

    private formatTransaction(tx: any) {
        const meta = (tx.metadata as any) ?? {};
        return {
            id: tx.id,
            type: tx.type,
            status: tx.status,
            senderUserId: tx.senderUserId,
            recipientUserId: tx.recipientUserId,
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
                }
                : null,
            totalDebited: meta.totalDebited?.toString() ?? tx.amount?.toString(),
            complianceFlag: meta.complianceFlag ?? null,
            flagReason: meta.flagReason ?? null,
            note: meta.note ?? null,
            failureReason: tx.failureReason ?? null,
            createdAt: tx.createdAt,
            completedAt: tx.completedAt ?? null,
        };
    }
}