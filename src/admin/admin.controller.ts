import {
  Controller,
  Get,
  Post,
  Patch,
  Body,
  Param,
  ParseUUIDPipe,
  Query,
  Headers,
  DefaultValuePipe,
  ParseIntPipe,
} from '@nestjs/common';
import { AdminService } from './admin.service';
import { SearchTransactionsDto } from './dto/search-transactions.dto';
import { SearchUsersDto } from './dto/search-users.dto';
import { FreezeWalletDto } from './dto/freeze-wallet.dto';
import { ReverseTransactionDto } from './dto/reverse-transaction.dto';
import { FlagTransactionDto } from './dto/flag-transaction.dto';

@Controller('admin')
export class AdminController {
  constructor(private readonly adminService: AdminService) {}

  // ── System Health 

  /**
   * GET /admin/health
   * Full system health — ledger balance, stuck transactions, active jobs.
   *
   * Response:
   * {
   *   "ledger": { "balanced": true, "delta": 0, "alert": null },
   *   "transactions": { "stuckAtDebitComplete": 0, "failedLastHour": 2 },
   *   "payroll": { "activeJobs": 1 }
   * }
   */
  @Get('health')
  getSystemHealth() {
    return this.adminService.getSystemHealth();
  }

  /**
   * GET /admin/transactions/stuck
   * All DEBIT_COMPLETE transactions stuck > 2 minutes.
   * Used to identify transactions needing manual recovery.
   */
  @Get('transactions/stuck')
  getStuckTransactions() {
    return this.adminService.getStuckTransactions();
  }

  // ── User Management ────────────────────────────────────

  /**
   * GET /admin/users
   * Search users. Admin sees decrypted sensitive fields.
   *
   * Query: email?, userId?, limit?, cursor?
   */
  @Get('users')
  searchUsers(
    @Query() dto: SearchUsersDto,
    @Headers('x-admin-id') adminId: string,
  ) {
    return this.adminService.searchUsers(dto, adminId ?? 'unknown');
  }

  /**
   * GET /admin/users/:id
   * Full user detail with wallets, recent payroll jobs, recent FX quotes.
   */
  @Get('users/:id')
  getUserDetail(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('x-admin-id') adminId: string,
  ) {
    return this.adminService.getUserDetail(id, adminId ?? 'unknown');
  }

  // ── Wallet Operations ──────────────────────────────────

  /**
   * POST /admin/wallets/freeze
   * Freeze a wallet — compliance hold or fraud prevention.
   *
   * Body: { walletId, reason }
   * Response: { success: true, walletId, frozenAt, frozenBy }
   */
  @Post('wallets/freeze')
  freezeWallet(
    @Body() dto: FreezeWalletDto,
    @Headers('x-admin-id') adminId: string,
  ) {
    return this.adminService.freezeWallet(dto, adminId ?? 'unknown');
  }

  /**
   * PATCH /admin/wallets/:id/unfreeze
   * Unfreeze a previously frozen wallet.
   *
   * Body: { reason }
   */
  @Patch('wallets/:id/unfreeze')
  unfreezeWallet(
    @Param('id', ParseUUIDPipe) id: string,
    @Body('reason') reason: string,
    @Headers('x-admin-id') adminId: string,
  ) {
    return this.adminService.unfreezeWallet(id, reason, adminId ?? 'unknown');
  }

  // ── Transaction Oversight ──────────────────────────────

  /**
   * GET /admin/transactions
   * Search transactions with filters.
   *
   * Query: userId?, walletId?, status?, type?, fromDate?, toDate?, limit?, cursor?
   */
  @Get('transactions')
  searchTransactions(
    @Query() dto: SearchTransactionsDto,
    @Headers('x-admin-id') adminId: string,
  ) {
    return this.adminService.searchTransactions(dto, adminId ?? 'unknown');
  }

  /**
   * GET /admin/transactions/:id
   * Full transaction detail — ledger entries, wallets, idempotency keys.
   */
  @Get('transactions/:id')
  getTransactionDetail(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('x-admin-id') adminId: string,
  ) {
    return this.adminService.getTransactionDetail(id, adminId ?? 'unknown');
  }

  /**
   * POST /admin/transactions/flag
   * Flag a transaction for compliance review.
   *
   * Body: { transactionId, flag: "SUSPICIOUS"|"FRAUD"|..., reason, adminId }
   */
  @Post('transactions/flag')
  flagTransaction(@Body() dto: FlagTransactionDto) {
    return this.adminService.flagTransaction(dto);
  }

  /**
   * POST /admin/transactions/reverse
   * Manual reversal — COMPLETED transactions only.
   * Last-resort incident response tool.
   *
   * Body: { transactionId, reason, adminId }
   * Response: { success: true, reversedAt, reversedBy }
   */
  @Post('transactions/reverse')
  reverseTransaction(@Body() dto: ReverseTransactionDto) {
    return this.adminService.reverseTransaction(dto);
  }

  // ── Payroll & FX ──────────────────────────────────────

  /**
   * GET /admin/payroll/failed
   * All FAILED or PARTIALLY_COMPLETE payroll jobs with failed disbursements.
   *
   * Query: limit?
   */
  @Get('payroll/failed')
  getFailedPayrollJobs(
    @Query('limit', new DefaultValuePipe(20), ParseIntPipe) limit: number,
  ) {
    return this.adminService.getFailedPayrollJobs(Math.min(limit, 100));
  }

  /**
   * GET /admin/fx/stats
   * FX quote usage stats — conversion rate, expired vs used.
   *
   * Query: fromDate?, toDate?
   */
  @Get('fx/stats')
  getFxStats(
    @Query('fromDate') fromDate?: string,
    @Query('toDate') toDate?: string,
  ) {
    return this.adminService.getFxStats(fromDate, toDate);
  }
}