import {
  Controller,
  Get,
  Post,
  Body,
  Param,
  Query,
  UseGuards,
  Delete,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import { MpsService } from './mps.service';
import { MpsExportService } from './services/mps-export.service';
import { JwtAuthGuard } from '../../core/guards/jwt-auth.guard';
import { RequirePermissions } from '../../core/decorators/require-permissions.decorator';

@Controller('api/v1/mps')
@UseGuards(JwtAuthGuard)
export class MpsController {
  constructor(
    private readonly mpsService: MpsService,
    private readonly exportService: MpsExportService,
  ) {}

  @Get(':partName/export-schedule')
  @RequirePermissions('MPS.VIEW')
  async exportSchedule(
    @Param('partName') partName: string,
    @Query('month') month: string,
    @Res() res: Response,
  ) {
    const buffer = await this.exportService.generateProductionScheduleExcel(
      partName,
      month,
    );

    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="MPS_Schedule_${partName}_${month || 'all'}.xlsx"`,
    );
    res.send(buffer);
  }

  @Post(':partName/supply')
  @RequirePermissions('MPS.EDIT')
  async saveMpsSupply(
    @Param('partName') partName: string,
    @Body() payload: { date: string; weight: number }[],
  ) {
    return this.mpsService.saveMpsSupply(partName, payload);
  }

  @Post(':partName/sync-from-parent')
  @RequirePermissions('MPS.EDIT')
  async syncSupplyFromParent(
    @Param('partName') partName: string,
    @Body('currentMonth') currentMonth: string,
  ) {
    return this.mpsService.syncSupplyForChildPart(partName, currentMonth);
  }

  @Get(':partName/supply')
  @RequirePermissions('MPS.VIEW')
  async getMpsSupply(
    @Param('partName') partName: string,
    @Query('startDate') startDate: string,
    @Query('endDate') endDate: string,
  ) {
    return this.mpsService.getMpsSupply(partName, startDate, endDate);
  }

  /** Child part RM per size per day from the parent's sizes (size mapping) */
  @Get(':partName/supply-sizes')
  @RequirePermissions('MPS.VIEW')
  async getMpsSupplySizes(
    @Param('partName') partName: string,
    @Query('startDate') startDate: string,
    @Query('endDate') endDate: string,
  ) {
    return this.mpsService.getMpsSupplySizes(partName, startDate, endDate);
  }

  @Get(':partName/external-supply')
  @RequirePermissions('MPS.VIEW')
  async getMpsExternalSupply(
    @Param('partName') partName: string,
    @Query('startDate') startDate: string,
    @Query('endDate') endDate: string,
  ) {
    return this.mpsService.getMpsExternalSupply(partName, startDate, endDate);
  }

  @Post(':partName/auto-generate')
  @RequirePermissions('MPS.EDIT')
  async autoGeneratePlan(
    @Param('partName') partName: string,
    @Body('currentMonth') currentMonth: string,
  ) {
    return this.mpsService.autoGeneratePlan(partName, currentMonth);
  }

  @Get(':partName/toridas-metrics')
  @RequirePermissions('MPS.VIEW')
  async getToridasMetrics(
    @Param('partName') partName: string,
    @Query('currentMonth') currentMonth: string,
  ) {
    return this.mpsService.getToridasMetrics(partName, currentMonth);
  }

  @Get(':partName/icut-metrics')
  @RequirePermissions('MPS.VIEW')
  async getICutMetrics(
    @Param('partName') partName: string,
    @Query('currentMonth') currentMonth: string,
  ) {
    return this.mpsService.getICutMetrics(partName, currentMonth);
  }

  @Get(':partName/locks')
  @RequirePermissions('MPS.VIEW')
  async getLockedDates(
    @Param('partName') partName: string,
    @Query('startDate') startDate: string,
    @Query('endDate') endDate: string,
  ) {
    return this.mpsService.getLockedDates(partName, startDate, endDate);
  }

  @Post(':partName/lock-date')
  @RequirePermissions('MPS.EDIT')
  async toggleDateLock(
    @Param('partName') partName: string,
    @Body()
    payload: { date: string; isLocked: boolean; lockAllTransactions?: boolean },
  ) {
    return this.mpsService.toggleDateLock(partName, payload);
  }

  @Post(':partName/transactions/:id/lock')
  @RequirePermissions('MPS.EDIT')
  async toggleTransactionLock(
    @Param('partName') partName: string,
    @Param('id') id: string,
    @Body('isLocked') isLocked: boolean,
  ) {
    return this.mpsService.toggleTransactionLock(partName, id, isLocked);
  }

  @Post(':partName/batch-lock-transactions')
  @RequirePermissions('MPS.EDIT')
  async batchLockTransactions(
    @Param('partName') partName: string,
    @Body() payload: { date: string; isLocked: boolean },
  ) {
    return this.mpsService.batchLockTransactions(partName, payload);
  }

  @Delete(':partName/plans')
  @RequirePermissions('MPS.EDIT')
  async clearPlans(
    @Param('partName') partName: string,
    @Query('startDate') startDate: string,
    @Query('endDate') endDate: string,
  ) {
    return this.mpsService.clearPlans(partName, startDate, endDate);
  }

  @Delete(':partName/supply')
  @RequirePermissions('MPS.EDIT')
  async clearSupply(
    @Param('partName') partName: string,
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
  ) {
    return this.mpsService.clearSupply(partName, startDate, endDate);
  }
}
