import {
  IsOptional,
  IsString,
  IsIn,
  IsDateString,
  IsNumber,
  Min,
  Max,
} from 'class-validator';
import { Type } from 'class-transformer';

export class SearchTransactionsDto {
  @IsOptional()
  @IsString()
  userId?: string;

  @IsOptional()
  @IsString()
  walletId?: string;

  @IsOptional()
  @IsIn(['PENDING', 'DEBIT_COMPLETE', 'COMPLETED', 'FAILED', 'REVERSED'])
  status?: string;

  @IsOptional()
  @IsIn([
    'INTERNAL_TRANSFER',
    'INTERNATIONAL_TRANSFER',
    'PAYROLL_DISBURSEMENT',
    'FEE_COLLECTION',
  ])
  type?: string;

  @IsOptional()
  @IsDateString()
  fromDate?: string;

  @IsOptional()
  @IsDateString()
  toDate?: string;

  @IsOptional()
  @IsNumber()
  @Min(1)
  @Max(100)
  @Type(() => Number)
  limit?: number = 20;

  @IsOptional()
  @IsString()
  cursor?: string;
}