import { Module } from '@nestjs/common';
import { TransactionService } from './transaction.service';
import { TransactionController } from './transaction.controller';
import { IdempotencyService } from './idempotency.service';
import { PrismaModule } from 'src/prisma/prisma.module';
import { TransferSaga } from './saga/transfer.saga';
import { FeeService } from './fee.service';

@Module({
  imports : [PrismaModule],
  providers: [TransactionService, IdempotencyService, TransferSaga, FeeService],
  controllers: [TransactionController],
  exports:[TransactionService]
})
export class TransactionModule {}
