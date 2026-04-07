import {
  Injectable,
  ConflictException,
  BadRequestException,
  Logger,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { createHash } from 'crypto';

export interface IdempotencyResult {
  isNew: boolean;
  cachedResponse?: any;
  cachedStatus?: number;
}

@Injectable()
export class IdempotencyService {
  private readonly logger = new Logger(IdempotencyService.name);

  constructor(private readonly prisma: PrismaService) {}

  /**
   * Canonical payload hash — field order does not matter.
   * Same logical request always produces the same hash.
   */
  hashPayload(body: object): string {
    return createHash('sha256')
      .update(JSON.stringify(body, Object.keys(body).sort()))
      .digest('hex');
  }

  /**
   * Acquire a new idempotency slot or replay a completed one.
   *
   * Scenario A — Same key, sequential:
   *   First request inserts the row (status=PROCESSING).
   *   Second request hits P2002 unique constraint.
   *   Looks up existing row → status=COMPLETED → returns cached response.
   *   No second debit ever runs.
   *
   * Scenario B — Same key, three requests within 100ms (concurrent):
   *   DB unique index allows exactly ONE insert to succeed.
   *   The two losing requests get P2002 immediately at the DB level.
   *   They look up the row, see status=PROCESSING, get 409.
   *   Only one saga runs. The other two never touch a wallet.
   *
   * Scenario D — Key expired (expiresAt < now), client retries 30h later:
   *   Expired row is deleted. New row created. Treated as a fresh request.
   *   Safe because 24h TTL far exceeds any real network timeout.
   *
   * Scenario E — Same key, different payload:
   *   payloadHash mismatch → 400 IDEMPOTENCY_PAYLOAD_MISMATCH.
   *   Client is sending contradictory requests with the same key — hard error.
   */
  async acquireOrReplay(
    key: string,
    clientId: string,
    payload: object,
  ): Promise<IdempotencyResult> {
    const payloadHash = this.hashPayload(payload);
    const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000); // 24h TTL

    try {
      // Attempt insert — unique constraint on `key` means only one wins
      await this.prisma.idempotencyKey.create({
        data: {
          key,
          clientId,
          payloadHash,
          status: 'PROCESSING',
          expiresAt,
        },
      });

      // We won — this is a new request
      return { isNew: true };
    } catch (err: any) {
      // P2002 = unique constraint violation — key already exists
      if (err.code !== 'P2002') throw err;

      const existing = await this.prisma.idempotencyKey.findUnique({
        where: { key },
      });

      if (!existing) {
        // Deleted between our failed insert and this read — retry once
        return this.acquireOrReplay(key, clientId, payload);
      }

      // Scenario D: expired key — delete and start fresh
      if (existing.expiresAt < new Date()) {
        this.logger.warn({
          event: 'idempotency.key.expired_reuse',
          key,
          originalExpiry: existing.expiresAt,
        });

        await this.prisma.idempotencyKey.delete({ where: { key } });
        return this.acquireOrReplay(key, clientId, payload);
      }

      // Scenario E: payload mismatch
      if (existing.payloadHash !== payloadHash) {
        throw new BadRequestException({
          error: 'IDEMPOTENCY_PAYLOAD_MISMATCH',
          message: `Idempotency key '${key}' was already used with a different request payload.`,
        });
      }

      // Scenario B: in-flight — another request is processing right now
      if (existing.status === 'PROCESSING') {
        throw new ConflictException({
          error: 'IDEMPOTENCY_IN_PROGRESS',
          message: `A request with key '${key}' is already being processed. Retry after completion.`,
        });
      }

      // Scenario A: already completed or failed — return cached response
      this.logger.log({
        event: 'idempotency.replay',
        key,
        status: existing.status,
      });

      return {
        isNew: false,
        cachedResponse: existing.responseBody,
        cachedStatus: existing.responseCode ?? 200,
      };
    }
  }

  async markCompleted(
    key: string,
    transactionId: string,
    responseBody: object,
    responseCode = 201,
  ) {
    await this.prisma.idempotencyKey.update({
      where: { key },
      data: {
        status: 'COMPLETED',
        transactionId,
        responseBody,
        responseCode,
      },
    });
  }

  async markFailed(key: string, reason: string) {
    await this.prisma.idempotencyKey.update({
      where: { key },
      data: {
        status: 'FAILED',
        responseBody: { error: reason },
        responseCode: 422,
      },
    });
  }
}