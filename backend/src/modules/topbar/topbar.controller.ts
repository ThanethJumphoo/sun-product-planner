import { Controller, Get, Query, UseInterceptors } from '@nestjs/common';
import { CacheInterceptor } from '@nestjs/cache-manager';
import { TopbarService } from './topbar.service';

@Controller('api/v1')
export class TopbarController {
  constructor(private readonly topbarService: TopbarService) {}

  @Get('search')
  globalSearch(@Query('q') q: string) {
    return this.topbarService.globalSearch(q);
  }

  @Get('notifications/summary')
  @UseInterceptors(CacheInterceptor)
  getNotificationsSummary() {
    return this.topbarService.getNotificationsSummary();
  }
}
