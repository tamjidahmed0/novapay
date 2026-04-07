import {
    Injectable,
    ConflictException,
    NotFoundException,
    Logger,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { EncryptionService } from '../encryption/encryption.service';
import { CreateAccountDto } from './dto/create-account.dto';
import { UpdateAccountDto } from './dto/update-account.dto';
import { Prisma } from '../../generated/prisma/client';

@Injectable()
export class AccountService {
    private readonly logger = new Logger(AccountService.name);

    constructor(
        private readonly prisma: PrismaService,
        private readonly encryption: EncryptionService,
    ) { }

    /**
     * Create a new user account.
     * Sensitive fields are encrypted before hitting the DB.
     * Raw values never appear in any DB column or log.
     */
    async createAccount(dto: CreateAccountDto, requestId: string) {
        const existing = await this.prisma.user.findUnique({
            where: { email: dto.email },
        });

        if (existing) {
            throw new ConflictException({
                error: 'EMAIL_ALREADY_EXISTS',
                message: `An account with email ${dto.email} already exists.`,
            });
        }

        this.logger.log({
            requestId,
            event: 'account.create.attempt',
            email: dto.email,
            phone: dto.phone ? this.encryption.mask(dto.phone) : null,
        });

        const user = await this.prisma.user.create({
            data: {
                email: dto.email,
                nameEncrypted: this.encryption.encrypt(dto.name),
                phoneEncrypted: dto.phone
                    ? this.encryption.encrypt(dto.phone)
                    : null,
                nationalIdEncrypted: dto.nationalId
                    ? this.encryption.encrypt(dto.nationalId)
                    : null,
                encryptionKeyId: process.env.ENCRYPTION_KEY_ID ?? 'kek-v1',
            },
        });

        this.logger.log({
            requestId,
            event: 'account.create.success',
            userId: user.id,
        });

        return this.formatUser(user);
    }

    /**
     * Get account with decrypted sensitive fields.
     * Only called after auth confirms the requester owns this account.
     */
    async getAccount(userId: string, requestId: string) {
        const user = await this.prisma.user.findUnique({
            where: { id: userId },
            include: {
                wallets: {
                    where: { isActive: true },
                    orderBy: { createdAt: 'asc' },
                },
            },
        });

        if (!user) {
            throw new NotFoundException({
                error: 'USER_NOT_FOUND',
                message: `User ${userId} not found.`,
            });
        }

        this.logger.log({ requestId, userId, event: 'account.read' });

        return {
            ...this.formatUser(user),
            name: this.encryption.decrypt(user.nameEncrypted),
            phone: user.phoneEncrypted
                ? this.encryption.decrypt(user.phoneEncrypted)
                : null,
            nationalId: user.nationalIdEncrypted
                ? this.encryption.decrypt(user.nationalIdEncrypted)
                : null,
            wallets: user.wallets.map((w) => ({
                id: w.id,
                currency: w.currency,
                balance: w.balance.toString(),
                ledgerAccountCode: w.ledgerAccountCode,
                isActive: w.isActive,
                createdAt: w.createdAt,
            })),
        };
    }

    async updateAccount(
        userId: string,
        dto: UpdateAccountDto,
        requestId: string,
    ) {
        const user = await this.prisma.user.findUnique({ where: { id: userId } });

        if (!user) {
            throw new NotFoundException({ error: 'USER_NOT_FOUND' });
        }

        const updateData: Prisma.UserUpdateInput = {};

        if (dto.name) {
            updateData.nameEncrypted = this.encryption.encrypt(dto.name);
        }
        if (dto.phone) {
            updateData.phoneEncrypted = this.encryption.encrypt(dto.phone);
        }
        if (dto.nationalId) {
            updateData.nationalIdEncrypted = this.encryption.encrypt(dto.nationalId);
        }

        const updated = await this.prisma.user.update({
            where: { id: userId },
            data: updateData,
        });

        this.logger.log({
            requestId,
            userId,
            event: 'account.update.success',
            updatedFields: Object.keys(dto),
        });

        return this.formatUser(updated);
    }

    /** Internal — used by auth / lookup. Returns no decrypted fields. */
    async findByEmail(email: string) {
        const user = await this.prisma.user.findUnique({ where: { email } });
        if (!user) return null;
        return this.formatUser(user);
    }

    /**
     * Soft deactivate — deactivates all wallets.
     * Hard delete never done; financial records must be preserved forever.
     */
    async deactivateAccount(userId: string, requestId: string) {
        const user = await this.prisma.user.findUnique({ where: { id: userId } });

        if (!user) {
            throw new NotFoundException({ error: 'USER_NOT_FOUND' });
        }

        await this.prisma.wallet.updateMany({
            where: { userId },
            data: { isActive: false },
        });

        this.logger.warn({ requestId, userId, event: 'account.deactivated' });

        return { success: true, message: 'Account deactivated.' };
    }

    /** Encrypted blobs never leave the service layer */
    private formatUser(user: any) {
        return {
            id: user.id,
            email: user.email,
            encryptionKeyId: user.encryptionKeyId,
            createdAt: user.createdAt,
            updatedAt: user.updatedAt,
        };
    }
}