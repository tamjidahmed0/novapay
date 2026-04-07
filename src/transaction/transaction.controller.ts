import {
    Controller,
    Get,
    Post,
    Body,
    Param,
    ParseUUIDPipe,
    Headers,
    Query,
    ParseIntPipe,
    DefaultValuePipe,
} from '@nestjs/common';
import { TransactionService } from './transaction.service';
import { CreateInternalTransferDto } from './dto/create-transfer.dto';
import { CreateInternationalTransferDto } from './dto/create-international-transfer.dto';
import { randomUUID } from 'crypto';

@Controller('transfers')
export class TransactionController {
    constructor(private readonly transactionService: TransactionService) { }

    /**
     * POST /transfers/internal
     * Same-currency transfer between two wallets.
     *
     * Header: Idempotency-Key  (required — client must provide)
     *
     * Body:
     * {
     *   "idempotencyKey": "client-generated-uuid",
     *   "senderWalletId": "uuid",
     *   "recipientWalletId": "uuid",
     *   "senderUserId": "uuid",
     *   "recipientUserId": "uuid",
     *   "amount": 100.00,
     *   "currency": "USD",
     *   "note": "Rent payment"  // optional
     * }
     *
     * Response 201:
     * {
     *   "id": "uuid",
     *   "type": "INTERNAL_TRANSFER",
     *   "status": "COMPLETED",
     *   "amount": "100.00000000",
     *   "currency": "USD",
     *   "createdAt": "...",
     *   "completedAt": "..."
     * }
     *
     * Idempotent: same idempotencyKey always returns the same response.
     */
    @Post('internal')
    createInternal(
        @Body() dto: CreateInternalTransferDto,
        @Headers('x-request-id') requestId: string,
    ) {
        return this.transactionService.createInternalTransfer(
            dto,
            requestId ?? randomUUID(),
        );
    }

    /**
     * POST /transfers/international
     * Cross-currency transfer. Requires a valid, unexpired FX quote.
     *
     * Flow:
     *   1. POST /fx/quote  → get fxQuoteId (60s TTL)
     *   2. POST /transfers/international with fxQuoteId
     *   If quote expired: 400 FX_QUOTE_EXPIRED — get a new quote and retry.
     *
     * Body:
     * {
     *   "idempotencyKey": "uuid",
     *   "senderWalletId": "uuid",
     *   "recipientWalletId": "uuid",
     *   "senderUserId": "uuid",
     *   "recipientUserId": "uuid",
     *   "amount": 2000.00,
     *   "fromCurrency": "USD",
     *   "toCurrency": "BDT",
     *   "fxQuoteId": "uuid"
     * }
     *
     * Response 201:
     * {
     *   "id": "uuid",
     *   "type": "INTERNATIONAL_TRANSFER",
     *   "status": "COMPLETED",
     *   "amount": "2000.00000000",
     *   "fromCurrency": "USD",
     *   "toCurrency": "BDT",
     *   "fxRate": "110.25000000",
     *   "toAmount": "220500.00000000",
     *   ...
     * }
     *
     * Error 400 FX_QUOTE_EXPIRED:
     * { "error": "FX_QUOTE_EXPIRED", "message": "...", "expiredAt": "..." }
     */
    @Post('international')
    createInternational(
        @Body() dto: CreateInternationalTransferDto,
        @Headers('x-request-id') requestId: string,
    ) {
        return this.transactionService.createInternationalTransfer(
            dto,
            requestId ?? randomUUID(),
        );
    }

    /**
     * GET /transfers/:id
     * Get a single transaction by ID.
     *
     * Response 200: full transaction record with status.
     */
    @Get(':id')
    findOne(@Param('id', ParseUUIDPipe) id: string) {
        return this.transactionService.getTransaction(id);
    }

    /**
     * GET /transfers/user/:userId
     * Paginated transaction history for a user.
     * Cursor-based pagination — no offset scan on 40M rows.
     *
     * Query params:
     *   limit  — records per page (default 20, max 100)
     *   cursor — last item id from previous page
     *
     * Response 200:
     * {
     *   "items": [...],
     *   "nextCursor": "uuid" | null,
     *   "hasNextPage": true | false
     * }
     */
    @Get('user/:userId')
    getUserTransactions(
        @Param('userId', ParseUUIDPipe) userId: string,
        @Query('cursor') cursor?: string,
        @Query('limit', new DefaultValuePipe(20), ParseIntPipe) limit?: number,
    ) {
        return this.transactionService.getUserTransactions(
            userId,
            cursor,
            Math.min(limit ?? 20, 100),
        );
    }
}