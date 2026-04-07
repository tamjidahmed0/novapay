import { Injectable, Logger } from '@nestjs/common';
import { createHash } from 'crypto';

export interface AuditEntry {
    id: string;
    previousHash: string | null;
    transactionId: string;
    amount: string;
    entryType: string;
    createdAt: Date;
}

@Injectable()
export class AuditChainService {
    private readonly logger = new Logger(AuditChainService.name);

    /**
     * Compute the hash for a single ledger entry.
     *
     * hash = SHA-256(previousHash | id | transactionId | amount | entryType | createdAt)
     *
     * Chaining: each entry's hash depends on the previous entry's hash.
     * If any past entry is tampered with, every subsequent hash becomes invalid.
     * Verifying the chain means recalculating every hash from scratch
     * and comparing with the stored values.
     */
    computeHash(entry: AuditEntry): string {
        const data = [
            entry.previousHash ?? '',
            entry.id,
            entry.transactionId,
            entry.amount.toString(),
            entry.entryType,
            entry.createdAt.toISOString(),
        ].join('|');

        return createHash('sha256').update(data).digest('hex');
    }

    /**
     * Verify the integrity of the entire ledger chain.
     * Recalculates every hash and compares with stored value.
     *
     * Returns:
     *   { valid: true }  — chain is intact, no tampering detected
     *   { valid: false, tamperedAt: sequence, entryId: id }
     *     — chain broken at this sequence number
     *
     * A nonzero tampered entry count is a CRITICAL alert:
     * it means money was created or destroyed, or records were altered.
     * This must never happen in a healthy system.
     */
    async verifyChain(entries: AuditEntry[]): Promise<{
        valid: boolean;
        checkedCount: number;
        tamperedAt?: number;
        entryId?: string;
    }> {
        this.logger.log({
            event: 'audit.chain.verify.start',
            entryCount: entries.length,
        });

        for (let i = 0; i < entries.length; i++) {
            const entry = entries[i];
            const expected = this.computeHash(entry);
            const stored = (entry as any).hash;

            if (expected !== stored) {
                this.logger.error({
                    event: 'audit.chain.tampered',
                    sequence: i + 1,
                    entryId: entry.id,
                    expected,
                    stored,
                    alert: 'CRITICAL_LEDGER_INTEGRITY_VIOLATION',
                });

                return {
                    valid: false,
                    checkedCount: i + 1,
                    tamperedAt: i + 1,
                    entryId: entry.id,
                };
            }
        }

        this.logger.log({
            event: 'audit.chain.verify.success',
            checkedCount: entries.length,
        });

        return { valid: true, checkedCount: entries.length };
    }
}