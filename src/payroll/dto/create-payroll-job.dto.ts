import {
  IsString,
  IsUUID,
  IsArray,
  IsNumber,
  IsPositive,
  IsIn,
  ValidateNested,
  MinLength,
  ArrayMinSize,
} from 'class-validator';
import { Type } from 'class-transformer';

const SUPPORTED_CURRENCIES = ['USD', 'BDT', 'EUR', 'GBP', 'SGD'];

export class DisbursementItemDto {
  @IsUUID()
  employeeId!: string;

  @IsUUID()
  recipientWalletId!: string;

  @IsNumber({ maxDecimalPlaces: 8 })
  @IsPositive()
  @Type(() => Number)
  amount!: number;
}

export class CreatePayrollJobDto {
  @IsString()
  @MinLength(1)
  idempotencyKey!: string;

  @IsUUID()
  employerId!: string;

  @IsUUID()
  employerWalletId!: string;

  @IsString()
  @IsIn(SUPPORTED_CURRENCIES)
  currency!: string;

  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => DisbursementItemDto)
  disbursements!: DisbursementItemDto[];
}