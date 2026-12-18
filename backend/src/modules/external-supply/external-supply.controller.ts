import {
  Controller,
  Get,
  Post,
  Put,
  Delete,
  Param,
  Body,
  Query,
} from '@nestjs/common';
import {
  ExternalSupplyService,
  CreateExternalSupplyDto,
  UpdateExternalSupplyDto,
} from './external-supply.service';
import { RequirePermissions } from '../../core/decorators/require-permissions.decorator';

@Controller('api/v1/external-supply')
export class ExternalSupplyController {
  constructor(private readonly externalSupplyService: ExternalSupplyService) {}

  @Get('record/:id/impact')
  @RequirePermissions('EXTERNAL_SUPPLY.VIEW')
  async getSupplyImpact(@Param('id') id: string) {
    return this.externalSupplyService.getSupplyImpact(id);
  }

  @Get(':partName')
  @RequirePermissions('EXTERNAL_SUPPLY.VIEW')
  async getExternalSupply(
    @Param('partName') partName: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
  ) {
    return this.externalSupplyService.getExternalSupplyForPart(partName, {
      from,
      to,
    });
  }

  @Post(':partName')
  @RequirePermissions('EXTERNAL_SUPPLY.EDIT')
  async createExternalSupply(
    @Param('partName') partName: string,
    @Body() dto: CreateExternalSupplyDto,
  ) {
    return this.externalSupplyService.createExternalSupply(partName, dto);
  }

  @Post(':partName/batch')
  @RequirePermissions('EXTERNAL_SUPPLY.EDIT')
  async batchSaveSupplies(
    @Param('partName') partName: string,
    @Body() supplies: unknown[],
  ) {
    return this.externalSupplyService.batchSaveSupplies(partName, supplies);
  }

  @Put(':id')
  @RequirePermissions('EXTERNAL_SUPPLY.EDIT')
  async updateExternalSupply(
    @Param('id') id: string,
    @Body() dto: UpdateExternalSupplyDto,
  ) {
    return this.externalSupplyService.updateExternalSupply(id, dto);
  }

  @Delete(':id')
  @RequirePermissions('EXTERNAL_SUPPLY.EDIT')
  async deleteExternalSupply(@Param('id') id: string) {
    return this.externalSupplyService.deleteExternalSupply(id);
  }
}
