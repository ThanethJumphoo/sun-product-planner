import { Body, Controller, Get, Post, Put, Req } from '@nestjs/common';
import { RequirePermissions } from '../../core/decorators/require-permissions.decorator';
import { OracleConnectionConfig, OracleService } from './oracle.service';

/** Oracle EBS connection settings (Settings > ERP Integration). */
@Controller('api/v1/oracle/connection')
export class OracleController {
  constructor(private readonly oracle: OracleService) {}

  @Get()
  @RequirePermissions('SYSTEM_SETTING.VIEW')
  getConnection() {
    return this.oracle.getConnectionInfo();
  }

  @Post('test')
  @RequirePermissions('SYSTEM_SETTING.EDIT')
  testConnection(@Body() body: Partial<OracleConnectionConfig>) {
    return this.oracle.testConnection(body || {});
  }

  @Put()
  @RequirePermissions('SYSTEM_SETTING.EDIT')
  updateConnection(
    @Body() body: Partial<OracleConnectionConfig>,
    @Req() req: { user?: { id?: number } },
  ) {
    return this.oracle.updateConnection(body || {}, req.user?.id);
  }
}
