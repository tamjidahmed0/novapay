import { IsUUID, IsString, IsIn, MinLength } from 'class-validator';

export class FlagTransactionDto {
    @IsUUID()
    transactionId!: string;

    @IsString()
    @IsIn(['SUSPICIOUS', 'COMPLIANCE_HOLD', 'FRAUD', 'MANUAL_REVIEW'])
    flag!: string;

    @IsString()
    @MinLength(5)
    reason!: string;

    @IsString()
    adminId!: string;
}