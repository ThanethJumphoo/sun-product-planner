import { Controller, Get, Put, Body, Param, Query, UseGuards } from '@nestjs/common';
import { OutputRuleInput, ProductSpecService } from './product-spec.service';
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

  /**
   * Co-/By-products each main product of the part yields (Generated Outputs on MPS / DPS).
   * Login only: planners of those screens may not have PRODUCT_SPEC.VIEW.
   */
  @Get('outputs/part/:partName')
  getPartOutputs(@Param('partName') partName: string) {
    return this.productSpecService.getPartOutputs(partName);
  }

  @Get(':itemCode/outputs')
  @RequirePermissions('PRODUCT_SPEC.VIEW')
  getItemOutputs(@Param('itemCode') itemCode: string, @Query('partName') partName: string) {
    return this.productSpecService.getItemOutputs(itemCode, partName);
  }

  @Put(':itemCode/outputs')
  @RequirePermissions('PRODUCT_SPEC.EDIT')
  saveItemOutputs(
    @Param('itemCode') itemCode: string,
    @Body() body: { partName: string; outputs: OutputRuleInput[] },
  ) {
    return this.productSpecService.saveItemOutputs(itemCode, body?.partName, body?.outputs);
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
