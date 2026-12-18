import {
  Controller,
  Post,
  Get,
  Query,
  Body,
  HttpException,
  HttpStatus,
} from '@nestjs/common';
import { ErpItemMasterService } from './erp-item-master.service';
import { ApiTags, ApiOperation } from '@nestjs/swagger';
import { RequirePermissions } from '../../../core/decorators/require-permissions.decorator';

@ApiTags('ERP Item Master')
@Controller('api/v1/erp/item-master')
export class ErpItemMasterController {
  constructor(private readonly erpItemMasterService: ErpItemMasterService) {}

  @Post('sync')
  @RequirePermissions('ERP_SYNC.EDIT')
  @ApiOperation({ summary: 'Sync item master data from Oracle ERP' })
  async syncItems(@Body('itemCodes') itemCodes?: string[]) {
    return this.erpItemMasterService.syncItems(itemCodes);
  }

  @Get()
  @RequirePermissions('ERP_SYNC.VIEW')
  @ApiOperation({ summary: 'Get local synced ERP items' })
  async getLocalItems(@Query() query: any) {
    return this.erpItemMasterService.getLocalItems(query);
  }
}
