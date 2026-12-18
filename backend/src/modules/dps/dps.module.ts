import { Module } from '@nestjs/common';
import { DpsController } from './dps.controller';
import { DpsService } from './dps.service';
import { DpsExportService } from './dps-export.service';
import { MpsModule } from '../mps/mps.module';

@Module({
  imports: [MpsModule],
  controllers: [DpsController],
  providers: [DpsService, DpsExportService],
})
export class DpsModule {}
