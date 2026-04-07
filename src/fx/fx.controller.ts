import {
    Controller,
    Get,
    Post,
    Body,
    Param,
    ParseUUIDPipe,
    Headers,
    Query,
} from '@nestjs/common';
import { QuoteService } from './quote.service';
import { CreateQuoteDto } from './dto/create-quote.dto';
import { randomUUID } from 'crypto';
 

 
@Controller('fx')
export class FxController {
    constructor(private readonly quoteService: QuoteService) { }

    /**
     * POST /fx/quote
     * Issue a locked rate quote. Rate is fetched live from provider.
     *
     * Body:
     * {
     *   "userId": "uuid",
     *   "fromCurrency": "USD",
     *   "toCurrency": "BDT",
     *   "fromAmount": 2000.00
     * }
     *
     * Response 201:
     * {
     *   "id": "uuid",
     *   "fromCurrency": "USD",
     *   "toCurrency": "BDT",
     *   "fromAmount": "2000.00000000",
     *   "toAmount": "220500.00000000",
     *   "rate": "110.25000000",
     *   "status": "ACTIVE",
     *   "isUsable": true,
     *   "secondsRemaining": 60,
     *   "expiresAt": "2024-01-01T09:01:00.000Z",
     *   "createdAt": "2024-01-01T09:00:00.000Z"
     * }
     *
     * Error 503 FX_PROVIDER_UNAVAILABLE:
     *   Provider is down — no quote issued, no stale rate applied.
     * {
     *   "error": "FX_PROVIDER_UNAVAILABLE",
     *   "message": "FX provider is currently unreachable. Please try again shortly."
     * }
     */
    @Post('quote')
    createQuote(
        @Body() dto: CreateQuoteDto,
        @Headers('x-request-id') requestId: string,
    ) {
        return this.quoteService.createQuote(dto, requestId ?? randomUUID());
    }

    /**
     * GET /fx/quote/:id
     * Check quote validity and time remaining.
     *
     * Response 200 — still valid:
     * {
     *   "id": "uuid",
     *   "status": "ACTIVE",
     *   "isUsable": true,
     *   "secondsRemaining": 34,
     *   "rate": "110.25000000",
     *   ...
     * }
     *
     * Response 200 — expired:
     * {
     *   "id": "uuid",
     *   "status": "EXPIRED",
     *   "isUsable": false,
     *   "secondsRemaining": 0,
     *   ...
     * }
     *
     * Response 200 — already used:
     * {
     *   "id": "uuid",
     *   "status": "USED",
     *   "isUsable": false,
     *   "secondsRemaining": 0,
     *   "usedAt": "2024-01-01T09:00:45.000Z",
     *   ...
     * }
     */
    @Get('quote/:id')
    getQuote(@Param('id', ParseUUIDPipe) id: string) {
        return this.quoteService.getQuote(id);
    }

    /**
     * GET /fx/rates/indicative?from=USD&to=BDT
     * Display-only indicative rate from short-lived cache (30s TTL).
     * Use this to show a rate preview in UI before the user confirms.
     *
     * IMPORTANT: This rate is NOT used for settlement.
     * Call POST /fx/quote to get a settlement-grade locked rate.
     *
     * Response 200:
     * {
     *   "fromCurrency": "USD",
     *   "toCurrency": "BDT",
     *   "indicativeRate": 110.25,        // null if cache empty
     *   "warning": "This rate is indicative only...",
     *   "staleAfter": "2024-01-01T09:00:30.000Z"
     * }
     */
    @Get('rates/indicative')
    getIndicativeRate(
        @Query('from') from: string,
        @Query('to') to: string,
    ) {
        return this.quoteService.getIndicativeRate(from, to);
    }
}