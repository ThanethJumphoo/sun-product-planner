import {
  Controller,
  Get,
  Post,
  Put,
  Delete,
  Body,
  Param,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import { DpsService } from './dps.service';
import { DpsExportService } from './dps-export.service';
import { JwtAuthGuard } from '../../core/guards/jwt-auth.guard';
import { RequirePermissions } from '../../core/decorators/require-permissions.decorator';
import {
  requireDate,
  requireSublot,
  validateSupplies,
  validateDemands,
  validateTransfers,
  validateTransferRow,
  validateAutoAllocateBody,
} from './dps.validation';

@Controller('api/v1/dps')
@UseGuards(JwtAuthGuard)
export class DpsController {
  constructor(
    private readonly dpsService: DpsService,
    private readonly exportService: DpsExportService,
  ) {}

  /** Excel report of one DPS day: shift summary + manpower, RM per sublot, allocations, Toridas outputs */
  @Get(':partName/export')
  @RequirePermissions('DPS.VIEW')
  async exportDay(
    @Param('partName') partName: string,
    @Query('date') date: string,
    @Res() res: Response,
  ) {
    requireDate(date);
    const { buffer, fileName } = await this.exportService.exportDay(
      partName,
      date,
    );
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
    res.send(buffer);
  }

  @Get(':partName/mps-supplies')
  @RequirePermissions('DPS.VIEW')
  async getMpsSupply(
    @Param('partName') partName: string,
    @Query('date') date: string,
  ) {
    requireDate(date);
    return this.dpsService.getMpsSupply(partName, date);
  }

  @Post(':partName/supplies')
  @RequirePermissions('DPS.EDIT')
  async saveDpsSupply(
    @Param('partName') partName: string,
    @Query('date') date: string,
    @Body() supplies: unknown,
  ) {
    requireDate(date);
    return this.dpsService.saveDpsSupplyFromScreen(
      partName,
      date,
      validateSupplies(supplies),
    );
  }

  @Get(':partName/supplies')
  @RequirePermissions('DPS.VIEW')
  async getSavedDpsSupply(
    @Param('partName') partName: string,
    @Query('date') date: string,
  ) {
    requireDate(date);
    return this.dpsService.getSavedDpsSupply(partName, date);
  }

  @Get(':partName/mps-demands')
  @RequirePermissions('DPS.VIEW')
  async getMpsDemands(
    @Param('partName') partName: string,
    @Query('date') date: string,
  ) {
    requireDate(date);
    return this.dpsService.getMpsDemands(partName, date);
  }

  @Post(':partName/demands')
  @RequirePermissions('DPS.EDIT')
  async saveDpsDemands(
    @Param('partName') partName: string,
    @Query('date') date: string,
    @Query('sublot') sublot: string,
    @Body() demands: unknown,
  ) {
    requireDate(date);
    if (sublot !== undefined) requireSublot(sublot);
    return this.dpsService.saveDpsDemands(
      partName,
      date,
      validateDemands(demands),
      sublot,
    );
  }

  @Post(':partName/auto-allocate')
  @RequirePermissions('DPS.EDIT')
  async autoAllocate(
    @Param('partName') partName: string,
    @Query('date') date: string,
    @Body() body: unknown,
  ) {
    requireDate(date);
    const { allocations, transfers } = validateAutoAllocateBody(body);
    return this.dpsService.autoAllocate(partName, date, allocations, transfers);
  }

  // Toridas by-products of the day split per sublot (Generated Outputs card)
  @Get(':partName/toridas-outputs')
  @RequirePermissions('DPS.VIEW')
  async getToridasOutputs(
    @Param('partName') partName: string,
    @Query('date') date: string,
  ) {
    return this.dpsService.getToridasOutputs(partName, requireDate(date));
  }

  @Get(':partName/mps-sync-status')
  @RequirePermissions('DPS.VIEW')
  async getMpsSyncStatus(
    @Param('partName') partName: string,
    @Query('date') date: string,
  ) {
    requireDate(date);
    return this.dpsService.getMpsSyncStatus(partName, date);
  }

  @Delete(':partName/demands')
  @RequirePermissions('DPS.EDIT')
  async clearDpsDemands(
    @Param('partName') partName: string,
    @Query('date') date: string,
    @Query('sublot') sublot?: string,
  ) {
    requireDate(date);
    return this.dpsService.clearDpsDemands(partName, date, sublot);
  }

  @Get(':partName/orders')
  @RequirePermissions('DPS.VIEW')
  async getDailyOrders(
    @Param('partName') partName: string,
    @Query('date') date: string,
    @Query('sublot') sublot: string,
  ) {
    requireDate(date);
    return this.dpsService.getSavedDpsDemands(partName, date, sublot);
  }

  @Get(':partName/locations')
  @RequirePermissions('DPS.VIEW')
  async getLocations(@Param('partName') partName: string) {
    return this.dpsService.getItemLocationsMap(partName);
  }

  @Post(':partName/transfers')
  @RequirePermissions('DPS.EDIT')
  async saveTransfers(
    @Param('partName') partName: string,
    @Query('date') date: string,
    @Query('sublot') sublot: string,
    @Body() transfers: unknown,
  ) {
    requireDate(date);
    requireSublot(sublot);
    return this.dpsService.saveTransfers(
      partName,
      date,
      sublot,
      validateTransfers(transfers),
    );
  }

  @Get(':partName/transfers')
  @RequirePermissions('DPS.VIEW')
  async getTransfers(
    @Param('partName') partName: string,
    @Query('date') date: string,
  ) {
    requireDate(date);
    return this.dpsService.getTransfers(partName, date);
  }

  // One RM transfer row, saved right away (source and destination change together)
  @Post(':partName/transfers/rows')
  @RequirePermissions('DPS.EDIT')
  async createTransferRow(
    @Param('partName') partName: string,
    @Query('date') date: string,
    @Query('sublot') sublot: string,
    @Body() body: unknown,
  ) {
    const row = validateTransferRow(body) as Required<
      ReturnType<typeof validateTransferRow>
    >;
    return this.dpsService.mutateTransferRow(partName, {
      kind: 'create',
      date: requireDate(date),
      sublot: requireSublot(sublot),
      row,
    });
  }

  @Put(':partName/transfers/rows/:id')
  @RequirePermissions('DPS.EDIT')
  async updateTransferRow(
    @Param('partName') partName: string,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return this.dpsService.mutateTransferRow(partName, {
      kind: 'update',
      id,
      row: validateTransferRow(body, true),
    });
  }

  @Delete(':partName/transfers/rows/:id')
  @RequirePermissions('DPS.EDIT')
  async deleteTransferRow(
    @Param('partName') partName: string,
    @Param('id') id: string,
  ) {
    return this.dpsService.mutateTransferRow(partName, { kind: 'delete', id });
  }

  // Auto Transfer: move the RM left after the saved allocations to the next production day
  @Post(':partName/transfers/auto-leftover')
  @RequirePermissions('DPS.EDIT')
  async autoTransferLeftover(
    @Param('partName') partName: string,
    @Query('date') date: string,
  ) {
    return this.dpsService.autoTransferLeftover(partName, requireDate(date));
  }

  @Delete(':partName/transfers/auto-leftover')
  @RequirePermissions('DPS.EDIT')
  async clearAutoTransfers(
    @Param('partName') partName: string,
    @Query('date') date: string,
  ) {
    return this.dpsService.clearAutoTransfers(partName, requireDate(date));
  }

  // RM carried in from / sent to the neighbouring production days
  @Get(':partName/transfers/cross-day')
  @RequirePermissions('DPS.VIEW')
  async getCrossDay(
    @Param('partName') partName: string,
    @Query('date') date: string,
  ) {
    const [crossDay, childParts] = await Promise.all([
      this.dpsService.getCrossDay(partName, requireDate(date)),
      // Child parts fed through Toridas: destinations "Part <child>" of the RM Transfer card
      this.dpsService.toridasChildParts(partName),
    ]);
    return { ...crossDay, childParts };
  }
}
