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
  BadRequestException,
} from '@nestjs/common';
import { PartRmSizesService, SizeMappingInput } from './part-rm-sizes.service';
import { RequirePermissions } from '../../../core/decorators/require-permissions.decorator';

@Controller('api/v1/part-rm-sizes')
export class PartRmSizesController {
  constructor(private readonly service: PartRmSizesService) {}

  @Get()
  @RequirePermissions('SIMULATOR.VIEW')
  async findAll(@Query('partName') partName: string) {
    if (!partName) return [];
    return this.service.findAllByPart(partName);
  }

  /** RM size mapping parent -> this (child) part, e.g. BIL 180Down -> BL 140Down */
  @Get('mapping')
  @RequirePermissions('SIMULATOR.VIEW')
  async getMapping(@Query('partName') partName: string) {
    if (!partName) throw new BadRequestException('partName is required');
    return this.service.getMapping(partName);
  }

  @Put('mapping')
  @RequirePermissions('SIMULATOR.EDIT')
  async saveMapping(
    @Query('partName') partName: string,
    @Body() body: { mappings?: unknown },
  ) {
    if (!partName) throw new BadRequestException('partName is required');
    const mappings: unknown = body?.mappings;
    if (!Array.isArray(mappings)) {
      throw new BadRequestException('mappings must be an array');
    }
    return this.service.saveMapping(partName, mappings as SizeMappingInput[]);
  }

  @Post()
  @RequirePermissions('SIMULATOR.EDIT')
  async create(@Query('partName') partName: string, @Body() data: any) {
    return this.service.create(partName, data);
  }

  @Put(':id')
  @RequirePermissions('SIMULATOR.EDIT')
  async update(@Param('id', ParseIntPipe) id: number, @Body() data: any) {
    return this.service.update(id, data);
  }

  @Delete(':id')
  @RequirePermissions('SIMULATOR.EDIT')
  async remove(@Param('id', ParseIntPipe) id: number) {
    return this.service.remove(id);
  }
}
