import { IsString, IsUUID, IsPositive, IsNumber } from 'class-validator';
import { Type } from 'class-transformer';

export class CreditWalletDto {
  @IsNumber({ maxDecimalPlaces: 8 })
  @IsPositive()
  @Type(() => Number)
  amount!: number;

  @IsString()
  currency!: string;

  @IsUUID()
  transactionId!: string;
}