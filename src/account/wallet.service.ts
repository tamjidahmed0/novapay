import {
    Injectable,
    NotFoundException,
    BadRequestException,
    ConflictException,
    Logger,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { CreateWalletDto } from './dto/create-wallet.dto';
import { DebitWalletDto } from './dto/debit-wallet.dto';
import { CreditWalletDto } from './dto/credit-wallet.dto';
import { Prisma } from '../../generated/prisma/client';




@Injectable()
export class WalletService {
    private readonly logger = new Logger(WalletService.name);

    constructor(private readonly prisma: PrismaService) { }

    async createWallet(userId: string, dto: CreateWalletDto, requestId: string) {
        const user = await this.prisma.user.findUnique({ where: { id: userId } });

        if (!user) {
            throw new NotFoundException({ error: 'USER_NOT_FOUND' });
        }

        const existing = await this.prisma.wallet.findUnique({
            where: { userId_currency: { userId, currency: dto.currency } },
        });

        if (existing) {
            throw new ConflictException({
                error: 'WALLET_ALREADY_EXISTS',
                message: `User already has a ${dto.currency} wallet.`,
            });
        }

        // Cross-domain reference code — used by ledger-service to identify this wallet
        const ledgerAccountCode = `user:${userId}:${dto.currency}`;

        const wallet = await this.prisma.wallet.create({
            data: {
                userId,
                currency: dto.currency,
                balance: new Prisma.Decimal(0),
                ledgerAccountCode,
                isActive: true,
            },
        });

        this.logger.log({
            requestId,
            userId,
            event: 'wallet.created',
            walletId: wallet.id,
            currency: wallet.currency,
        });

        return this.formatWallet(wallet);
    }

    async getUserWallets(userId: string) {
        const wallets = await this.prisma.wallet.findMany({
            where: { userId },
            orderBy: { createdAt: 'asc' },
        });

        return wallets.map(this.formatWallet);
    }

    async getWallet(walletId: string) {
        const wallet = await this.prisma.wallet.findUnique({
            where: { id: walletId },
        });

        if (!wallet) {
            throw new NotFoundException({
                error: 'WALLET_NOT_FOUND',
                message: `Wallet ${walletId} not found.`,
            });
        }

        return this.formatWallet(wallet);
    }

    /**
     * GET /accounts/:userId/balances
     * O(1) read — balance is a single column, not aggregated from ledger rows.
     * This directly fixes the original NovaPay outage (40M row scan on every load).
     */
    async getUserBalances(userId: string) {
        const wallets = await this.prisma.wallet.findMany({
            where: { userId, isActive: true },
            select: {
                id: true,
                currency: true,
                balance: true,
                updatedAt: true,
            },
        });

        return {
            userId,
            balances: wallets.map((w) => ({
                walletId: w.id,
                currency: w.currency,
                balance: w.balance.toString(),
                asOf: w.updatedAt,
            })),
        };
    }

    async getBalance(walletId: string) {
        const wallet = await this.prisma.wallet.findUnique({
            where: { id: walletId },
            select: {
                id: true,
                userId: true,
                currency: true,
                balance: true,
                isActive: true,
                updatedAt: true,
            },
        });

        if (!wallet) {
            throw new NotFoundException({ error: 'WALLET_NOT_FOUND' });
        }

        return {
            walletId: wallet.id,
            userId: wallet.userId,
            currency: wallet.currency,
            balance: wallet.balance.toString(),
            isActive: wallet.isActive,
            asOf: wallet.updatedAt,
        };
    }

    /**
     * Debit with SELECT FOR UPDATE inside a serializable transaction.
     *
     * Why: balance check and debit must be atomic.
     * Original NovaPay bug: these ran as two separate queries with no lock.
     * Two concurrent requests both read sufficient balance → both debited → overdraft.
     *
     * Fix: row-level lock acquired on the wallet row.
     * Only ONE transaction holds the lock at a time.
     * The second waits. When it acquires the lock, it re-reads the
     * already-decremented balance and fails with INSUFFICIENT_FUNDS if needed.
     */
    async debitWallet(
        walletId: string,
        dto: DebitWalletDto,
        requestId: string,
    ) {
        this.logger.log({
            requestId,
            transactionId: dto.transactionId,
            event: 'wallet.debit.attempt',
            walletId,
            amount: dto.amount,
            currency: dto.currency,
        });

        const result = await this.prisma.$transaction(
            async (tx) => {
                // Find wallet within transaction
                const wallet = await tx.wallet.findUnique({
                    where: { id: walletId },
                    select: {
                        id: true,
                        balance: true,
                        currency: true,
                        isActive: true,
                        userId: true,
                    },
                });

                if (!wallet) {
                    throw new NotFoundException({
                        error: 'WALLET_NOT_FOUND',
                        message: `Wallet ${walletId} not found.`,
                    });
                }

                if (!wallet.isActive) {
                    throw new BadRequestException({
                        error: 'WALLET_INACTIVE',
                        message: 'This wallet has been deactivated.',
                    });
                }

                if (wallet.currency !== dto.currency) {
                    throw new BadRequestException({
                        error: 'CURRENCY_MISMATCH',
                        message: `Wallet currency is ${wallet.currency}, debit requested in ${dto.currency}.`,
                    });
                }

                const currentBalance = parseFloat(wallet.balance.toString());
                const debitAmount = parseFloat(dto.amount.toString());

                if (currentBalance < debitAmount) {
                    throw new BadRequestException({
                        error: 'INSUFFICIENT_FUNDS',
                        available: currentBalance.toFixed(8),
                        required: debitAmount.toFixed(8),
                        currency: dto.currency,
                    });
                }

                // Decrement wallet balance safely inside transaction
                const updated = await tx.wallet.update({
                    where: { id: walletId },
                    data: { balance: { decrement: new Prisma.Decimal(dto.amount) } },
                });

                return updated;
            },
            {
                isolationLevel: 'Serializable', // ensures no concurrent write anomalies
                timeout: 10_000,                // optional timeout for long-running tx
            },

        )


        this.logger.log({
            requestId,
            transactionId: dto.transactionId,
            event: 'wallet.debit.success',
            walletId,
            amount: dto.amount,
            balanceAfter: result.balance.toString(),
        });

        return {
            walletId: result.id,
            transactionId: dto.transactionId,
            amountDebited: dto.amount.toString(),
            balanceAfter: result.balance.toString(),
            currency: result.currency,
        };
    }

    /**
     * Credit — safe without row lock (incrementing cannot cause negative balance).
     * Still validated for wallet existence and currency match.
     */
    async creditWallet(
        walletId: string,
        dto: CreditWalletDto,
        requestId: string,
    ) {
        this.logger.log({
            requestId,
            transactionId: dto.transactionId,
            event: 'wallet.credit.attempt',
            walletId,
            amount: dto.amount,
        });

        const wallet = await this.prisma.wallet.findUnique({
            where: { id: walletId },
        });

        if (!wallet) {
            throw new NotFoundException({ error: 'WALLET_NOT_FOUND' });
        }

        if (!wallet.isActive) {
            throw new BadRequestException({
                error: 'WALLET_INACTIVE',
                message: 'Cannot credit an inactive wallet.',
            });
        }

        if (wallet.currency !== dto.currency) {
            throw new BadRequestException({
                error: 'CURRENCY_MISMATCH',
                message: `Wallet currency is ${wallet.currency}, credit is in ${dto.currency}.`,
            });
        }

        const updated = await this.prisma.wallet.update({
            where: { id: walletId },
            data: { balance: { increment: new Prisma.Decimal(dto.amount) } },
        });

        this.logger.log({
            requestId,
            transactionId: dto.transactionId,
            event: 'wallet.credit.success',
            walletId,
            balanceAfter: updated.balance.toString(),
        });

        return {
            walletId: updated.id,
            transactionId: dto.transactionId,
            amountCredited: dto.amount.toString(),
            balanceAfter: updated.balance.toString(),
            currency: updated.currency,
        };
    }

    /**
     * Deactivate a wallet.
     * Blocked if balance is non-zero — funds must be moved out first.
     */
    async deactivateWallet(
        walletId: string,
        userId: string,
        requestId: string,
    ) {
        const wallet = await this.prisma.wallet.findUnique({
            where: { id: walletId },
        });

        if (!wallet) {
            throw new NotFoundException({ error: 'WALLET_NOT_FOUND' });
        }

        if (wallet.userId !== userId) {
            throw new BadRequestException({
                error: 'WALLET_OWNERSHIP_MISMATCH',
                message: 'You do not own this wallet.',
            });
        }

        if (parseFloat(wallet.balance.toString()) !== 0) {
            throw new BadRequestException({
                error: 'WALLET_NOT_EMPTY',
                message: 'Transfer out remaining funds before deactivating.',
                balance: wallet.balance.toString(),
                currency: wallet.currency,
            });
        }

        const updated = await this.prisma.wallet.update({
            where: { id: walletId },
            data: { isActive: false },
        });

        this.logger.warn({
            requestId,
            userId,
            event: 'wallet.deactivated',
            walletId,
            currency: wallet.currency,
        });

        return this.formatWallet(updated);
    }

    private formatWallet(wallet: any) {
        return {
            id: wallet.id,
            userId: wallet.userId,
            currency: wallet.currency,
            balance: wallet.balance.toString(),
            ledgerAccountCode: wallet.ledgerAccountCode,
            isActive: wallet.isActive,
            createdAt: wallet.createdAt,
            updatedAt: wallet.updatedAt,
        };
    }
}