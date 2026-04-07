import {
    Controller,
    Get,
    Post,
    Patch,
    Body,
    Param,
    ParseUUIDPipe,
    Headers,
} from '@nestjs/common';
import { WalletService } from './wallet.service';
import { CreateWalletDto } from './dto/create-wallet.dto';
import { DebitWalletDto } from './dto/debit-wallet.dto';
import { CreditWalletDto } from './dto/credit-wallet.dto';
import { randomUUID } from 'crypto';

@Controller()
export class WalletController {
    constructor(private readonly walletService: WalletService) { }

    /**
     * POST /accounts/:userId/wallets
     * Body: { currency: "USD" }
     * Response 201: { id, userId, currency, balance, ledgerAccountCode, isActive, ... }
     */
    @Post('accounts/:userId/wallets')
    create(
        @Param('userId', ParseUUIDPipe) userId: string,
        @Body() dto: CreateWalletDto,
        @Headers('x-request-id') requestId: string,
    ) {
        return this.walletService.createWallet(userId, dto, requestId ?? randomUUID());
    }

    /**
     * GET /accounts/:userId/wallets
     * All wallets for a user.
     */
    @Get('accounts/:userId/wallets')
    findAllByUser(@Param('userId', ParseUUIDPipe) userId: string) {
        return this.walletService.getUserWallets(userId);
    }

    /**
     * GET /accounts/:userId/balances
     * Multi-currency balance summary — O(1), no ledger aggregation.
     * Response: { userId, balances: [{ walletId, currency, balance, asOf }] }
     */
    @Get('accounts/:userId/balances')
    getBalances(@Param('userId', ParseUUIDPipe) userId: string) {
        return this.walletService.getUserBalances(userId);
    }

    /**
     * GET /wallets/:walletId
     */
    @Get('wallets/:walletId')
    findOne(@Param('walletId', ParseUUIDPipe) walletId: string) {
        return this.walletService.getWallet(walletId);
    }

    /**
     * GET /wallets/:walletId/balance
     * Response: { walletId, currency, balance, isActive, asOf }
     */
    @Get('wallets/:walletId/balance')
    getBalance(@Param('walletId', ParseUUIDPipe) walletId: string) {
        return this.walletService.getBalance(walletId);
    }

    /**
     * POST /wallets/:walletId/debit
     * Internal — called by transaction-service saga only.
     * Uses SELECT FOR UPDATE. Do not expose to public internet.
     *
     * Body: { amount, currency, transactionId, initiatedByUserId }
     * Response 200: { walletId, transactionId, amountDebited, balanceAfter, currency }
     * Error 400: INSUFFICIENT_FUNDS | WALLET_INACTIVE | CURRENCY_MISMATCH
     */
    @Post('wallets/:walletId/debit')
    debit(
        @Param('walletId', ParseUUIDPipe) walletId: string,
        @Body() dto: DebitWalletDto,
        @Headers('x-request-id') requestId: string,
    ) {
        return this.walletService.debitWallet(walletId, dto, requestId ?? randomUUID());
    }

    /**
     * POST /wallets/:walletId/credit
     * Internal — called by transaction-service saga only.
     * Safe without lock. Do not expose to public internet.
     *
     * Body: { amount, currency, transactionId }
     * Response 200: { walletId, transactionId, amountCredited, balanceAfter, currency }
     */
    @Post('wallets/:walletId/credit')
    credit(
        @Param('walletId', ParseUUIDPipe) walletId: string,
        @Body() dto: CreditWalletDto,
        @Headers('x-request-id') requestId: string,
    ) {
        return this.walletService.creditWallet(walletId, dto, requestId ?? randomUUID());
    }

    /**
     * PATCH /wallets/:walletId/deactivate
     * Fails if balance non-zero.
     * Header: x-user-id (set by auth gateway)
     */
    @Patch('wallets/:walletId/deactivate')
    deactivate(
        @Param('walletId', ParseUUIDPipe) walletId: string,
        @Headers('x-user-id') userId: string,
        @Headers('x-request-id') requestId: string,
    ) {
        return this.walletService.deactivateWallet(
            walletId,
            userId,
            requestId ?? randomUUID(),
        );
    }
}