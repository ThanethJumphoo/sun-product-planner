import { Controller, Get, Post, Put, Body, Param, UseGuards } from '@nestjs/common';
import { MachineSizingService, SizingGroup } from './machine-sizing.service';
import { JwtAuthGuard } from '../../../core/guards/jwt-auth.guard';
import { RequirePermissions } from '../../../core/decorators/require-permissions.decorator';

@Controller('api/v1/machine-sizing')
@UseGuards(JwtAuthGuard)
export class MachineSizingController {
  constructor(private readonly machineSizingService: MachineSizingService) {}

  @Get(':machineId/:partName')
  @RequirePermissions('MACHINE_SIZING.VIEW')
  async getConfigs(
    @Param('machineId') machineId: string,
    @Param('partName') partName: string,
  ) {
    return this.machineSizingService.getConfigs(machineId, partName);
  }

  @Post(':machineId/:partName')
  @RequirePermissions('MACHINE_SIZING.EDIT')
  async saveConfigs(
    @Param('machineId') machineId: string,
    @Param('partName') partName: string,
    @Body() body: { groups: SizingGroup[] },
  ) {
    return this.machineSizingService.saveConfigs(machineId, partName, body.groups || []);
  }

  @Put(':machineId/:partName')
  @RequirePermissions('MACHINE_SIZING.EDIT')
  async updateConfigs(
    @Param('machineId') machineId: string,
    @Param('partName') partName: string,
    @Body() body: { groups: SizingGroup[] },
  ) {
    return this.machineSizingService.saveConfigs(machineId, partName, body.groups || []);
  }
}
