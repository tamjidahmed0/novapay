import { Module } from '@nestjs/common';
import { AccountService } from './account-service.service';
import { AccountController } from './account-service.controller';
import { PrismaModule } from 'src/prisma/prisma.module';
import { EncryptionService } from 'src/encryption/encryption.service';
import { WalletService } from './wallet.service';
import { WalletController } from './wallet.controller';

@Module({
  imports: [PrismaModule],
  providers: [AccountService, EncryptionService, WalletService],
  controllers: [AccountController, WalletController]
})
export class AccountServiceModule {}
