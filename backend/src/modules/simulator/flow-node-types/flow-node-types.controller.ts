import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Body,
  Param,
  UseGuards,
  ParseIntPipe,
} from '@nestjs/common';
import { FlowNodeTypesService } from './flow-node-types.service';
import { JwtAuthGuard } from '../../../core/guards/jwt-auth.guard';
import { RequirePermissions } from '../../../core/decorators/require-permissions.decorator';

@Controller('api/v1/simulator/node-types')
@UseGuards(JwtAuthGuard)
export class FlowNodeTypesController {
  constructor(private readonly flowNodeTypesService: FlowNodeTypesService) {}

  @Get()
  @RequirePermissions('SIMULATOR.VIEW')
  findAll() {
    return this.flowNodeTypesService.findAll();
  }

  @Get(':id')
  @RequirePermissions('SIMULATOR.VIEW')
  findOne(@Param('id', ParseIntPipe) id: number) {
    return this.flowNodeTypesService.findOne(id);
  }

  @Post()
  @RequirePermissions('SIMULATOR.EDIT')
  create(@Body() body: { typeCode: string; typeName: string; fields?: any[] }) {
    return this.flowNodeTypesService.create(body);
  }

  @Patch(':id')
  @RequirePermissions('SIMULATOR.EDIT')
  update(
    @Param('id', ParseIntPipe) id: number,
    @Body() body: { typeCode?: string; typeName?: string; fields?: any[] },
  ) {
    return this.flowNodeTypesService.update(id, body);
  }

  @Delete(':id')
  @RequirePermissions('SIMULATOR.EDIT')
  remove(@Param('id', ParseIntPipe) id: number) {
    return this.flowNodeTypesService.remove(id);
  }
}
