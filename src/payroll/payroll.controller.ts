import {
    Controller,
    Get,
    Post,
    Body,
    Param,
    ParseUUIDPipe,
    Headers,
    Query,
    DefaultValuePipe,
    ParseIntPipe,
} from '@nestjs/common';
import { PayrollService } from './payroll.service';
import { CreatePayrollJobDto } from './dto/create-payroll-job.dto';
import { randomUUID } from 'crypto';

@Controller('payroll')
export class PayrollController {
    constructor(private readonly payrollService: PayrollService) { }

    /**
     * POST /payroll/jobs
     * Create and enqueue a bulk payroll disbursement job.
     * Processing starts immediately in the background.
     *
     * Body:
     * {
     *   "idempotencyKey": "employer-payroll-jan-2025",
     *   "employerId": "uuid",
     *   "employerWalletId": "uuid",
     *   "currency": "BDT",
     *   "disbursements": [
     *     { "employeeId": "uuid", "recipientWalletId": "uuid", "amount": 50000 },
     *     { "employeeId": "uuid", "recipientWalletId": "uuid", "amount": 45000 }
     *   ]
     * }
     *
     * Response 201:
     * {
     *   "id": "uuid",
     *   "status": "PENDING",
     *   "totalAmount": "95000.00",
     *   "totalCount": 2,
     *   "processedCount": 0,
     *   "checkpointIndex": -1,
     *   "createdAt": "..."
     * }
     *
     * Idempotent: same idempotencyKey returns the existing job.
     *
     * Error 400 INSUFFICIENT_FUNDS_FOR_PAYROLL:
     * {
     *   "error": "INSUFFICIENT_FUNDS_FOR_PAYROLL",
     *   "required": "95000.00",
     *   "available": "30000.00"
     * }
     */
    @Post('jobs')
    createJob(
        @Body() dto: CreatePayrollJobDto,
        @Headers('x-request-id') requestId: string,
    ) {
        return this.payrollService.createJob(dto, requestId ?? randomUUID());
    }

    /** 
     * GET /payroll/jobs/:id
     * Get job details including all disbursement statuses.
     * Poll this to track progress of a running job.
     *
     * Response 200:
     * {
     *   "id": "uuid",
     *   "status": "PROCESSING",
     *   "totalCount": 200,
     *   "processedCount": 143,
     *   "failedCount": 2,
     *   "checkpointIndex": 142,
     *   "disbursements": [
     *     { "index": 0, "status": "COMPLETED", "transactionId": "uuid", ... },
     *     { "index": 1, "status": "FAILED", "failureReason": "...", ... }
     *   ]
     * }
     */
    @Get('jobs/:id')
    getJob(@Param('id', ParseUUIDPipe) id: string) {
        return this.payrollService.getJob(id);
    }

    /**
     * GET /payroll/employers/:employerId/jobs
     * Paginated list of payroll jobs for an employer.
     *
     * Query params:
     *   limit  — jobs per page (default 20)
     *   cursor — last job id from previous page
     */
    @Get('employers/:employerId/jobs')
    getEmployerJobs(
        @Param('employerId', ParseUUIDPipe) employerId: string,
        @Query('cursor') cursor?: string,
        @Query('limit', new DefaultValuePipe(20), ParseIntPipe) limit?: number,
    ) {
        return this.payrollService.getEmployerJobs(
            employerId,
            cursor,
            Math.min(limit ?? 20, 100),
        );
    }

    /**
     * POST /payroll/jobs/:id/retry
     * Retry all failed disbursements in a PARTIALLY_COMPLETE job.
     * Completed disbursements are NOT re-processed (checkpoint-based).
     *
     * Response 200:
     * {
     *   "jobId": "uuid",
     *   "retriedCount": 5   ← number of failed disbursements reset to PENDING
     * }
     *
     * Error 400 JOB_NOT_RETRYABLE:
     * { "error": "JOB_NOT_RETRYABLE", "message": "Job status is COMPLETED." }
     */
    @Post('jobs/:id/retry')
    retryFailed(
        @Param('id', ParseUUIDPipe) id: string,
        @Headers('x-request-id') requestId: string,
    ) {
        return this.payrollService.retryFailedDisbursements(
            id,
            requestId ?? randomUUID(),
        );
    }
}