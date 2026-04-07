import {
    Controller,
    Get,
    Post,
    Patch,
    Delete,
    Body,
    Param,
    ParseUUIDPipe,
    Headers,
} from '@nestjs/common';

import { CreateAccountDto } from './dto/create-account.dto';
import { UpdateAccountDto } from './dto/update-account.dto';
import { randomUUID } from 'crypto';
import { AccountService } from './account-service.service';

@Controller('accounts')
export class AccountController {
    constructor(private readonly accountService: AccountService) { }

    /**
     * POST /accounts
     * Body: { email, name, phone?, nationalId? }
     * Response 201: { id, email, encryptionKeyId, createdAt, updatedAt }
     */
    @Post()
    create(
        @Body() dto: CreateAccountDto,
        @Headers('x-request-id') requestId: string,
    ) {
        return this.accountService.createAccount(dto, requestId ?? randomUUID());
    } 

    /**
     * GET /accounts/:id
     * Response: { id, email, name, phone, nationalId, wallets[], ... }
     * Sensitive fields decrypted — only call after auth confirms ownership.
     */
    @Get(':id')
    findOne(
        @Param('id', ParseUUIDPipe) id: string,
        @Headers('x-request-id') requestId: string,
    ) {
        return this.accountService.getAccount(id, requestId ?? randomUUID());
    }

    /**
     * PATCH /accounts/:id
     * Body: { name?, phone?, nationalId? }
     * Email not updatable here — requires separate re-verification flow.
     */
    @Patch(':id')
    update(
        @Param('id', ParseUUIDPipe) id: string,
        @Body() dto: UpdateAccountDto,
        @Headers('x-request-id') requestId: string,
    ) {
        return this.accountService.updateAccount(id, dto, requestId ?? randomUUID());
    }

    /**
     * DELETE /accounts/:id
     * Soft deactivate — all wallets deactivated, records preserved.
     * Response: { success: true }
     */
    @Delete(':id')
    deactivate(
        @Param('id', ParseUUIDPipe) id: string,
        @Headers('x-request-id') requestId: string,
    ) {
        return this.accountService.deactivateAccount(id, requestId ?? randomUUID());
    }

    /**
     * GET /accounts/lookup/:email
     * Internal endpoint — find user by email, no sensitive fields returned.
     * Must be protected at gateway/network level, not public.
     */
    @Get('lookup/:email')
    findByEmail(@Param('email') email: string) {
        return this.accountService.findByEmail(email);
    }
}