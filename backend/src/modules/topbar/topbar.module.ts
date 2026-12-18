import { Module } from '@nestjs/common';
import { TopbarController } from './topbar.controller';
import { TopbarService } from './topbar.service';

@Module({
  controllers: [TopbarController],
  providers: [TopbarService],
})
export class TopbarModule {}
