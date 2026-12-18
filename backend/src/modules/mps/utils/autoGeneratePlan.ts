import {
  format,
  subDays,
  isSameMonth,
  addDays,
  startOfMonth,
  endOfMonth,
  isSameDay,
} from 'date-fns';
import prisma from '../../../lib/prisma';
import { isICutItem } from './icutCapacity';
import { RM_SOURCE, isExternalSource } from './rmSource';
import { pickFlowBoardForPart } from './flowBoardLookup';
import {
  buildRmBuckets,
  buildWdMatrix,
  computeICutDailyCapacity,
  matchBucketsForSpec,
  prepareSpecRules,
} from './allocationRules';
import {
  bucketsFromSizeKg,
  parseSizeBreakdown,
  scaleSizeKg,
  SizeKg,
} from './rmSizeMapping';
import { isInactiveLineStatus } from '../../master-data/erp-sale-order/line-status';

function toDbDateKey(dt: Date | string): string {
  const d = dt instanceof Date ? dt : new Date(dt);
  return d.toISOString().slice(0, 10);
}

export function isItemNode(n: any): boolean {
  if (!n) return false;
  const code = (n.nodeType?.typeCode || n.data?.nodeTypeCode || '').toUpperCase();
  return code === 'ITEM' || code === 'PRODUCT' || n.nodeTypeId === 3002 || n.nodeTypeId === 3001;
}

export function isRmNode(n: any): boolean {
  if (!n) return false;
  const code = (n.nodeType?.typeCode || n.data?.nodeTypeCode || '').toUpperCase();
  return (
    code === 'RM' ||
    code === 'RAW_MATERIAL' ||
    code === 'MATERIAL' ||
    n.nodeTypeId === 2002 ||
    n.nodeTypeId === 2001
  );
}

export function isProcessNode(n: any): boolean {
  if (!n) return false;
  const code = (n.nodeType?.typeCode || n.data?.nodeTypeCode || '').toUpperCase();
  return (
    code === 'PROCESS' ||
    code === 'OPERATION' ||
    n.nodeTypeId === 1004 ||
    n.nodeTypeId === 1001
  );
}

export function isMachineNode(n: any): boolean {
  if (!n) return false;
  const code = (n.nodeType?.typeCode || n.data?.nodeTypeCode || '').toUpperCase();
  return (
    code === 'MACHINE' ||
    code === 'EQUIPMENT' ||
    n.nodeTypeId === 1003 ||
    n.nodeTypeId === 2004 ||
    n.name?.toLowerCase().includes('machine') ||
    n.name?.toLowerCase().includes('icut') ||
    n.name?.toLowerCase().includes('toridas')
  );
}

/** Item codes downstream of an I-Cut machine node in the given Flow Boards. */
export function buildICutItemSet(flowBoards: any[]): Set<string> {
  const icutItemSet = new Set<string>();
  for (const b of flowBoards) {
    const nodes: any[] = b.nodes || [];
    const edges: any[] = b.edges || [];
    const icutNodeIds = new Set(
      nodes
        .filter((n) => {
          const nm = String(n.name || '').toLowerCase();
          return isMachineNode(n) && (nm.includes('icut') || nm.includes('i-cut'));
        })
        .map((n) => n.id),
    );
    if (icutNodeIds.size === 0) continue;
    const adj = new Map<string, string[]>();
    for (const e of edges) {
      if (!adj.has(e.source)) adj.set(e.source, []);
      adj.get(e.source)!.push(e.target);
    }
    const visited = new Set<string>();
    const queue = Array.from(icutNodeIds);
    while (queue.length > 0) {
      const curr = queue.shift()!;
      if (visited.has(curr)) continue;
      visited.add(curr);
      const node = nodes.find((n) => n.id === curr);
      if (node && isItemNode(node)) {
        try {
          const d = typeof node.data === 'string' ? JSON.parse(node.data || '{}') : node.data || {};
          if (Array.isArray(d.Items)) {
            d.Items.forEach((it: any) => {
              if (it.erpItemCode) icutItemSet.add(it.erpItemCode);
            });
          }
        } catch {}
      }
      for (const nxt of adj.get(curr) || []) {
        if (!visited.has(nxt)) queue.push(nxt);
      }
    }
  }
  return icutItemSet;
}

export async function generateAutoPlanOnServer(
  partName: string,
  currentMonthStr: string,
): Promise<{ generatedTransactions: any[]; stats: any }> {
  const currentMonth = new Date(currentMonthStr);
  const monthStart = startOfMonth(currentMonth);
  const monthEnd = endOfMonth(currentMonth);
  const dateFrom = format(monthStart, 'yyyy-MM-dd');
  const dateTo = format(monthEnd, 'yyyy-MM-dd');

  // 1. Fetch ALL data concurrently
  console.log('autoGeneratePlan: Fetching DB data...');
  const [
    supplies,
    lookaheadSupplies,
    plannedDemandsDb,
    specsArr,
    chickenWeights,
    rmSizes,
    distributions,
    weeklyRecords,
    monthlyRecords,
    monthlyPlans,
    flowBoards,
    externalSupplies,
    dateLocks,
    itemMasters,
    pastTransactions,
    capacitySettings,
    icutMachines,
  ] = await Promise.all([
    // getMpsSupply equivalent
    prisma.mpsSupply.findMany({
      where: { partName, planDate: { gte: monthStart, lte: monthEnd } },
    }),
    // next-month lookahead supplies to detect closed days immediately after monthEnd
    prisma.mpsSupply.findMany({
      where: {
        partName,
        planDate: { gt: monthEnd, lte: addDays(monthEnd, 7) },
      },
      select: { planDate: true, supplyWeight: true },
    }),
    // planned demands scoped to target month horizon (35-day lookback for backlog, 7-day lookahead for lead buffer)
    prisma.demandPlanLine.findMany({
      where: {
        partName,
        shipDate: {
          gte: subDays(monthStart, 35),
          lte: addDays(monthEnd, 7),
        },
      },
    }),
    // specs
    prisma.productSpec.findMany(),
    // weight distribution pieces
    prisma.chickenWeight.findMany({ orderBy: { minWeight: 'asc' } }),
    prisma.partRmSize.findMany({
      where: { partName },
      orderBy: { minSize: 'asc' },
    }),
    prisma.partWeightDistribution.findMany({ where: { partName } }),
    // weekly records
    prisma.weeklyChickenReceiving.findMany({
      where: { receiveDate: { gte: monthStart, lte: monthEnd } },
    }),
    // monthly records
    prisma.monthlyChickenReceiving.findMany({
      where: { receiveDate: { gte: monthStart, lte: monthEnd } },
    }),
    // existing monthly plans
    prisma.mpsProductionTransaction.findMany({
      where: { partName, planDate: { gte: monthStart, lte: monthEnd } },
    }),
    // flowboard
    prisma.flowBoard.findMany({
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
    }),
    // external RM supplies
    prisma.externalRmSupply.findMany({
      where: { partName, date: { gte: monthStart, lte: monthEnd } },
    }),
    // date locks
    prisma.mpsDateLock.findMany({
      where: {
        partName,
        planDate: { gte: monthStart, lte: monthEnd },
        isLocked: true,
      },
    }),
    // item masters with conversion rate from MTL_UOM_CLASS_CONVERSIONS
    prisma.erpItemMaster.findMany({
      select: { erpItemCode: true, erpConversionRate: true },
    }),
    // past transactions in lookback window to calculate backlog already produced
    prisma.mpsProductionTransaction.findMany({
      where: {
        partName,
        planDate: { gte: subDays(monthStart, 45), lt: monthStart },
      },
      select: { soNumber: true, lineNumber: true, itemCode: true, plannedQty: true },
    }),
    // capacity settings from SystemSetting (configured via CapacitySettings UI)
    prisma.systemSetting.findMany({
      where: { category: 'CAPACITY' },
    }),
    // I-Cut machines registered in MachineMaster for this part
    prisma.machineMaster.findMany({
      where: { partName, machineType: 'ICUT' },
    }),
  ]);

  const { maxICutHoursPerDay, defaultICutSpeedKgH } = computeICutDailyCapacity(
    capacitySettings,
    icutMachines,
  );

  // Build dynamic I-Cut item set from FlowBoards (items downstream of an ICUT machine node)
  const icutItemSet = buildICutItemSet(flowBoards as any[]);

  // Build lookup map for Secondary UOM conversion rate (MTL_UOM_CLASS_CONVERSIONS)
  const itemConversionMap = new Map<string, number>();
  itemMasters.forEach((im) => {
    if (im.erpConversionRate && Number(im.erpConversionRate) > 0) {
      itemConversionMap.set(im.erpItemCode, Number(im.erpConversionRate));
    }
  });

  // Construct wdMatrix
  const wdMatrixRecords = buildWdMatrix(chickenWeights, rmSizes, distributions);

  // Transform supplies to map
  const calculatedSupply: Record<string, number> = {};
  // Child part with a size mapping: RM per size from the parent's sizes (else Weight Distribution)
  const sizeSplitByDate: Record<string, SizeKg[]> = {};
  supplies.forEach((s: any) => {
    const split = parseSizeBreakdown(s.sizeBreakdown);
    if (split) sizeSplitByDate[s.planDate.toISOString().split('T')[0]] = split;
  });
  supplies.forEach((s) => {
    calculatedSupply[s.planDate.toISOString().split('T')[0]] = Number(
      s.supplyWeight,
    );
  });
  const hasLookaheadSupplyData = lookaheadSupplies.length > 0;
  const lookaheadSupplyDates = new Set(
    lookaheadSupplies
      .filter((s) => Number(s.supplyWeight) > 0)
      .map((s) => s.planDate.toISOString().split('T')[0]),
  );

  // Transform specs to map
  const specs: Record<string, any> = {};
  specsArr.forEach((s) => {
    specs[s.erpItemCode] = s;
    const prepared = prepareSpecRules(s.rmSizesJson, s.yieldPercent);
    specs[s.erpItemCode].parsedRmSizes = prepared.parsedRmSizes;
    specs[s.erpItemCode].precomputedRules = prepared.precomputedRules;
    specs[s.erpItemCode].isUnsizeAllowed = prepared.isUnsizeAllowed;
  });

  // Populate fallback specs from flowBoards for any demand items without explicit productSpec
  flowBoards.forEach((b: any) => {
    (b.nodes || []).forEach((n: any) => {
      try {
        const d = JSON.parse(n.data || '{}');
        if (d.Items && Array.isArray(d.Items)) {
          const itemCat = d.itemCategory || 'product';
          d.Items.forEach((item: any) => {
            if (!specs[item.erpItemCode]) {
              specs[item.erpItemCode] = {
                id: 0,
                erpItemCode: item.erpItemCode,
                itemCategory: itemCat,
                yieldPercent: 100,
                leadMinDays: 1,
                leadMaxDays: 3,
                parsedRmSizes: [],
              };
            }
          });
        }
      } catch (e) {}
    });
  });

  const candidateSoNumbers = Array.from(
    new Set(plannedDemandsDb.map((d: any) => d.soNumber).filter(Boolean)),
  );
  // SQL Server takes at most 2100 parameters per query: ask in chunks
  const inactiveHeaders: Array<{ erpOrderNumber: string }> = [];
  const SO_CHUNK = 1000;
  for (let i = 0; i < candidateSoNumbers.length; i += SO_CHUNK) {
    inactiveHeaders.push(
      ...(await prisma.erpSaleOrderHeader.findMany({
        where: {
          erpOrderNumber: { in: candidateSoNumbers.slice(i, i + SO_CHUNK) },
          erpOrderStatus: { in: ['CLOSED', 'CANCELLED'] },
        },
        select: { erpOrderNumber: true },
      })),
    );
  }

  const inactiveOrderNumbers = new Set(
    inactiveHeaders.map((h: any) => h.erpOrderNumber),
  );
  const activePlannedDemandsDb = plannedDemandsDb.filter(
    (d: any) => !inactiveOrderNumbers.has(d.soNumber),
  );

  const soNumbers = Array.from(
    new Set(activePlannedDemandsDb.map((d: any) => d.soNumber)),
  ).filter((s) => s && s.trim());
  const itemCodes = Array.from(
    new Set(activePlannedDemandsDb.map((d: any) => d.itemCode)),
  ).filter((i) => i && i.trim());

  const soLines: any[] = [];
  const chunkSize = 500;
  for (let i = 0; i < soNumbers.length; i += chunkSize) {
    const chunkSo = soNumbers.slice(i, i + chunkSize);
    const chunkWhere: any = {
      header: { erpOrderNumber: { in: chunkSo } },
    };
    if (itemCodes.length > 0 && itemCodes.length <= 1000) {
      chunkWhere.erpItemCode = { in: itemCodes };
    }
    const chunkRes = await prisma.erpSaleOrderLine.findMany({
      where: chunkWhere,
      select: {
        scheduleShipDate: true,
        erpLineNumber: true,
        erpItemCode: true,
        erpLineStatus: true,
        header: {
          select: { erpOrderNumber: true },
        },
      },
    });
    soLines.push(...chunkRes);
  }

  const soLineMap = new Map();
  // Lines cancelled / deleted in Oracle: their saved demand is not planned any more
  const inactiveLineKeys = new Set<string>();
  for (const line of soLines) {
    if (line.header) {
      const lineNumStr = line.erpLineNumber || '-';
      const key = `${line.header.erpOrderNumber}_${lineNumStr}_${line.erpItemCode}`;
      if (isInactiveLineStatus(line.erpLineStatus)) {
        inactiveLineKeys.add(key);
        continue;
      }
      soLineMap.set(key, line.scheduleShipDate);
    }
  }

  const plannedDemands = activePlannedDemandsDb
    .filter((d: any) => !inactiveLineKeys.has(`${d.soNumber}_${d.lineNumber}_${d.itemCode}`))
    .map((d: any) => ({
    ...d,
    shipDate:
      soLineMap.get(`${d.soNumber}_${d.lineNumber}_${d.itemCode}`) || null,
  }));

  // 2. Initialize Daily Supply State
  const dailySupplyState: Record<string, any[]> = {};

  const monthlyRecMap = new Map<string, any>();
  for (const r of monthlyRecords) {
    monthlyRecMap.set(toDbDateKey(r.receiveDate), r);
  }

  const weeklyRecAggMap = new Map<
    string,
    { count: number; totalWeight: number }
  >();
  for (const r of weeklyRecords) {
    const key = toDbDateKey(r.receiveDate);
    const curr = weeklyRecAggMap.get(key) || { count: 0, totalWeight: 0 };
    curr.count += Number(r.totalCount || 0);
    curr.totalWeight += Number(r.totalWeight || 0);
    weeklyRecAggMap.set(key, curr);
  }

  let d = monthStart;
  while (d <= monthEnd) {
    const dateStr = format(d, 'yyyy-MM-dd');
    const totalWeight = calculatedSupply[dateStr] || 0;

    const monthlyRec = monthlyRecMap.get(dateStr);
    const weeklyAgg = weeklyRecAggMap.get(dateStr);
    const weeklyCount = weeklyAgg ? weeklyAgg.count : 0;
    const weeklyTotalWeight = weeklyAgg ? weeklyAgg.totalWeight : 0;

    let avgWeight = 0;
    if (weeklyCount > 0) {
      avgWeight = weeklyTotalWeight / weeklyCount;
    } else if (monthlyRec) {
      avgWeight = Number(monthlyRec.averageWeight || 0);
    }

    const daySplit = sizeSplitByDate[dateStr];
    const dayBuckets: any[] = daySplit
      ? bucketsFromSizeKg(scaleSizeKg(daySplit, totalWeight), rmSizes)
      : buildRmBuckets(wdMatrixRecords, avgWeight, totalWeight);

    // Append External RM supplies for this day
    const dayExtSupplies = (externalSupplies || []).filter((es: any) => {
      const esDate = toDbDateKey(es.date);
      return esDate === dateStr;
    });

    for (const es of dayExtSupplies) {
      const esQty = Number(es.quantityKg);
      if (esQty <= 0) continue;
      const szName = es.rmSizeName || 'Unsize';
      dayBuckets.push({
        id: es.partRmSizeId ? es.partRmSizeId.toString() : szName,
        name: szName,
        minSize: 0,
        percent: 0,
        remaining: esQty,
        isExternal: true,
        supplierName: es.supplierName,
        poNumber: es.poNumber,
      });
    }

    dailySupplyState[dateStr] = dayBuckets;
    d = addDays(d, 1);
  }

  // 1.4 Deduct locked plans and handle Date Locks
  const lockedDateStrings = new Set<string>();
  (dateLocks || []).forEach((dl: any) => {
    lockedDateStrings.add(toDbDateKey(dl.planDate));
  });

  // Locked plans are transactions that have isLocked=true OR are on locked dates
  const lockedPlans = (monthlyPlans || []).filter(
    (p: any) => p.isLocked || lockedDateStrings.has(toDbDateKey(p.planDate)),
  );

  // Deduct locked plans' consumed RM from dailySupplyState
  for (const p of lockedPlans) {
    const pDateStr = toDbDateKey(p.planDate);
    const pSpec = specs[p.itemCode];
    if (!pSpec || pSpec.itemCategory !== 'product') continue;

    const pYield = pSpec.yieldPercent || 100;
    const reqRM = Number(p.plannedQty || 0) / (pYield / 100);
    // Internal plans consume chicken RM, External plans consume External RM only
    const pIsExternal = isExternalSource(p.rmSource);
    const buckets = (dailySupplyState[pDateStr] || []).filter(
      (b: any) => Boolean(b.isExternal) === pIsExternal,
    );
    if (buckets && buckets.length > 0) {
      let remainingToDeduct = reqRM;
      if (
        p.allocatedRmSize &&
        p.allocatedRmSize !== 'Unsize' &&
        p.allocatedRmSize !== 'Auto'
      ) {
        const targetBucket = buckets.find(
          (b: any) =>
            b.name === p.allocatedRmSize ||
            String(b.id) === String(p.allocatedRmSize),
        );
        if (targetBucket && targetBucket.remaining > 0) {
          const deduct = Math.min(targetBucket.remaining, remainingToDeduct);
          targetBucket.remaining -= deduct;
          remainingToDeduct -= deduct;
        }
      }
      if (remainingToDeduct > 0) {
        for (const b of buckets) {
          if (b.remaining > 0) {
            const deduct = Math.min(b.remaining, remainingToDeduct);
            b.remaining -= deduct;
            remainingToDeduct -= deduct;
            if (remainingToDeduct <= 0) break;
          }
        }
      }
    }
  }

  // For fully locked dates, ensure no remaining supply is available for auto-generation
  for (const lockedDay of lockedDateStrings) {
    if (dailySupplyState[lockedDay]) {
      dailySupplyState[lockedDay].forEach((b: any) => {
        b.remaining = 0;
      });
    }
  }

  // 1.5 Build Co-Product & By-Product Shared Pools from FlowBoard
  // We pool capacity per RM Output Node (poolId) so multiple itemCodes attached to the same output share physical capacity.
  const rmPools: Record<
    string,
    {
      id: string;
      name: string;
      yieldPercent: number;
      type: string;
      itemCodes: Set<string>;
    }
  > = {};
  const itemToPoolsMap: Record<string, string[]> = {};
  const mainToPoolMap: Record<
    string,
    { poolId: string; yieldPercent: number }[]
  > = {};

  const machinePools: { poolId: string; yieldPercent: number }[] = [];

  if (flowBoards.length > 0) {
    const board = pickFlowBoardForPart(flowBoards, partName) || flowBoards[0];
    const nodes: any[] = board?.nodes || [];
    const edges: any[] = board?.edges || [];

    // Pre-index nodes, parsed data, and edge adjacencies for O(1) traversal
    const nodeMap = new Map<string, any>();
    const nodeDataMap = new Map<string, any>();
    for (const n of nodes) {
      nodeMap.set(n.id, n);
      try {
        nodeDataMap.set(
          n.id,
          n.data
            ? typeof n.data === 'string'
              ? JSON.parse(n.data)
              : n.data
            : {},
        );
      } catch {
        nodeDataMap.set(n.id, {});
      }
    }

    const incomingEdgesMap = new Map<string, any[]>();
    const outgoingEdgesMap = new Map<string, any[]>();
    for (const e of edges) {
      if (!incomingEdgesMap.has(e.target)) incomingEdgesMap.set(e.target, []);
      incomingEdgesMap.get(e.target)!.push(e);

      if (!outgoingEdgesMap.has(e.source)) outgoingEdgesMap.set(e.source, []);
      outgoingEdgesMap.get(e.source)!.push(e);
    }

    const findIncomingEdges = (nodeId: string) =>
      incomingEdgesMap.get(nodeId) || [];
    const findOutgoingEdges = (nodeId: string) =>
      outgoingEdgesMap.get(nodeId) || [];

    const itemNodes = nodes.filter((n: any) => isItemNode(n));
    for (const itemNode of itemNodes) {
      const data = nodeDataMap.get(itemNode.id) || {};
      if (data.itemCategory !== 'product') continue;

      let chosenProcessNode: any = null;
      let minProcessNumber = 999999;

      for (const edge1 of findIncomingEdges(itemNode.id)) {
        const rmNode = nodeMap.get(edge1.source);
        if (rmNode && isRmNode(rmNode)) {
          for (const edge2 of findIncomingEdges(rmNode.id)) {
            const processNode = nodeMap.get(edge2.source);
            if (processNode && isProcessNode(processNode)) {
              const pData = nodeDataMap.get(processNode.id) || {};
              const pNum = Number(pData.Process) || 999;
              if (pNum < minProcessNumber) {
                minProcessNumber = pNum;
                chosenProcessNode = processNode;
              }
            }
          }
        }
      }

      if (!chosenProcessNode) continue;

      const processOutgoing = findOutgoingEdges(chosenProcessNode.id);
      const generatedPools: { poolId: string; yieldPercent: number }[] = [];

      for (const outEdge of processOutgoing) {
        if (
          outEdge.sourceHandle === 'coproduct' ||
          outEdge.sourceHandle === 'byproduct'
        ) {
          const targetRmNode = nodeMap.get(outEdge.target);
          if (targetRmNode) {
            const rmData = nodeDataMap.get(targetRmNode.id) || {};
            const rmYieldPercent = Number(rmData['Yield Percent']) || 0;

            if (rmYieldPercent > 0) {
              const poolKey = targetRmNode.name?.trim() || targetRmNode.id;
              if (!rmPools[poolKey]) {
                rmPools[poolKey] = {
                  id: poolKey,
                  name: targetRmNode.name,
                  yieldPercent: rmYieldPercent,
                  type:
                    outEdge.sourceHandle === 'coproduct'
                      ? 'Co-Product'
                      : 'By-Product',
                  itemCodes: new Set(),
                };
              }

              const rmOutgoing = findOutgoingEdges(targetRmNode.id);
              for (const outEdge2 of rmOutgoing) {
                const coItemNode = nodeMap.get(outEdge2.target);
                if (coItemNode && isItemNode(coItemNode)) {
                  const coData = nodeDataMap.get(coItemNode.id) || {};
                  if (coData.Items && Array.isArray(coData.Items)) {
                    for (const coItem of coData.Items) {
                      rmPools[poolKey].itemCodes.add(coItem.erpItemCode);
                      if (!itemToPoolsMap[coItem.erpItemCode])
                        itemToPoolsMap[coItem.erpItemCode] = [];
                      if (
                        !itemToPoolsMap[coItem.erpItemCode].includes(poolKey)
                      ) {
                        itemToPoolsMap[coItem.erpItemCode].push(poolKey);
                      }
                    }
                  }
                }
              }

              if (!generatedPools.some((p) => p.poolId === poolKey)) {
                generatedPools.push({
                  poolId: poolKey,
                  yieldPercent: rmYieldPercent,
                });
              }
            }
          }
        }
      }

      if (data.Items && Array.isArray(data.Items)) {
        for (const mainItem of data.Items) {
          if (!mainToPoolMap[mainItem.erpItemCode]) {
            mainToPoolMap[mainItem.erpItemCode] = [];
          }
          for (const gp of generatedPools) {
            if (
              !mainToPoolMap[mainItem.erpItemCode].some(
                (p) => p.poolId === gp.poolId,
              )
            ) {
              mainToPoolMap[mainItem.erpItemCode].push(gp);
            }
          }
        }
      }
    }

    // 1.6 Discover byproducts generated directly from Machine nodes (e.g. Toridas Machine TRD-01)
    const machineNodes = nodes.filter((n: any) => isMachineNode(n));
    for (const mNode of machineNodes) {
      const outEdges = findOutgoingEdges(mNode.id).filter(
        (e: any) =>
          e.sourceHandle === 'byproduct' || e.sourceHandle === 'coproduct',
      );
      for (const oe of outEdges) {
        const rmNode = nodeMap.get(oe.target);
        if (rmNode) {
          const rmData = nodeDataMap.get(rmNode.id) || {};
          const rmYield = Number(rmData['Yield Percent']) || 0;
          if (rmYield > 0) {
            const poolKey = rmNode.name?.trim() || rmNode.id;
            if (!rmPools[poolKey]) {
              rmPools[poolKey] = {
                id: poolKey,
                name: rmNode.name,
                yieldPercent: rmYield,
                type:
                  oe.sourceHandle === 'coproduct'
                    ? 'Co-Product'
                    : 'By-Product',
                itemCodes: new Set(),
              };
            }
            if (!machinePools.some((mp) => mp.poolId === poolKey)) {
              machinePools.push({ poolId: poolKey, yieldPercent: rmYield });
            }

            const rmOut = findOutgoingEdges(rmNode.id);
            for (const ro of rmOut) {
              const itemNode = nodeMap.get(ro.target);
              if (itemNode && isItemNode(itemNode)) {
                const itemData = nodeDataMap.get(itemNode.id) || {};
                if (itemData.Items && Array.isArray(itemData.Items)) {
                  for (const item of itemData.Items) {
                    rmPools[poolKey].itemCodes.add(item.erpItemCode);
                    if (!itemToPoolsMap[item.erpItemCode])
                      itemToPoolsMap[item.erpItemCode] = [];
                    if (!itemToPoolsMap[item.erpItemCode].includes(poolKey)) {
                      itemToPoolsMap[item.erpItemCode].push(poolKey);
                    }
                  }
                }
              }
            }
          }
        }
      }
    }
  }

  // dailyPoolSupply[dateStr][poolId] = available shared pool weight
  const dailyPoolSupply: Record<string, Record<string, number>> = {};

  // Initialize shared pool supply from machine byproducts (e.g. Toridas meat deboning)
  for (const [dateStr, totalDayWeight] of Object.entries(calculatedSupply)) {
    if (!dailyPoolSupply[dateStr]) dailyPoolSupply[dateStr] = {};
    for (const mp of machinePools) {
      const bpQty = totalDayWeight * (mp.yieldPercent / 100);
      dailyPoolSupply[dateStr][mp.poolId] =
        (dailyPoolSupply[dateStr][mp.poolId] || 0) + bpQty;
    }
  }

  // Account for locked plans in the shared Co-/By-Product pools.
  // - Only LOCKED plans (isLocked or on a locked date) are kept: unlocked plans of this
  //   month are deleted and regenerated on save, so they must not consume anything here.
  // - Their main RM was already deducted from dailySupplyState in step 1.4, so it is
  //   not deducted again here.
  for (const plan of lockedPlans) {
    const spec = specs[plan.itemCode];
    if (!spec) continue;

    const dateStr = toDbDateKey(plan.planDate);
    const qty = Number(plan.plannedQty) || 0;
    if (qty <= 0) continue;

    if (spec.itemCategory === 'product') {
      // A locked main product still yields its co-/by-products
      if (mainToPoolMap[plan.itemCode]) {
        const yieldPercent = spec.yieldPercent || 100;
        const requiredRM = qty / (yieldPercent / 100);
        for (const gp of mainToPoolMap[plan.itemCode]) {
          const poolWeight = requiredRM * (gp.yieldPercent / 100);
          if (!dailyPoolSupply[dateStr]) dailyPoolSupply[dateStr] = {};
          if (!dailyPoolSupply[dateStr][gp.poolId])
            dailyPoolSupply[dateStr][gp.poolId] = 0;
          dailyPoolSupply[dateStr][gp.poolId] += poolWeight;
        }
      }
    } else {
      // A locked co-/by-product plan consumes its shared pool
      const candidatePools = itemToPoolsMap[plan.itemCode] || [];
      for (const pId of candidatePools) {
        if (
          dailyPoolSupply[dateStr] &&
          (dailyPoolSupply[dateStr][pId] || 0) > 0
        ) {
          dailyPoolSupply[dateStr][pId] = Math.max(
            0,
            dailyPoolSupply[dateStr][pId] - qty,
          );
          break;
        }
      }
    }
  }

  // 3. Sort demands (Product first, then Co-Product, then By-Product)
  const sortedDemands = [...plannedDemands].sort((a: any, b: any) => {
    const specA = specs[a.itemCode];
    const specB = specs[b.itemCode];

    const catMap: any = { product: 1, coproduct: 2, byproduct: 3 };
    const orderA = catMap[specA?.itemCategory] || 99;
    const orderB = catMap[specB?.itemCategory] || 99;

    if (orderA !== orderB) return orderA - orderB;
    // For co-products / by-products, prioritize specific items (attached to fewer pools) over multi-pool trimmings
    if (orderA > 1) {
      const poolsCountA = (itemToPoolsMap[a.itemCode] || []).length;
      const poolsCountB = (itemToPoolsMap[b.itemCode] || []).length;
      if (poolsCountA !== poolsCountB) return poolsCountA - poolsCountB;
    }

    // Backlog / Overdue priority: orders with shipDate < monthStart come FIRST within their category!
    const isBacklogA = a.shipDate && new Date(a.shipDate) < monthStart ? 1 : 0;
    const isBacklogB = b.shipDate && new Date(b.shipDate) < monthStart ? 1 : 0;
    if (isBacklogA !== isBacklogB) return isBacklogB - isBacklogA;

    return Number(a.priority || 999) - Number(b.priority || 999);
  });

  const generatedTransactions: any[] = [];
  const splitIndexTracker: Record<string, number> = {};

  let skipNoShipDate = 0;
  let skipOutMonth = 0;
  let skipNoSupply = 0;

  // Map of past production transactions to check already fulfilled backlog
  const pastPlansMap = new Map<string, number>();
  pastTransactions.forEach((pt: any) => {
    const lineNum = String(pt.lineNumber || '').trim();
    const key = lineNum
      ? `${pt.soNumber}_${lineNum}_${pt.itemCode}`
      : `${pt.soNumber}_${pt.itemCode}`;
    pastPlansMap.set(
      key,
      (pastPlansMap.get(key) || 0) + Number(pt.plannedQty || 0),
    );
  });

  // Pre-calculate locked plans per SO+Line+Item to avoid O(N^2) bottleneck
  const monthlyPlansMap = new Map<string, number>();
  // Track daily I-Cut hours used (capped at 37.0h = 2 machines × 2 shifts × 9.25h)
  const dailyICutHoursUsed: Record<string, number> = {};

  for (const p of lockedPlans) {
    const lineNum = String(p.lineNumber || '').trim();
    const key = lineNum
      ? `${p.soNumber}_${lineNum}_${p.itemCode}`
      : `${p.soNumber}_${p.itemCode}`;
    monthlyPlansMap.set(
      key,
      (monthlyPlansMap.get(key) || 0) + Number(p.plannedQty || 0),
    );

    const dateStr = toDbDateKey(p.planDate);
    const pSpec = specs[p.itemCode];
    if (isICutItem(p.itemCode, pSpec, icutItemSet)) {
      const speed =
        pSpec?.iCutSpeed && Number(pSpec.iCutSpeed) > 0
          ? Number(pSpec.iCutSpeed)
          : defaultICutSpeedKgH;
      if (speed > 0) {
        const hrs = Number(p.plannedQty || 0) / speed;
        dailyICutHoursUsed[dateStr] = (dailyICutHoursUsed[dateStr] || 0) + hrs;
      }
    }

    const keyForTracker = `${dateStr}_${p.soNumber}_${lineNum || '_'}_${p.itemCode}`;
    splitIndexTracker[keyForTracker] = Math.max(
      splitIndexTracker[keyForTracker] ?? -1,
      p.splitIndex ?? 0,
    );
  }
  const newlyPlannedMap = new Map<string, number>();

  const currentMonthNum = currentMonth.getMonth();
  const currentYearNum = currentMonth.getFullYear();
  const toLocalDateKey = (dt: Date): string => {
    const y = dt.getFullYear();
    const m = String(dt.getMonth() + 1).padStart(2, '0');
    const day = String(dt.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  };
  const isActiveSupplyDay = (
    dateObj: Date,
    dateKey: string,
    allowExternal: boolean,
  ): boolean => {
    if (
      dateObj.getMonth() === currentMonthNum &&
      dateObj.getFullYear() === currentYearNum
    ) {
      if ((calculatedSupply[dateKey] || 0) > 0) return true;
      if (
        allowExternal &&
        (dailySupplyState[dateKey] || []).some((b: any) => b.isExternal)
      ) {
        return true;
      }
      return false;
    }
    // Sundays are non-production days; check lookahead supplies on weekdays when available
    if (dateObj.getDay() === 0) return false;
    if (dateObj > monthEnd) {
      return hasLookaheadSupplyData ? lookaheadSupplyDates.has(dateKey) : true;
    }
    return true;
  };

  // 4. Process each demand
  for (const demand of sortedDemands) {
    const spec = specs[demand.itemCode];
    if (!spec) continue;

    const lineNum = String(demand.lineNumber || '').trim();
    const key = lineNum
      ? `${demand.soNumber}_${lineNum}_${demand.itemCode}`
      : `${demand.soNumber}_${demand.itemCode}`;
    const pastPlanned = pastPlansMap.get(key) || 0;
    const alreadyPlanned = monthlyPlansMap.get(key) || 0;
    const newlyPlanned = newlyPlannedMap.get(key) || 0;

    let remainingPlanQty =
      Number(demand.planQty) - pastPlanned - alreadyPlanned - newlyPlanned;
    if (remainingPlanQty <= 0.01) continue;

    if (!demand.shipDate) {
      skipNoShipDate++;
      continue;
    }
    const shipDate = new Date(demand.shipDate);
    if (isNaN(shipDate.getTime())) {
      skipNoShipDate++;
      continue;
    }

    const isICut = isICutItem(demand.itemCode, spec, icutItemSet);
    const iCutSpeed =
      spec.iCutSpeed && Number(spec.iCutSpeed) > 0
        ? Number(spec.iCutSpeed)
        : defaultICutSpeedKgH;

    const leadMinDays = spec.leadMinDays || 1;
    let leadMaxDays = spec.leadMaxDays || 3;

    // If item requires I-Cut and cutting hours needed exceed a single day's configured capacity,
    // automatically extend leadMaxDays so there are sufficient production days before shipDate.
    if (isICut && iCutSpeed > 0 && Number.isFinite(maxICutHoursPerDay) && maxICutHoursPerDay > 0) {
      const estimatedHours = remainingPlanQty / iCutSpeed;
      const daysNeededForICut = Math.ceil(
        estimatedHours / maxICutHoursPerDay,
      );
      if (daysNeededForICut > 1) {
        leadMaxDays = Math.max(leadMaxDays, daysNeededForICut + leadMinDays);
      }
    }

    const validTargetDates: string[] = [];

    // If order is overdue backlog (shipDate < monthStart), target earliest available unlocked active dates of current month
    if (shipDate < monthStart) {
      let dPtr = new Date(monthStart);
      while (
        dPtr <= monthEnd &&
        validTargetDates.length < Math.max(1, leadMaxDays)
      ) {
        const targetDateKey = toLocalDateKey(dPtr);
        if (
          !lockedDateStrings.has(targetDateKey) &&
          isActiveSupplyDay(dPtr, targetDateKey, Boolean(spec.isExternalRm))
        ) {
          validTargetDates.push(targetDateKey);
        }
        dPtr.setDate(dPtr.getDate() + 1);
      }
    } else {
      const targetStartDate = subDays(shipDate, leadMaxDays);
      const targetEndDate = subDays(shipDate, leadMinDays);
      const currDate = new Date(targetStartDate);
      let safeguard = 0;
      let hasActiveSupplyInWindow = false;

      while (currDate <= targetEndDate && safeguard < 100) {
        const targetDateKey = toLocalDateKey(currDate);
        if (
          isActiveSupplyDay(
            currDate,
            targetDateKey,
            Boolean(spec.isExternalRm),
          )
        ) {
          hasActiveSupplyInWindow = true;
        }
        if (
          currDate.getMonth() === currentMonthNum &&
          currDate.getFullYear() === currentYearNum &&
          !lockedDateStrings.has(targetDateKey)
        ) {
          validTargetDates.push(targetDateKey);
        }
        currDate.setDate(currDate.getDate() + 1);
        safeguard++;
      }

      // Chilled items with leadMinDays === 1: if the entire lead window lands on Sunday
      // or a non-receiving day with zero supply, allow stepping back 1 day (e.g. Sunday -> Saturday).
      const isChilledLeadOne =
        (spec.productType || '').toLowerCase() === 'chilled' &&
        leadMinDays === 1;
      if (isChilledLeadOne && !hasActiveSupplyInWindow) {
        const fallbackDate = subDays(targetStartDate, 1);
        if (
          fallbackDate.getMonth() === currentMonthNum &&
          fallbackDate.getFullYear() === currentYearNum
        ) {
          const fallbackKey = toLocalDateKey(fallbackDate);
          if (
            !lockedDateStrings.has(fallbackKey) &&
            !validTargetDates.includes(fallbackKey)
          ) {
            validTargetDates.push(fallbackKey);
          }
        }
      }
    }

    if (validTargetDates.length === 0) {
      skipOutMonth++;
      continue;
    }

    const yieldPercent = spec.yieldPercent || 100;
    const requiredRM = remainingPlanQty / (yieldPercent / 100);
    const isProduct = spec.itemCategory === 'product';

    let plannedAnything = false;
    const qtyPerDayForNonProduct = remainingPlanQty / validTargetDates.length;

    for (const dateStr of validTargetDates) {
      if (remainingPlanQty <= 0.01) break;

      const buckets = dailySupplyState[dateStr];
      if (!buckets && isProduct) continue;

      if (!isProduct) {
        const candidatePools = itemToPoolsMap[demand.itemCode] || [];
        let availableCoProduct = 0;
        let chosenPoolId: string | null = null;
        for (const pId of candidatePools) {
          const avail = dailyPoolSupply[dateStr]?.[pId] || 0;
          if (avail > availableCoProduct) {
            availableCoProduct = avail;
            chosenPoolId = pId;
          }
        }

        if (availableCoProduct <= 0.01 || !chosenPoolId) continue;

        const planForToday = Math.min(remainingPlanQty, availableCoProduct);
        dailyPoolSupply[dateStr][chosenPoolId] -= planForToday;

        const keyForTracker = `${dateStr}_${demand.soNumber}_${lineNum || '_'}_${demand.itemCode}`;
        const nextIndex =
          (splitIndexTracker[keyForTracker] !== undefined
            ? splitIndexTracker[keyForTracker]
            : -1) + 1;
        splitIndexTracker[keyForTracker] = nextIndex;

        generatedTransactions.push({
          planDate: dateStr,
          soNumber: demand.soNumber,
          lineNumber: demand.lineNumber,
          itemCode: demand.itemCode,
          plannedQty: Number(planForToday.toFixed(2)),
          allocatedRmSize: null,
          rmSource: RM_SOURCE.INTERNAL,
          splitIndex: nextIndex,
        });
        remainingPlanQty -= planForToday;
        newlyPlannedMap.set(
          key,
          (newlyPlannedMap.get(key) || 0) + Number(planForToday.toFixed(2)),
        );
        plannedAnything = true;
        continue;
      }

      // Use precomputed allowed size rules (sorted by rule priority, external RM restricted)
      const matchedBucketsWithYield = matchBucketsForSpec(buckets, spec, yieldPercent);

      for (const item of matchedBucketsWithYield) {
        if (remainingPlanQty <= 0.01) break;

        // Check I-Cut machine capacity on this date
        if (isICut && Number.isFinite(maxICutHoursPerDay) && iCutSpeed > 0) {
          const usedHours = dailyICutHoursUsed[dateStr] || 0;
          const availHours = Math.max(0, maxICutHoursPerDay - usedHours);
          if (availHours <= 0.01) {
            // I-Cut is fully booked on this day, stop taking from today
            break;
          }
        }

        const bucket = item.bucket;
        const currentYield = item.specificYield || yieldPercent;
        const availableRM = bucket.remaining;
        const reqForRemaining = remainingPlanQty / (currentYield / 100);

        let maxRmByICut = Infinity;
        if (isICut && Number.isFinite(maxICutHoursPerDay) && iCutSpeed > 0) {
          const usedHours = dailyICutHoursUsed[dateStr] || 0;
          const availHours = Math.max(0, maxICutHoursPerDay - usedHours);
          const maxKgByICut = availHours * iCutSpeed;
          maxRmByICut = maxKgByICut / (currentYield / 100);
        }

        const rmToTake = Math.min(reqForRemaining, availableRM, maxRmByICut);
        let qtyProduced = rmToTake * (currentYield / 100);

        if (rmToTake <= 0.01 || qtyProduced <= 0.01) continue;

        const batchSize = itemConversionMap.get(demand.itemCode) || 0;
        let actualRmUsed = rmToTake;

        if (batchSize > 0) {
          // Round down to full units of Secondary UOM (CONVERSION_RATE from MTL_UOM_CLASS_CONVERSIONS)
          const fullBatches = Math.floor(qtyProduced / batchSize);
          const qtyAligned = fullBatches * batchSize;

          // If available RM in this bucket isn't enough to make at least 1 full batch,
          // leave the RM in bucket.remaining for subsequent items (Option A) and continue.
          if (qtyAligned <= 0.01) {
            continue;
          }

          qtyProduced = qtyAligned;
          actualRmUsed = qtyProduced / (currentYield / 100);
        }

        bucket.remaining -= actualRmUsed;
        remainingPlanQty -= qtyProduced;

        if (isICut) {
          const hrs = qtyProduced / iCutSpeed;
          dailyICutHoursUsed[dateStr] =
            (dailyICutHoursUsed[dateStr] || 0) + hrs;
        }

        const keyForTracker = `${dateStr}_${demand.soNumber}_${lineNum || '_'}_${demand.itemCode}`;
        const nextIndex =
          (splitIndexTracker[keyForTracker] !== undefined
            ? splitIndexTracker[keyForTracker]
            : -1) + 1;
        splitIndexTracker[keyForTracker] = nextIndex;

        const qtyFinal = Number(qtyProduced.toFixed(2));
        generatedTransactions.push({
          planDate: dateStr,
          soNumber: demand.soNumber,
          lineNumber: demand.lineNumber,
          itemCode: demand.itemCode,
          plannedQty: qtyFinal,
          allocatedRmSize: bucket.id.toString(),
          rmSource: bucket.isExternal ? RM_SOURCE.EXTERNAL : RM_SOURCE.INTERNAL,
          splitIndex: nextIndex,
        });

        newlyPlannedMap.set(key, (newlyPlannedMap.get(key) || 0) + qtyFinal);

        if (mainToPoolMap[demand.itemCode]) {
          for (const gp of mainToPoolMap[demand.itemCode]) {
            const poolWeight = actualRmUsed * (gp.yieldPercent / 100);
            if (!dailyPoolSupply[dateStr]) dailyPoolSupply[dateStr] = {};
            if (!dailyPoolSupply[dateStr][gp.poolId])
              dailyPoolSupply[dateStr][gp.poolId] = 0;
            dailyPoolSupply[dateStr][gp.poolId] += poolWeight;
          }
        }

        plannedAnything = true;
      }
    }

    if (!plannedAnything) {
      skipNoSupply++;
    }
  }

  return {
    generatedTransactions,
    stats: {
      skipNoShipDate,
      skipOutMonth,
      skipNoSupply,
    },
  };
}
