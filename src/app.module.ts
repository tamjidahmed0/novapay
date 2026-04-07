import { Module } from '@nestjs/common';
import { AccountServiceModule } from './account/account-service.module';
import { PrismaModule } from './prisma/prisma.module';
import { ConfigModule } from '@nestjs/config';
import { TransactionModule } from './transaction/transaction.module';
import { FxModule } from './fx/fx.module';
import { LedgerModule } from './ledger/ledger.module';
import { PayrollModule } from './payroll/payroll.module';
import { AdminModule } from './admin/admin.module';


@Module({
  imports: [ConfigModule.forRoot(), AccountServiceModule, PrismaModule, TransactionModule, FxModule, LedgerModule, PayrollModule, AdminModule],
  controllers: [],
  providers: [],
})
export class AppModule {}
