import {
  Controller,
  Get,
  Post,
  Put,
  Delete,
  Body,
  Param,
  Query,
} from '@nestjs/common';
import { ChickenReceivingService } from './chicken-receiving.service';
import { RequirePermissions } from '../../../core/decorators/require-permissions.decorator';

@Controller('chicken-receiving')
export class ChickenReceivingController {
  constructor(private readonly service: ChickenReceivingService) {}

  @Get('monthly')
  @RequirePermissions('CHICKEN_RECEIVING.VIEW')
  async getMonthlyRecords(@Query() query: any) {
    return this.service.getMonthlyRecords(query);
  }

  @Post('monthly/bulk')
  @RequirePermissions('CHICKEN_RECEIVING.EDIT')
  async bulkCreateMonthlyRecords(@Body() data: any[]) {
    return this.service.bulkCreateMonthlyRecords(data);
  }

  @Post('monthly')
  @RequirePermissions('CHICKEN_RECEIVING.EDIT')
  async createMonthlyRecord(@Body() data: any) {
    return this.service.createMonthlyRecord(data);
  }

  @Put('monthly/:id')
  @RequirePermissions('CHICKEN_RECEIVING.EDIT')
  async updateMonthlyRecord(@Param('id') id: string, @Body() data: any) {
    return this.service.updateMonthlyRecord(id, data);
  }

  @Delete('monthly/:id')
  @RequirePermissions('CHICKEN_RECEIVING.EDIT')
  async deleteMonthlyRecord(@Param('id') id: string) {
    return this.service.deleteMonthlyRecord(id);
  }

  // --- Weekly Routes ---

  @Get('weekly')
  @RequirePermissions('CHICKEN_RECEIVING.VIEW')
  async getWeeklyRecords(@Query() query: any) {
    return this.service.getWeeklyRecords(query);
  }

  @Post('weekly/bulk')
  @RequirePermissions('CHICKEN_RECEIVING.EDIT')
  async bulkCreateWeeklyRecords(@Body() data: any[]) {
    return this.service.bulkCreateWeeklyRecords(data);
  }

  @Post('weekly')
  @RequirePermissions('CHICKEN_RECEIVING.EDIT')
  async createWeeklyRecord(@Body() data: any) {
    return this.service.createWeeklyRecord(data);
  }

  @Put('weekly/:id')
  @RequirePermissions('CHICKEN_RECEIVING.EDIT')
  async updateWeeklyRecord(@Param('id') id: string, @Body() data: any) {
    return this.service.updateWeeklyRecord(id, data);
  }

  @Delete('weekly/:id')
  @RequirePermissions('CHICKEN_RECEIVING.EDIT')
  async deleteWeeklyRecord(@Param('id') id: string) {
    return this.service.deleteWeeklyRecord(id);
  }

  // --- Daily Routes ---

  @Get('daily')
  @RequirePermissions('CHICKEN_RECEIVING.VIEW')
  async getDailyRecords(@Query() query: any) {
    return this.service.getDailyRecords(query);
  }

  @Post('daily')
  @RequirePermissions('CHICKEN_RECEIVING.EDIT')
  async createDailyRecord(@Body() data: any) {
    return this.service.createDailyRecord(data);
  }

  @Post('daily/bulk')
  @RequirePermissions('CHICKEN_RECEIVING.EDIT')
  async bulkCreateDailyRecords(@Body() data: any[]) {
    return this.service.bulkCreateDailyRecords(data);
  }

  @Put('daily/:id')
  @RequirePermissions('CHICKEN_RECEIVING.EDIT')
  async updateDailyRecord(@Param('id') id: string, @Body() data: any) {
    return this.service.updateDailyRecord(id, data);
  }

  @Delete('daily/clear')
  @RequirePermissions('CHICKEN_RECEIVING.EDIT')
  async clearDailyRecords(@Query() query: any) {
    return this.service.clearDailyRecords(query);
  }

  @Delete('daily/:id')
  @RequirePermissions('CHICKEN_RECEIVING.EDIT')
  async deleteDailyRecord(@Param('id') id: string) {
    return this.service.deleteDailyRecord(id);
  }
}
