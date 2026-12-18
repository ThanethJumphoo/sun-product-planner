import {
  Controller,
  Get,
  Post,
  Delete,
  Body,
  Param,
  UseGuards,
  Query,
} from '@nestjs/common';
import { DemandPlanningService } from './demand-planning.service';
import { JwtAuthGuard } from '../../core/guards/jwt-auth.guard';
import { RequirePermissions } from '../../core/decorators/require-permissions.decorator';

@Controller('api/v1/demand-planning')
@UseGuards(JwtAuthGuard)
export class DemandPlanningController {
  constructor(private readonly service: DemandPlanningService) {}

  @Get('system-items')
  @RequirePermissions('DEMAND_PLANNING.VIEW')
  async getSystemItemsWithParts() {
    return this.service.getSystemItemsWithParts();
  }

  @Post('manual-orders/batch-import')
  @RequirePermissions('DEMAND_PLANNING.EDIT')
  async batchImportExcelOrdersGlobal(@Body() payload: any) {
    return this.service.batchImportExcelOrders('All', payload);
  }

  @Get(':partName/sales-orders')
  @RequirePermissions('DEMAND_PLANNING.VIEW')
  async getSalesOrdersForPart(
    @Param('partName') partName: string,
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
    @Query('onlySelected') onlySelected?: string,
    @Query('includeClosed') includeClosed?: string,
  ) {
    return this.service.getSalesOrdersForPart(
      partName,
      startDate,
      endDate,
      onlySelected === 'true',
      includeClosed === 'true',
    );
  }

  @Post(':partName/sales-orders')
  @RequirePermissions('DEMAND_PLANNING.EDIT')
  async saveDemandPlans(
    @Param('partName') partName: string,
    @Body()
    payload: {
      soNumber: string;
      lineNumber: string;
      itemCode: string;
      shipDate: string;
      priority: number;
      planQty: number | null;
    }[],
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
  ) {
    return this.service.saveDemandPlans(partName, payload, {
      startDate,
      endDate,
    });
  }

  /** MPS Demand modal: save the selected lines and remove the deselected ones (nothing else) */
  @Post(':partName/sales-orders/selection')
  @RequirePermissions('DEMAND_PLANNING.EDIT')
  async saveDemandSelection(
    @Param('partName') partName: string,
    @Body() body: Parameters<DemandPlanningService['saveDemandSelection']>[1],
  ) {
    return this.service.saveDemandSelection(partName, body);
  }

  @Delete(':partName/sales-orders')
  @RequirePermissions('DEMAND_PLANNING.EDIT')
  async clearDemandPlans(
    @Param('partName') partName: string,
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
  ) {
    return this.service.clearDemandPlans(partName, startDate, endDate);
  }

  @Post(':partName/manual-orders')
  @RequirePermissions('DEMAND_PLANNING.EDIT')
  async createManualOrder(
    @Param('partName') partName: string,
    @Body() payload: any,
  ) {
    return this.service.createManualOrder(partName, payload);
  }

  @Post(':partName/manual-orders/batch-import')
  @RequirePermissions('DEMAND_PLANNING.EDIT')
  async batchImportExcelOrders(
    @Param('partName') partName: string,
    @Body() payload: any,
  ) {
    return this.service.batchImportExcelOrders(partName, payload);
  }

  @Delete(':partName/manual-orders/:soNumber')
  @RequirePermissions('DEMAND_PLANNING.EDIT')
  async deleteManualOrder(
    @Param('partName') partName: string,
    @Param('soNumber') soNumber: string,
  ) {
    return this.service.deleteManualOrder(partName, soNumber);
  }
  @Get(':partName/sales-orders/:soNumber/items/:itemCode/splits')
  @RequirePermissions('DEMAND_PLANNING.VIEW')
  async getSplitsForSalesOrder(
    @Param('partName') partName: string,
    @Param('soNumber') soNumber: string,
    @Param('itemCode') itemCode: string,
  ) {
    return this.service.getSplitsForSalesOrder(partName, soNumber, itemCode);
  }

  @Get(':partName/daily-plans')
  @RequirePermissions('DEMAND_PLANNING.VIEW')
  async getDailyProductionPlans(
    @Param('partName') partName: string,
    @Query('startDate') startDate: string,
    @Query('endDate') endDate: string,
  ) {
    return this.service.getDailyProductionPlans(partName, startDate, endDate);
  }

  @Post(':partName/daily-plans')
  @RequirePermissions('DEMAND_PLANNING.EDIT')
  async saveDailyProductionPlan(
    @Param('partName') partName: string,
    @Body()
    payload: {
      planDate: string;
      soNumber: string;
      lineNumber: string;
      itemCode: string;
      plannedQty: number;
      allocatedRmSize?: string | null;
      rmSource?: string | null;
      splitIndex?: number;
    }[],
  ) {
    return this.service.saveDailyProductionPlan(partName, payload);
  }
}
