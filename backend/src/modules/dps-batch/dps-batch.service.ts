import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import * as oracledb from 'oracledb';
import { Prisma } from '@prisma/client';
import prisma from '../../lib/prisma';
import { OracleService } from '../oracle/oracle.service';
import { SystemSettingsService } from '../system-settings/system-settings.service';
import { CREATE_BATCH_PLSQL } from './create-batch.plsql';

/**
 * DPS Auto Create Batch: opens Oracle EBS (OPM) batches for the items produced on a DPS day.
 * - One batch per recipe per part per day (items sharing a recipe share the batch).
 * - An item never gets a second batch on the same day (retry only after an error).
 * - Only the batch is opened; the quantity is entered at the shop floor.
 */

export interface BatchLineInput {
  itemCode: string;
  recipeNo: string;
  recipeVersion: string;
}

export interface ErpRecipe {
  recipeId: number;
  recipeNo: string;
  recipeVersion: string;
  description: string;
  /** 1 = item is the product of the formula, -1 ingredient, 2 by-product */
  lineType: number;
  /** Has a validity rule the batch script can use (RECIPE_USE 0, PREFERENCE 1, no END_DATE) */
  hasValidityRule: boolean;
}

// Rows returned by Oracle (OUT_FORMAT_OBJECT)
interface RecipeRow {
  RECIPE_ID: number;
  RECIPE_NO: string;
  RECIPE_VERSION: number | string;
  RECIPE_DESCRIPTION: string | null;
  INVENTORY_ITEM_ID: number | string;
  LINE_TYPE: number;
  HAS_VALIDITY_RULE: 'Y' | 'N';
}
interface BatchHeaderRow {
  BATCH_NO: string | null;
  RECIPE_NO: string;
  RECIPE_VERSION: number | string;
}
interface BatchInfRow {
  RECIPE_NO: string;
  RECIPE_VERSION: number | string;
  FLAG: string;
  ERROR_MSG: string | null;
}

interface ErpBatchConfig {
  enabled: boolean;
  userId: string;
  respId: string;
  respApplId: string;
  orgCode: string;
  recipeOwnerOrgId: number;
}

// Settings (category ERP_BATCH); defaults are the values used by the old sun-planner
const SETTING_DEFAULTS: Record<string, string> = {
  erp_batch_enabled: 'true',
  erp_batch_user_id: '1228',
  erp_batch_resp_id: '51637',
  erp_batch_resp_appl_id: '552',
  erp_batch_org_code: 'PRD',
  erp_recipe_owner_org_id: '122',
};

const ACTIVE_STATUSES = ['SUCCESS', 'PENDING'];

@Injectable()
export class DpsBatchService {
  private readonly logger = new Logger(DpsBatchService.name);

  constructor(
    private readonly oracle: OracleService,
    private readonly settings: SystemSettingsService,
  ) {}

  private async loadConfig(): Promise<ErpBatchConfig> {
    const get = (key: string) =>
      this.settings.getSettingByKey(key, SETTING_DEFAULTS[key]);
    const [enabled, userId, respId, respApplId, orgCode, ownerOrg] =
      await Promise.all([
        get('erp_batch_enabled'),
        get('erp_batch_user_id'),
        get('erp_batch_resp_id'),
        get('erp_batch_resp_appl_id'),
        get('erp_batch_org_code'),
        get('erp_recipe_owner_org_id'),
      ]);
    return {
      enabled: String(enabled).toLowerCase() !== 'false',
      userId,
      respId,
      respApplId,
      orgCode,
      recipeOwnerOrgId: Number(ownerOrg) || 122,
    };
  }

  /** Products allocated in the DPS sublots of the day, one row per item, with batch status. */
  async getCandidates(partName: string, dateStr: string) {
    const planDate = new Date(dateStr);
    const [allocations, lines, config] = await Promise.all([
      prisma.dpsDemandTransaction.findMany({
        where: {
          partName,
          planDate,
          sublot: { not: 'GLOBAL' },
          plannedQty: { gt: 0 },
        },
      }),
      prisma.dpsBatchRequestLine.findMany({
        where: { partName, planDate },
        orderBy: { createdAt: 'desc' },
      }),
      this.loadConfig(),
    ]);

    const itemCodes = Array.from(new Set(allocations.map((a) => a.itemCode)));
    const specs = itemCodes.length
      ? await prisma.productSpec.findMany({
          where: { erpItemCode: { in: itemCodes } },
          select: {
            erpItemCode: true,
            itemCategory: true,
            defaultRecipeNo: true,
            defaultRecipeVersion: true,
          },
        })
      : [];
    const specMap = new Map(specs.map((s) => [s.erpItemCode, s]));

    const items = new Map<
      string,
      {
        itemCode: string;
        itemName: string;
        plannedQty: number;
        sublots: Set<string>;
      }
    >();
    for (const a of allocations) {
      const category = (
        a.itemCategory ||
        specMap.get(a.itemCode)?.itemCategory ||
        'product'
      ).toLowerCase();
      // Batches are opened from the main product's recipe; co-/by-products are recorded in it
      if (category !== 'product') continue;
      const entry = items.get(a.itemCode) ?? {
        itemCode: a.itemCode,
        itemName: a.itemName || '',
        plannedQty: 0,
        sublots: new Set<string>(),
      };
      entry.plannedQty += Number(a.plannedQty);
      entry.sublots.add(a.sublot);
      if (!entry.itemName && a.itemName) entry.itemName = a.itemName;
      items.set(a.itemCode, entry);
    }

    // Latest line per item (lines are ordered newest first)
    const latestLine = new Map<string, (typeof lines)[number]>();
    for (const l of lines) {
      if (!latestLine.has(l.itemCode)) latestLine.set(l.itemCode, l);
    }

    return {
      enabled: config.enabled,
      items: Array.from(items.values())
        .sort((a, b) => a.itemCode.localeCompare(b.itemCode))
        .map((it) => {
          const spec = specMap.get(it.itemCode);
          const line = latestLine.get(it.itemCode);
          return {
            itemCode: it.itemCode,
            itemName: it.itemName,
            plannedQty: Number(it.plannedQty.toFixed(2)),
            sublots: Array.from(it.sublots).sort((a, b) =>
              a.localeCompare(b, undefined, { numeric: true }),
            ),
            defaultRecipeNo: spec?.defaultRecipeNo ?? null,
            defaultRecipeVersion: spec?.defaultRecipeVersion ?? null,
            batch: line
              ? {
                  status: line.status,
                  batchNo: line.batchNo,
                  recipeNo: line.recipeNo,
                  recipeVersion: line.recipeVersion,
                  errorMsg: line.errorMsg,
                  sentAt: line.createdAt,
                }
              : null,
          };
        }),
    };
  }

  /**
   * Active recipes of the items from Oracle EBS. Recipes where the item is the product
   * (LINE_TYPE = 1) are returned; when an item has none, its other recipes are returned so the
   * screen can show why (lineType tells the role of the item in that formula).
   */
  async getRecipes(itemCodes: string[]): Promise<Record<string, ErpRecipe[]>> {
    const codes = Array.from(
      new Set(itemCodes.map((c) => c.trim()).filter(Boolean)),
    );
    const result: Record<string, ErpRecipe[]> = {};
    codes.forEach((c) => (result[c] = []));
    if (codes.length === 0) return result;

    const erpItems = await prisma.erpItemMaster.findMany({
      where: { erpItemCode: { in: codes } },
      select: { erpItemCode: true, erpItemId: true },
    });
    const codeById = new Map(
      erpItems.map((i) => [String(i.erpItemId), i.erpItemCode]),
    );
    if (erpItems.length === 0) return result;

    const config = await this.loadConfig();
    const ids = erpItems
      .map((i) => Number(i.erpItemId))
      .filter((n) => Number.isFinite(n));
    const all: Array<ErpRecipe & { itemCode: string }> = [];

    for (let i = 0; i < ids.length; i += 500) {
      const chunk = ids.slice(i, i + 500);
      const binds: Record<string, number> = {
        ownerOrg: config.recipeOwnerOrgId,
      };
      const placeholders = chunk.map((id, j) => {
        binds[`id${j}`] = id;
        return `:id${j}`;
      });
      const sql = `
        SELECT DISTINCT
               RCP.RECIPE_ID,
               RCP.RECIPE_NO,
               RCP.RECIPE_VERSION,
               RCP.RECIPE_DESCRIPTION,
               FDTL.INVENTORY_ITEM_ID,
               FDTL.LINE_TYPE,
               CASE WHEN EXISTS (
                      SELECT 1 FROM GMD_RECIPE_VALIDITY_RULES V
                      WHERE V.RECIPE_ID = RCP.RECIPE_ID
                        AND V.RECIPE_USE = '0'
                        AND V.PREFERENCE = '1'
                        AND V.END_DATE IS NULL)
                    THEN 'Y' ELSE 'N' END AS HAS_VALIDITY_RULE
        FROM   GMD_RECIPES RCP
        JOIN   FM_FORM_MST FHDR ON FHDR.FORMULA_ID = RCP.FORMULA_ID
        JOIN   FM_MATL_DTL FDTL ON FDTL.FORMULA_ID = FHDR.FORMULA_ID
        WHERE  RCP.OWNER_ORGANIZATION_ID = :ownerOrg
        AND    RCP.RECIPE_STATUS = 700
        AND    FHDR.FORMULA_STATUS = 700
        AND    FDTL.INVENTORY_ITEM_ID IN (${placeholders.join(', ')})
        ORDER  BY RCP.RECIPE_NO, RCP.RECIPE_VERSION DESC`;
      const rows = await this.oracle.executeQuery<RecipeRow>(sql, binds);
      for (const r of rows) {
        const itemCode = codeById.get(String(r.INVENTORY_ITEM_ID));
        if (!itemCode) continue;
        all.push({
          itemCode,
          recipeId: Number(r.RECIPE_ID),
          recipeNo: String(r.RECIPE_NO),
          recipeVersion: String(r.RECIPE_VERSION),
          description: r.RECIPE_DESCRIPTION || '',
          lineType: Number(r.LINE_TYPE),
          hasValidityRule: r.HAS_VALIDITY_RULE === 'Y',
        });
      }
    }

    for (const code of codes) {
      const mine = all.filter((r) => r.itemCode === code);
      const asProduct = mine.filter((r) => r.lineType === 1);
      const list = asProduct.length > 0 ? asProduct : mine;
      // One entry per recipe/version (an item can appear on several lines of one formula)
      const seen = new Set<string>();
      result[code] = list
        .filter((r) => {
          const key = `${r.recipeNo}|${r.recipeVersion}`;
          if (seen.has(key)) return false;
          seen.add(key);
          return true;
        })
        .map((r) => ({
          recipeId: r.recipeId,
          recipeNo: r.recipeNo,
          recipeVersion: r.recipeVersion,
          description: r.description,
          lineType: r.lineType,
          hasValidityRule: r.hasValidityRule,
        }));
    }
    return result;
  }

  async getHistory(partName: string, dateStr: string) {
    return prisma.dpsBatchRequest.findMany({
      where: { partName, planDate: new Date(dateStr) },
      include: { lines: { orderBy: { itemCode: 'asc' } } },
      orderBy: { createdAt: 'desc' },
    });
  }

  private batchPrefix(partName: string, dateStr: string) {
    const part =
      partName
        .trim()
        .toUpperCase()
        .replace(/[^A-Z0-9]+/g, '_') || 'PART';
    return `DPS-${part}-${dateStr.replace(/-/g, '')}-`;
  }

  private static seqOf(
    name: string | null | undefined,
    prefix: string,
  ): number {
    if (!name || !name.startsWith(prefix)) return 0;
    const n = parseInt(name.slice(prefix.length), 10);
    return Number.isFinite(n) ? n : 0;
  }

  /** Open batches in Oracle EBS for the selected items of a DPS day. */
  async createBatches(
    partName: string,
    dateStr: string,
    input: BatchLineInput[],
    user: { id?: number; username?: string },
  ) {
    const config = await this.loadConfig();
    if (!config.enabled) {
      throw new BadRequestException(
        'ฟีเจอร์ Auto Create Batch ถูกปิดอยู่ (System Settings: erp_batch_enabled)',
      );
    }
    const planDate = new Date(dateStr);

    // One line per item
    const byItem = new Map<string, BatchLineInput>();
    for (const l of input)
      byItem.set(l.itemCode.trim(), {
        itemCode: l.itemCode.trim(),
        recipeNo: String(l.recipeNo).trim(),
        recipeVersion: String(l.recipeVersion).trim(),
      });
    const requested = Array.from(byItem.values());

    // Items must be products allocated in DPS on that day
    const { items } = await this.getCandidates(partName, dateStr);
    const candidateMap = new Map(items.map((i) => [i.itemCode, i]));
    const notInDps = requested
      .filter((l) => !candidateMap.has(l.itemCode))
      .map((l) => l.itemCode);
    if (notInDps.length > 0) {
      throw new BadRequestException(
        `สินค้า ${notInDps.join(', ')} ไม่มียอดผลิต (Product) ใน DPS ของวันที่ ${dateStr} — กรุณาบันทึก Allocation ก่อน`,
      );
    }

    const prefix = this.batchPrefix(partName, dateStr);
    const oracleMax = await this.oracle
      .executeQuery<{
        MAX_BATCH: string | null;
      }>(
        `SELECT MAX(BATCH_NAME) AS MAX_BATCH FROM SG_GME_BATCH_INF WHERE BATCH_NAME LIKE :prefix`,
        { prefix: `${prefix}%` },
      )
      .then((rows) => DpsBatchService.seqOf(rows?.[0]?.MAX_BATCH, prefix));

    // Reserve the batch name and the items atomically (no item gets two batches on a day)
    let request: Prisma.DpsBatchRequestGetPayload<{
      include: { lines: true };
    }> | null = null;
    for (let attempt = 0; attempt < 3 && !request; attempt++) {
      try {
        request = await prisma.$transaction(
          async (tx) => {
            const existing = await tx.dpsBatchRequestLine.findMany({
              where: { partName, planDate, status: { in: ACTIVE_STATUSES } },
              select: {
                itemCode: true,
                recipeNo: true,
                recipeVersion: true,
                status: true,
                batchNo: true,
              },
            });
            const taken = requested.filter((l) =>
              existing.some((e) => e.itemCode === l.itemCode),
            );
            if (taken.length > 0) {
              throw new BadRequestException(
                `สินค้า ${taken.map((t) => t.itemCode).join(', ')} เปิด Batch ของวันที่ ${dateStr} ไปแล้ว (1 สินค้าเปิดได้ 1 Batch ต่อวัน)`,
              );
            }

            const localNames = await tx.dpsBatchRequest.findMany({
              where: { batchName: { startsWith: prefix } },
              select: { batchName: true },
            });
            const localMax = Math.max(
              0,
              ...localNames.map((r) =>
                DpsBatchService.seqOf(r.batchName, prefix),
              ),
            );
            const seq = Math.max(localMax, oracleMax) + 1;
            const batchName = `${prefix}${String(seq).padStart(2, '0')}`;

            // A recipe that already has a successful batch today is reused for new items
            const recipeBatch = new Map<string, string | null>();
            for (const e of existing) {
              if (e.status === 'SUCCESS')
                recipeBatch.set(`${e.recipeNo}|${e.recipeVersion}`, e.batchNo);
            }

            return tx.dpsBatchRequest.create({
              data: {
                partName,
                planDate,
                batchName,
                status: 'SENDING',
                requestedBy: typeof user.id === 'number' ? user.id : null,
                requestedByName: user.username ?? null,
                lines: {
                  create: requested.map((l) => {
                    const c = candidateMap.get(l.itemCode)!;
                    const reuse = recipeBatch.get(
                      `${l.recipeNo}|${l.recipeVersion}`,
                    );
                    return {
                      partName,
                      planDate,
                      itemCode: l.itemCode,
                      itemName: c.itemName || null,
                      plannedQty: c.plannedQty,
                      recipeNo: l.recipeNo,
                      recipeVersion: l.recipeVersion,
                      status: reuse !== undefined ? 'SUCCESS' : 'PENDING',
                      batchNo: reuse ?? null,
                      errorMsg:
                        reuse !== undefined
                          ? 'ใช้ Batch เดิมของ Recipe นี้ (เปิดไว้แล้ววันนี้)'
                          : null,
                    };
                  }),
                },
              },
              include: { lines: true },
            });
          },
          { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
        );
      } catch (err) {
        // Batch name clash with a parallel request: try the next number
        if (
          err instanceof Prisma.PrismaClientKnownRequestError &&
          err.code === 'P2002' &&
          attempt < 2
        )
          continue;
        throw err;
      }
    }
    if (!request)
      throw new BadRequestException('ไม่สามารถจองชื่อ Batch ได้ กรุณาลองใหม่');

    const pending = request.lines.filter((l) => l.status === 'PENDING');
    const recipes = Array.from(
      new Map(
        pending.map((l) => [`${l.recipeNo}|${l.recipeVersion}`, l]),
      ).values(),
    );

    let retcode: string | null = null;
    let errbuf: string | null = null;
    const results = new Map<
      string,
      {
        status: 'SUCCESS' | 'ERROR';
        batchNo: string | null;
        errorMsg: string | null;
      }
    >();

    if (recipes.length > 0) {
      try {
        const out = await this.runOracleBatch(
          request.batchName,
          dateStr,
          recipes,
          config,
        );
        retcode = out.retcode;
        errbuf = out.errbuf;
        out.results.forEach((v, k) => results.set(k, v));
      } catch (err: unknown) {
        this.logger.error(`Auto batch ${request.batchName} failed`, err);
        errbuf = (err instanceof Error ? err.message : String(err)).slice(
          0,
          2000,
        );
        retcode = '2';
        for (const r of recipes) {
          results.set(`${r.recipeNo}|${r.recipeVersion}`, {
            status: 'ERROR',
            batchNo: null,
            errorMsg: `เชื่อมต่อ/ส่งข้อมูลไป Oracle ไม่สำเร็จ: ${errbuf}`,
          });
        }
      }
    }

    // Save the result per item
    await prisma.$transaction(
      pending.map((l) => {
        const r = results.get(`${l.recipeNo}|${l.recipeVersion}`) ?? {
          status: 'ERROR' as const,
          batchNo: null,
          errorMsg: 'ไม่ได้รับผลจาก Oracle',
        };
        return prisma.dpsBatchRequestLine.update({
          where: { id: l.id },
          data: { status: r.status, batchNo: r.batchNo, errorMsg: r.errorMsg },
        });
      }),
    );

    const finalLines = await prisma.dpsBatchRequestLine.findMany({
      where: { requestId: request.id },
      orderBy: { itemCode: 'asc' },
    });
    const okCount = finalLines.filter((l) => l.status === 'SUCCESS').length;
    const status =
      okCount === finalLines.length
        ? 'DONE'
        : okCount === 0
          ? 'FAILED'
          : 'PARTIAL';
    await prisma.dpsBatchRequest.update({
      where: { id: request.id },
      data: { status, retcode, errbuf },
    });

    // Remember the recipe that worked for next time
    for (const l of finalLines.filter((x) => x.status === 'SUCCESS')) {
      await prisma.productSpec.updateMany({
        where: { erpItemCode: l.itemCode },
        data: {
          defaultRecipeNo: l.recipeNo,
          defaultRecipeVersion: l.recipeVersion,
        },
      });
    }

    return {
      id: request.id,
      batchName: request.batchName,
      status,
      retcode,
      errbuf,
      lines: finalLines,
    };
  }

  /** Insert the recipes into SG_GME_BATCH_INF, run the EBS batch API, read the result per recipe. */
  private async runOracleBatch(
    batchName: string,
    dateStr: string,
    recipes: Array<{ recipeNo: string; recipeVersion: string }>,
    config: ErpBatchConfig,
  ) {
    return this.oracle.withConnection(async (conn) => {
      for (const r of recipes) {
        await conn.execute(
          `INSERT INTO SG_GME_BATCH_INF (RECIPE_NO, RECIPE_VERSION, FLAG, BATCH_NAME)
           VALUES (:recipeNo, :recipeVersion, 'N', :batchName)`,
          {
            recipeNo: r.recipeNo,
            recipeVersion: Number(r.recipeVersion),
            batchName,
          },
          { autoCommit: false },
        );
      }
      await conn.commit();

      const plsql = await conn.execute(
        CREATE_BATCH_PLSQL,
        {
          user_id: config.userId,
          resp_id: config.respId,
          resp_appl_id: config.respApplId,
          org_code: config.orgCode,
          plan_start_date: `${dateStr.replace(/-/g, '/')} 00:00:00`,
          batch_name: batchName,
          x_retcode: {
            dir: oracledb.BIND_OUT,
            type: oracledb.STRING,
            maxSize: 10,
          },
          x_errbuf: {
            dir: oracledb.BIND_OUT,
            type: oracledb.STRING,
            maxSize: 2000,
          },
        },
        { autoCommit: true },
      );
      const outBinds = (plsql.outBinds || {}) as {
        x_retcode?: string;
        x_errbuf?: string;
      };
      const retcode = outBinds.x_retcode ?? null;
      const errbuf = outBinds.x_errbuf ?? null;
      this.logger.log(
        `Auto batch ${batchName}: retcode=${retcode} errbuf=${errbuf}`,
      );

      const results = await this.readOracleResults(
        conn,
        batchName,
        recipes,
        errbuf,
      );
      return { retcode, errbuf, results };
    });
  }

  /** Result per recipe of one batch name, read from GME_BATCH_HEADER and SG_GME_BATCH_INF. */
  private async readOracleResults(
    conn: oracledb.Connection,
    batchName: string,
    recipes: Array<{ recipeNo: string; recipeVersion: string }>,
    errbuf: string | null,
  ) {
    const created = await conn.execute<BatchHeaderRow>(
      `SELECT h.BATCH_NO, r.RECIPE_NO, r.RECIPE_VERSION
       FROM GME_BATCH_HEADER h
       JOIN GMD_RECIPE_VALIDITY_RULES v ON h.RECIPE_VALIDITY_RULE_ID = v.RECIPE_VALIDITY_RULE_ID
       JOIN GMD_RECIPES r ON v.RECIPE_ID = r.RECIPE_ID
       WHERE h.ATTRIBUTE2 = :batchName`,
      { batchName },
      { outFormat: oracledb.OUT_FORMAT_OBJECT },
    );
    const inf = await conn.execute<BatchInfRow>(
      `SELECT RECIPE_NO, RECIPE_VERSION, FLAG, ERROR_MSG
       FROM SG_GME_BATCH_INF WHERE BATCH_NAME = :batchName`,
      { batchName },
      { outFormat: oracledb.OUT_FORMAT_OBJECT },
    );

    const results = new Map<
      string,
      {
        status: 'SUCCESS' | 'ERROR';
        batchNo: string | null;
        errorMsg: string | null;
      }
    >();
    for (const r of recipes) {
      const key = `${r.recipeNo}|${r.recipeVersion}`;
      const sameRecipe = (row: {
        RECIPE_NO: string;
        RECIPE_VERSION: number | string;
      }) =>
        String(row.RECIPE_NO) === r.recipeNo &&
        Number(row.RECIPE_VERSION) === Number(r.recipeVersion);
      const header = (created.rows || []).find(sameRecipe);
      const infRow = (inf.rows || []).find(sameRecipe);
      if (header?.BATCH_NO) {
        results.set(key, {
          status: 'SUCCESS',
          batchNo: String(header.BATCH_NO),
          errorMsg: null,
        });
      } else if (infRow?.FLAG === 'Y') {
        results.set(key, {
          status: 'SUCCESS',
          batchNo: null,
          errorMsg: `สร้าง Batch แล้ว แต่ยังหาเลข Batch ไม่พบ (ค้นใน EBS ด้วย Attribute2 = ${batchName})`,
        });
      } else if (infRow?.FLAG === 'E') {
        results.set(key, {
          status: 'ERROR',
          batchNo: null,
          errorMsg: infRow.ERROR_MSG || errbuf || 'Oracle แจ้ง error',
        });
      } else if (infRow) {
        // The batch script only picks recipes with a usable validity rule; others stay FLAG 'N'
        results.set(key, {
          status: 'ERROR',
          batchNo: null,
          errorMsg:
            'ไม่ได้สร้าง Batch: Recipe นี้ไม่มี Validity Rule ที่ใช้ได้ (Recipe Use = Production, Preference 1, ไม่มีวันสิ้นสุด)',
        });
      } else {
        results.set(key, {
          status: 'ERROR',
          batchNo: null,
          errorMsg:
            'ไม่พบรายการใน SG_GME_BATCH_INF (ส่งข้อมูลไป Oracle ไม่สำเร็จ)',
        });
      }
    }
    return results;
  }

  /**
   * Re-read the result of a request from Oracle and update its PENDING lines
   * (e.g. the server stopped while the batch API was running).
   */
  async refreshRequest(requestId: string) {
    const request = await prisma.dpsBatchRequest.findUnique({
      where: { id: requestId },
      include: { lines: true },
    });
    if (!request) throw new BadRequestException('ไม่พบรายการส่ง Batch');
    const pending = request.lines.filter((l) => l.status === 'PENDING');
    if (pending.length > 0) {
      const recipes = Array.from(
        new Map(
          pending.map((l) => [`${l.recipeNo}|${l.recipeVersion}`, l]),
        ).values(),
      );
      const results = await this.oracle.withConnection((conn) =>
        this.readOracleResults(
          conn,
          request.batchName,
          recipes,
          request.errbuf,
        ),
      );
      await prisma.$transaction(
        pending.map((l) => {
          const r = results.get(`${l.recipeNo}|${l.recipeVersion}`)!;
          return prisma.dpsBatchRequestLine.update({
            where: { id: l.id },
            data: {
              status: r.status,
              batchNo: r.batchNo,
              errorMsg: r.errorMsg,
            },
          });
        }),
      );
    }
    const lines = await prisma.dpsBatchRequestLine.findMany({
      where: { requestId },
      orderBy: { itemCode: 'asc' },
    });
    const okCount = lines.filter((l) => l.status === 'SUCCESS').length;
    const status =
      okCount === lines.length ? 'DONE' : okCount === 0 ? 'FAILED' : 'PARTIAL';
    await prisma.dpsBatchRequest.update({
      where: { id: requestId },
      data: { status },
    });
    return { id: requestId, batchName: request.batchName, status, lines };
  }
}
