import { IsString, IsUUID, IsPositive, IsNumber } from 'class-validator';
import { Type } from 'class-transformer';

export class DebitWalletDto {
    @IsNumber({ maxDecimalPlaces: 8 })
    @IsPositive()
    @Type(() => Number)
    amount!: number;

    @IsString()
    currency!: string;

    @IsUUID()
    transactionId!: string;

    @IsUUID()
    initiatedByUserId!: string;
}