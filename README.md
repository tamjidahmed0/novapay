## Table of Contents

1. [Setup & Running the Project](#1-setup--running-the-project)
2. [API Endpoint Summary](#2-api-endpoint-summary)
   - [Accounts](#accounts)
   - [Wallets](#wallets)
   - [FX / Quotes](#fx--quotes)
   - [Ledger](#ledger)
   - [Transfers](#transfers)
   - [Payroll](#payroll)
   - [Admin](#admin)
3. [Idempotency — All Five Scenarios](#1-all-five-idempotency-scenarios-exact-handling)
4. [Double-Entry Invariant](#2-double-entry-invariant--verification)
5. [FX Quote Strategy](#3-fx-quote-strategy)
6. [Payroll Resumability & Checkpoint Pattern](#4-payroll-resumability--checkpoint-pattern)
7. [Audit Hash Chain](#5-audit-hash-chain--tamper-detection)
8. [Tradeoffs Made Under Time Pressure](#6-tradeoffs-under-time-pressure)
9. [What to Add Before Production](#7-improvements-before-production)

---

## 1. Setup & Running the Project


### Installation

```bash
# Clone the repository
git clone https://github.com/tamjidahmed0/novapay.git
cd novapay

# Install dependencies
npm install

```

### Environment Variables

```env
# Database
DATABASE_URL=postgresql://user:password@localhost:5432/fintech_db

# Encryption (for sensitive PII fields)
ENCRYPTION_KEY=your_32_byte_hex_key

# App
PORT=3000
```

### Running the Project

```bash
# Prisma Generate
npm run generate

# Run database migrations
npm run migration:run

# Start in development mode
npm run start:dev

# Start in production mode
npm run build
npm run start:prod

```

### Health Check

```bash
curl http://localhost:3000/admin/health
```

---

## 2. API Endpoint Summary

> **Internal endpoints** (debit, credit,admin, ledger write) must be protected at the API gateway / network level. They are **not** for public exposure.

---

### Accounts

#### `POST /accounts` — Create account

```bash
curl -X POST http://localhost:3000/accounts \
  -H "Content-Type: application/json" \
  -H "x-request-id: req-001" \
  -d '{
    "email": "alice@example.com",
    "name": "Alice Rahman",
    "phone": "+8801711000001",
    "nationalId": "NID-1234567890"
  }'
```

**Response 201:**
```json
{
  "id": "550e8400-e29b-41d4-a716-446655440000",
  "email": "alice@example.com",
  "encryptionKeyId": "key-v1",
  "createdAt": "2025-01-01T09:00:00.000Z",
  "updatedAt": "2025-01-01T09:00:00.000Z"
}
```

---

#### `GET /accounts/:id` — Get account detail

```bash
curl http://localhost:3000/accounts/550e8400-e29b-41d4-a716-446655440000 \
  -H "x-request-id: req-002"
```

**Response 200:**
```json
{
  "id": "550e8400-e29b-41d4-a716-446655440000",
  "email": "alice@example.com",
  "name": "Alice Rahman",
  "phone": "+8801711000001",
  "nationalId": "NID-1234567890",
  "wallets": []
}
```

---

#### `PATCH /accounts/:id` — Update account

```bash
curl -X PATCH http://localhost:3000/accounts/550e8400-e29b-41d4-a716-446655440000 \
  -H "Content-Type: application/json" \
  -H "x-request-id: req-003" \
  -d '{ "name": "Alice R. Khan", "phone": "+8801711000099" }'
```

> Email is not updatable here — requires a separate re-verification flow.

---

#### `DELETE /accounts/:id` — Soft deactivate

```bash
curl -X DELETE http://localhost:3000/accounts/550e8400-e29b-41d4-a716-446655440000 \
  -H "x-request-id: req-004"
```

**Response 200:**
```json
{ "success": true }
```

---

#### `GET /accounts/lookup/:email` — Find by email (internal)

```bash
curl http://localhost:3000/accounts/lookup/alice@example.com
```

> Must be protected at network/gateway level. No sensitive fields returned.

---

### Wallets

#### `POST /accounts/:userId/wallets` — Create wallet

```bash
curl -X POST http://localhost:3000/accounts/550e8400-e29b-41d4-a716-446655440000/wallets \
  -H "Content-Type: application/json" \
  -H "x-request-id: req-005" \
  -d '{ "currency": "USD" }'
```

**Response 201:**
```json
{
  "id": "wallet-uuid-001",
  "userId": "550e8400-e29b-41d4-a716-446655440000",
  "currency": "USD",
  "balance": "0.00000000",
  "ledgerAccountCode": "user:550e8400:USD",
  "isActive": true,
  "createdAt": "2025-01-01T09:00:00.000Z"
}
```

---

#### `GET /accounts/:userId/wallets` — List user wallets

```bash
curl http://localhost:3000/accounts/550e8400-e29b-41d4-a716-446655440000/wallets
```

---

#### `GET /accounts/:userId/balances` — Multi-currency balance summary

```bash
curl http://localhost:3000/accounts/550e8400-e29b-41d4-a716-446655440000/balances
```

**Response 200:**
```json
{
  "userId": "550e8400-e29b-41d4-a716-446655440000",
  "balances": [
    { "walletId": "wallet-uuid-001", "currency": "USD", "balance": "1500.00", "asOf": "2025-01-01T09:05:00.000Z" },
    { "walletId": "wallet-uuid-002", "currency": "BDT", "balance": "75000.00", "asOf": "2025-01-01T09:05:00.000Z" }
  ]
}
```

---

#### `GET /wallets/:walletId/balance` — Single wallet balance

```bash
curl http://localhost:3000/wallets/wallet-uuid-001/balance
```

**Response 200:**
```json
{
  "walletId": "wallet-uuid-001",
  "currency": "USD",
  "balance": "1500.00",
  "isActive": true,
  "asOf": "2025-01-01T09:05:00.000Z"
}
```

---

#### `POST /wallets/:walletId/debit` — Debit wallet *(internal only)*

```bash
curl -X POST http://localhost:3000/wallets/wallet-uuid-001/debit \
  -H "Content-Type: application/json" \
  -H "x-request-id: req-006" \
  -d '{
    "amount": 200.00,
    "currency": "USD",
    "transactionId": "txn-uuid-001",
    "initiatedByUserId": "550e8400-e29b-41d4-a716-446655440000"
  }'
```

**Response 200:**
```json
{
  "walletId": "wallet-uuid-001",
  "transactionId": "txn-uuid-001",
  "amountDebited": "200.00",
  "balanceAfter": "1300.00",
  "currency": "USD"
}
```

**Error 400:**
```json
{ "error": "INSUFFICIENT_FUNDS", "available": "150.00", "required": "200.00" }
```

---

#### `POST /wallets/:walletId/credit` — Credit wallet *(internal only)*

```bash
curl -X POST http://localhost:3000/wallets/wallet-uuid-002/credit \
  -H "Content-Type: application/json" \
  -H "x-request-id: req-007" \
  -d '{
    "amount": 22050.00,
    "currency": "BDT",
    "transactionId": "txn-uuid-001"
  }'
```

**Response 200:**
```json
{
  "walletId": "wallet-uuid-002",
  "transactionId": "txn-uuid-001",
  "amountCredited": "22050.00",
  "balanceAfter": "97050.00",
  "currency": "BDT"
}
```

---

#### `PATCH /wallets/:walletId/deactivate` — Deactivate wallet

```bash
curl -X PATCH http://localhost:3000/wallets/wallet-uuid-001/deactivate \
  -H "x-user-id: 550e8400-e29b-41d4-a716-446655440000" \
  -H "x-request-id: req-008"
```

> Fails if balance is non-zero.

---

### FX / Quotes

#### `POST /fx/quote` — Get a locked rate quote

```bash
curl -X POST http://localhost:3000/fx/quote \
  -H "Content-Type: application/json" \
  -H "x-request-id: req-009" \
  -d '{
    "userId": "550e8400-e29b-41d4-a716-446655440000",
    "fromCurrency": "USD",
    "toCurrency": "BDT",
    "fromAmount": 2000.00
  }'
```

**Response 201:**
```json
{
  "id": "quote-uuid-001",
  "fromCurrency": "USD",
  "toCurrency": "BDT",
  "fromAmount": "2000.00000000",
  "toAmount": "220500.00000000",
  "rate": "110.25000000",
  "status": "ACTIVE",
  "isUsable": true,
  "secondsRemaining": 60,
  "expiresAt": "2025-01-01T09:01:00.000Z",
  "createdAt": "2025-01-01T09:00:00.000Z"
}
```

**Error 503 — provider down:**
```json
{
  "error": "FX_PROVIDER_UNAVAILABLE",
  "message": "FX provider is currently unreachable. Please try again shortly."
}
```

---

#### `GET /fx/quote/:id` — Check quote status

```bash
curl http://localhost:3000/fx/quote/quote-uuid-001
```

**Response 200 — expired:**
```json
{
  "id": "quote-uuid-001",
  "status": "EXPIRED",
  "isUsable": false,
  "secondsRemaining": 0
}
```

---

#### `GET /fx/rates/indicative?from=USD&to=BDT` — Display-only rate

```bash
curl "http://localhost:3000/fx/rates/indicative?from=USD&to=BDT"
```

**Response 200:**
```json
{
  "fromCurrency": "USD",
  "toCurrency": "BDT",
  "indicativeRate": 110.25,
  "warning": "This rate is indicative only. Use POST /fx/quote for settlement.",
  "staleAfter": "2025-01-01T09:00:30.000Z"
}
```

---

### Ledger

#### `POST /ledger/entries` — Write double-entry pair *(internal only)*

```bash
curl -X POST http://localhost:3000/ledger/entries \
  -H "Content-Type: application/json" \
  -d '{
    "transactionId": "txn-uuid-001",
    "debitAccountCode": "user:alice-uuid:USD",
    "creditAccountCode": "user:bob-uuid:USD",
    "amount": 100.00,
    "currency": "USD",
    "fxRate": null,
    "description": "Internal transfer"
  }'
```

**Response 201:**
```json
{
  "debitEntry":  { "id": "entry-uuid-001", "entryType": "DEBIT",  "amount": "100.00", "accountCode": "user:alice-uuid:USD" },
  "creditEntry": { "id": "entry-uuid-002", "entryType": "CREDIT", "amount": "100.00", "accountCode": "user:bob-uuid:USD" }
}
```

---

#### `GET /ledger/entries/:transactionId` — Get entries for a transaction

```bash
curl http://localhost:3000/ledger/entries/txn-uuid-001
```

**Response 200:**
```json
[
  { "entryType": "DEBIT",  "amount": "100.00", "accountCode": "user:alice-uuid:USD" },
  { "entryType": "CREDIT", "amount": "100.00", "accountCode": "user:bob-uuid:USD" }
]
```

---

#### `GET /ledger/accounts/:code/statement` — Paginated account statement

```bash
curl "http://localhost:3000/ledger/accounts/user:alice-uuid:USD/statement?limit=50"
```

**Response 200:**
```json
{
  "account": { "code": "user:alice-uuid:USD", "type": "ASSET" },
  "entries": [...],
  "summary": {
    "totalDebit": "500.00",
    "totalCredit": "300.00",
    "netBalance": "-200.00"
  },
  "nextCursor": null,
  "hasNextPage": false
}
```

---

#### `GET /ledger/invariant` — Check double-entry balance

```bash
curl "http://localhost:3000/ledger/invariant?currency=USD"
```

**Response 200 — healthy:**
```json
{
  "balanced": true,
  "delta": 0,
  "totalDebits": "10000.00",
  "totalCredits": "10000.00",
  "currency": "USD",
  "checkedAt": "2025-01-01T09:00:00.000Z"
}
```

**Response 200 — violated (critical incident):**
```json
{
  "balanced": false,
  "delta": 100.00,
  "totalDebits": "10100.00",
  "totalCredits": "10000.00",
  "currency": "USD"
}
```

---

#### `GET /ledger/audit/verify` — Verify audit hash chain

```bash
curl "http://localhost:3000/ledger/audit/verify?limit=1000"
```

**Response 200 — intact:**
```json
{ "valid": true, "checkedCount": 1000 }
```

**Response 200 — tampered:**
```json
{
  "valid": false,
  "checkedCount": 453,
  "tamperedAt": 453,
  "entryId": "entry-uuid-tampered"
}
```

---

### Transfers

#### `POST /transfers/internal` — Same-currency transfer

```bash
curl -X POST http://localhost:3000/transfers/internal \
  -H "Content-Type: application/json" \
  -H "x-request-id: req-010" \
  -d '{
    "idempotencyKey": "client-uuid-abc-001",
    "senderWalletId": "wallet-uuid-001",
    "recipientWalletId": "wallet-uuid-003",
    "senderUserId": "550e8400-e29b-41d4-a716-446655440000",
    "recipientUserId": "660e8400-e29b-41d4-a716-446655440001",
    "amount": 100.00,
    "currency": "USD",
    "note": "Rent payment"
  }'
```

**Response 201:**
```json
{
  "id": "txn-uuid-001",
  "type": "INTERNAL_TRANSFER",
  "status": "COMPLETED",
  "amount": "100.00000000",
  "currency": "USD",
  "createdAt": "2025-01-01T09:00:00.000Z",
  "completedAt": "2025-01-01T09:00:00.100Z"
}
```

---

#### `POST /transfers/international` — Cross-currency transfer

> **Flow:** First call `POST /fx/quote` to get a `fxQuoteId` (60s TTL), then submit it here.

```bash
curl -X POST http://localhost:3000/transfers/international \
  -H "Content-Type: application/json" \
  -H "x-request-id: req-011" \
  -d '{
    "idempotencyKey": "client-uuid-abc-002",
    "senderWalletId": "wallet-uuid-001",
    "recipientWalletId": "wallet-uuid-002",
    "senderUserId": "550e8400-e29b-41d4-a716-446655440000",
    "recipientUserId": "660e8400-e29b-41d4-a716-446655440001",
    "amount": 2000.00,
    "fromCurrency": "USD",
    "toCurrency": "BDT",
    "fxQuoteId": "quote-uuid-001"
  }'
```

**Response 201:**
```json
{
  "id": "txn-uuid-002",
  "type": "INTERNATIONAL_TRANSFER",
  "status": "COMPLETED",
  "amount": "2000.00000000",
  "fromCurrency": "USD",
  "toCurrency": "BDT",
  "fxRate": "110.25000000",
  "toAmount": "220500.00000000"
}
```

**Error 400 — quote expired:**
```json
{
  "error": "FX_QUOTE_EXPIRED",
  "message": "The FX quote has expired. Please request a new quote.",
  "expiredAt": "2025-01-01T09:01:00.000Z"
}
```

---

#### `GET /transfers/:id` — Get transaction by ID

```bash
curl http://localhost:3000/transfers/txn-uuid-001
```

---

#### `GET /transfers/user/:userId` — Paginated transaction history

```bash
curl "http://localhost:3000/transfers/user/550e8400-e29b-41d4-a716-446655440000?limit=20&cursor=txn-uuid-010"
```

**Response 200:**
```json
{
  "items": [...],
  "nextCursor": "txn-uuid-030",
  "hasNextPage": true
}
```


---

### Payroll

#### `POST /payroll/jobs` — Create bulk payroll job

```bash
curl -X POST http://localhost:3000/payroll/jobs \
  -H "Content-Type: application/json" \
  -H "x-request-id: req-012" \
  -d '{
    "idempotencyKey": "employer-payroll-jan-2025",
    "employerId": "employer-uuid-001",
    "employerWalletId": "wallet-uuid-employer",
    "currency": "BDT",
    "disbursements": [
      { "employeeId": "emp-uuid-001", "recipientWalletId": "wallet-uuid-emp1", "amount": 50000 },
      { "employeeId": "emp-uuid-002", "recipientWalletId": "wallet-uuid-emp2", "amount": 45000 }
    ]
  }'
```

**Response 201:**
```json
{
  "id": "job-uuid-001",
  "status": "PENDING",
  "totalAmount": "95000.00",
  "totalCount": 2,
  "processedCount": 0,
  "checkpointIndex": -1,
  "createdAt": "2025-01-01T09:00:00.000Z"
}
```

**Error 400 — insufficient funds:**
```json
{
  "error": "INSUFFICIENT_FUNDS_FOR_PAYROLL",
  "required": "95000.00",
  "available": "30000.00"
}
```

---

#### `GET /payroll/jobs/:id` — Poll job progress

```bash
curl http://localhost:3000/payroll/jobs/job-uuid-001
```

**Response 200:**
```json
{
  "id": "job-uuid-001",
  "status": "PROCESSING",
  "totalCount": 200,
  "processedCount": 143,
  "failedCount": 2,
  "checkpointIndex": 142,
  "disbursements": [
    { "index": 0, "status": "COMPLETED", "transactionId": "txn-uuid-100" },
    { "index": 1, "status": "FAILED", "failureReason": "WALLET_INACTIVE" }
  ]
}
```

---

#### `GET /payroll/employers/:employerId/jobs` — List employer jobs

```bash
curl "http://localhost:3000/payroll/employers/employer-uuid-001/jobs?limit=20"
```

---

#### `POST /payroll/jobs/:id/retry` — Retry failed disbursements

```bash
curl -X POST http://localhost:3000/payroll/jobs/job-uuid-001/retry \
  -H "x-request-id: req-013"
```

**Response 200:**
```json
{
  "jobId": "job-uuid-001",
  "retriedCount": 5
}
```

**Error 400 — job not retryable:**
```json
{
  "error": "JOB_NOT_RETRYABLE",
  "message": "Job status is COMPLETED."
}
```

---

### Admin

#### `GET /admin/health` — Full system health

```bash
curl http://localhost:3000/admin/health -H "x-admin-id: admin-001"
```

**Response 200:**
```json
{
  "ledger": { "balanced": true, "delta": 0, "alert": null },
  "transactions": { "stuckAtDebitComplete": 0, "failedLastHour": 2 },
  "payroll": { "activeJobs": 1 }
}
```

---

#### `GET /admin/transactions/stuck` — Stuck transactions

```bash
curl http://localhost:3000/admin/transactions/stuck -H "x-admin-id: admin-001"
```

---

#### `GET /admin/users` — Search users

```bash
curl "http://localhost:3000/admin/users?email=alice@example.com&limit=10" \
  -H "x-admin-id: admin-001"
```

---

#### `GET /admin/users/:id` — Full user detail

```bash
curl http://localhost:3000/admin/users/550e8400-e29b-41d4-a716-446655440000 \
  -H "x-admin-id: admin-001"
```

---

#### `POST /admin/wallets/freeze` — Freeze wallet

```bash
curl -X POST http://localhost:3000/admin/wallets/freeze \
  -H "Content-Type: application/json" \
  -H "x-admin-id: admin-001" \
  -d '{ "walletId": "wallet-uuid-001", "reason": "Suspected fraud" }'
```

**Response 200:**
```json
{
  "success": true,
  "walletId": "wallet-uuid-001",
  "frozenAt": "2025-01-01T09:00:00.000Z",
  "frozenBy": "admin-001"
}
```

---

#### `PATCH /admin/wallets/:id/unfreeze` — Unfreeze wallet

```bash
curl -X PATCH http://localhost:3000/admin/wallets/wallet-uuid-001/unfreeze \
  -H "Content-Type: application/json" \
  -H "x-admin-id: admin-001" \
  -d '{ "reason": "Cleared by compliance team" }'
```

---

#### `GET /admin/transactions` — Search transactions

```bash
curl "http://localhost:3000/admin/transactions?status=FAILED&fromDate=2025-01-01&limit=50" \
  -H "x-admin-id: admin-001"
```

---

#### `POST /admin/transactions/flag` — Flag for compliance review

```bash
curl -X POST http://localhost:3000/admin/transactions/flag \
  -H "Content-Type: application/json" \
  -d '{
    "transactionId": "txn-uuid-001",
    "flag": "SUSPICIOUS",
    "reason": "Unusual cross-border pattern",
    "adminId": "admin-001"
  }'
```

---

#### `POST /admin/transactions/reverse` — Manual reversal

```bash
curl -X POST http://localhost:3000/admin/transactions/reverse \
  -H "Content-Type: application/json" \
  -d '{
    "transactionId": "txn-uuid-001",
    "reason": "Customer dispute — funds sent to wrong account",
    "adminId": "admin-001"
  }'
```

**Response 200:**
```json
{
  "success": true,
  "reversedAt": "2025-01-01T10:00:00.000Z",
  "reversedBy": "admin-001"
}
```

> Only COMPLETED transactions can be reversed. This is a last-resort incident response tool.

---

#### `GET /admin/payroll/failed` — Failed payroll jobs

```bash
curl "http://localhost:3000/admin/payroll/failed?limit=20" \
  -H "x-admin-id: admin-001"
```

---

#### `GET /admin/fx/stats` — FX usage stats

```bash
curl "http://localhost:3000/admin/fx/stats?fromDate=2025-01-01&toDate=2025-01-31" \
  -H "x-admin-id: admin-001"
```

---




## 1. All Five Idempotency Scenarios (Exact Handling)

**Scenario A — Same Key, Sequential Retry**  
- First request creates an idempotency row marked `PROCESSING`.  
- After processing, row updates to `COMPLETED` and response is cached.  
- Subsequent requests with the same key/payload replay cached response; no new debit occurs.  

**Scenario B — Same Key, Concurrent Requests**  
- DB unique constraint (P2002) allows only one insert.  
- Other concurrent requests see `PROCESSING` and receive `409 IDEMPOTENCY_IN_PROGRESS`.  

**Scenario C — Crash During Transfer Flow**  
- Transfer uses two-phase saga: `PENDING → DEBIT_COMPLETE → COMPLETED`.  
- If stuck at `DEBIT_COMPLETE`, recovery cron retries phase 2.  
- Phase 2 failure triggers full debit reversal (`REVERSED`).  

**Scenario D — Expired Key Reuse**  
- Idempotency keys expire after 24h TTL.  
- Expired rows are deleted; new request treated as fresh.  

**Scenario E — Same Key, Different Payload**  
- Payload hash mismatch returns `400 IDEMPOTENCY_PAYLOAD_MISMATCH`.  

---

## 2. Double-Entry Invariant + Verification

- Every money movement creates a **debit/credit pair** with equal amount; money is not created or destroyed.  
- Transfer + fee are both recorded as ledger entries.  
- Verification checks `SUM(DEBIT) == SUM(CREDIT)`; non-zero delta triggers critical incident.  

---

## 3. FX Quote Strategy

- Quotes issued before settlement (`POST /fx/quote`).  
- TTL = 60s; expired quotes return `FX_QUOTE_EXPIRED`.  
- Single-use enforced atomically (`ACTIVE → USED`).  
- Reuse returns `FX_QUOTE_ALREADY_USED`.  
- Provider failure returns `FX_PROVIDER_UNAVAILABLE`.  

---

## 4. Payroll Resumability + Checkpoint Pattern

- Payroll jobs pre-create **all disbursement rows** with an index.  
- `checkpointIndex` starts at `-1`.  
- During processing, only rows with `index > checkpointIndex` are processed.  
- After each successful disbursement, row marked `COMPLETED` and `checkpointIndex` updated.  
- On crash/restart, processing resumes from `checkpointIndex + 1`.  
- Each disbursement uses **per-disbursement idempotency key** `{jobId}:{index}`.  

---

## 5. Audit Hash Chain + Tamper Detection

- Each ledger entry hashed and linked to previous hash, forming a chain.  
- `verifyAuditChain` recomputes all hashes and compares to stored values.  
- Mismatch indicates historical tampering; triggers financial integrity incident (investigation + freeze/change control).  

---

## 6. Tradeoffs Under Time Pressure

- No Redis: idempotency + FX indicative cache stored in DB table.  
- No BullMQ: payroll async processing uses `setImmediate`.  
- No Docker: local infra setup is manual.  
- FX provider is mock-based; real provider integration planned later.  

---

## 7. Improvements Before Production

- Redis-backed idempotency/caching + key cleanup worker  
- BullMQ queue with retries, backoff, dead-letter queue, per-employer concurrency controls  
- Docker + docker-compose for app/db/redis, plus CI pipeline  
- Real FX provider integration + circuit breaker + fallback strategy  
- Outbox/eventing for reliable async side-effects  
- Strong authN/authZ, secrets manager, key rotation, audit log immutability  
- Metrics/tracing/alerts (Prometheus/Grafana/OpenTelemetry), SLO-based monitoring  
- Reconciliation jobs and runbooks (stuck saga/idempotency PROCESSING healer)