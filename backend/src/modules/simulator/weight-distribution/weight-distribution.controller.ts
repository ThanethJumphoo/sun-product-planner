import {
  Controller,
  Get,
  Post,
  Put,
  Delete,
  Body,
  Param,
  Query,
  ParseIntPipe,
} from '@nestjs/common';
import { WeightDistributionService } from './weight-distribution.service';
import { RequirePermissions } from '../../../core/decorators/require-permissions.decorator';

@Controller('api/v1/weight-distribution')
export class WeightDistributionController {
  constructor(
    private readonly weightDistributionService: WeightDistributionService,
  ) {}

  @Get('parts')
  @RequirePermissions('SIMULATOR.VIEW')
  async getParts() {
    return this.weightDistributionService.findParts();
  }

  @Get()
  @RequirePermissions('SIMULATOR.VIEW')
  async findMatrix(@Query('partName') partName: string) {
    if (!partName) return [];
    return this.weightDistributionService.findMatrixByPart(partName);
  }

  @Post()
  @RequirePermissions('SIMULATOR.EDIT')
  async saveMatrix(@Query('partName') partName: string, @Body() data: any) {
    return this.weightDistributionService.saveMatrix(partName, data.updates);
  }
}
