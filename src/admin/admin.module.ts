import { Module } from '@nestjs/common';
import { AdminService } from './admin.service';
import { AdminController } from './admin.controller';
import { PrismaModule } from 'src/prisma/prisma.module';
import { EncryptionService } from 'src/encryption/encryption.service';

@Module({
  imports: [PrismaModule], 
  providers: [AdminService, EncryptionService],
  controllers: [AdminController]
})
export class AdminModule {}
