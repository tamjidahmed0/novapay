import { Module } from '@nestjs/common';
import { FxController } from './fx.controller';
import { QuoteService } from './quote.service';
import { RateService } from './rate.service';
import { PrismaModule } from 'src/prisma/prisma.module';
import { FxMockProviderService } from './mock-provider/fx-mock-provider.service';

@Module({
  imports: [PrismaModule],
  providers: [QuoteService, RateService, FxMockProviderService],
  controllers: [FxController]
})
export class FxModule {}
