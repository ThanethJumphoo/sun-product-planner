import {
  Controller,
  Get,
  Post,
  Put,
  Patch,
  Delete,
  Body,
  Param,
  UseGuards,
  ParseIntPipe,
  Query,
} from '@nestjs/common';
import { RolesService } from './roles.service';
import { JwtAuthGuard } from '../../../core/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../../core/guards/permissions.guard';
import { RequirePermissions } from '../../../core/decorators/require-permissions.decorator';

@Controller('api/v1/roles')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class RolesController {
  constructor(private readonly rolesService: RolesService) {}

  @Get()
  @RequirePermissions('ROLE.VIEW')
  findAll(
    @Query()
    query: {
      search?: string;
      status?: string;
      page?: string;
      limit?: string;
      sortBy?: string;
      sortOrder?: string;
    },
  ) {
    return this.rolesService.findAll({
      search: query.search,
      status: query.status,
      page: query.page ? parseInt(query.page) : undefined,
      limit: query.limit ? parseInt(query.limit) : undefined,
      sortBy: query.sortBy,
      sortOrder: query.sortOrder,
    });
  }

  @Get(':id')
  @RequirePermissions('ROLE.VIEW')
  findOne(@Param('id', ParseIntPipe) id: number) {
    return this.rolesService.findOne(id);
  }

  @Get(':id/users')
  @RequirePermissions('ROLE.VIEW')
  getRoleUsers(@Param('id', ParseIntPipe) id: number) {
    return this.rolesService.getRoleUsers(id);
  }

  @Post()
  @RequirePermissions('ROLE.CREATE')
  create(
    @Body()
    body: {
      roleCode: string;
      roleName: string;
      description?: string;
      status?: string;
      permissions?: number[];
    },
  ) {
    return this.rolesService.create(body);
  }

  @Put(':id')
  @RequirePermissions('ROLE.EDIT')
  replace(
    @Param('id', ParseIntPipe) id: number,
    @Body()
    body: {
      roleCode?: string;
      roleName?: string;
      description?: string;
      status?: string;
      permissions?: number[];
    },
  ) {
    return this.rolesService.update(id, body);
  }

  @Patch(':id')
  @RequirePermissions('ROLE.EDIT')
  update(
    @Param('id', ParseIntPipe) id: number,
    @Body()
    body: {
      roleCode?: string;
      roleName?: string;
      description?: string;
      status?: string;
      permissions?: number[];
    },
  ) {
    return this.rolesService.update(id, body);
  }

  @Patch(':id/status')
  @RequirePermissions('ROLE.EDIT')
  updateStatus(
    @Param('id', ParseIntPipe) id: number,
    @Body() body: { status: string },
  ) {
    return this.rolesService.updateStatus(id, body.status);
  }

  @Delete(':id')
  @RequirePermissions('ROLE.EDIT')
  remove(@Param('id', ParseIntPipe) id: number) {
    return this.rolesService.remove(id);
  }

  @Post(':id/permissions')
  @RequirePermissions('ROLE.EDIT')
  assignPermissions(
    @Param('id', ParseIntPipe) id: number,
    @Body() body: { permissionIds: number[] },
  ) {
    return this.rolesService.assignPermissions(id, body.permissionIds);
  }
}
