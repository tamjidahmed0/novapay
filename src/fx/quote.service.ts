import {
    Injectable,
    Logger,
    NotFoundException,
    BadRequestException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { RateService } from './rate.service';
import { CreateQuoteDto } from './dto/create-quote.dto';
import { Prisma } from '../../generated/prisma/client';

// Quote TTL —  60 seconds
// After this, the quote is expired and cannot be used for settlement
const QUOTE_TTL_MS = 60_000;

@Injectable()
export class QuoteService {
    private readonly logger = new Logger(QuoteService.name);

    constructor(
        private readonly prisma: PrismaService,
        private readonly rateService: RateService,
    ) { }

    /**
     * POST /fx/quote
     * Issue a time-locked rate quote.
     *
     * Rules:
     *   - Rate is fetched live from provider at the moment of quote creation
     *   - If provider is down → fail immediately, no quote issued
     *   - Quote expires in 60s — after that it cannot be used for settlement
     *   - Quote is single-use — consumed atomically by one transfer only
     *   - fromCurrency must differ from toCurrency
     *
     * This fixes the original NovaPay FX bug:
     *   Rate is locked here, not at settlement time.
     *   Settlement validates the quote has not expired.
     *   Customer always knows the exact rate before confirming.
     */
    async createQuote(dto: CreateQuoteDto, requestId: string) {
        if (dto.fromCurrency === dto.toCurrency) {
            throw new BadRequestException({
                error: 'SAME_CURRENCY_QUOTE',
                message:
                    'fromCurrency and toCurrency must be different. ' +
                    'Use an internal transfer for same-currency movements.',
            });
        }

        this.logger.log({
            requestId,
            event: 'fx.quote.create.attempt',
            userId: dto.userId,
            pair: `${dto.fromCurrency}_${dto.toCurrency}`,
            fromAmount: dto.fromAmount,
        });

        // Fetch live rate — throws ServiceUnavailableException if provider is down
        const liveRate = await this.rateService.fetchLiveRate(
            dto.fromCurrency,
            dto.toCurrency,
        );

        const toAmount = parseFloat(
            (dto.fromAmount * liveRate.rate).toFixed(8),
        );

        const expiresAt = new Date(Date.now() + QUOTE_TTL_MS);

        const quote = await this.prisma.fXQuote.create({
            data: {
                requestedBy: dto.userId,
                fromCurrency: dto.fromCurrency,
                toCurrency: dto.toCurrency,
                fromAmount: dto.fromAmount,
                toAmount,
                rate: liveRate.rate,
                provider: liveRate.provider,
                status: 'ACTIVE',
                expiresAt,
            },
        });

        this.logger.log({
            requestId,
            event: 'fx.quote.created',
            quoteId: quote.id,
            userId: dto.userId,
            pair: `${dto.fromCurrency}_${dto.toCurrency}`,
            rate: liveRate.rate,
            expiresAt,
        });

        return this.formatQuote(quote);
    }

    /**
     * GET /fx/quote/:id
     * Check quote validity and time remaining.
     *
     * Response includes:
     *   - status: ACTIVE | USED | EXPIRED
     *   - secondsRemaining: countdown until expiry (0 if expired)
     *   - isUsable: true only if ACTIVE and not yet expired
     */
    async getQuote(quoteId: string) {
        const quote = await this.prisma.fXQuote.findUnique({
            where: { id: quoteId },
        });

        if (!quote) {
            throw new NotFoundException({
                error: 'FX_QUOTE_NOT_FOUND',
                message: `Quote ${quoteId} not found.`,
            });
        }

        // If ACTIVE but time has passed — mark as EXPIRED lazily
        if (quote.status === 'ACTIVE' && quote.expiresAt < new Date()) {
            const expired = await this.prisma.fXQuote.update({
                where: { id: quoteId },
                data: { status: 'EXPIRED' },
            });
            return this.formatQuote(expired, true);
        }

        return this.formatQuote(quote);
    }

    /**
     * Called by TransactionService before executing an international transfer.
     * Atomically marks the quote as USED so it can never be reused.
     *
     * Uses raw UPDATE with WHERE clause:
     *   Only one concurrent request can flip status from ACTIVE to USED.
     *   If two requests try simultaneously, only one gets rowsAffected=1.
     *   The other gets 0 and receives QUOTE_ALREADY_USED error.
     *
     * Returns the locked rate details for recording on the transaction.
     */
    async consumeQuote(
        quoteId: string,
        requestId: string,
    ): Promise<{ rate: number; toAmount: number; fromAmount: number }> {
        // Atomic single-use enforcement
        const result = await this.prisma.fXQuote.updateMany({
            where: {
                id: quoteId,
                status: 'ACTIVE',
                expiresAt: {
                    gt: new Date(),
                },
            },
            data: {
                status: 'USED',
                usedAt: new Date(),
            },
        });

        if (result.count === 0) {
            // Determine exact reason for clear error message
            const quote = await this.prisma.fXQuote.findUnique({
                where: { id: quoteId },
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
                    message:
                        'This quote has already been used for a transfer. ' +
                        'Each quote is single-use. Request a new quote.',

                });
            }

            // status=ACTIVE but expiresAt passed, or status=EXPIRED
            throw new BadRequestException({
                error: 'FX_QUOTE_EXPIRED',
                message:
                    'This FX quote has expired. ' +
                    'Please request a new quote and complete the transfer within 60 seconds.',
                expiredAt: quote.expiresAt,
            });
        }

        const quote = await this.prisma.fXQuote.findUniqueOrThrow({
            where: { id: quoteId },
        });

        this.logger.log({
            requestId,
            event: 'fx.quote.consumed',
            quoteId,
            rate: quote.rate.toString(),
            pair: `${quote.fromCurrency}_${quote.toCurrency}`,
        });

        return {
            rate: parseFloat(quote.rate.toString()),
            toAmount: parseFloat(quote.toAmount.toString()),
            fromAmount: parseFloat(quote.fromAmount.toString()),
        };
    }

    /**
     * GET /fx/rates/indicative
     * Display-only rate from short-lived cache.
     * Clearly labelled as indicative — not for settlement.
     */
    async getIndicativeRate(fromCurrency: string, toCurrency: string) {
        if (fromCurrency === toCurrency) {
            throw new BadRequestException({
                error: 'SAME_CURRENCY',
                message: 'fromCurrency and toCurrency must differ.',
            });
        }

        const cached = await this.rateService.getIndicativeRate(
            fromCurrency,
            toCurrency,
        );

        return {
            fromCurrency,
            toCurrency,
            // null if cache is empty — UI should show "Rate unavailable"
            indicativeRate: cached?.rate ?? null,
            warning:
                'This rate is indicative only and may be up to 30 seconds stale. ' +
                'The exact rate is locked when you request a quote.',
            staleAfter: cached?.staleAfter ?? null,
        };
    }

    private formatQuote(quote: any, forceExpired = false) {
        const now = Date.now();
        const secondsRemaining = forceExpired
            ? 0
            : Math.max(0, Math.floor((quote.expiresAt.getTime() - now) / 1000));

        const isUsable =
            !forceExpired &&
            quote.status === 'ACTIVE' &&
            secondsRemaining > 0;

        return {
            id: quote.id,
            fromCurrency: quote.fromCurrency,
            toCurrency: quote.toCurrency,
            fromAmount: quote.fromAmount.toString(),
            toAmount: quote.toAmount.toString(),
            rate: quote.rate.toString(),
            status: forceExpired ? 'EXPIRED' : quote.status,
            isUsable,
            secondsRemaining,
            expiresAt: quote.expiresAt,
            createdAt: quote.createdAt,
            // Only shown after use
            usedAt: quote.usedAt ?? null,
        };
    }
}