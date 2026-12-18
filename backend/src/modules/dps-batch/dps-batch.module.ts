import { Module } from '@nestjs/common';
import { SystemSettingsModule } from '../system-settings/system-settings.module';
import { DpsBatchController } from './dps-batch.controller';
import { DpsBatchService } from './dps-batch.service';

@Module({
  imports: [SystemSettingsModule],
  controllers: [DpsBatchController],
  providers: [DpsBatchService],
})
export class DpsBatchModule {}
