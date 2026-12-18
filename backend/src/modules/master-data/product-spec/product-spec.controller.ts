import { Controller, Get, Put, Body, Param, Query, UseGuards } from '@nestjs/common';
import { ProductSpecService } from './product-spec.service';
import { JwtAuthGuard } from '../../../core/guards/jwt-auth.guard';
import { RequirePermissions } from '../../../core/decorators/require-permissions.decorator';

@Controller('api/v1/product-spec')
@UseGuards(JwtAuthGuard)
export class ProductSpecController {
  constructor(private readonly productSpecService: ProductSpecService) {}

  @Get('items')
  @RequirePermissions('PRODUCT_SPEC.VIEW')
  getItemsForPart(
    @Query('partName') partName: string,
    @Query('onlyIcut') onlyIcut?: string,
  ) {
    if (!partName) return [];
    return this.productSpecService.getItemsForPart(partName, onlyIcut === 'true');
  }

  @Get(':itemCode')
  @RequirePermissions('PRODUCT_SPEC.VIEW')
  getSpec(@Param('itemCode') itemCode: string) {
    return this.productSpecService.getSpec(itemCode);
  }

  @Put(':itemCode')
  @RequirePermissions('PRODUCT_SPEC.EDIT')
  saveSpec(@Param('itemCode') itemCode: string, @Body() body: any) {
    return this.productSpecService.saveSpec(itemCode, body);
  }
}
