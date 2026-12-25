import { BadRequestException, Injectable } from '@nestjs/common';
import prisma from '../../lib/prisma';
import { MpsService } from '../mps/mps.service';
import { calculateToridasCapacity } from '../mps/utils/toridasCapacity';
import { isICutItem } from '../mps/utils/icutCapacity';
import { buildICutItemSet } from '../mps/utils/autoGeneratePlan';
import { pickFlowBoardForPart } from '../mps/utils/flowBoardLookup';
import {
  buildPoolMaps,
  loadOutputRules,
  machineWideItems,
  resolveBoardOutputs,
} from '../master-data/product-spec/outputRules';
import {
  bucketsFromSizeKg,
  ChildSizeMapping,
  loadChildSizeMapping,
  mapParentToChildSizes,
  normalizeSizeLabel,
  scaleSizeKg,
  SizeKg,
} from '../mps/utils/rmSizeMapping';
import {
  assertTransferRules,
  buildLeftoverTransfers,
  CrossDayInfo,
  internalSublotOrder,
  isToPartDest,
  NEXT_DAY,
  SizeQty,
  sublotLeftover,
  TO_PART_PREFIX,
  toPartDest,
  withCarryIn,
} from './rmTransferRules';

export interface ChildSupplyPushResult {
  partName: string;
  totalKg: number;
  sublots: number;
  /** The child already has allocations that were made with the old supply */
  hasAllocations: boolean;
  skipped?: string;
  error?: string;
}

/** Shift / farm of a sublot from the daily chicken receiving */
export interface SublotShiftInfo {
  shift: string | null;
  farmName: string | null;
}

/** The shift with the most birds (a sublot is normally received in one shift) */
export function dominantShift(birdsByShift: Record<string, number>): string | null {
  let best: string | null = null;
  let bestBirds = -1;
  for (const [shift, birds] of Object.entries(birdsByShift)) {
    if (birds > bestBirds) {
      best = shift;
      bestBirds = birds;
    }
  }
  return best;
}

/** Machine run of a Toridas child part on a day (for manpower) */
export interface ToridasRun {
  childPart: string;
  toridasInputKg: number;
  overflowKg: number;
  linesNeeded: number;
  shiftsNeeded: number;
  workersNeeded: number;
}

/** One RM transfer row from the RM Transfer card */
export interface TransferRowInput {
  type: 'IN' | 'OUT';
  rmSize: string;
  qty: number;
  sourceDest: string;
}

export interface ToridasByProduct {
  name: string;
  itemCode?: string;
  yieldPercent?: number;
  weightKg: number;
}
import {
  buildRmBuckets,
  buildWdMatrix,
  computeICutDailyCapacity,
  matchBucketsForSpec,
  prepareSpecRules,
  rmSizeLabel,
  RmBucket,
} from '../mps/utils/allocationRules';

@Injectable()
export class DpsService {
  constructor(private readonly mpsService: MpsService) {}

  // 1. Fetch available MPS Demands (for the "Demand" modal)
  async getMpsDemands(partName: string, dateStr: string) {
    const planDate = new Date(dateStr);
    
    // Fetch MPS generated transactions for this part on this date
    const orders = await prisma.mpsProductionTransaction.findMany({
      where: {
        partName,
        planDate,
        plannedQty: { gt: 0 } // Only orders with quantity
      },
    });

    // Aggregate by SO Number + Line Number + Item Code (all RM sizes of the line are kept)
    const grouped = new Map<string, any>();
    for (const order of orders) {
      const lineNumber = order.lineNumber || '-';
      const key = `${order.soNumber}_${lineNumber}_${order.itemCode}`;
      if (!grouped.has(key)) {
        grouped.set(key, {
          id: key,
          partName: order.partName,
          planDate: order.planDate,
          soNumber: order.soNumber,
          lineNumber,
          itemCode: order.itemCode,
          plannedQty: 0,
          allocatedRmSizes: new Set<string>(),
        });
      }
      
      const group = grouped.get(key);
      group.plannedQty += Number(order.plannedQty);
      if (order.allocatedRmSize && order.allocatedRmSize !== 'Unsize' && order.allocatedRmSize !== 'Auto') {
        group.allocatedRmSizes.add(order.allocatedRmSize);
      }
    }

    // Fetch RmSizes to map IDs to readable names
    const allIds = Array.from(grouped.values())
      .flatMap(g => Array.from(g.allocatedRmSizes))
      .filter(id => !isNaN(Number(id)))
      .map(id => Number(id));

    const rmSizes = await prisma.partRmSize.findMany({
      where: { id: { in: allIds } },
    });

    const rmSizeMap = new Map<string, string>();
    for (const rm of rmSizes) {
      const min = rm.minSize ? Number(rm.minSize) : null;
      const max = rm.maxSize ? Number(rm.maxSize) : null;
      let name = 'Unsize';
      if (min !== null && max !== null) name = `${min}-${max}g`;
      else if (min !== null) name = `>${min}g`;
      else if (max !== null) name = `<${max}g`;
      rmSizeMap.set(rm.id.toString(), name);
    }

    // Fetch Item Names
    const itemCodes = Array.from(grouped.values()).map(g => g.itemCode);
    const itemMasters = await prisma.erpItemMaster.findMany({
      where: { erpItemCode: { in: itemCodes } },
      select: { erpItemCode: true, erpItemDesc: true }
    });
    
    // Fetch Item Categories from ProductSpec
    const productSpecs = await prisma.productSpec.findMany({
      where: { erpItemCode: { in: itemCodes } },
      select: { erpItemCode: true, itemCategory: true }
    });

    const itemMap = new Map<string, string>();
    for (const item of itemMasters) {
      itemMap.set(item.erpItemCode, item.erpItemDesc);
    }
    
    const categoryMap = new Map<string, string>();
    for (const spec of productSpecs) {
      categoryMap.set(spec.erpItemCode, spec.itemCategory || 'unknown');
    }

    const { itemLocationMap } = await this.getItemLocationsMap(partName);

    // Convert map to array, sort, and format sizes
    const result = Array.from(grouped.values()).map(g => {
      const rmSizesData = Array.from(g.allocatedRmSizes).map(id => ({
        id: id as string,
        name: rmSizeMap.get(id as string) || id
      }));
      return {
        ...g,
        itemName: itemMap.get(g.itemCode) || 'Unknown Item',
        itemCategory: categoryMap.get(g.itemCode) || 'unknown',
        allocatedRmSize: rmSizesData, // Pass array of {id, name}
        location: itemLocationMap[g.itemCode] || '-',
      };
    });

    const categoryOrder: Record<string, number> = {
      'product': 1,
      'coproduct': 2,
      'byproduct': 3,
    };

    result.sort((a, b) => {
      const catA = categoryOrder[(a.itemCategory || '').toLowerCase()] || 4;
      const catB = categoryOrder[(b.itemCategory || '').toLowerCase()] || 4;
      if (catA !== catB) return catA - catB;
      if (a.soNumber !== b.soNumber) return a.soNumber.localeCompare(b.soNumber);
      if (a.itemCode !== b.itemCode) return a.itemCode.localeCompare(b.itemCode);
      return String(a.lineNumber).localeCompare(String(b.lineNumber), undefined, { numeric: true });
    });

    return result;
  }

  // Compare the day's GLOBAL demand (picked earlier from MPS) with the current MPS plan of that day.
  // Lists lines whose quantity changed, lines added to MPS, and lines no longer in MPS.
  async getMpsSyncStatus(partName: string, dateStr: string) {
    const planDate = new Date(dateStr);
    const [mpsRows, globalRows] = await Promise.all([
      prisma.mpsProductionTransaction.findMany({
        where: { partName, planDate, plannedQty: { gt: 0 } },
        select: { soNumber: true, lineNumber: true, itemCode: true, plannedQty: true },
      }),
      prisma.dpsDemandTransaction.findMany({
        where: { partName, planDate, sublot: 'GLOBAL' },
        select: { soNumber: true, lineNumber: true, itemCode: true, plannedQty: true },
      }),
    ]);

    if (globalRows.length === 0) {
      return { hasDemands: false, inSync: true, changes: [] };
    }

    const sumBy = (rows: any[]) => {
      const map = new Map<string, any>();
      for (const r of rows) {
        const lineNumber = r.lineNumber || '-';
        const key = `${r.soNumber}_${lineNumber}_${r.itemCode}`;
        const cur = map.get(key) || { soNumber: r.soNumber, lineNumber, itemCode: r.itemCode, qty: 0 };
        cur.qty += Number(r.plannedQty || 0);
        map.set(key, cur);
      }
      return Array.from(map.values());
    };
    const mps = sumBy(mpsRows);
    const dps = sumBy(globalRows);

    const changes: Array<{
      type: 'CHANGED' | 'NEW_IN_MPS' | 'REMOVED_FROM_MPS';
      soNumber: string;
      lineNumber: string;
      itemCode: string;
      dpsQty: number;
      mpsQty: number;
    }> = [];
    const matchedMps = new Set<any>();

    for (const d of dps) {
      // Legacy GLOBAL rows without line number compare against the SO+item total
      const counterparts = mps.filter(m => this.isSameOrderLine(m, d));
      counterparts.forEach(m => matchedMps.add(m));
      const mpsQty = counterparts.reduce((sum, m) => sum + m.qty, 0);
      if (counterparts.length === 0) {
        changes.push({ type: 'REMOVED_FROM_MPS', ...d, dpsQty: d.qty, mpsQty: 0 });
      } else if (Math.abs(mpsQty - d.qty) > 0.01) {
        changes.push({ type: 'CHANGED', ...d, dpsQty: d.qty, mpsQty });
      }
    }
    for (const m of mps) {
      if (!matchedMps.has(m)) {
        changes.push({ type: 'NEW_IN_MPS', ...m, dpsQty: 0, mpsQty: m.qty });
      }
    }

    return {
      hasDemands: true,
      inSync: changes.length === 0,
      changes: changes.map(({ qty, ...c }: any) => ({
        ...c,
        dpsQty: Number(c.dpsQty.toFixed(2)),
        mpsQty: Number(c.mpsQty.toFixed(2)),
      })),
    };
  }

  // Helper: Find FlowBoard for part and map item codes to Process Locations
  async getItemLocationsMap(partName: string): Promise<{ itemLocationMap: Record<string, string>; locations: string[] }> {
    const boards = await prisma.flowBoard.findMany({
      where: {
        OR: [
          { name: `Master Production Flow - ${partName}` },
          { name: { contains: partName } },
          { name: 'Master Production Flow' },
        ],
      },
      include: {
        nodes: {
          include: { nodeType: true },
        },
        edges: true,
      },
      orderBy: { updatedAt: 'desc' },
    });

    const itemLocationMap: Record<string, string> = {};
    const locationsSet = new Set<string>();

    for (const board of boards) {
      const nodes = board.nodes || [];
      const edges = board.edges || [];

      const findIncomingEdges = (targetId: string) => edges.filter((e: any) => e.target === targetId);

      // 1. Collect all locations directly from PROCESS nodes
      const processNodes = nodes.filter((n: any) => n.nodeType?.typeCode === 'PROCESS');
      for (const pNode of processNodes) {
        let pData: any = {};
        try {
          pData = JSON.parse(pNode.data || '{}');
        } catch (e) {}
        const loc = pData.Location || pData.location || null;
        if (loc && typeof loc === 'string' && loc.trim() !== '') {
          locationsSet.add(loc.trim());
        }
      }

      // 2. Trace backward from ITEM nodes to find parent PROCESS node
      const itemNodes = nodes.filter((n: any) => n.nodeType?.typeCode === 'ITEM');

      for (const itemNode of itemNodes) {
        const queue = [itemNode.id];
        const visited = new Set<string>();
        let foundProcessNode: any = null;

        while (queue.length > 0) {
          const curr = queue.shift()!;
          if (visited.has(curr)) continue;
          visited.add(curr);

          const inEdges = findIncomingEdges(curr);
          for (const e of inEdges) {
            const srcNode = nodes.find((n: any) => n.id === e.source);
            if (srcNode) {
              if (srcNode.nodeType?.typeCode === 'PROCESS') {
                foundProcessNode = srcNode;
                break;
              } else {
                queue.push(srcNode.id);
              }
            }
          }
          if (foundProcessNode) break;
        }

        if (foundProcessNode) {
          let pData: any = {};
          try {
            pData = JSON.parse(foundProcessNode.data || '{}');
          } catch (e) {}

          const loc = pData.Location || pData.location || null;
          if (loc && typeof loc === 'string' && loc.trim() !== '') {
            const trimmedLoc = loc.trim();
            locationsSet.add(trimmedLoc);

            let iData: any = {};
            try {
              iData = JSON.parse(itemNode.data || '{}');
            } catch (e) {}

            if (Array.isArray(iData.Items)) {
              for (const it of iData.Items) {
                if (it.erpItemCode && !itemLocationMap[it.erpItemCode]) {
                  itemLocationMap[it.erpItemCode] = trimmedLoc;
                }
              }
            }
          }
        }
      }
    }

    return {
      itemLocationMap,
      locations: Array.from(locationsSet),
    };
  }

  // 2. Save Selected Demands to DPS Table
  async saveDpsDemands(partName: string, dateStr: string, demands: any[], sublot: string = "1") {
    const planDate = new Date(dateStr);
    const resolver = await this.loadRmSizeResolver(partName);

    // Use a transaction to synchronize demands (Delete existing + Create new)
    await prisma.$transaction(async (tx) => {
      // Delete all existing demands for this sublot on this date
      await tx.dpsDemandTransaction.deleteMany({
        where: { partName, planDate, sublot }
      });

      if (demands && demands.length > 0) {
        await tx.dpsDemandTransaction.createMany({
          data: this.buildDemandCreateData(partName, planDate, sublot, demands, resolver),
        });
      }
    });

    // Allocations changed: keep the automatic leftover transfers in step
    const leftover = sublot === 'GLOBAL' ? null : await this.refreshAutoTransfersIfAny(partName, dateStr);
    return { success: true, leftover };
  }

  /**
   * When the day already uses Auto Transfer, rebuild it after allocations / manual transfers
   * change so the RM sent to the next day stays correct. Never fails the save itself.
   */
  private async refreshAutoTransfersIfAny(partName: string, dateStr: string) {
    const planDate = new Date(dateStr);
    const hasAuto = await prisma.dpsRmTransfer.count({
      where: { partName, planDate, isAutoLeftover: true },
    });
    if (hasAuto === 0) return null;
    try {
      const res = await this.autoTransferLeftover(partName, dateStr);
      return res.leftover ?? null;
    } catch (err) {
      console.error(`[DpsService] Auto Transfer refresh failed for ${partName} ${dateStr}:`, err);
      return null;
    }
  }

  private buildDemandCreateData(
    partName: string,
    planDate: Date,
    sublot: string,
    demands: any[],
    resolver: { toId: (v: any) => string | null },
  ) {
    return demands.map((d, index) => {
      // GLOBAL rows from the MPS modal carry every MPS size as [{id, name}] -> keep all of them
      let rmSize: any = null;
      if (Array.isArray(d.allocatedRmSize)) {
        rmSize = d.allocatedRmSize
          .map((s: any) => (typeof s === 'object' && s !== null ? s.id ?? s.name : s))
          .filter((s: any) => s !== null && s !== undefined && s !== '')
          .join(',');
      } else if (typeof d.allocatedRmSize === 'string') {
        rmSize = d.allocatedRmSize;
      }

      return {
        partName,
        planDate,
        sublot,
        soNumber: d.soNumber,
        lineNumber: String(d.lineNumber ?? '-').trim() || '-',
        itemCode: d.itemCode,
        itemName: d.itemName,
        itemCategory: d.itemCategory,
        plannedQty: d.plannedQty,
        allocatedRmSize: resolver.toId(rmSize),
        splitIndex: index, // Ensure uniqueness for split rows
      };
    });
  }

  // Auto-allocate the day's GLOBAL demands to sublots using the same Product Spec rules as
  // MPS (RM size priority, size-specific yield, batch rounding, I-Cut capacity, external RM).
  // Existing allocations (sent by the screen, including unsaved edits) are kept and their RM
  // is deducted first. Quantities RM cannot cover are returned as shortages, not saved.
  async autoAllocate(
    partName: string,
    dateStr: string,
    currentAllocations?: Record<string, any[]>,
    currentTransfers?: Record<string, any[]>,
    // 'leftoverOnly': keep the saved allocations as they are and only rebuild the
    // automatic leftover transfers (button "ส่งเนื้อเหลือไปวันถัดไป")
    mode: 'allocate' | 'leftoverOnly' = 'allocate',
  ) {
    const planDate = new Date(dateStr);

    const [
      suppliesRaw,
      globalDemands,
      savedAllocations,
      savedTransfers,
      extSupplies,
      chickenWeights,
      rmSizes,
      distributions,
      capacitySettings,
      icutMachines,
      flowBoards,
    ] = await Promise.all([
      prisma.dpsSupplyTransaction.findMany({ where: { partName, planDate } }),
      prisma.dpsDemandTransaction.findMany({ where: { partName, planDate, sublot: 'GLOBAL' } }),
      prisma.dpsDemandTransaction.findMany({
        where: { partName, planDate, sublot: { not: 'GLOBAL' } },
      }),
      prisma.dpsRmTransfer.findMany({ where: { partName, planDate } }),
      prisma.externalRmSupply.findMany({
        where: { partName, date: planDate },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      }),
      prisma.chickenWeight.findMany({ orderBy: { minWeight: 'asc' } }),
      prisma.partRmSize.findMany({ where: { partName }, orderBy: { minSize: 'asc' } }),
      prisma.partWeightDistribution.findMany({ where: { partName } }),
      prisma.systemSetting.findMany({ where: { category: 'CAPACITY' } }),
      prisma.machineMaster.findMany({ where: { partName, machineType: 'ICUT' } }),
      prisma.flowBoard.findMany({
        where: {
          OR: [
            { name: `Master Production Flow - ${partName}` },
            { name: { contains: partName } },
            { name: 'Master Production Flow' },
          ],
        },
        include: { nodes: { include: { nodeType: true } }, edges: true },
      }),
    ]);

    const supplies = [...suppliesRaw].sort((a, b) =>
      (a.sublot || '').localeCompare(b.sublot || '', undefined, { numeric: true }),
    );
    if (supplies.length === 0) {
      throw new BadRequestException('ไม่มี Sublot Supply ของวันนี้ กรุณาสร้าง Supply ก่อน');
    }
    const totalDailyWeight = supplies.reduce((sum, s) => sum + Number(s.supplyWeight || 0), 0);
    if (totalDailyWeight <= 0) {
      throw new BadRequestException('น้ำหนัก RM รวมของวันนี้เป็น 0 จึงจัดสรรไม่ได้');
    }

    // Existing allocations per sublot: screen state when provided, otherwise what is saved
    const existingBySublot: Record<string, any[]> = {};
    for (const s of supplies) {
      const fromScreen = currentAllocations?.[s.sublot];
      existingBySublot[s.sublot] = Array.isArray(fromScreen)
        ? fromScreen
        : savedAllocations.filter(a => a.sublot === s.sublot);
    }

    // Specs (with prepared size rules) and batch sizes
    const itemCodes = Array.from(new Set([
      ...globalDemands.map(d => d.itemCode),
      ...Object.values(existingBySublot).flat().map((a: any) => a.itemCode),
    ].filter(Boolean)));
    const [specRows, itemMasters] = await Promise.all([
      itemCodes.length > 0
        ? prisma.productSpec.findMany({ where: { erpItemCode: { in: itemCodes } } })
        : Promise.resolve([] as any[]),
      itemCodes.length > 0
        ? prisma.erpItemMaster.findMany({
            where: { erpItemCode: { in: itemCodes } },
            select: { erpItemCode: true, erpConversionRate: true },
          })
        : Promise.resolve([] as any[]),
    ]);
    const specs: Record<string, any> = {};
    for (const s of specRows) {
      specs[s.erpItemCode] = { ...s, ...prepareSpecRules(s.rmSizesJson, s.yieldPercent) };
    }
    // Items without a Product Spec: any RM size, yield 100% (same as before)
    const getSpec = (itemCode: string) =>
      specs[itemCode] || {
        erpItemCode: itemCode,
        yieldPercent: 100,
        isExternalRm: false,
        parsedRmSizes: [],
        precomputedRules: [],
        isUnsizeAllowed: true,
      };
    const batchSizeOf = new Map<string, number>();
    for (const im of itemMasters) {
      if (im.erpConversionRate && Number(im.erpConversionRate) > 0) {
        batchSizeOf.set(im.erpItemCode, Number(im.erpConversionRate));
      }
    }

    const { maxICutHoursPerDay, defaultICutSpeedKgH } = computeICutDailyCapacity(
      capacitySettings,
      icutMachines,
    );
    const icutItemSet = buildICutItemSet(flowBoards as any[]);
    const iCutSpeedOf = (spec: any) =>
      spec.iCutSpeed && Number(spec.iCutSpeed) > 0 ? Number(spec.iCutSpeed) : defaultICutSpeedKgH;
    const hasICutLimit = Number.isFinite(maxICutHoursPerDay);

    // Co-/By-product pools per sublot: RM used by main products x % (Flow Board + Product Spec).
    // Items with no pool, or yielded by a machine without main products (Toridas), are split
    // proportionally as before.
    const board = flowBoards.length > 0
      ? pickFlowBoardForPart(flowBoards as any[], partName) || flowBoards[0]
      : null;
    const boardOutputs = resolveBoardOutputs(
      (board as any)?.nodes || [],
      (board as any)?.edges || [],
      board ? await loadOutputRules() : [],
    );
    const poolMaps = buildPoolMaps(boardOutputs);
    const wideItems = machineWideItems(boardOutputs);
    const pools: Record<string, Record<string, number>> = {};
    const addToPools = (sublot: string, mainItemCode: string, rmUsed: number) => {
      if (!(rmUsed > 0)) return;
      for (const p of poolMaps.mainToPools[mainItemCode] || []) {
        const sp = (pools[sublot] ||= {});
        sp[p.poolId] = (sp[p.poolId] || 0) + rmUsed * (p.yieldPercent / 100);
      }
    };
    // Takes up to qty from the item's pools in the sublot (largest pool first); returns what it took
    const takeFromPools = (sublot: string, itemCode: string, qty: number) => {
      let left = qty;
      const sp = (pools[sublot] ||= {});
      const keys = [...(poolMaps.itemToPools[itemCode] || [])].sort((a, b) => (sp[b] || 0) - (sp[a] || 0));
      for (const k of keys) {
        if (left <= 0.0001) break;
        const take = Math.min(left, sp[k] || 0);
        if (take <= 0) continue;
        sp[k] -= take;
        left -= take;
      }
      return qty - left;
    };
    const isPoolLimited = (itemCode: string) =>
      (poolMaps.itemToPools[itemCode] || []).length > 0 && !wideItems.has(itemCode);

    // RM buckets per sublot
    const wdMatrix = buildWdMatrix(chickenWeights, rmSizes, distributions);
    const isExternalSublot = (sublot: string) => sublot.startsWith('EXT-');

    const buckets: Record<string, RmBucket[]> = {};
    const missingExternalSublots: string[] = [];
    // Child part (BL) with a size mapping: sizes follow the RM the parent really sent
    const childSplit = await this.childSizeSplit(partName, planDate);
    for (const s of supplies) {
      const weight = Number(s.supplyWeight || 0);
      if (isExternalSublot(s.sublot)) {
        const es = this.resolveExternalSupply(s.sublot, extSupplies);
        if (!es) {
          // The External RM record was deleted/changed after DPS supply was saved: nothing to use
          missingExternalSublots.push(s.sublot);
          buckets[s.sublot] = [];
          continue;
        }
        const name = es.rmSizeName || 'Unsize';
        // Never use more than the External RM record holds now (it may have been reduced)
        const extWeight = Math.min(weight, Number(es.quantityKg || 0));
        buckets[s.sublot] = extWeight > 0
          ? [{ id: es.partRmSizeId ?? name, name, minSize: 0, percent: 0, remaining: extWeight, isExternal: true }]
          : [];
      } else {
        const split = childSplit?.bySublot[s.sublot];
        buckets[s.sublot] = split && childSplit
          ? bucketsFromSizeKg(scaleSizeKg(split, weight), childSplit.mapping.childSizes)
          : buildRmBuckets(wdMatrix, Number(s.avgWeight || 0), weight);
      }
    }

    // 0. RM transfers (same rules as the Weight Distribution card): manual IN adds to the
    // sublot, OUT removes from it, and an OUT to "Sublot X" arrives on X as an incoming transfer.
    // Screen state is used when provided (may include unsaved transfers), otherwise saved rows.
    const normalizeSize = (v: any) => String(v ?? '').replace(/[\s-]+/g, '').toLowerCase();
    const findBucket = (sublot: string, rmSize: any) =>
      (buckets[sublot] || []).find(
        b => normalizeSize(b.name) === normalizeSize(rmSize) || String(b.id) === String(rmSize),
      );
    const activeSublotSet = new Set(supplies.map(s => s.sublot));
    const transfersBySublot: Record<string, any[]> = {};
    for (const s of supplies) {
      const fromScreen = currentTransfers?.[s.sublot];
      // Automatic leftover transfers of this day are rebuilt from the result, never used as input
      transfersBySublot[s.sublot] = (
        Array.isArray(fromScreen) ? fromScreen : savedTransfers.filter(t => t.sublot === s.sublot)
      ).filter((t: any) => !t.isAutoLeftover && !t.autoLeftover);
    }
    // RM sent to "Next Day" by the previous production day arrives on the first sublot
    const effectiveTransfers = withCarryIn(
      transfersBySublot,
      await this.getCrossDay(partName, dateStr),
    );
    for (const s of supplies) {
      const transfers: any[] = effectiveTransfers[s.sublot] || [];

      for (const t of transfers) {
        if (t.isAuto) continue;
        const qty = Number(t.qty || 0);
        if (qty <= 0) continue;

        if (t.type === 'IN') {
          const bucket = findBucket(s.sublot, t.rmSize);
          if (bucket) bucket.remaining += qty;
        } else if (t.type === 'OUT') {
          const bucket = findBucket(s.sublot, t.rmSize);
          if (bucket) {
            bucket.remaining = Math.max(0, bucket.remaining - qty);
          } else {
            // Size not in this sublot: take it from the available sizes in order
            let left = qty;
            for (const b of buckets[s.sublot] || []) {
              if (left <= 0) break;
              const take = Math.min(b.remaining, left);
              b.remaining -= take;
              left -= take;
            }
          }
          const m = /^Sublot (.+)$/.exec(t.sourceDest || '');
          if (m && activeSublotSet.has(m[1])) {
            const target = findBucket(m[1], t.rmSize);
            if (target) target.remaining += qty;
          }
        }
      }
    }

    const categoryOf = (d: any) =>
      (d.itemCategory || getSpec(d.itemCode).itemCategory || '').toLowerCase();
    const existingRows: Array<{ soNumber: string; lineNumber: string; itemCode: string; qty: number }> = [];
    const dailyICutHoursUsed = { value: 0 };
    const payloads: Record<string, any[]> = {};
    const unmatchedRmUsed: Record<string, number> = {};
    const existingCoBy: Array<{ sublot: string; itemCode: string; qty: number }> = [];

    // 1. Keep existing allocations, deduct their RM and I-Cut hours
    for (const s of supplies) {
      payloads[s.sublot] = [];
      for (const a of existingBySublot[s.sublot]) {
        const qty = Number(a.plannedQty) || 0;
        if (qty <= 0) continue;
        const rmSize = a.rmSize ?? a.allocatedRmSize ?? '-';
        const lineNumber = String(a.lineNumber ?? '-').trim() || '-';
        payloads[s.sublot].push({
          soNumber: a.soNumber,
          lineNumber,
          itemCode: a.itemCode,
          itemName: a.itemName,
          itemCategory: a.itemCategory || 'product',
          plannedQty: qty,
          allocatedRmSize: rmSize,
        });
        existingRows.push({ soNumber: a.soNumber, lineNumber, itemCode: a.itemCode, qty });

        const spec = getSpec(a.itemCode);
        if (categoryOf(a) !== 'product') {
          existingCoBy.push({ sublot: s.sublot, itemCode: a.itemCode, qty });
          continue;
        }
        if (isICutItem(a.itemCode, spec, icutItemSet) && iCutSpeedOf(spec) > 0) {
          dailyICutHoursUsed.value += qty / iCutSpeedOf(spec);
        }
        const specYield = spec.yieldPercent || 100;
        const bucket = findBucket(s.sublot, rmSize);
        let rmUsedForPools = qty / (specYield / 100);
        if (bucket && bucket.remaining > 0) {
          const match = matchBucketsForSpec([bucket], { ...spec, isExternalRm: true }, specYield)[0];
          const usedRm = qty / ((match?.specificYield || specYield) / 100);
          rmUsedForPools = usedRm;
          bucket.remaining -= Math.min(bucket.remaining, usedRm);
        } else if (!bucket) {
          // Size not in this sublot (e.g. Unsize/manual): still uses RM; taken from the sublot's
          // remaining sizes when the leftover is computed
          unmatchedRmUsed[s.sublot] = (unmatchedRmUsed[s.sublot] || 0) + qty / (specYield / 100);
        }
        addToPools(s.sublot, a.itemCode, rmUsedForPools);
      }
    }
    // Co-/By-products already allocated use their pool first
    for (const c of existingCoBy) {
      if (isPoolLimited(c.itemCode)) takeFromPools(c.sublot, c.itemCode, c.qty);
    }

    if (mode === 'leftoverOnly') {
      const leftover = await this.writeLeftoverTransfers(partName, planDate, dateStr, supplies, buckets, unmatchedRmUsed);
      // What the parent has left changed: child parts (BL) get the new RM
      const childSupplies = await this.pushSupplyToChildParts(partName, dateStr);
      return { success: true, leftover, childSupplies, missingExternalSublots };
    }

    // 2. Allocate remaining GLOBAL demand
    const categoryOrder: Record<string, number> = { product: 1, coproduct: 2, byproduct: 3 };
    const orders = [...globalDemands].sort((a, b) => {
      const catA = categoryOrder[categoryOf(a)] || 4;
      const catB = categoryOrder[categoryOf(b)] || 4;
      if (catA !== catB) return catA - catB;
      if (a.soNumber !== b.soNumber) return a.soNumber.localeCompare(b.soNumber);
      if (a.itemCode !== b.itemCode) return a.itemCode.localeCompare(b.itemCode);
      return String(a.lineNumber).localeCompare(String(b.lineNumber), undefined, { numeric: true });
    });

    const shortages: Array<{ soNumber: string; lineNumber: string; itemCode: string; shortQty: number }> = [];
    let newRows = 0;
    const splitProportionally = (order: any, qty: number, sublots: any[], rmSize: string) => {
      let runningTotal = 0;
      sublots.forEach((s, idx) => {
        let allocatedQty: number;
        if (idx === sublots.length - 1) {
          allocatedQty = Number((qty - runningTotal).toFixed(2));
        } else {
          const ratio = Number(s.supplyWeight || 0) / (totalDailyWeight || 1);
          allocatedQty = Number((qty * ratio).toFixed(2));
          runningTotal += allocatedQty;
        }
        if (allocatedQty > 0) {
          payloads[s.sublot].push({ ...this.toPayloadOrder(order), plannedQty: allocatedQty, allocatedRmSize: rmSize });
          newRows++;
        }
      });
    };

    for (const order of orders) {
      const alreadyAllocated = existingRows
        .filter(r => this.isSameOrderLine(r, order))
        .reduce((sum, r) => sum + r.qty, 0);
      let remainingQty = Math.max(0, Number(order.plannedQty) - alreadyAllocated);
      if (remainingQty <= 0.01) continue;

      const spec = getSpec(order.itemCode);
      const specYield = spec.yieldPercent || 100;
      const allowsExternal = spec.isExternalRm === true;
      const eligible = allowsExternal ? supplies : supplies.filter(s => !isExternalSublot(s.sublot));
      const sublotsForSplit = eligible.length > 0 ? eligible : supplies;

      if (categoryOf(order) !== 'product') {
        if (!isPoolLimited(order.itemCode)) {
          // Not yielded by a main product on the board: proportional split without consuming RM
          splitProportionally(order, remainingQty, sublotsForSplit, '-');
          continue;
        }
        // Co-/By-product: only what the main products allocated in each sublot yield
        for (const s of supplies) {
          if (remainingQty <= 0.01) break;
          const taken = Number(takeFromPools(s.sublot, order.itemCode, remainingQty).toFixed(2));
          if (taken <= 0.01) continue;
          payloads[s.sublot].push({ ...this.toPayloadOrder(order), plannedQty: taken, allocatedRmSize: '-' });
          newRows++;
          remainingQty -= taken;
        }
        if (remainingQty > 0.01) {
          shortages.push({
            soNumber: order.soNumber,
            lineNumber: order.lineNumber || '-',
            itemCode: order.itemCode,
            shortQty: Number(remainingQty.toFixed(2)),
          });
        }
        continue;
      }

      // Product: buckets across all sublots, rule priority first, then sublot order
      const isICut = isICutItem(order.itemCode, spec, icutItemSet);
      const iCutSpeed = iCutSpeedOf(spec);
      const candidates = supplies
        .flatMap((s, sublotIdx) =>
          matchBucketsForSpec(buckets[s.sublot], spec, specYield).map(m => ({ ...m, sublot: s.sublot, sublotIdx })),
        )
        .sort((a, b) => a.priority - b.priority || a.sublotIdx - b.sublotIdx);

      for (const c of candidates) {
        if (remainingQty <= 0.01) break;
        if (c.bucket.remaining <= 0.01) continue;

        let maxRmByICut = Infinity;
        if (isICut && hasICutLimit && iCutSpeed > 0) {
          const availHours = Math.max(0, maxICutHoursPerDay - dailyICutHoursUsed.value);
          if (availHours <= 0.01) break; // I-Cut fully booked for the day
          maxRmByICut = (availHours * iCutSpeed) / (c.specificYield / 100);
        }

        const rmToTake = Math.min(remainingQty / (c.specificYield / 100), c.bucket.remaining, maxRmByICut);
        let qtyProduced = rmToTake * (c.specificYield / 100);
        if (rmToTake <= 0.01 || qtyProduced <= 0.01) continue;

        let actualRmUsed = rmToTake;
        const batchSize = batchSizeOf.get(order.itemCode) || 0;
        if (batchSize > 0) {
          // Round down to full Secondary UOM units; leave RM in the bucket if < 1 batch
          const qtyAligned = Math.floor(qtyProduced / batchSize) * batchSize;
          if (qtyAligned <= 0.01) continue;
          qtyProduced = qtyAligned;
          actualRmUsed = qtyProduced / (c.specificYield / 100);
        }

        c.bucket.remaining -= actualRmUsed;
        remainingQty -= qtyProduced;
        if (isICut && iCutSpeed > 0) dailyICutHoursUsed.value += qtyProduced / iCutSpeed;
        addToPools(c.sublot, order.itemCode, actualRmUsed);

        payloads[c.sublot].push({
          ...this.toPayloadOrder(order),
          plannedQty: Number(qtyProduced.toFixed(2)),
          allocatedRmSize: c.bucket.name,
        });
        newRows++;
      }

      // RM (or I-Cut time) not enough: do NOT save quantities that cannot be produced.
      // The shortage is returned and stays visible as Remaining Qty of the order.
      if (remainingQty > 0.01) {
        shortages.push({
          soNumber: order.soNumber,
          lineNumber: order.lineNumber || '-',
          itemCode: order.itemCode,
          shortQty: Number(remainingQty.toFixed(2)),
        });
      }
    }

    // 3. Save all sublots atomically
    const resolver = await this.loadRmSizeResolver(partName);
    await prisma.$transaction(async (tx) => {
      for (const s of supplies) {
        await tx.dpsDemandTransaction.deleteMany({ where: { partName, planDate, sublot: s.sublot } });
        if (payloads[s.sublot].length > 0) {
          await tx.dpsDemandTransaction.createMany({
            data: this.buildDemandCreateData(partName, planDate, s.sublot, payloads[s.sublot], resolver),
          });
        }
      }
    }, { timeout: 30000 });

    // 4. Internal RM still left after allocation moves on automatically:
    //    other sublots -> last sublot -> "Next Day" (first sublot of the next production day)
    const leftover = await this.writeLeftoverTransfers(partName, planDate, dateStr, supplies, buckets, unmatchedRmUsed);

    // 5. Parent part (e.g. BIL): send the RM it has left to the DPS supply of its child parts (BL)
    const childSupplies = await this.pushSupplyToChildParts(partName, dateStr);

    return {
      success: true,
      newRows,
      shortages,
      leftover,
      childSupplies,
      missingExternalSublots,
      icutHoursUsed: Number(dailyICutHoursUsed.value.toFixed(2)),
      icutHoursLimit: hasICutLimit ? maxICutHoursPerDay : null,
    };
  }

  /**
   * Rebuilds the automatic leftover transfers of a day from the RM left after allocation:
   * other internal sublots -> last sublot -> "Next Day". RM the child parts take through
   * Toridas is reserved first. External RM is never carried over. Manual rows are untouched.
   */
  private async writeLeftoverTransfers(
    partName: string,
    planDate: Date,
    dateStr: string,
    supplies: Array<{ sublot: string; count: any; avgWeight: any }>,
    buckets: Record<string, RmBucket[]>,
    unmatchedRmUsed: Record<string, number>,
  ) {
    const internal = internalSublotOrder(supplies.map(s => s.sublot));
    const leftoverBySublot: Record<string, SizeQty[]> = {};
    for (const sublot of internal) {
      leftoverBySublot[sublot] = sublotLeftover(buckets[sublot] || [], unmatchedRmUsed[sublot] || 0);
    }
    const grossKg = Object.values(leftoverBySublot).flat().reduce((sum, r) => sum + r.qty, 0);
    const internalSupplies = supplies.filter(s => internal.includes(s.sublot));
    const reserved = await this.reserveRmForChildParts(partName, dateStr, internalSupplies, grossKg);
    const reservedForChildKg = reserved.total;
    const { rows, totalKg, nextDay } = buildLeftoverTransfers(
      internal,
      leftoverBySublot,
      reservedForChildKg,
      reserved.byChild,
    );

    const previous = await prisma.dpsRmTransfer.findMany({
      where: { partName, planDate, isAutoLeftover: true, sourceDest: NEXT_DAY },
    });
    await prisma.$transaction(async (tx) => {
      // Manual "Part <child>" rows (the user set what the child gets) stay, like other manual rows
      await tx.dpsRmTransfer.deleteMany({ where: { partName, planDate, isAutoLeftover: true } });
      if (rows.length > 0) {
        await tx.dpsRmTransfer.createMany({
          data: rows.map(r => ({ partName, planDate, ...r, isAutoLeftover: true })),
        });
      }
    });

    // The next production day may already be allocated with the old carry-in
    const key = (list: Array<{ rmSize: string; qty: any }>) =>
      list.map(r => `${r.rmSize}:${Number(r.qty).toFixed(2)}`).sort().join('|');
    const { nextDate } = await this.getCrossDay(partName, dateStr);
    let nextDayHasAllocations = false;
    if (nextDate && key(previous) !== key(nextDay)) {
      nextDayHasAllocations = (await prisma.dpsDemandTransaction.count({
        where: { partName, planDate: new Date(nextDate), sublot: { not: 'GLOBAL' } },
      })) > 0;
    }

    return {
      totalKg,
      nextDay,
      nextDate,
      reservedForChildKg: Number(reservedForChildKg.toFixed(2)),
      nextDayChanged: key(previous) !== key(nextDay),
      nextDayHasAllocations,
    };
  }

  /**
   * RM of this (parent) part that its child parts take through Toridas on this day — they use
   * the leftover first, only the rest is sent to the next day.
   */
  private async reserveRmForChildParts(
    partName: string,
    dateStr: string,
    supplies: Array<{ count: any; avgWeight: any }>,
    leftoverKg: number,
  ): Promise<{ total: number; byChild: Array<{ partName: string; kg: number }> }> {
    const none = { total: 0, byChild: [] as Array<{ partName: string; kg: number }> };
    if (leftoverKg <= 0) return none;
    const board = await this.mpsService.findFlowBoardWithRelations(partName);
    if (!board) return none;
    const children = this.mpsService
      .getChildSubBoardNodes(board)
      .filter(c => c.name && c.name.toLowerCase() !== partName.toLowerCase());
    if (children.length === 0) return none;

    const birds = supplies.reduce((sum, s) => sum + Number(s.count || 0), 0);
    const dayAvgWeight = birds > 0
      ? supplies.reduce((sum, s) => sum + Number(s.avgWeight || 0) * Number(s.count || 0), 0) / birds
      : 0;

    const manual = await this.manualChildParts(partName, new Date(dateStr));
    let left = leftoverKg;
    let reserved = 0;
    const byChild: Array<{ partName: string; kg: number }> = [];
    for (const child of children) {
      if (left <= 0) break;
      // RM set by hand on "Part <child>" rows is already taken out of the leftover
      if (manual.has(child.name)) continue;
      const flow = await this.mpsService.extractToridasFlowConfig(board, partName, child);
      if (!flow.hasMachine) continue;
      const factor = flow.inputSplitFactor > 0 ? flow.inputSplitFactor : 1;
      const metrics = calculateToridasCapacity(left * factor, dayAvgWeight, flow.toridasCfg, dateStr);
      const take = Math.min(left, Number(metrics.toridasInputKg || 0) / factor);
      reserved += take;
      left -= take;
      if (take > 0) byChild.push({ partName: child.name, kg: take });
    }
    return { total: reserved, byChild };
  }

  /**
   * After a parent part (e.g. BIL) is allocated, save the DPS supply of its child parts
   * (e.g. BL) for the same day: the RM the parent has left, through the Toridas machine.
   * The child's External RM sublots are kept. A child without a Toridas machine in the flow
   * is skipped. Never fails the parent's allocation.
   */
  private async pushSupplyToChildParts(parentPartName: string, dateStr: string) {
    const board = await this.mpsService.findFlowBoardWithRelations(parentPartName);
    if (!board) return [];
    const children = this.mpsService
      .getChildSubBoardNodes(board)
      .filter(c => c.name && c.name.toLowerCase() !== parentPartName.toLowerCase());

    const planDate = new Date(dateStr);
    const results: ChildSupplyPushResult[] = [];
    for (const child of children) {
      const childPart = child.name;
      try {
        const [rows, existing] = await Promise.all([
          this.getChildPartSublotSupply(childPart, planDate, dateStr),
          prisma.dpsSupplyTransaction.findMany({ where: { partName: childPart, planDate } }),
        ]);
        // Sublots that get RM; a sublot without RM is kept only while the child still has
        // allocations on it (they stay linked and show as over-allocated)
        const allocatedSublots = new Set(
          (await prisma.dpsDemandTransaction.findMany({
            where: { partName: childPart, planDate, sublot: { not: 'GLOBAL' } },
            select: { sublot: true },
          })).map(a => a.sublot),
        );
        const existingSublots = new Set(existing.map(e => e.sublot));
        const internal = rows.filter(
          r => r.supplyWeight > 0 || (existingSublots.has(r.sublot) && allocatedSublots.has(r.sublot)),
        );
        const external = existing
          .filter(e => e.sublot.startsWith('EXT-'))
          .map(e => ({
            sublot: e.sublot,
            count: e.count,
            avgWeight: Number(e.avgWeight),
            supplyWeight: Number(e.supplyWeight),
          }));
        const payload = [...internal, ...external];
        if (payload.length === 0) {
          // Nothing sent any more: the child's supply of the day is cleared
          if (existing.length > 0) await this.saveDpsSupply(childPart, dateStr, []);
          results.push({ partName: childPart, totalKg: 0, sublots: 0, hasAllocations: false, skipped: 'ไม่มี RM ส่งให้' });
          continue;
        }
        await this.saveDpsSupply(childPart, dateStr, payload);
        const allocated = await prisma.dpsDemandTransaction.count({
          where: { partName: childPart, planDate, sublot: { not: 'GLOBAL' } },
        });
        // The child's own Auto Transfer depends on its supply
        await this.refreshAutoTransfersIfAny(childPart, dateStr);
        results.push({
          partName: childPart,
          totalKg: Number(internal.reduce((sum, r) => sum + Number(r.supplyWeight || 0), 0).toFixed(2)),
          sublots: internal.length,
          hasAllocations: allocated > 0,
        });
      } catch (err) {
        if (err instanceof BadRequestException) {
          // e.g. no machine between the parts: this child is not fed through Toridas
          // The parent has no supply this day (e.g. cleared): its RM to the child is gone
          const parentSublots = await prisma.dpsSupplyTransaction.count({
            where: { partName: parentPartName, planDate, NOT: { sublot: { startsWith: 'EXT-' } } },
          });
          if (parentSublots === 0) {
            await this.clearChildInternalSupply(childPart, planDate, dateStr).catch(e =>
              console.error(`[DpsService] clear ${childPart} supply failed:`, e),
            );
          }
          results.push({
            partName: childPart,
            totalKg: 0,
            sublots: 0,
            hasAllocations: false,
            skipped: String((err.getResponse() as any)?.message ?? err.message),
          });
          continue;
        }
        console.error(`[DpsService] Push supply ${parentPartName} -> ${childPart} failed:`, err);
        results.push({ partName: childPart, totalKg: 0, sublots: 0, hasAllocations: false, error: 'บันทึก Supply ไม่สำเร็จ' });
      }
    }
    return results;
  }

  /** Button "ส่งเนื้อเหลือไปวันถัดไป": rebuild leftover transfers from the saved allocations. */
  async autoTransferLeftover(partName: string, dateStr: string) {
    return this.autoAllocate(partName, dateStr, undefined, undefined, 'leftoverOnly');
  }

  /** Remove the automatic leftover transfers of a day (manual rows stay). */
  async clearAutoTransfers(partName: string, dateStr: string) {
    const planDate = new Date(dateStr);
    const result = await prisma.dpsRmTransfer.deleteMany({
      where: { partName, planDate, isAutoLeftover: true },
    });
    // RM to child parts (BL) may have been removed with them
    const childSupplies = await this.pushSupplyToChildParts(partName, dateStr);
    return { success: true, count: result.count, childSupplies };
  }

  private toPayloadOrder(order: any) {
    return {
      soNumber: order.soNumber,
      lineNumber: order.lineNumber || '-',
      itemCode: order.itemCode,
      itemName: order.itemName,
      itemCategory: order.itemCategory || 'product',
    };
  }

  // Clear Saved DPS Demands
  async clearDpsDemands(partName: string, dateStr: string, sublot?: string) {
    const planDate = new Date(dateStr);
    const whereClause: any = { partName, planDate };
    if (sublot && sublot !== 'ALL') {
      whereClause.sublot = sublot;
    }
    const result = await prisma.dpsDemandTransaction.deleteMany({
      where: whereClause,
    });
    return { success: true, count: result.count };
  }

  // 3. Fetch Saved DPS Demands (for the DPS page)
  async getSavedDpsDemands(partName: string, dateStr: string, sublot?: string) {
    const planDate = new Date(dateStr);
    
    const whereClause: any = { partName, planDate };
    if (sublot) {
      whereClause.sublot = sublot;
    }

    const [orders, { itemLocationMap }, resolver] = await Promise.all([
      prisma.dpsDemandTransaction.findMany({
        where: whereClause,
      }),
      this.getItemLocationsMap(partName),
      this.loadRmSizeResolver(partName),
    ]);

    const categoryOrder: Record<string, number> = {
      'product': 1,
      'coproduct': 2,
      'byproduct': 3,
    };

    const result = orders.map(o => ({
      ...o,
      plannedQty: Number(o.plannedQty),
      // Screen works with size names; the stored id(s) are kept in allocatedRmSizeId
      allocatedRmSizeId: o.allocatedRmSize,
      allocatedRmSize: resolver.toName(o.allocatedRmSize),
      location: itemLocationMap[o.itemCode] || '-',
    }));

    result.sort((a, b) => {
      const catA = categoryOrder[(a.itemCategory || '').toLowerCase()] || 4;
      const catB = categoryOrder[(b.itemCategory || '').toLowerCase()] || 4;
      if (catA !== catB) return catA - catB;
      if (a.soNumber !== b.soNumber) return a.soNumber.localeCompare(b.soNumber);
      if (a.itemCode !== b.itemCode) return a.itemCode.localeCompare(b.itemCode);
      return String(a.lineNumber).localeCompare(String(b.lineNumber), undefined, { numeric: true });
    });

    return result;
  }

  // 4. Fetch Sublot Supply candidates (for the "Supply" modal)
  // - Main part (board has a MAIN node): Daily Chicken Receiving (by receiveDate) per sublot
  //   x MAIN yield x PART yield — same formula as MPS supply.
  // - Child part (sub-board, e.g. BL under BIL): RM remaining in the parent part's DPS sublots
  //   (after parent allocations, net of transfers) converted through the Toridas machine.
  // Rows: count/avgWeight = birds (avgWeight drives the Weight Distribution lookup),
  //       supplyWeight/totalWeight = RM kg available to this part.
  async getMpsSupply(partName: string, dateStr: string) {
    const planDate = new Date(dateStr);

    const [board, extSupplies] = await Promise.all([
      this.mpsService.findFlowBoardWithRelations(partName),
      prisma.externalRmSupply.findMany({
        where: {
          partName,
          date: planDate
        },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      })
    ]);

    const mainNode = board ? this.findMainNode(board) : null;
    const partNode = board ? this.findPartNode(board, partName) : null;

    const result: any[] =
      board && !mainNode && partNode
        ? await this.getChildPartSublotSupply(partName, planDate, dateStr)
        : await this.getMainPartSublotSupply(partName, planDate, mainNode, partNode);

    // Append External RM supplies as dedicated sublots. Names already saved in DPS supply are
    // kept so allocations/transfers on them stay linked when other external records change.
    const savedExtSublots = (
      await prisma.dpsSupplyTransaction.findMany({
        where: { partName, planDate, sublot: { startsWith: 'EXT-' } },
        select: { sublot: true },
      })
    ).map(r => r.sublot);
    const extNames = this.assignExternalSublotNames(extSupplies, savedExtSublots);
    for (const es of extSupplies) {
      const extSublotName = extNames.get(es.id)!;
      const extWeight = Number(es.quantityKg || 0);
      result.push({
        id: `ext-${es.id}`,
        date: es.date.toISOString(),
        sublot: extSublotName,
        count: 0,
        totalWeight: extWeight,
        supplyWeight: extWeight,
        avgWeight: 0,
        isExternal: true,
        rmSizeName: es.rmSizeName,
        partRmSizeId: es.partRmSizeId,
        supplierName: es.supplierName || 'External Vendor',
      });
    }

    // Natural sort for sublot string (e.g. 1, 2, 10, EXT...)
    result.sort((a, b) => (a.sublot || '').localeCompare(b.sublot || '', undefined, { numeric: true }));

    return result;
  }

  // RM size values in dps_demand_transactions are stored as part_rm_sizes.id (comma separated for
  // GLOBAL rows). The screen works with size names, so convert on save (toId) and on read (toName).
  // Values that are not a known size of this part ('-', 'Unsize', external names) are kept as-is,
  // and legacy rows that still hold names read back unchanged.
  async loadRmSizeResolver(partName: string) {
    const sizes = await prisma.partRmSize.findMany({ where: { partName } });
    const normalize = (v: string) => v.replace(/[\s-]+/g, '').toLowerCase();
    const byId = new Map(sizes.map(s => [String(s.id), rmSizeLabel(s)]));
    const byName = new Map(sizes.map(s => [normalize(rmSizeLabel(s)), String(s.id)]));
    const mapParts = (value: any, fn: (part: string) => string, joiner: string) => {
      if (value === null || value === undefined || value === '') return null;
      return String(value)
        .split(',')
        .map(p => p.trim())
        .filter(Boolean)
        .map(fn)
        .join(joiner);
    };
    return {
      toId: (value: any) =>
        mapParts(value, p => (byId.has(p) ? p : byName.get(normalize(p)) ?? p), ',')?.slice(0, 100) ?? null,
      toName: (value: any) => mapParts(value, p => byId.get(p) ?? p, ', '),
    };
  }

  // Same order line: SO + item, and line number when both sides have one ('-' = legacy row without line)
  private isSameOrderLine(a: any, b: any): boolean {
    if (a.soNumber !== b.soNumber || a.itemCode !== b.itemCode) return false;
    const la = a.lineNumber || '-';
    const lb = b.lineNumber || '-';
    return la === '-' || lb === '-' || la === lb;
  }

  // Base sublot name of an External RM supply: EXT-<size>[-<supplier>]
  private externalSublotBase(es: any): string {
    return `EXT-${es.rmSizeName || 'RM'}${es.supplierName ? `-${es.supplierName}` : ''}`;
  }

  // Short, stable tag from the record id (used only when two records share a base name)
  private externalSublotTag(es: any): string {
    return String(es.id).replace(/-/g, '').slice(0, 6);
  }

  /**
   * Find the External RM record behind a saved EXT sublot name.
   * Handles current names ("EXT-x", "EXT-x #a1b2c3") and legacy index names ("EXT-x #2").
   */
  resolveExternalSupply(sublot: string, extSupplies: any[]): any | undefined {
    const m = /^(.*?)(?: #(\S+))?$/.exec(sublot);
    const base = m?.[1] ?? sublot;
    const tag = m?.[2];
    const sameBase = extSupplies.filter(es => this.externalSublotBase(es) === base);
    if (tag) {
      const byTag = sameBase.find(es => this.externalSublotTag(es) === tag);
      if (byTag) return byTag;
      if (/^\d+$/.test(tag)) {
        // Legacy: "#n" was the position among all external records of the day
        const legacy = extSupplies[Number(tag) - 1];
        if (legacy && this.externalSublotBase(legacy) === base) return legacy;
      }
    }
    return sameBase.length === 1 ? sameBase[0] : undefined;
  }

  /**
   * Sublot name per External RM record (id -> name). Saved names are reused when they still
   * resolve to a record; new records get "EXT-<size>[-<supplier>]", plus " #<id tag>" only when
   * that name is already taken.
   */
  assignExternalSublotNames(extSupplies: any[], savedSublots: string[] = []): Map<string, string> {
    const names = new Map<string, string>();
    const used = new Set<string>();
    for (const sublot of savedSublots) {
      const es = this.resolveExternalSupply(sublot, extSupplies);
      if (es && !names.has(es.id) && !used.has(sublot)) {
        names.set(es.id, sublot);
        used.add(sublot);
      }
    }
    const baseCount = new Map<string, number>();
    for (const es of extSupplies) {
      const b = this.externalSublotBase(es);
      baseCount.set(b, (baseCount.get(b) || 0) + 1);
    }
    for (const es of extSupplies) {
      if (names.has(es.id)) continue;
      const base = this.externalSublotBase(es);
      let name = (baseCount.get(base) || 0) > 1 || used.has(base) ? `${base} #${this.externalSublotTag(es)}` : base;
      if (used.has(name)) name = `${base} #${String(es.id).replace(/-/g, '')}`;
      names.set(es.id, name.slice(0, 100));
      used.add(name);
    }
    return names;
  }

  private parseNodeData(node: any): Record<string, any> {
    try {
      return typeof node?.data === 'string' ? JSON.parse(node.data || '{}') : node?.data || {};
    } catch {
      return {};
    }
  }

  // Same rule as the MPS "Create Supply" (frontend): first data key containing "yield", default 100
  private getNodeYield(node: any): number {
    const data = this.parseNodeData(node);
    const key = Object.keys(data).find(k => k.toLowerCase().includes('yield'));
    const val = key ? Number(data[key]) : NaN;
    return Number.isFinite(val) && val > 0 ? val : 100;
  }

  private findMainNode(board: any) {
    return (board.nodes || []).find(
      (n: any) => n.nodeType?.typeCode === 'MAIN' || n.name?.trim().toLowerCase() === 'chicken',
    ) || null;
  }

  private findPartNode(board: any, partName: string) {
    const target = partName.trim().toLowerCase();
    const partNodes = (board.nodes || []).filter((n: any) => n.nodeType?.typeCode === 'PART');
    return (
      partNodes.find((n: any) => n.name?.trim().toLowerCase() === target) ||
      partNodes.find((n: any) => n.name?.toLowerCase().includes(target)) ||
      partNodes[0] ||
      null
    );
  }

  private async getMainPartSublotSupply(
    partName: string,
    planDate: Date,
    mainNode: any,
    partNode: any,
  ) {
    if (!mainNode || !partNode) {
      throw new BadRequestException(
        `ไม่พบ Node MAIN/PART ใน Production Flow ของ ${partName} จึงคำนวณ Yield ของ Supply ไม่ได้`,
      );
    }

    const mainYield = this.getNodeYield(mainNode);
    const partYield = this.getNodeYield(partNode);
    const yieldFactor = (mainYield / 100) * (partYield / 100);

    const receipts = await prisma.dailyChickenReceiving.findMany({
      where: { receiveDate: planDate },
    });

    const aggregated: Record<string, any> = {};
    for (const s of receipts) {
      const sublot = s.sublot || 'Unknown';
      if (!aggregated[sublot]) {
        aggregated[sublot] = {
          id: `sublot-${sublot}-${planDate.getTime()}`,
          date: s.receiveDate.toISOString(),
          sublot,
          count: 0,
          birdWeight: 0,
          isExternal: false,
          mainYield,
          partYield,
          birdsByShift: {} as Record<string, number>,
          farms: new Set<string>(),
        };
      }
      aggregated[sublot].count += Number(s.totalCount || 0);
      aggregated[sublot].birdWeight += Number(s.totalWeight || 0);
      if (s.shift) {
        const shift = s.shift.trim().toUpperCase();
        aggregated[sublot].birdsByShift[shift] = (aggregated[sublot].birdsByShift[shift] || 0) + Number(s.totalCount || 0);
      }
      if (s.farmName) aggregated[sublot].farms.add(s.farmName);
    }

    return Object.values(aggregated).map((s: any) => {
      const rmWeight = Number((s.birdWeight * yieldFactor).toFixed(2));
      const { birdsByShift, farms, ...rest } = s;
      return {
        ...rest,
        shift: dominantShift(birdsByShift),
        farmName: Array.from(farms as Set<string>).join(', ') || null,
        avgWeight: s.count > 0 ? s.birdWeight / s.count : 0,
        supplyWeight: rmWeight,
        totalWeight: rmWeight,
      };
    });
  }

  /** Child parts this part feeds through a Toridas machine (Production Flow). */
  async toridasChildParts(partName: string): Promise<string[]> {
    const board = await this.mpsService.findFlowBoardWithRelations(partName);
    if (!board) return [];
    const children = this.mpsService
      .getChildSubBoardNodes(board)
      .filter(c => c.name && c.name.toLowerCase() !== partName.toLowerCase());
    const result: string[] = [];
    for (const child of children) {
      const flow = await this.mpsService.extractToridasFlowConfig(board, partName, child);
      if (flow.hasMachine) result.push(child.name);
    }
    return result;
  }

  /** Children whose "Part <child>" rows of this day were set by the user (not by the system). */
  private async manualChildParts(partName: string, planDate: Date): Promise<Set<string>> {
    const rows = await prisma.dpsRmTransfer.findMany({
      where: { partName, planDate, isAutoLeftover: false, sourceDest: { startsWith: TO_PART_PREFIX } },
      select: { sourceDest: true },
    });
    return new Set(rows.map(r => r.sourceDest.slice(TO_PART_PREFIX.length)));
  }

  /**
   * The child has no RM from the parent this day: drop its internal sublots (External RM stays)
   * unless the child has allocations on them.
   */
  private async clearChildInternalSupply(childPart: string, planDate: Date, dateStr: string) {
    const existing = await prisma.dpsSupplyTransaction.findMany({ where: { partName: childPart, planDate } });
    if (!existing.some(e => !e.sublot.startsWith('EXT-'))) return;
    const allocated = new Set(
      (await prisma.dpsDemandTransaction.findMany({
        where: { partName: childPart, planDate, sublot: { not: 'GLOBAL' } },
        select: { sublot: true },
      })).map(a => a.sublot),
    );
    const keep = existing
      .filter(e => e.sublot.startsWith('EXT-') || allocated.has(e.sublot))
      .map(e => ({
        sublot: e.sublot,
        count: e.count,
        avgWeight: Number(e.avgWeight),
        supplyWeight: e.sublot.startsWith('EXT-') ? Number(e.supplyWeight) : 0,
      }));
    await this.saveDpsSupply(childPart, dateStr, keep);
  }

  private async getChildPartSublotSupply(partName: string, planDate: Date, dateStr: string) {
    const parentInfo = await this.mpsService.findParentFlowForChildPart(partName);
    if (!parentInfo) {
      throw new BadRequestException(`ไม่พบ Flow Board ต้นทางสำหรับคำนวณ Supply ของ ${partName}`);
    }
    const { parentBoard, parentPartName, childNodeId } = parentInfo;
    const childRaw = (parentBoard.nodes || []).find((n: any) => n.id === childNodeId);
    const childNode = childRaw
      ? { nodeId: childRaw.id, name: childRaw.name, data: this.parseNodeData(childRaw) }
      : undefined;

    const { rows, metrics, totalOffered } = await this.toridasFromParentDps(
      parentBoard,
      parentPartName,
      partName,
      childNode,
      planDate,
      dateStr,
    );

    // Part of the offered RM the machine takes (capacity), as parent RM per sublot
    const takenRatio = totalOffered > 0
      ? Math.min(1, Number(metrics.toridasInputKg || 0) / totalOffered)
      : 0;
    return rows.map(r => {
      const share = totalOffered > 0 ? r.offeredKg / totalOffered : 0;
      const rmWeight = Number((metrics.bonelessOutputKg * share).toFixed(2));
      return {
        id: `sublot-${r.sublot}-${planDate.getTime()}`,
        date: planDate.toISOString(),
        sublot: r.sublot,
        count: r.count,
        avgWeight: r.avgWeight,
        birdWeight: null,
        parentPartName,
        parentRemainingKg: Number(r.parentRemainingKg.toFixed(2)),
        parentTakenKg: Number((r.parentRemainingKg * takenRatio).toFixed(2)),
        supplyWeight: rmWeight,
        totalWeight: rmWeight,
        isExternal: false,
        missingAvgWeight: Boolean(metrics.missingAvgWeight),
      };
    });
  }

  /**
   * Toridas by-products of a parent part per DPS sublot (Generated Outputs card): the day's
   * Toridas run (from the parent's RM left in DPS) split to sublots by what each sublot offered.
   */
  async getToridasOutputs(partName: string, dateStr: string) {
    const planDate = new Date(dateStr);
    const empty = {
      sublots: {} as Record<string, ToridasByProduct[]>,
      day: [] as ToridasByProduct[],
      runs: [] as ToridasRun[],
    };
    const board = await this.mpsService.findFlowBoardWithRelations(partName);
    if (!board) return empty;
    const children = this.mpsService
      .getChildSubBoardNodes(board)
      .filter(c => c.name && c.name.toLowerCase() !== partName.toLowerCase());

    const add = (list: ToridasByProduct[], bp: ToridasByProduct) => {
      const same = list.find(x => x.name === bp.name && x.itemCode === bp.itemCode);
      if (same) same.weightKg += bp.weightKg;
      else list.push({ ...bp });
    };

    for (const child of children) {
      let result: Awaited<ReturnType<DpsService['toridasFromParentDps']>>;
      try {
        result = await this.toridasFromParentDps(board, partName, child.name, child, planDate, dateStr);
      } catch (err) {
        if (err instanceof BadRequestException) continue; // no machine / no supply: nothing generated
        throw err;
      }
      const { rows, metrics, totalOffered } = result;
      if (Number(metrics.toridasInputKg || 0) > 0) {
        empty.runs.push({
          childPart: child.name,
          toridasInputKg: Number(metrics.toridasInputKg || 0),
          overflowKg: Number(metrics.overflowBoneInKg || 0),
          linesNeeded: Number(metrics.linesNeeded || 0),
          shiftsNeeded: Number(metrics.shiftsNeeded || 0),
          workersNeeded: Number(metrics.workersNeeded || 0),
        });
      }
      for (const bp of metrics.byProducts || []) {
        const weight = Number(bp.weightKg || 0);
        if (weight <= 0) continue;
        const base = { name: bp.name, itemCode: bp.itemCode, yieldPercent: bp.yieldPercent };
        add(empty.day, { ...base, weightKg: weight });
        for (const r of rows) {
          const share = totalOffered > 0 ? r.offeredKg / totalOffered : 0;
          if (share <= 0) continue;
          add((empty.sublots[r.sublot] ||= []), { ...base, weightKg: weight * share });
        }
      }
    }
    const round = (list: ToridasByProduct[]) =>
      list.forEach(x => (x.weightKg = Number(x.weightKg.toFixed(2))));
    round(empty.day);
    Object.values(empty.sublots).forEach(round);
    return empty;
  }

  /**
   * One day of Toridas from a parent part's DPS: RM left per parent sublot (supply + transfers
   * - parent product allocations), offered to the machine, capacity applied on the day total.
   */
  private async toridasFromParentDps(
    parentBoard: any,
    parentPartName: string,
    childPartName: string,
    childNode: { nodeId: string; name: string; data: Record<string, any> } | undefined,
    planDate: Date,
    dateStr: string,
  ) {
    const partName = childPartName;
    const flowConfig = await this.mpsService.extractToridasFlowConfig(
      parentBoard,
      parentPartName,
      childNode,
    );
    if (!flowConfig.hasMachine) {
      throw new BadRequestException(
        `ไม่พบเครื่องจักรระหว่าง ${parentPartName} → ${partName} ใน Production Flow`,
      );
    }

    const [parentSuppliesAll, partRows] = await Promise.all([
      prisma.dpsSupplyTransaction.findMany({ where: { partName: parentPartName, planDate } }),
      prisma.dpsRmTransfer.findMany({
        where: { partName: parentPartName, planDate, sourceDest: toPartDest(partName), type: 'OUT' },
      }),
    ]);

    // External RM of the parent is bought for parent items, it does not feed the machine
    const parentSupplies = parentSuppliesAll.filter(s => !s.sublot.startsWith('EXT-'));
    if (parentSupplies.length === 0) {
      throw new BadRequestException(
        `ไม่พบ Supply ใน DPS ของ ${parentPartName} วันที่ ${dateStr} กรุณาสร้าง Supply ของ ${parentPartName} ก่อน`,
      );
    }

    // The parent's "Part <child>" RM Transfer rows (written by Auto Allocate / Auto Transfer, or
    // by the user) are exactly what the child gets: no rows = no RM for the child
    const sentKg: Record<string, number> = {};
    for (const t of partRows) sentKg[t.sublot] = (sentKg[t.sublot] || 0) + Number(t.qty || 0);
    const rows = parentSupplies.map(s => {
      const remaining = Math.max(0, sentKg[s.sublot] || 0);
      return {
        sublot: s.sublot,
        count: Number(s.count || 0),
        avgWeight: Number(s.avgWeight || 0),
        parentRemainingKg: remaining,
        offeredKg: remaining * flowConfig.inputSplitFactor,
      };
    });

    // Toridas capacity is a day-level constraint: run it on the day total, then split the output
    // back to sublots in proportion to what each sublot offered.
    const totalOffered = rows.reduce((sum, r) => sum + r.offeredKg, 0);
    const totalBirds = rows.reduce((sum, r) => sum + r.count, 0);
    const dayAvgWeight = totalBirds > 0
      ? rows.reduce((sum, r) => sum + r.avgWeight * r.count, 0) / totalBirds
      : 0;
    const metrics = calculateToridasCapacity(totalOffered, dayAvgWeight, flowConfig.toridasCfg, dateStr);

    return { rows, metrics, totalOffered, flowConfig };
  }

  /** Supply saved / cleared on the DPS screen: child parts (BL) follow the parent's sublots. */
  async saveDpsSupplyFromScreen(partName: string, dateStr: string, supplies: any[]) {
    const res = await this.saveDpsSupply(partName, dateStr, supplies);
    let childSupplies: ChildSupplyPushResult[] = [];
    try {
      childSupplies = await this.pushSupplyToChildParts(partName, dateStr);
    } catch (err) {
      console.error(`[DpsService] child supply push failed for ${partName} ${dateStr}:`, err);
    }
    return { ...res, childSupplies };
  }

  // 5. Save Selected Supply to DPS Table
  async saveDpsSupply(partName: string, dateStr: string, supplies: any[]) {
    const planDate = new Date(dateStr);
    
    await prisma.$transaction(async (tx) => {
      const existing = await tx.dpsSupplyTransaction.findMany({
        where: { partName, planDate }
      });

      if (supplies && supplies.length > 0) {
        // Aggregate by sublot
        const aggregated: Record<string, any> = {};
        for (const s of supplies) {
          const sublot = s.sublot || 'Unknown';
          const count = Number(s.count || 0);
          const weight = Number(s.supplyWeight || s.totalWeight || 0);
          // avgWeight is the bird average (kg/bird) used for the Weight Distribution lookup.
          // It must NOT be derived from supplyWeight, which is RM after yield.
          const avg = Number(s.avgWeight || 0);

          if (!aggregated[sublot]) {
            aggregated[sublot] = {
              sublot,
              count: 0,
              supplyWeight: 0,
              avgWeightedSum: 0,
            };
          }
          aggregated[sublot].count += count;
          aggregated[sublot].supplyWeight += weight;
          aggregated[sublot].avgWeightedSum += avg * count;
        }

        const incomingSublots = new Set(Object.keys(aggregated));
        const removed = existing.filter(e => !incomingSublots.has(e.sublot));

        if (removed.length > 0) {
          await tx.dpsSupplyTransaction.deleteMany({
            where: { id: { in: removed.map(e => e.id) } }
          });
          await this.deleteSublotDependents(tx, partName, planDate, removed.map(e => e.sublot));
        }

        const createData = Object.values(aggregated).map(s => {
          const count = s.count;
          const supplyWeight = s.supplyWeight;
          const avgWeight = count > 0
            ? (s.avgWeightedSum > 0 ? s.avgWeightedSum / count : supplyWeight / count)
            : 0;
          return {
            partName,
            planDate,
            sublot: s.sublot,
            count,
            avgWeight,
            supplyWeight,
          };
        });

        for (const s of createData) {
          await tx.dpsSupplyTransaction.upsert({
            where: {
              partName_planDate_sublot: {
                partName,
                planDate,
                sublot: s.sublot
              }
            },
            update: {
              count: s.count,
              avgWeight: s.avgWeight,
              supplyWeight: s.supplyWeight,
            },
            create: {
              partName,
              planDate,
              sublot: s.sublot,
              count: s.count,
              avgWeight: s.avgWeight,
              supplyWeight: s.supplyWeight,
            }
          });
        }
      } else {
        // If supplies is empty, delete all existing for this date
        await tx.dpsSupplyTransaction.deleteMany({
          where: { partName, planDate }
        });
        await this.deleteSublotDependents(tx, partName, planDate, existing.map(e => e.sublot));
      }
    });

    return { success: true };
  }

  // Remove allocations and RM transfers that belong to sublots no longer in the supply,
  // plus transfers from other sublots pointing to them. GLOBAL demands are kept.
  private async deleteSublotDependents(
    tx: any,
    partName: string,
    planDate: Date,
    sublots: string[],
  ) {
    const targets = sublots.filter(s => s && s !== 'GLOBAL');
    if (targets.length === 0) return;

    await tx.dpsDemandTransaction.deleteMany({
      where: { partName, planDate, sublot: { in: targets } }
    });
    await tx.dpsRmTransfer.deleteMany({
      where: {
        partName,
        planDate,
        OR: [
          { sublot: { in: targets } },
          { sourceDest: { in: targets.map(s => `Sublot ${s}`) } },
        ],
      }
    });
  }

  // 6. Fetch Saved DPS Supply
  async getSavedDpsSupply(partName: string, dateStr: string) {
    const planDate = new Date(dateStr);
    
    // We only need the exact day for DPS
    const supplies = await prisma.dpsSupplyTransaction.findMany({
      where: {
        partName,
        planDate: planDate
      }
    });

    // Natural sort for sublot string
    supplies.sort((a, b) => (a.sublot || '').localeCompare(b.sublot || '', undefined, { numeric: true }));

    const shifts = supplies.length > 0 ? await this.getSublotShifts(dateStr) : new Map<string, SublotShiftInfo>();
    const childSplit = supplies.length > 0 ? await this.childSizeSplit(partName, planDate) : null;
    const sizeById = new Map((childSplit?.mapping.childSizes ?? []).map(z => [z.id, z]));
    const sizeBreakdownOf = (sublot: string, weight: number) => {
      const split = childSplit?.bySublot[sublot];
      if (!split) return null;
      return scaleSizeKg(split, weight).map(x => {
        const size = x.partRmSizeId !== null ? sizeById.get(x.partRmSizeId) : undefined;
        return {
          partRmSizeId: size ? size.id : null,
          name: size ? rmSizeLabel(size) : 'Unsize',
          minSize: size ? Number(size.minSize) || 0 : 0,
          kg: Number(x.kg.toFixed(2)),
        };
      });
    };

    return supplies.map(s => ({
      id: s.id,
      date: s.planDate.toISOString(),
      sublot: s.sublot,
      count: Number(s.count),
      avgWeight: Number(s.avgWeight),
      supplyWeight: Number(s.supplyWeight),
      totalWeight: Number(s.supplyWeight), // Alias for frontend
      // Shift / farm come from the daily chicken receiving (External RM sublots have none)
      shift: shifts.get(s.sublot)?.shift ?? null,
      farmName: shifts.get(s.sublot)?.farmName ?? null,
      // Child part with a size mapping: RM per size from the parent's sizes (null = Weight Distribution)
      sizeBreakdown: s.sublot.startsWith('EXT-') ? null : sizeBreakdownOf(s.sublot, Number(s.supplyWeight)),
    }));
  }

  /**
   * Child part (e.g. BL) with an RM size mapping: per sublot, its RM split by size from the
   * parent's "Part <child>" RM Transfer rows (parent size -> mapped child size). Sublots
   * without such rows are left out (they use the Weight Distribution). null = no mapping.
   */
  private async childSizeSplit(
    partName: string,
    planDate: Date,
  ): Promise<{ mapping: ChildSizeMapping; bySublot: Record<string, SizeKg[]> } | null> {
    const mapping = await loadChildSizeMapping(partName);
    if (!mapping) return null;
    const rows = await prisma.dpsRmTransfer.findMany({
      where: { partName: mapping.parentPartName, planDate, sourceDest: toPartDest(partName) },
    });
    const parentBySublot: Record<string, Array<{ parentRmSizeId: number | null; kg: number }>> = {};
    for (const r of rows) {
      (parentBySublot[r.sublot] ||= []).push({
        parentRmSizeId: mapping.parentIdByLabel.get(normalizeSizeLabel(r.rmSize)) ?? null,
        kg: Number(r.qty) || 0,
      });
    }
    const bySublot: Record<string, SizeKg[]> = {};
    for (const [sublot, list] of Object.entries(parentBySublot)) {
      const mapped = mapParentToChildSizes(list, mapping);
      if (mapped.length > 0) bySublot[sublot] = mapped;
    }
    return { mapping, bySublot };
  }

  /**
   * Shift and farm of each sublot of a day, from the daily chicken receiving. Sublot names are
   * plant-wide (the same for parent and child parts), so this works for every part.
   */
  async getSublotShifts(dateStr: string): Promise<Map<string, SublotShiftInfo>> {
    const receipts = await prisma.dailyChickenReceiving.findMany({
      where: { receiveDate: new Date(dateStr) },
      select: { sublot: true, shift: true, farmName: true, totalCount: true },
    });
    const bySublot = new Map<string, { birdsByShift: Record<string, number>; farms: Set<string> }>();
    for (const r of receipts) {
      const sublot = r.sublot || 'Unknown';
      const entry = bySublot.get(sublot) ?? { birdsByShift: {}, farms: new Set<string>() };
      if (r.shift) {
        const shift = r.shift.trim().toUpperCase();
        entry.birdsByShift[shift] = (entry.birdsByShift[shift] || 0) + Number(r.totalCount || 0);
      }
      if (r.farmName) entry.farms.add(r.farmName);
      bySublot.set(sublot, entry);
    }
    const result = new Map<string, SublotShiftInfo>();
    bySublot.forEach((v, sublot) =>
      result.set(sublot, {
        shift: dominantShift(v.birdsByShift),
        farmName: Array.from(v.farms).join(', ') || null,
      }),
    )
    return result;
  }

  // 7. Save RM Transfers
  async saveTransfers(partName: string, dateStr: string, sublot: string, transfersIn: any[]) {
    const planDate = new Date(dateStr);
    // "Part <child>" rows are system rows: never replaced from the screen
    const transfers = (transfersIn || []).filter(t => !isToPartDest(t?.sourceDest));

    const [daySupplies, previousRows] = await Promise.all([
      prisma.dpsSupplyTransaction.findMany({ where: { partName, planDate }, select: { sublot: true } }),
      prisma.dpsRmTransfer.findMany({ where: { partName, planDate, sublot, isAutoLeftover: false } }),
    ]);
    const daySublots = daySupplies.map(s => s.sublot);
    if (!daySublots.includes(sublot)) {
      throw new BadRequestException(`ไม่พบ Sublot ${sublot} ใน Supply ของวันนี้`);
    }
    assertTransferRules(sublot, daySublots, transfers || []);

    await prisma.$transaction(async (tx) => {
      // Replace the manual rows only: automatic leftover rows are managed by the system
      await tx.dpsRmTransfer.deleteMany({
        where: { partName, planDate, sublot, isAutoLeftover: false, NOT: { sourceDest: { startsWith: TO_PART_PREFIX } } }
      });

      if (transfers && transfers.length > 0) {
        // Filter out automatic incoming transfers just in case they were sent
        const manualTransfers = transfers.filter(t => !t.isAuto && !t.autoLeftover);
        
        if (manualTransfers.length > 0) {
          const createData = manualTransfers.map(t => ({
            partName,
            planDate,
            sublot,
            type: t.type,
            rmSize: t.rmSize,
            qty: Number(t.qty || 0),
            sourceDest: t.sourceDest
          }));
          await tx.dpsRmTransfer.createMany({
            data: createData
          });
        }
      }
    });

    // Did the RM sent to the next production day change? Its allocations may need a re-run.
    const nextDayKey = (rows: Array<{ type: string; rmSize: string; qty: any; sourceDest: string; isAuto?: boolean }>) =>
      rows
        .filter(t => !t.isAuto && t.type === 'OUT' && t.sourceDest === NEXT_DAY && Number(t.qty) > 0)
        .map(t => `${t.rmSize}:${Number(t.qty)}`)
        .sort()
        .join('|');
    let nextDay: { date: string; hasAllocations: boolean } | null = null;
    if (nextDayKey(previousRows) !== nextDayKey(transfers || [])) {
      const { nextDate } = await this.getCrossDay(partName, dateStr);
      if (nextDate) {
        const allocated = await prisma.dpsDemandTransaction.count({
          where: { partName, planDate: new Date(nextDate), sublot: { not: 'GLOBAL' } },
        });
        nextDay = { date: nextDate, hasAllocations: allocated > 0 };
      }
    }

    const leftover = await this.refreshAutoTransfersIfAny(partName, dateStr);
    return { success: true, nextDay, leftover };
  }

  /**
   * Cross-day RM transfer info of a day: the previous / next production day (days with
   * internal supply), the first / last internal sublot, and the RM the previous production
   * day sent to "Next Day" (arrives on the first sublot of this day).
   */
  async getCrossDay(partName: string, dateStr: string): Promise<CrossDayInfo> {
    const planDate = new Date(dateStr);
    const internalOnly = { NOT: { sublot: { startsWith: 'EXT-' } } };
    const [prev, next, today] = await Promise.all([
      prisma.dpsSupplyTransaction.findFirst({
        where: { partName, planDate: { lt: planDate }, ...internalOnly },
        orderBy: { planDate: 'desc' },
        select: { planDate: true },
      }),
      prisma.dpsSupplyTransaction.findFirst({
        where: { partName, planDate: { gt: planDate }, ...internalOnly },
        orderBy: { planDate: 'asc' },
        select: { planDate: true },
      }),
      prisma.dpsSupplyTransaction.findMany({
        where: { partName, planDate },
        select: { sublot: true },
      }),
    ]);
    const sublots = internalSublotOrder(today.map(s => s.sublot));
    const toKey = (d: Date) => d.toISOString().slice(0, 10);

    const daySublots = async (d: Date | undefined) =>
      d
        ? internalSublotOrder(
            (
              await prisma.dpsSupplyTransaction.findMany({
                where: { partName, planDate: d, ...internalOnly },
                select: { sublot: true },
              })
            ).map(s => s.sublot),
          )
        : [];
    const [carried, prevSublots, nextSublots] = await Promise.all([
      prev && sublots.length > 0
        ? prisma.dpsRmTransfer.findMany({
            where: { partName, planDate: prev.planDate, type: 'OUT', sourceDest: NEXT_DAY },
            orderBy: [{ sublot: 'asc' }, { createdAt: 'asc' }],
          })
        : Promise.resolve([]),
      daySublots(prev?.planDate),
      daySublots(next?.planDate),
    ]);

    return {
      previousDate: prev ? toKey(prev.planDate) : null,
      nextDate: next ? toKey(next.planDate) : null,
      firstSublot: sublots[0] ?? null,
      lastSublot: sublots[sublots.length - 1] ?? null,
      previousLastSublot: prevSublots[prevSublots.length - 1] ?? null,
      nextFirstSublot: nextSublots[0] ?? null,
      carryIn: carried
        .filter(t => Number(t.qty) > 0)
        .map(t => ({ id: t.id, rmSize: t.rmSize, qty: Number(t.qty), fromSublot: t.sublot, isAuto: t.isAutoLeftover })),
    };
  }

  /**
   * One RM transfer row: create / update / delete, saved right away (RM Transfer card).
   * A row is one movement, so the source sublot (OUT) and the destination (the sublot of the
   * same day, or the first sublot of the next production day for "Next Day") change together.
   * - Editing or deleting an Auto Transfer row turns all Auto rows of that day into normal rows
   *   first, so the system stops rebuilding them over the user's change.
   * - Afterwards: the day's Auto Transfer is rebuilt (when still automatic), the next production
   *   day is refreshed when RM to "Next Day" changed, and child parts (BIL -> BL) get the new RM.
   */
  async mutateTransferRow(
    partName: string,
    op:
      | { kind: 'create'; date: string; sublot: string; row: TransferRowInput }
      | { kind: 'update'; id: string; row: Partial<TransferRowInput> }
      | { kind: 'delete'; id: string },
  ) {
    let existing: Awaited<ReturnType<typeof prisma.dpsRmTransfer.findFirst>> = null;
    if (op.kind !== 'create') {
      existing = await prisma.dpsRmTransfer.findFirst({ where: { id: op.id, partName } });
      if (!existing) throw new BadRequestException('ไม่พบรายการ RM Transfer นี้ (อาจถูกแก้หรือลบไปแล้ว) กรุณารีเฟรช');
    }
    const planDate = existing ? existing.planDate : new Date((op as { date: string }).date);
    const dateStr = planDate.toISOString().slice(0, 10);
    const sublot = existing ? existing.sublot : (op as { sublot: string }).sublot;

    // The row after the change (create / update)
    let next: TransferRowInput | null = null;
    if (op.kind === 'create') next = op.row;
    if (op.kind === 'update') {
      next = {
        type: (op.row.type ?? existing!.type) as 'IN' | 'OUT',
        rmSize: op.row.rmSize ?? existing!.rmSize,
        qty: op.row.qty ?? Number(existing!.qty),
        sourceDest: op.row.sourceDest ?? existing!.sourceDest,
      };
    }
    if (next) {
      if (next.type !== 'IN' && next.type !== 'OUT') throw new BadRequestException('ประเภทต้องเป็น IN หรือ OUT');
      if (!String(next.rmSize || '').trim()) throw new BadRequestException('กรุณาเลือก RM Size');
      if (!(Number(next.qty) > 0)) throw new BadRequestException('จำนวน (kg) ต้องมากกว่า 0');
      const daySupplies = await prisma.dpsSupplyTransaction.findMany({ where: { partName, planDate }, select: { sublot: true } });
      const daySublots = daySupplies.map(s => s.sublot);
      if (!daySublots.includes(sublot)) throw new BadRequestException(`ไม่พบ Sublot ${sublot} ใน Supply ของวันที่ ${dateStr}`);
      if (existing && isToPartDest(existing.sourceDest) !== isToPartDest(next.sourceDest)) {
        throw new BadRequestException('เปลี่ยนรายการส่งให้ Part ลูกเป็นการส่งไป Sublot / วันถัดไป (หรือกลับกัน) ไม่ได้ — ลบแล้วเพิ่มใหม่แทน');
      }
      if (isToPartDest(next.sourceDest)) {
        const child = next.sourceDest.slice(TO_PART_PREFIX.length);
        if (next.type !== 'OUT') throw new BadRequestException(`การส่ง RM ให้ ${child} ต้องเป็นรายการขาออก (OUT)`);
        if (sublot.startsWith('EXT-')) throw new BadRequestException('External RM ส่งให้ Part ลูกผ่าน Toridas ไม่ได้');
        const children = await this.toridasChildParts(partName);
        if (!children.includes(child)) {
          throw new BadRequestException(`${partName} ไม่ได้ส่ง RM ให้ ${child} ผ่าน Toridas ใน Production Flow`);
        }
      } else {
        assertTransferRules(sublot, daySublots, [next]);
      }
    }

    // Touching an Auto row: the whole day leaves Auto mode (rows stay, become normal rows)
    let detachedAuto = false;
    if (existing?.isAutoLeftover) {
      await prisma.dpsRmTransfer.updateMany({ where: { partName, planDate, isAutoLeftover: true }, data: { isAutoLeftover: false } });
      detachedAuto = true;
    }

    if (op.kind === 'create') {
      await prisma.dpsRmTransfer.create({
        data: { partName, planDate, sublot, type: next!.type, rmSize: next!.rmSize, qty: Number(next!.qty), sourceDest: next!.sourceDest },
      });
    } else if (op.kind === 'update') {
      await prisma.dpsRmTransfer.update({
        where: { id: op.id },
        data: { type: next!.type, rmSize: next!.rmSize, qty: Number(next!.qty), sourceDest: next!.sourceDest, isAutoLeftover: false },
      });
    } else {
      await prisma.dpsRmTransfer.delete({ where: { id: op.id } });
    }

    // Same day: rebuild the Auto Transfer when the day is still automatic (also pushes to child parts)
    const leftover = detachedAuto ? null : await this.refreshAutoTransfersIfAny(partName, dateStr);
    let childSupplies: ChildSupplyPushResult[] = [];
    if (!leftover) {
      try {
        childSupplies = await this.pushSupplyToChildParts(partName, dateStr);
      } catch (err) {
        console.error(`[DpsService] child supply push failed for ${partName} ${dateStr}:`, err);
      }
    }

    // Next production day: its carry-in changed when RM to "Next Day" changed
    const touchesNextDay =
      (existing?.type === 'OUT' && existing.sourceDest === NEXT_DAY) ||
      (next?.type === 'OUT' && next.sourceDest === NEXT_DAY);
    let nextDay: { date: string; hasAllocations: boolean } | null = null;
    if (touchesNextDay) {
      const { nextDate } = await this.getCrossDay(partName, dateStr);
      if (nextDate) {
        const allocated = await prisma.dpsDemandTransaction.count({
          where: { partName, planDate: new Date(nextDate), sublot: { not: 'GLOBAL' } },
        });
        nextDay = { date: nextDate, hasAllocations: allocated > 0 };
        // The next day's own Auto Transfer starts from the new carry-in
        await this.refreshAutoTransfersIfAny(partName, nextDate);
      }
    }

    return { success: true, date: dateStr, sublot, detachedAuto, nextDay, leftover, childSupplies };
  }

  // 8. Fetch RM Transfers
  async getTransfers(partName: string, dateStr: string) {
    const planDate = new Date(dateStr);
    
    const transfers = await prisma.dpsRmTransfer.findMany({
      where: { partName, planDate }
    });

    return transfers.map(t => ({
      id: t.id,
      sublot: t.sublot,
      type: t.type,
      rmSize: t.rmSize,
      qty: Number(t.qty),
      sourceDest: t.sourceDest,
      isAuto: false,
      autoLeftover: t.isAutoLeftover,
    }));
  }
}
