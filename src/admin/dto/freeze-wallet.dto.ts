import { IsUUID, IsString, MinLength } from 'class-validator';

export class FreezeWalletDto {
  @IsUUID()
  walletId!: string;

  @IsString()
  @MinLength(5)
  reason!: string;
}