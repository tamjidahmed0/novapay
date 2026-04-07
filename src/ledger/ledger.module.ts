import { Module } from '@nestjs/common';
import { LedgerService } from './ledger.service';
import { LedgerController } from './ledger.controller';
import { AuditChainService } from './audit-chain.service';
import { PrismaModule } from 'src/prisma/prisma.module';

@Module({
  imports: [PrismaModule],
  providers: [LedgerService, AuditChainService],
  controllers: [LedgerController]
})
export class LedgerModule {}
