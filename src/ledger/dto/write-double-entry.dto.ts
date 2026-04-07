import {
  IsString,
  IsUUID,
  IsNumber,
  IsPositive,
  IsOptional,
  IsIn,
} from 'class-validator';
import { Type } from 'class-transformer';

const SUPPORTED_CURRENCIES = ['USD', 'BDT', 'EUR', 'GBP', 'SGD'];

export class WriteDoubleEntryDto {
  @IsUUID()
  transactionId!: string;

  @IsString()
  debitAccountCode!: string;

  @IsString()
  creditAccountCode!: string;

  @IsNumber({ maxDecimalPlaces: 8 })
  @IsPositive()
  @Type(() => Number)
  amount!: number;

  @IsString()
  @IsIn(SUPPORTED_CURRENCIES)
  currency!: string;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 8 })
  @Type(() => Number)
  fxRate?: number;

  @IsOptional()
  @IsString()
  description?: string;
}