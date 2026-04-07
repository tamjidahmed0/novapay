import {
    Injectable,
    Logger,
    BadRequestException,
    NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { AuditChainService } from './audit-chain.service';
import { Prisma } from '../../generated/prisma/client';

export interface DoubleEntryDto {
    transactionId: string;
    debitAccountCode: string;
    creditAccountCode: string;
    amount: number;
    currency: string;
    fxRate?: number;
    description?: string;
}

@Injectable()
export class LedgerService {
    private readonly logger = new Logger(LedgerService.name);

    constructor(
        private readonly prisma: PrismaService,
        private readonly auditChain: AuditChainService,
    ) { }

    /**
     * Write a balanced double-entry pair atomically.
     *
     * Rules:
     *   - DEBIT and CREDIT are always equal in amount
     *   - Both entries written in one DB transaction — both succeed or both fail
     *   - Each entry is linked to the previous via hash chain
     *   - Money is never created or destroyed
     *
     * Example — user sends $100:
     *   DEBIT  user:sender:USD    $100
     *   CREDIT user:recipient:USD $100
     *
     * Example — NovaPay collects $2 fee:
     *   DEBIT  user:sender:USD    $2
     *   CREDIT novapay:fees:USD   $2
     */
    async writeDoubleEntry(dto: DoubleEntryDto) {
        if (dto.amount <= 0) {
            throw new BadRequestException({
                error: 'INVALID_AMOUNT',
                message: 'Ledger entry amount must be positive.',
            });
        }

        if (dto.debitAccountCode === dto.creditAccountCode) {
            throw new BadRequestException({
                error: 'SAME_ACCOUNT',
                message: 'Debit and credit accounts must differ.',
            });
        }

        // Check this transaction has not already been journaled
        // Idempotency: same transactionId can only produce one entry pair
        const existingEntries = await this.prisma.ledgerEntry.findMany({
            where: { transactionId: dto.transactionId },
        });

        if (existingEntries.length > 0) {
            this.logger.warn({
                event: 'ledger.double_entry.duplicate',
                transactionId: dto.transactionId,
            });
            return existingEntries;
        }

        const [debitAccount, creditAccount] = await Promise.all([
            this.ensureAccount(dto.debitAccountCode, dto.currency),
            this.ensureAccount(dto.creditAccountCode, dto.currency),
        ]);

        const result = await this.prisma.$transaction(async (tx) => {
            // Get the last entry for hash chaining
            const lastEntry = await tx.ledgerEntry.findFirst({
                orderBy: { sequence: 'desc' },
                select: { hash: true },
            });

            // ── DEBIT entry ──────────────────────────────────────
            const debitEntry = await tx.ledgerEntry.create({
                data: {
                    transactionId: dto.transactionId,
                    accountId: debitAccount.id,
                    entryType: 'DEBIT',
                    amount: dto.amount,
                    currency: dto.currency,
                    fxRate: dto.fxRate ?? null,
                    description: dto.description ?? null,
                    previousHash: lastEntry?.hash ?? null,
                    hash: 'pending', // updated below after id is known
                },
            });

            const debitHash = this.auditChain.computeHash({
                id: debitEntry.id,
                previousHash: debitEntry.previousHash,
                transactionId: debitEntry.transactionId,
                amount: debitEntry.amount.toString(),
                entryType: debitEntry.entryType,
                createdAt: debitEntry.createdAt,
            });

            await tx.ledgerEntry.update({
                where: { id: debitEntry.id },
                data: { hash: debitHash },
            });

            // ── CREDIT entry ─────────────────────────────────────
            const creditEntry = await tx.ledgerEntry.create({
                data: {
                    transactionId: dto.transactionId,
                    accountId: creditAccount.id,
                    entryType: 'CREDIT',
                    amount: dto.amount,
                    currency: dto.currency,
                    fxRate: dto.fxRate ?? null,
                    description: dto.description ?? null,
                    previousHash: debitHash,
                    hash: 'pending',
                },
            });

            const creditHash = this.auditChain.computeHash({
                id: creditEntry.id,
                previousHash: creditEntry.previousHash,
                transactionId: creditEntry.transactionId,
                amount: creditEntry.amount.toString(),
                entryType: creditEntry.entryType,
                createdAt: creditEntry.createdAt,
            });

            await tx.ledgerEntry.update({
                where: { id: creditEntry.id },
                data: { hash: creditHash },
            });

            return { debitEntry, creditEntry };
        });

        this.logger.log({
            event: 'ledger.double_entry.written',
            transactionId: dto.transactionId,
            debitAccount: dto.debitAccountCode,
            creditAccount: dto.creditAccountCode,
            amount: dto.amount,
            currency: dto.currency,
        });

        return result;
    }

    /**
     * Invariant check: SUM(DEBIT) must equal SUM(CREDIT).
     *
     * A nonzero delta means money was created or destroyed inside the system.
     * This should NEVER happen. If it does, it is a critical incident.
     *
     * Run this:
     *   - After every batch payroll job
     *   - On a scheduled cron (every 5 minutes)
     *   - Exposed as an admin endpoint for on-demand checks
     *
     * Alert threshold: delta > 0 → immediate alert.
     */
    async checkInvariant(currency?: string): Promise<{
        balanced: boolean;
        delta: number;
        totalDebits: number;
        totalCredits: number;
        currency: string | 'ALL';
        checkedAt: Date;
    }> {
        // const whereClause = currency
        //   ? Prisma.sql`WHERE currency = ${currency}`
        //   : Prisma.sql``;

        // const result = await this.prisma.$queryRaw
        //   Array<{ total_debits: string; total_credits: string }>
        // >(
        //   Prisma.sql`
        //     SELECT
        //       COALESCE(SUM(CASE WHEN "entryType" = 'DEBIT'  THEN amount ELSE 0 END), 0) AS total_debits,
        //       COALESCE(SUM(CASE WHEN "entryType" = 'CREDIT' THEN amount ELSE 0 END), 0) AS total_credits
        //     FROM "LedgerEntry"
        //     ${whereClause}
        //   `,
        // );

        // const totalDebits = parseFloat(result[0].total_debits);
        // const totalCredits = parseFloat(result[0].total_credits);
        // const delta = parseFloat((totalDebits - totalCredits).toFixed(8));
        // const balanced = delta === 0;



        const where = currency ? { currency } : {};

        const grouped = await this.prisma.ledgerEntry.groupBy({
            by: ['entryType'],
            where,
            _sum: {
                amount: true,
            },
        });

        let totalDebits = 0;
        let totalCredits = 0;

        for (const item of grouped) {
            if (item.entryType === 'DEBIT') {
                totalDebits = Number(item._sum.amount ?? 0);
            }
            if (item.entryType === 'CREDIT') {
                totalCredits = Number(item._sum.amount ?? 0);
            }
        }

        const delta = Number((totalDebits - totalCredits).toFixed(8));
        const balanced = delta === 0;

        if (!balanced) {
            throw new Error('Ledger is NOT balanced');
        }






        if (!balanced) {
            this.logger.error({
                event: 'ledger.invariant.violated',
                delta,
                totalDebits,
                totalCredits,
                currency: currency ?? 'ALL',
                alert: 'CRITICAL_LEDGER_INVARIANT_VIOLATION',
            });
        }

        return {
            balanced,
            delta,
            totalDebits,
            totalCredits,
            currency: currency ?? 'ALL',
            checkedAt: new Date(),
        };
    }

    /**
     * Get all ledger entries for a transaction.
     * Should always return exactly 2 entries (DEBIT + CREDIT).
     */
    async getTransactionEntries(transactionId: string) {
        const entries = await this.prisma.ledgerEntry.findMany({
            where: { transactionId },
            include: { account: true },
            orderBy: { sequence: 'asc' },
        });

        if (entries.length === 0) {
            throw new NotFoundException({
                error: 'LEDGER_ENTRIES_NOT_FOUND',
                message: `No ledger entries found for transaction ${transactionId}.`,
            });
        }

        return entries.map(this.formatEntry);
    }

    /**
     * Get full statement for a ledger account — paginated.
     * Used for account reconciliation and audit.
     */
    async getAccountStatement(
        accountCode: string,
        cursor?: string,
        limit = 50,
    ) {
        const account = await this.prisma.ledgerAccount.findUnique({
            where: { code: accountCode },
        });

        if (!account) {
            throw new NotFoundException({
                error: 'LEDGER_ACCOUNT_NOT_FOUND',
                message: `Ledger account '${accountCode}' not found.`,
            });
        }

        const entries = await this.prisma.ledgerEntry.findMany({
            where: { accountId: account.id },
            orderBy: { sequence: 'desc' },
            take: limit + 1,
            ...(cursor && { cursor: { id: cursor }, skip: 1 }),
        });

        const hasNextPage = entries.length > limit;
        const items = hasNextPage ? entries.slice(0, limit) : entries;

        // Running balance for the statement
        const totalDebit = items
            .filter((e) => e.entryType === 'DEBIT')
            .reduce((s, e) => s + parseFloat(e.amount.toString()), 0);

        const totalCredit = items
            .filter((e) => e.entryType === 'CREDIT')
            .reduce((s, e) => s + parseFloat(e.amount.toString()), 0);

        return {
            account: {
                id: account.id,
                code: account.code,
                type: account.type,
                currency: account.currency,
            },
            entries: items.map(this.formatEntry),
            summary: {
                totalDebit: totalDebit.toFixed(8),
                totalCredit: totalCredit.toFixed(8),
                netBalance: (totalCredit - totalDebit).toFixed(8),
            },
            nextCursor: hasNextPage ? items[items.length - 1].id : null,
            hasNextPage,
        };
    }

    /**
     * Verify audit hash chain for a range of entries.
     * Expensive — do not run on every request.
     * Run periodically or on-demand for compliance audits.
     */
    async verifyAuditChain(limit = 1000): Promise<{
        valid: boolean;
        checkedCount: number;
        tamperedAt?: number;
        entryId?: string;
    }> {
        const entries = await this.prisma.ledgerEntry.findMany({
            orderBy: { sequence: 'asc' },
            take: limit,
        });

        return this.auditChain.verifyChain(
            entries.map((e) => ({
                id: e.id,
                previousHash: e.previousHash,
                transactionId: e.transactionId,
                amount: e.amount.toString(),
                entryType: e.entryType,
                createdAt: e.createdAt,
                hash: e.hash,
            })) as any,
        );
    }

    /**
     * upsert a ledger account by code.
     * Called internally — accounts are created on first use.
     */
    async ensureAccount(code: string, currency: string) {
        const type = this.inferAccountType(code);

        return this.prisma.ledgerAccount.upsert({
            where: { code },
            create: { code, currency, type },
            update: {},
        });
    }

    private inferAccountType(code: string): any {
        if (code.startsWith('user:')) return 'ASSET';
        if (code.startsWith('novapay:fees')) return 'REVENUE';
        if (code.startsWith('novapay:float')) return 'LIABILITY';
        if (code.startsWith('novapay:expense')) return 'EXPENSE';
        return 'ASSET';
    }

    private formatEntry(entry: any) {
        return {
            id: entry.id,
            accountId: entry.accountId,
            accountCode: entry.account?.code ?? null,
            entryType: entry.entryType,
            amount: entry.amount.toString(),
            currency: entry.currency,
            fxRate: entry.fxRate?.toString() ?? null,
            description: entry.description,
            sequence: entry.sequence.toString(),
            hash: entry.hash,
            previousHash: entry.previousHash,
            createdAt: entry.createdAt,
        };
    }
}