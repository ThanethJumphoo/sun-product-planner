import {
  Controller,
  Get,
  Post,
  Put,
  Delete,
  Body,
  Param,
  ParseIntPipe,
} from '@nestjs/common';
import { ChickenWeightsService } from './chicken-weights.service';
import { RequirePermissions } from '../../../core/decorators/require-permissions.decorator';

@Controller('api/v1/chicken-weights')
export class ChickenWeightsController {
  constructor(private readonly service: ChickenWeightsService) {}

  @Get()
  @RequirePermissions('SIMULATOR.VIEW')
  async findAll() {
    return this.service.findAll();
  }

  @Post()
  @RequirePermissions('SIMULATOR.EDIT')
  async create(@Body() data: any) {
    return this.service.create(data);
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
