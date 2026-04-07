import {
    Controller,
    Get,
    Post,
    Body,
    Param,
    ParseUUIDPipe,
    Query,
    DefaultValuePipe,
    ParseIntPipe,
} from '@nestjs/common';
import { LedgerService } from './ledger.service';
import { WriteDoubleEntryDto } from './dto/write-double-entry.dto';



@Controller('ledger')
export class LedgerController {
    constructor(private readonly ledgerService: LedgerService) { }

    /**
     * POST /ledger/entries
     * Write a double-entry pair for a transaction.
     * Internal — called by TransactionService after saga completes.
     *
     * Body:
     * {
     *   "transactionId": "uuid",
     *   "debitAccountCode": "user:uuid:USD",
     *   "creditAccountCode": "user:uuid:USD",
     *   "amount": 100.00,
     *   "currency": "USD",
     *   "fxRate": null,
     *   "description": "Internal transfer"
     * }
     *
     * Response 201:
     * {
     *   "debitEntry": { "id": "uuid", "entryType": "DEBIT", "amount": "100.00", ... },
     *   "creditEntry": { "id": "uuid", "entryType": "CREDIT", "amount": "100.00", ... }
     * }
     *
     * Idempotent: same transactionId always returns same entries.
     */
    @Post('entries')
    writeEntry(@Body() dto: WriteDoubleEntryDto) {
        return this.ledgerService.writeDoubleEntry(dto);
    }

    /**
     * GET /ledger/entries/:transactionId
     * Get the two ledger entries for a transaction.
     * Always returns exactly one DEBIT + one CREDIT.
     *
     * Response 200:
     * [
     *   { "entryType": "DEBIT",  "amount": "100.00", "accountCode": "user:uuid:USD", ... },
     *   { "entryType": "CREDIT", "amount": "100.00", "accountCode": "user:uuid:USD", ... }
     * ]
     */
    @Get('entries/:transactionId')
    getTransactionEntries(
        @Param('transactionId', ParseUUIDPipe) transactionId: string,
    ) {
        return this.ledgerService.getTransactionEntries(transactionId);
    }

    /**
     * GET /ledger/accounts/:code/statement
     * Paginated statement for a ledger account.
     *
     * Query params:
     *   limit  — entries per page (default 50)
     *   cursor — last entry id from previous page
     *
     * Response 200:
     * {
     *   "account": { "code": "user:uuid:USD", "type": "ASSET", ... },
     *   "entries": [...],
     *   "summary": {
     *     "totalDebit": "500.00",
     *     "totalCredit": "300.00",
     *     "netBalance": "-200.00"
     *   },
     *   "nextCursor": "uuid" | null,
     *   "hasNextPage": false
     * }
     */
    @Get('accounts/:code/statement')
    getStatement(
        @Param('code') code: string,
        @Query('cursor') cursor?: string,
        @Query('limit', new DefaultValuePipe(50), ParseIntPipe) limit?: number,
    ) {
        return this.ledgerService.getAccountStatement(
            code,
            cursor,
            Math.min(limit ?? 50, 200),
        );
    }

    /**
     * GET /ledger/invariant
     * Check that SUM(DEBIT) === SUM(CREDIT) across all entries.
     * A nonzero delta is a critical incident — money was created or destroyed.
     *
     * Query params:
     *   currency — filter by currency (optional, default: all)
     *
     * Response 200 — healthy:
     * {
     *   "balanced": true,
     *   "delta": 0,
     *   "totalDebits": "10000.00",
     *   "totalCredits": "10000.00",
     *   "currency": "ALL",
     *   "checkedAt": "..."
     * }
     *
     * Response 200 — violated:
     * {
     *   "balanced": false,
     *   "delta": 100.00,    ← CRITICAL: money was created or destroyed
     *   ...
     * }
     */
    @Get('invariant')
    checkInvariant(@Query('currency') currency?: string) {
        return this.ledgerService.checkInvariant(currency);
    }

    /**
     * GET /ledger/audit/verify
     * Verify the hash chain of ledger entries.
     * Detects any tampered records.
     *
     * Query params:
     *   limit — number of entries to verify (default 1000)
     *
     * Response 200 — chain intact:
     * {
     *   "valid": true,
     *   "checkedCount": 1000
     * }
     *
     * Response 200 — tampered:
     * {
     *   "valid": false,
     *   "checkedCount": 453,
     *   "tamperedAt": 453,
     *   "entryId": "uuid"
     * }
     */
    @Get('audit/verify')
    verifyAuditChain(
        @Query('limit', new DefaultValuePipe(1000), ParseIntPipe) limit: number,
    ) {
        return this.ledgerService.verifyAuditChain(Math.min(limit, 10000));
    }
}