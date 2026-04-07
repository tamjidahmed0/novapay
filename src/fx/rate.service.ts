import {
  Injectable,
  Logger,
  ServiceUnavailableException,
  BadRequestException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { FxMockProviderService } from './mock-provider/fx-mock-provider.service';

export interface LiveRate {
  rate: number;
  provider: string;
  fetchedAt: Date;
}

const DISPLAY_CACHE_TTL_MS = 60_000; // 30s display cache

@Injectable()
export class RateService {
  private readonly logger = new Logger(RateService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly mockProvider: FxMockProviderService,
  ) {}

  /**
   * Fetch a live rate — used for settlement-grade locked quotes.
   * Uses mock provider internally (no external API).
   * In production: swap FxMockProviderService for real provider HTTP call.
   */
  async fetchLiveRate(
    fromCurrency: string,
    toCurrency: string,
  ): Promise<LiveRate> {
    try {
      const result = this.mockProvider.getRate(fromCurrency, toCurrency);

      await this.updateDisplayCache(
        result.pair,
        result.rate,
        result.provider,
      );

      return {
        rate: result.rate,
        provider: result.provider,
        fetchedAt: result.timestamp,
      };
    } catch (err:any) {
      // Unsupported pair
      if (err.message?.includes('not supported')) {
        throw new BadRequestException({
          error: 'UNSUPPORTED_CURRENCY_PAIR',
          message: err.message,
        });
      }

      this.logger.error({
        event: 'fx.rate.fetch.failed',
        fromCurrency,
        toCurrency,
        error: err.message,
      });

      // Keep same error contract as real provider —
      // swap to real provider without changing QuoteService
      throw new ServiceUnavailableException({
        error: 'FX_PROVIDER_UNAVAILABLE',
        message: 'FX rate service is unavailable. Please try again shortly.',
      });
    }
  }

  /**
   * Indicative rate from display cache — UI only, never for settlement.
   */
  async getIndicativeRate(
    fromCurrency: string,
    toCurrency: string,
  ): Promise<{ rate: number; pair: string; staleAfter: Date } | null> {
    const pair = `${fromCurrency}_${toCurrency}`;

    const cached = await this.prisma.fXRateCache.findUnique({
      where: { pair },
    });

    if (!cached || cached.expiresAt < new Date()) {
      // Cache miss — generate fresh from mock (display only, no DB write needed here)
      try {
        const fresh = this.mockProvider.getRate(fromCurrency, toCurrency);
        await this.updateDisplayCache(pair, fresh.rate, fresh.provider);
        return {
          pair,
          rate: fresh.rate,
          staleAfter: new Date(Date.now() + DISPLAY_CACHE_TTL_MS),
        };
      } catch {
        return null;
      }
    }

    return {
      pair,
      rate: parseFloat(cached.rate.toString()),
      staleAfter: cached.expiresAt,
    };
  }

  private async updateDisplayCache(
    pair: string,
    rate: number,
    provider: string,
  ) {
    const now = new Date();
    const expiresAt = new Date(now.getTime() + DISPLAY_CACHE_TTL_MS);

    await this.prisma.fXRateCache.upsert({
      where: { pair },
      create: { pair, rate, provider, fetchedAt: now, expiresAt },
      update: { rate, provider, fetchedAt: now, expiresAt },
    });
  }
}