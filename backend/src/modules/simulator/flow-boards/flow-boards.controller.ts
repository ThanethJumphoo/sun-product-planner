import {
  Controller,
  Get,
  Post,
  Body,
  Param,
  UseGuards,
  ParseIntPipe,
  Put,
  Delete,
  UseInterceptors,
} from '@nestjs/common';
import { CacheInterceptor } from '@nestjs/cache-manager';
import { FlowBoardsService } from './flow-boards.service';
import { JwtAuthGuard } from '../../../core/guards/jwt-auth.guard';
import { RequirePermissions } from '../../../core/decorators/require-permissions.decorator';

@Controller('api/v1/simulator/boards')
@UseGuards(JwtAuthGuard)
export class FlowBoardsController {
  constructor(private readonly flowBoardsService: FlowBoardsService) {}

  @Get('menu')
  @UseInterceptors(CacheInterceptor)
  getMenuStructure() {
    return this.flowBoardsService.getMenuStructure();
  }

  @Get()
  @RequirePermissions('SIMULATOR.VIEW')
  findAll() {
    return this.flowBoardsService.findAll();
  }

  @Get(':id')
  @RequirePermissions('SIMULATOR.VIEW')
  findOne(@Param('id', ParseIntPipe) id: number) {
    return this.flowBoardsService.findOne(id);
  }

  @Post()
  @RequirePermissions('SIMULATOR.EDIT')
  create(@Body() body: { name: string; nodes?: any[]; edges?: any[] }) {
    return this.flowBoardsService.create(body);
  }

  @Put(':id/save')
  @RequirePermissions('SIMULATOR.EDIT')
  saveBoard(
    @Param('id', ParseIntPipe) id: number,
    @Body() body: { name?: string; nodes: any[]; edges: any[] },
  ) {
    return this.flowBoardsService.saveBoard(id, body);
  }

  @Delete(':id')
  @RequirePermissions('SIMULATOR.EDIT')
  remove(@Param('id', ParseIntPipe) id: number) {
    return this.flowBoardsService.remove(id);
  }

  @Put(':id/lock')
  @RequirePermissions('SIMULATOR.EDIT')
  toggleLock(
    @Param('id', ParseIntPipe) id: number,
    @Body('isLocked') isLocked: boolean,
  ) {
    return this.flowBoardsService.toggleLock(id, isLocked);
  }
}
