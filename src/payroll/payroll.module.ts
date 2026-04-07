import { Module } from '@nestjs/common';
import { PayrollService } from './payroll.service';
import { PayrollController } from './payroll.controller';
import { PayrollProcessor } from './payroll.processor';
import { PrismaModule } from 'src/prisma/prisma.module';
import { TransactionModule } from 'src/transaction/transaction.module';

@Module({
  imports:[PrismaModule, TransactionModule],
  providers: [PayrollService, PayrollProcessor],
  controllers: [PayrollController]
})
export class PayrollModule {}
