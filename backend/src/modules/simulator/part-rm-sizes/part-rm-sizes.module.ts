import { Module } from '@nestjs/common';
import { MpsModule } from '../../mps/mps.module';
import { PartRmSizesController } from './part-rm-sizes.controller';
import { PartRmSizesService } from './part-rm-sizes.service';

@Module({
  imports: [MpsModule],
  controllers: [PartRmSizesController],
  providers: [PartRmSizesService],
  exports: [PartRmSizesService],
})
export class PartRmSizesModule {}
