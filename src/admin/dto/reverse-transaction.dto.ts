import { IsUUID, IsString, MinLength } from 'class-validator';

export class ReverseTransactionDto {
  @IsUUID()
  transactionId!: string;

  @IsString()
  @MinLength(5)
  reason!: string;

  @IsString()
  adminId!: string;
}