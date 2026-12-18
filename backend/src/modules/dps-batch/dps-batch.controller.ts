import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Param,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import { RequirePermissions } from '../../core/decorators/require-permissions.decorator';
import { requireDate } from '../dps/dps.validation';
import { BatchLineInput, DpsBatchService } from './dps-batch.service';

// Opening batches is allowed for everyone who can see DPS for now.
// To restrict it later, switch the POST endpoints to 'DPS_BATCH.CREATE' (already in the permission catalog).
const BATCH_CREATE_PERMISSION = 'DPS.VIEW';

function parseLines(body: unknown): BatchLineInput[] {
  const lines = (body as { lines?: unknown })?.lines;
  if (!Array.isArray(lines) || lines.length === 0) {
    throw new BadRequestException(
      'กรุณาเลือกสินค้าที่จะเปิด Batch อย่างน้อย 1 รายการ',
    );
  }
  const text = (v: unknown) =>
    typeof v === 'string' || typeof v === 'number' ? String(v).trim() : '';
  return lines.map((raw: unknown, i: number) => {
    const l = (raw && typeof raw === 'object' ? raw : {}) as Record<
      string,
      unknown
    >;
    const itemCode = text(l.itemCode);
    const recipeNo = text(l.recipeNo);
    const recipeVersion = text(l.recipeVersion);
    if (!itemCode)
      throw new BadRequestException(`แถวที่ ${i + 1}: ต้องระบุ Item Code`);
    if (!recipeNo || !recipeVersion) {
      throw new BadRequestException(
        `สินค้า ${itemCode}: กรุณาเลือก Recipe และ Version`,
      );
    }
    if (!/^\d+$/.test(recipeVersion)) {
      throw new BadRequestException(
        `สินค้า ${itemCode}: Recipe Version ต้องเป็นตัวเลข`,
      );
    }
    return { itemCode, recipeNo, recipeVersion };
  });
}

@Controller('api/v1/dps')
export class DpsBatchController {
  constructor(private readonly service: DpsBatchService) {}

  @Get(':partName/batch/candidates')
  @RequirePermissions('DPS.VIEW')
  getCandidates(
    @Param('partName') partName: string,
    @Query('date') date: string,
  ) {
    return this.service.getCandidates(partName, requireDate(date));
  }

  @Get(':partName/batch/recipes')
  @RequirePermissions('DPS.VIEW')
  getRecipes(@Query('itemCodes') itemCodes: string) {
    const codes = String(itemCodes || '')
      .split(',')
      .map((c) => c.trim())
      .filter(Boolean);
    if (codes.length === 0) throw new BadRequestException('ต้องระบุ itemCodes');
    if (codes.length > 200)
      throw new BadRequestException('ระบุ itemCodes ได้ไม่เกิน 200 รายการ');
    return this.service.getRecipes(codes);
  }

  @Get(':partName/batch')
  @RequirePermissions('DPS.VIEW')
  getHistory(@Param('partName') partName: string, @Query('date') date: string) {
    return this.service.getHistory(partName, requireDate(date));
  }

  @Post(':partName/batch')
  @RequirePermissions(BATCH_CREATE_PERMISSION)
  createBatches(
    @Param('partName') partName: string,
    @Query('date') date: string,
    @Body() body: unknown,
    @Req() req: { user?: { id?: number; username?: string } },
  ) {
    return this.service.createBatches(
      partName,
      requireDate(date),
      parseLines(body),
      {
        id: req.user?.id,
        username: req.user?.username,
      },
    );
  }

  @Post(':partName/batch/:requestId/refresh')
  @RequirePermissions(BATCH_CREATE_PERMISSION)
  refresh(@Param('requestId') requestId: string) {
    return this.service.refreshRequest(requestId);
  }
}
