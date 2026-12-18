import {
  Injectable,
  BadRequestException,
  NotFoundException,
} from '@nestjs/common';
import prisma from '../../lib/prisma';
import { generateAutoPlanOnServer } from './utils/autoGeneratePlan';
import {
  calculateToridasCapacity,
  ToridasDailyResult,
} from './utils/toridasCapacity';
import { calculateICutCapacity, ICutDailyResult } from './utils/icutCapacity';
import { format, startOfMonth, endOfMonth, isSameDay } from 'date-fns';
import { normalizeRmSource, isExternalSource } from './utils/rmSource';
import { pickFlowBoardForPart } from './utils/flowBoardLookup';
import { buildRmBuckets, buildWdMatrix, rmSizeLabel } from './utils/allocationRules';
import {
  loadChildSizeMapping,
  mapParentToChildSizes,
  parseSizeBreakdown,
  scaleSizeKg,
  SizeKg,
} from './utils/rmSizeMapping';

@Injectable()
export class MpsService {
  async saveMpsSupply(
    partName: string,
    payload: { date: string; weight: number }[],
  ) {
    if (payload.length === 0) return { success: true, count: 0 };

    // Find min and max dates from payload
    const dates = payload.map((p) => new Date(p.date));
    const minDate = new Date(Math.min(...dates.map((d) => d.getTime())));
    const maxDate = new Date(Math.max(...dates.map((d) => d.getTime())));
    const payloadDateStrings = payload.map(
      (p) => new Date(p.date).toISOString().split('T')[0],
    );

    // We will use a transaction to upsert all the supplies for this part, and delete missing ones
    const result = await prisma.$transaction(async (tx) => {
      // 1. Delete rows in the date range that are not in the payload
      const existing = await tx.mpsSupply.findMany({
        where: {
          partName,
          planDate: {
            gte: minDate,
            lte: maxDate,
          },
        },
      });

      const toDelete = existing.filter((e) => {
        const dStr = e.planDate.toISOString().split('T')[0];
        return !payloadDateStrings.includes(dStr);
      });

      if (toDelete.length > 0) {
        await tx.mpsSupply.deleteMany({
          where: { id: { in: toDelete.map((d) => d.id) } },
        });
      }

      // 2. Upsert payload
      const upserts = payload.map((item) =>
        tx.mpsSupply.upsert({
          where: {
            partName_planDate: {
              partName: partName,
              planDate: new Date(item.date),
            },
          },
          update: {
            supplyWeight: item.weight,
          },
          create: {
            partName: partName,
            planDate: new Date(item.date),
            supplyWeight: item.weight,
          },
        }),
      );

      return Promise.all(upserts);
    });

    return { success: true, count: result.length };
  }

  /**
   * External RM Supply per day for the MPS calendar, kept separate from the
   * internal (chicken) supply returned by getMpsSupply.
   */
  async getMpsExternalSupply(partName: string, startDate: string, endDate: string) {
    const rows = await prisma.externalRmSupply.findMany({
      where: {
        partName,
        date: { gte: new Date(startDate), lte: new Date(endDate) },
      },
      orderBy: [{ date: 'asc' }, { createdAt: 'asc' }],
    });

    const map: Record<
      string,
      {
        total: number;
        items: Array<{
          id: string;
          partRmSizeId: number | null;
          rmSizeName: string;
          quantityKg: number;
          supplierName: string;
          poNumber: string;
        }>;
      }
    > = {};
    for (const r of rows) {
      const dateStr = r.date.toISOString().split('T')[0];
      const qty = Number(r.quantityKg);
      if (!map[dateStr]) map[dateStr] = { total: 0, items: [] };
      map[dateStr].total += qty;
      map[dateStr].items.push({
        id: r.id,
        partRmSizeId: r.partRmSizeId,
        rmSizeName: r.rmSizeName,
        quantityKg: qty,
        supplierName: r.supplierName || '',
        poNumber: r.poNumber || '',
      });
    }
    return map;
  }

  async getMpsSupply(partName: string, startDate: string, endDate: string) {
    const supplies = await prisma.mpsSupply.findMany({
      where: {
        partName: partName,
        planDate: {
          gte: new Date(startDate),
          lte: new Date(endDate),
        },
      },
    });

    // Convert to a dictionary: { "YYYY-MM-DD": weight }
    const supplyMap: Record<string, number> = {};
    supplies.forEach((s) => {
      // Get date string safely
      const dateStr = s.planDate.toISOString().split('T')[0];
      supplyMap[dateStr] = Number(s.supplyWeight);
    });

    return supplyMap;
  }

  /**
   * Child part (BL) RM per size per day, from the parent's sizes (size mapping). Only days that
   * have a split; other days use the Weight Distribution.
   */
  async getMpsSupplySizes(partName: string, startDate: string, endDate: string) {
    const supplies = await prisma.mpsSupply.findMany({
      where: {
        partName,
        planDate: { gte: new Date(startDate), lte: new Date(endDate) },
        sizeBreakdown: { not: null },
      },
    });
    if (supplies.length === 0) return {};
    const sizes = await prisma.partRmSize.findMany({ where: { partName } });
    const sizeById = new Map(sizes.map((z) => [z.id, z]));
    const result: Record<
      string,
      Array<{ partRmSizeId: number | null; name: string; minSize: number; kg: number }>
    > = {};
    for (const s of supplies) {
      const split = parseSizeBreakdown(s.sizeBreakdown);
      if (!split) continue;
      result[s.planDate.toISOString().split('T')[0]] = scaleSizeKg(
        split,
        Number(s.supplyWeight),
      ).map((x) => {
        const size = x.partRmSizeId !== null ? sizeById.get(x.partRmSizeId) : undefined;
        return {
          partRmSizeId: size ? size.id : null,
          name: size ? rmSizeLabel(size) : 'Unsize',
          minSize: size ? Number(size.minSize) || 0 : 0,
          kg: Number(x.kg.toFixed(2)),
        };
      });
    }
    return result;
  }

  async autoGeneratePlan(partName: string, currentMonth: string) {
    const monthStart = startOfMonth(new Date(currentMonth));
    const monthEnd = endOfMonth(new Date(currentMonth));

    // 1. Fetch dates that are locked for this part and month
    const dateLocks = await prisma.mpsDateLock.findMany({
      where: {
        partName,
        planDate: {
          gte: monthStart,
          lte: monthEnd,
        },
        isLocked: true,
      },
    });
    const lockedPlanDates = dateLocks.map((d) => d.planDate);

    // 2. Compute auto-plan first before mutating DB so failures never wipe existing plans
    const { generatedTransactions, stats } = await generateAutoPlanOnServer(
      partName,
      currentMonth,
    );

    // 3. Clear unlocked plans and insert newly generated plans atomically inside one transaction
    await prisma.$transaction(
      async (tx) => {
        await tx.mpsProductionTransaction.deleteMany({
          where: {
            partName,
            planDate: {
              gte: monthStart,
              lte: monthEnd,
              notIn: lockedPlanDates,
            },
            isLocked: false,
          },
        });

        const chunkSize = 100;
        for (let i = 0; i < generatedTransactions.length; i += chunkSize) {
          const chunk = generatedTransactions.slice(i, i + chunkSize);
          await Promise.all(
            chunk.map((line) => {
              const planDate = new Date(line.planDate);
              return tx.mpsProductionTransaction.upsert({
                where: {
                  unique_plan_line: {
                    partName,
                    planDate,
                    soNumber: line.soNumber,
                    lineNumber: line.lineNumber,
                    itemCode: line.itemCode,
                    splitIndex: line.splitIndex || 0,
                  },
                },
                update: {
                  plannedQty: line.plannedQty,
                  allocatedRmSize: line.allocatedRmSize || null,
                  rmSource: normalizeRmSource(line.rmSource),
                } as any,
                create: {
                  partName,
                  planDate,
                  soNumber: line.soNumber,
                  lineNumber: line.lineNumber,
                  itemCode: line.itemCode,
                  splitIndex: line.splitIndex || 0,
                  plannedQty: line.plannedQty,
                  allocatedRmSize: line.allocatedRmSize || null,
                  rmSource: normalizeRmSource(line.rmSource),
                  isLocked: false,
                } as any,
              });
            }),
          );
        }

        // Optional cleanup: delete 0 qty plans that are not locked
        await tx.mpsProductionTransaction.deleteMany({
          where: {
            partName,
            planDate: {
              gte: monthStart,
              lte: monthEnd,
            },
            plannedQty: { lte: 0 },
            isLocked: false,
          },
        });
      },
      {
        maxWait: 20000,
        timeout: 60000,
      },
    );

    // Trigger synchronization to child parts if parent board has sub-boards
    let childSyncResults: any[] = [];
    try {
      childSyncResults = await this.syncChildPartsSupply(
        partName,
        currentMonth,
      );
    } catch (syncErr) {
      console.error('Error during child part supply sync:', syncErr);
    }

    return {
      success: true,
      generatedCount: generatedTransactions.length,
      stats,
      childSyncResults,
    };
  }

  private async getCapacitySettings() {
    const settings = await prisma.systemSetting.findMany({
      where: { category: 'CAPACITY' },
    });
    const map = new Map<string, string>();
    settings.forEach((s) => map.set(s.key, s.value));

    const getNum = (key: string, defVal: number) => {
      const v = map.get(key);
      if (v !== undefined && v.trim() !== '') {
        const n = Number(v);
        if (!isNaN(n)) return n;
      }
      return defVal;
    };

    return {
      toridas: {
        speedPerMachineHr: getNum('toridas_speed_pcs_hr', 1500),
        machinesPerLine: getNum('toridas_machines_per_line', 4),
        totalLines: getNum('toridas_total_lines', 3),
        hoursPerShift: getNum('toridas_hours_per_shift', 9.58),
        workersPerLine: getNum('toridas_workers_per_line', 5),
        deboningYieldPercent: getNum('toridas_yield_percent', 80),
        legQuarterRatioPercent: getNum('toridas_leg_quarter_ratio', 25),
      },
      icut: {
        machinesCount: getNum('icut_machines_count', 2),
        hoursPerShift: getNum('icut_hours_per_shift', 9.25),
        maxShifts: getNum('icut_max_shifts', 2),
        defaultSpeedKgH: getNum('icut_default_speed_kg_h', 500),
      },
    };
  }

  private isMachineNode(node: any): boolean {
    return (
      node?.nodeType?.typeCode === 'MACHINE' ||
      node?.nodeTypeId === 1003 ||
      node?.nodeTypeId === 2004 ||
      Boolean(node?.name?.toLowerCase().includes('machine')) ||
      Boolean(node?.name?.toLowerCase().includes('toridas'))
    );
  }

  getChildSubBoardNodes(board: any): Array<{
    nodeId: string;
    name: string;
    subBoardId: number;
    data: Record<string, any>;
  }> {
    const childNodes: any[] = [];
    for (const n of board?.nodes || []) {
      try {
        const d = JSON.parse(n.data || '{}');
        if (d.subBoardId) {
          childNodes.push({
            nodeId: n.id,
            name: n.name,
            subBoardId: Number(d.subBoardId),
            data: d,
          });
        }
      } catch {}
    }
    return childNodes;
  }

  // Shared with DpsService (sublot supply derivation)
  async findFlowBoardWithRelations(partName: string) {
    const include = {
      nodes: { include: { nodeType: true } },
      edges: true,
    };

    const exact = await prisma.flowBoard.findFirst({
      where: { name: `Master Production Flow - ${partName}` },
      include,
    });
    if (exact) return exact;

    // Several boards can match loosely (e.g. sub-boards); pick the best one deterministically
    const candidates = await prisma.flowBoard.findMany({
      where: {
        OR: [
          { name: { contains: partName } },
          { name: 'Master Production Flow' },
        ],
      },
      include,
    });
    return pickFlowBoardForPart(candidates, partName) ?? null;
  }

  // Shared with DpsService (child part sublot supply)
  async findParentFlowForChildPart(childPartName: string) {
    const candidateNodes = await prisma.flowNode.findMany({
      where: { data: { contains: 'subBoardId' } },
      include: {
        board: {
          include: {
            nodes: { include: { nodeType: true } },
            edges: true,
          },
        },
      },
    });

    const normalizedChild = childPartName.trim().toLowerCase();
    let parentNode = candidateNodes.find(
      (n) => n.name?.trim().toLowerCase() === normalizedChild,
    );

    if (!parentNode) {
      const childBoard = await prisma.flowBoard.findFirst({
        where: {
          OR: [
            { name: `Master Production Flow - ${childPartName}` },
            { name: { endsWith: ` - ${childPartName}` } },
          ],
        },
      });
      if (childBoard) {
        parentNode = candidateNodes.find((n) => {
          try {
            const d = JSON.parse(n.data || '{}');
            return Number(d.subBoardId) === childBoard.id;
          } catch {
            return false;
          }
        });
      }
    }

    if (!parentNode?.board) return null;

    const boardName = parentNode.board.name || '';
    const parentPartName = boardName.includes(' - ')
      ? boardName.split(' - ').pop()!.trim()
      : parentNode.board.nodes
          .find(
            (n) =>
              (n.nodeType?.typeCode === 'PART' || n.nodeTypeId === 2) &&
              n.name?.trim().toLowerCase() !== normalizedChild,
          )
          ?.name?.trim() || '';

    return parentPartName
      ? { parentBoard: parentNode.board, parentPartName, childNodeId: parentNode.id }
      : null;
  }

  /**
   * Resolves Toridas machine configuration, input split factor, deboning yield, leg-quarter ratio,
   * and by-products directly from Product Flow nodes & edges feeding the target child part.
   */
  async extractToridasFlowConfig(
    parentBoard: any,
    parentPartName: string,
    childNode?: { nodeId: string; name: string; data: Record<string, any> },
  ) {
    const nodes: any[] = parentBoard?.nodes || [];
    const edges: any[] = parentBoard?.edges || [];
    const nodeMap = new Map<string, any>(nodes.map((n) => [n.id, n]));
    const parseData = (n: any): Record<string, any> => {
      try {
        return JSON.parse(n?.data || '{}');
      } catch {
        return {};
      }
    };

    const capacityCfg = await this.getCapacitySettings();
    const toridasCfg: any = {
      ...capacityCfg.toridas,
      effectiveHoursPerShift: capacityCfg.toridas.hoursPerShift,
    };

    // Leg quarter ratio from parent PART node Yield Percent in Product Flow (e.g. BIL = 25%)
    const parentPartNode = nodes.find(
      (n) =>
        (n.nodeType?.typeCode === 'PART' || n.nodeTypeId === 2) &&
        n.name?.trim().toLowerCase() === parentPartName.trim().toLowerCase(),
    );
    if (parentPartNode) {
      const pYield = Number(parseData(parentPartNode)['Yield Percent']);
      if (pYield > 0) toridasCfg.legQuarterRatioPercent = pYield;
    }

    // Locate machine path feeding childNode: upstreamRm -> machineNode -> [product] outRm -> childNode
    let chosenMachine: any = null;
    let chosenOutRm: any = null;
    let chosenInRm: any = null;

    if (childNode) {
      const candidates: Array<{
        machine: any;
        outRm: any;
        inRm: any;
        score: number;
      }> = [];

      const incomingToChild = edges.filter((e) => e.target === childNode.nodeId);
      for (const edgeOutRm of incomingToChild) {
        const outRm = nodeMap.get(edgeOutRm.source);
        if (!outRm) continue;

        const incomingToOutRm = edges.filter((e) => e.target === outRm.id);
        for (const edgeMachine of incomingToOutRm) {
          if (edgeMachine.sourceHandle && edgeMachine.sourceHandle !== 'product')
            continue;
          const machine = nodeMap.get(edgeMachine.source);
          if (!machine || !this.isMachineNode(machine)) continue;

          const incomingToMachine = edges.filter((e) => e.target === machine.id);
          const inRm = incomingToMachine.length > 0 ? nodeMap.get(incomingToMachine[0].source) : null;
          const inRmFeedsItem = inRm
            ? edges.some(
                (e) =>
                  e.source === inRm.id &&
                  nodeMap.get(e.target)?.nodeTypeId === 3002,
              )
            : false;
          const byproductCount = edges.filter(
            (e) => e.source === machine.id && e.sourceHandle === 'byproduct',
          ).length;
          const inRmYield = Number(parseData(inRm)['Yield Percent'] || 100);
          const exactOutRmMatch =
            outRm.name?.trim().toLowerCase() ===
            `rm ${childNode.name}`.trim().toLowerCase();

          let score = 0;
          if (!inRmFeedsItem) score += 1000;
          if (byproductCount > 0) score += 200 + byproductCount;
          if (exactOutRmMatch) score += 100;
          score += inRmYield;

          candidates.push({ machine, outRm, inRm, score });
        }
      }

      candidates.sort((a, b) => b.score - a.score);
      if (candidates.length > 0) {
        chosenMachine = candidates[0].machine;
        chosenOutRm = candidates[0].outRm;
        chosenInRm = candidates[0].inRm;
      }
    }

    if (!chosenMachine) {
      const machineNodes = nodes.filter((n) => this.isMachineNode(n));
      if (machineNodes.length > 0) {
        chosenMachine = machineNodes[0];
        const prodEdge = edges.find(
          (e) =>
            e.source === chosenMachine.id &&
            (!e.sourceHandle || e.sourceHandle === 'product'),
        );
        if (prodEdge) chosenOutRm = nodeMap.get(prodEdge.target);
        const inEdge = edges.find((e) => e.target === chosenMachine.id);
        if (inEdge) chosenInRm = nodeMap.get(inEdge.source);
      }
    }

    let machineCode = 'TRD-01';
    if (chosenMachine) {
      const mData = parseData(chosenMachine);
      if (mData['Machine Code']) machineCode = String(mData['Machine Code']);
      if (mData['Speed (PCS/HR)'])
        toridasCfg.speedPerMachineHr = Number(mData['Speed (PCS/HR)']);
      if (mData['Machines Per Line'])
        toridasCfg.machinesPerLine = Number(mData['Machines Per Line']);
      if (mData['Lines']) toridasCfg.totalLines = Number(mData['Lines']);
      if (mData['Employee'])
        toridasCfg.workersPerLine = Number(mData['Employee']);
      if (mData['Effective Hours']) {
        const hrs = Number(mData['Effective Hours']);
        toridasCfg.hoursPerShift = hrs;
        toridasCfg.effectiveHoursPerShift = hrs;
      }
    }

    // Check MachineMaster overrides (keep Flow Board machine specs when present; use workingHoursPerShift)
    try {
      const toridasMachine = await prisma.machineMaster.findFirst({
        where: { machineType: 'TORIDAS' },
      });
      if (toridasMachine) {
        if (toridasMachine.workingHoursPerShift) {
          const hrs = Number(toridasMachine.workingHoursPerShift);
          toridasCfg.hoursPerShift = hrs;
          toridasCfg.effectiveHoursPerShift = hrs;
        }
        if (toridasMachine.machinesCount && !chosenMachine) {
          toridasCfg.machinesPerLine = toridasMachine.machinesCount;
        }
      }
    } catch {}

    // Deboning output yield from Product Flow (e.g. RM BL = 74.5% * BL 100%)
    if (chosenOutRm) {
      const outRmYield = Number(parseData(chosenOutRm)['Yield Percent']);
      const childYield = childNode
        ? Number(childNode.data['Yield Percent'] || 100)
        : 100;
      if (outRmYield > 0) {
        toridasCfg.deboningYieldPercent = Number(
          ((outRmYield * childYield) / 100).toFixed(4),
        );
      }
    }

    // Pre-machine input split yield from upstream RM node (e.g. RM BIL For BL = 100%)
    const inRmYield = chosenInRm
      ? Number(parseData(chosenInRm)['Yield Percent'] || 100)
      : 100;
    const inputSplitFactor = inRmYield > 0 ? inRmYield / 100 : 1;

    // Extract dynamic by-products and their linked ERP item codes from Flow Board edges
    const dynamicByProducts: any[] = [];
    if (chosenMachine) {
      const byProductEdges = edges.filter(
        (e) =>
          e.source === chosenMachine.id && e.sourceHandle === 'byproduct',
      );
      for (const e of byProductEdges) {
        const targetNode = nodeMap.get(e.target);
        if (!targetNode) continue;
        const tData = parseData(targetNode);
        const yieldPercent = Number(tData['Yield Percent'] || 0);
        if (yieldPercent <= 0) continue;

        let itemCode: string | undefined;
        const itemEdge = edges.find((ie) => ie.source === targetNode.id);
        if (itemEdge) {
          const itemNode = nodeMap.get(itemEdge.target);
          const iData = parseData(itemNode);
          if (Array.isArray(iData.Items) && iData.Items.length > 0) {
            itemCode = iData.Items[0].erpItemCode;
          }
        }
        dynamicByProducts.push({
          name: targetNode.name,
          itemCode,
          yieldPercent,
        });
      }
    }
    if (dynamicByProducts.length > 0) {
      toridasCfg.byProducts = dynamicByProducts;
    }

    return {
      hasMachine: Boolean(chosenMachine),
      machineCode,
      toridasCfg,
      inputSplitFactor,
    };
  }

  /**
   * Computes daily Toridas metrics using Parent Supply minus Parent Planned Demand RM
   * (aligned with the MPS calendar "Remaining RM" balance) and Product Flow parameters.
   */
  private async computeParentToridasDaily(
    parentBoard: any,
    parentPartName: string,
    currentMonth: string,
    childNode?: { nodeId: string; name: string; data: Record<string, any> },
  ) {
    const monthStart = startOfMonth(new Date(currentMonth));
    const monthEnd = endOfMonth(new Date(currentMonth));

    const flowConfig = await this.extractToridasFlowConfig(
      parentBoard,
      parentPartName,
      childNode,
    );
    if (!flowConfig.hasMachine) {
      return { flowConfig, dailyEntries: [] as Array<{ planDate: Date; dateStr: string; metrics: ToridasDailyResult; sizeBreakdown?: SizeKg[] | null }> };
    }

    const [parentSupplies, parentPlans, monthlyRecs, weeklyRecs] =
      await Promise.all([
        prisma.mpsSupply.findMany({
          where: {
            partName: parentPartName,
            planDate: { gte: monthStart, lte: monthEnd },
          },
          orderBy: { planDate: 'asc' },
        }),
        prisma.mpsProductionTransaction.findMany({
          where: {
            partName: parentPartName,
            planDate: { gte: monthStart, lte: monthEnd },
          },
          select: {
            planDate: true,
            itemCode: true,
            plannedQty: true,
            rmSource: true,
            allocatedRmSize: true,
          },
        }),
        prisma.monthlyChickenReceiving.findMany({
          where: { receiveDate: { gte: monthStart, lte: monthEnd } },
        }),
        prisma.weeklyChickenReceiving.findMany({
          where: { receiveDate: { gte: monthStart, lte: monthEnd } },
        }),
      ]);

    if (parentSupplies.length === 0) {
      return { flowConfig, dailyEntries: [] as Array<{ planDate: Date; dateStr: string; metrics: ToridasDailyResult; sizeBreakdown?: SizeKg[] | null }> };
    }

    // Resolve itemCategory & yieldPercent from ProductSpec + FlowBoard ITEM node fallbacks
    const itemCodes = Array.from(new Set(parentPlans.map((p) => p.itemCode)));
    const specsList =
      itemCodes.length > 0
        ? await prisma.productSpec.findMany({
            where: { erpItemCode: { in: itemCodes } },
            select: {
              erpItemCode: true,
              itemCategory: true,
              yieldPercent: true,
            },
          })
        : [];

    const boardCategoryMap = new Map<string, string>();
    for (const n of parentBoard?.nodes || []) {
      try {
        const d = JSON.parse(n.data || '{}');
        if (Array.isArray(d.Items)) {
          const cat = d.itemCategory || 'product';
          for (const it of d.Items) {
            if (it.erpItemCode && !boardCategoryMap.has(it.erpItemCode)) {
              boardCategoryMap.set(it.erpItemCode, cat);
            }
          }
        }
      } catch {}
    }

    const specMap = new Map<string, { itemCategory: string; yieldPercent: number }>();
    for (const s of specsList) {
      specMap.set(s.erpItemCode, {
        itemCategory:
          s.itemCategory || boardCategoryMap.get(s.erpItemCode) || 'product',
        yieldPercent: Number(s.yieldPercent) || 100,
      });
    }

    // Sum planned product Demand RM per day (matching MPS calendar requiredRM)
    const usedRmByDate = new Map<string, number>();
    for (const p of parentPlans) {
      // Plans made from External RM do not consume the parent's chicken RM
      if (isExternalSource(p.rmSource)) continue;
      const spec = specMap.get(p.itemCode);
      const category =
        spec?.itemCategory || boardCategoryMap.get(p.itemCode) || 'product';
      if (category !== 'product') continue;

      const yieldPercent = spec?.yieldPercent || 100;
      const reqRm = (Number(p.plannedQty) || 0) / (yieldPercent / 100);
      const dStr = format(p.planDate, 'yyyy-MM-dd');
      usedRmByDate.set(dStr, (usedRmByDate.get(dStr) || 0) + reqRm);
    }

    const dailyEntries: Array<{
      planDate: Date;
      dateStr: string;
      metrics: ToridasDailyResult;
      /** Child RM per child size (size mapping set), null = use the child's Weight Distribution */
      sizeBreakdown?: SizeKg[] | null;
    }> = [];

    // Size mapping parent -> child: the child's RM keeps the sizes the parent has left
    const sizeMapping = childNode?.name
      ? await loadChildSizeMapping(childNode.name)
      : null;
    const useSizes =
      !!sizeMapping &&
      sizeMapping.parentPartName.trim().toLowerCase() ===
        parentPartName.trim().toLowerCase();
    let parentWd: ReturnType<typeof buildWdMatrix> = [];
    const usedBySizeByDate = new Map<string, Map<string, number>>();
    if (useSizes && sizeMapping) {
      const [chickenWeights, distributions] = await Promise.all([
        prisma.chickenWeight.findMany({ orderBy: { minWeight: 'asc' } }),
        prisma.partWeightDistribution.findMany({ where: { partName: parentPartName } }),
      ]);
      parentWd = buildWdMatrix(chickenWeights, sizeMapping.parentSizes, distributions);
      for (const p of parentPlans) {
        if (isExternalSource(p.rmSource)) continue;
        const spec = specMap.get(p.itemCode);
        const category =
          spec?.itemCategory || boardCategoryMap.get(p.itemCode) || 'product';
        if (category !== 'product') continue;
        const reqRm = (Number(p.plannedQty) || 0) / ((spec?.yieldPercent || 100) / 100);
        if (reqRm <= 0) continue;
        const dStr = format(p.planDate, 'yyyy-MM-dd');
        const bySize = usedBySizeByDate.get(dStr) ?? new Map<string, number>();
        const key = String(p.allocatedRmSize ?? '').trim();
        bySize.set(key, (bySize.get(key) || 0) + reqRm);
        usedBySizeByDate.set(dStr, bySize);
      }
    }

    for (const sup of parentSupplies) {
      const dateStr = format(sup.planDate, 'yyyy-MM-dd');
      const mRec = monthlyRecs.find((r) =>
        isSameDay(new Date(r.receiveDate), sup.planDate),
      );
      const wRecs = weeklyRecs.filter((r) =>
        isSameDay(new Date(r.receiveDate), sup.planDate),
      );

      let avgWeight = 0;
      const wCount = wRecs.reduce((sum, r) => sum + Number(r.totalCount), 0);
      const wWeight = wRecs.reduce(
        (sum, r) => sum + Number(r.totalWeight),
        0,
      );

      if (wCount > 0) {
        avgWeight = wWeight / wCount;
      } else if (mRec && Number(mRec.averageWeight) > 0) {
        avgWeight = Number(mRec.averageWeight);
      }

      const usedRm = usedRmByDate.get(dateStr) || 0;
      const remainingParentRm = Math.max(0, Number(sup.supplyWeight) - usedRm);
      const offeredWeightKg = remainingParentRm * flowConfig.inputSplitFactor;

      const metrics = calculateToridasCapacity(
        offeredWeightKg,
        avgWeight,
        flowConfig.toridasCfg,
        dateStr,
      );
      let sizeBreakdown: SizeKg[] | null = null;
      if (useSizes && sizeMapping && metrics.bonelessOutputKg > 0) {
        const left = this.parentLeftoverBySize(
          buildRmBuckets(parentWd, avgWeight, Number(sup.supplyWeight)),
          usedBySizeByDate.get(dateStr),
        );
        const mapped = mapParentToChildSizes(
          left.map((b) => ({
            parentRmSizeId: typeof b.id === 'number' ? b.id : null,
            kg: b.kg,
          })),
          sizeMapping,
        );
        sizeBreakdown = mapped.length > 0 ? scaleSizeKg(mapped, metrics.bonelessOutputKg) : null;
      }
      dailyEntries.push({ planDate: sup.planDate, dateStr, metrics, sizeBreakdown });
    }

    return { flowConfig, dailyEntries };
  }

  /**
   * Parent RM left per size on a day: buckets minus RM used by the plans on that size
   * (allocatedRmSize = size id / name); RM used without a known size is taken from the
   * sizes in order (smallest first), as the DPS leftover does.
   */
  parentLeftoverBySize(
    buckets: Array<{ id: any; name: string; remaining: number }>,
    usedBySize: Map<string, number> | undefined,
  ): Array<{ id: any; kg: number }> {
    const left = buckets.map((b) => ({ id: b.id, name: b.name, kg: b.remaining }));
    let unmatched = 0;
    for (const [key, used] of usedBySize ?? new Map<string, number>()) {
      const ids = key.split(',').map((x) => x.trim()).filter(Boolean);
      const targets = left.filter((b) =>
        ids.some((id) => String(b.id) === id || b.name === id),
      );
      if (targets.length === 0) {
        unmatched += used;
        continue;
      }
      let rest = used;
      for (const b of targets) {
        const take = Math.min(b.kg, rest);
        b.kg -= take;
        rest -= take;
      }
      unmatched += rest;
    }
    for (const b of left) {
      if (unmatched <= 0) break;
      const take = Math.min(b.kg, unmatched);
      b.kg -= take;
      unmatched -= take;
    }
    return left
      .filter((b) => b.kg > 0.004)
      .map((b) => ({ id: b.id, kg: b.kg }));
  }

  async syncChildPartsSupply(
    parentPartName: string,
    currentMonth: string,
  ): Promise<any[]> {
    const parentBoard = await this.findFlowBoardWithRelations(parentPartName);
    if (!parentBoard) return [];

    const childNodes = this.getChildSubBoardNodes(parentBoard);
    if (childNodes.length === 0) return [];

    const syncResults: any[] = [];

    for (const child of childNodes) {
      const childPartName = child.name;
      if (childPartName?.toLowerCase() === parentPartName.toLowerCase())
        continue;

      const { flowConfig, dailyEntries } = await this.computeParentToridasDaily(
        parentBoard,
        parentPartName,
        currentMonth,
        child,
      );

      if (!flowConfig.hasMachine || dailyEntries.length === 0) continue;

      const childSuppliesToUpsert = dailyEntries.map((entry) => ({
        partName: childPartName,
        planDate: entry.planDate,
        supplyWeight: entry.metrics.bonelessOutputKg,
        sizeBreakdown: entry.sizeBreakdown?.length
          ? JSON.stringify(entry.sizeBreakdown)
          : null,
      }));

      // Upsert into mpsSupply for childPartName sequentially to avoid SQL Server deadlock
      if (childSuppliesToUpsert.length > 0) {
        await prisma.$transaction(
          async (tx) => {
            for (const item of childSuppliesToUpsert) {
              await tx.mpsSupply.upsert({
                where: {
                  partName_planDate: {
                    partName: item.partName,
                    planDate: item.planDate,
                  },
                },
                update: {
                  supplyWeight: item.supplyWeight,
                  sizeBreakdown: item.sizeBreakdown,
                },
                create: {
                  partName: item.partName,
                  planDate: item.planDate,
                  supplyWeight: item.supplyWeight,
                  sizeBreakdown: item.sizeBreakdown,
                },
              });
            }
          },
          { timeout: 30000 },
        );
      }

      syncResults.push({
        childPartName,
        daysSynced: childSuppliesToUpsert.length,
        dailyMetrics: dailyEntries.map((e) => e.metrics),
      });
    }

    return syncResults;
  }

  async syncSupplyForChildPart(childPartName: string, currentMonth: string) {
    if (!currentMonth) {
      throw new BadRequestException('กรุณาระบุเดือนที่ต้องการสร้าง Supply');
    }

    const monthStart = startOfMonth(new Date(currentMonth));
    const monthEnd = endOfMonth(new Date(currentMonth));
    const parentInfo = await this.findParentFlowForChildPart(childPartName);

    if (!parentInfo) {
      throw new BadRequestException(
        `ไม่พบ Flow Board ต้นทางสำหรับคำนวณ Supply ของ ${childPartName}`,
      );
    }

    const { parentPartName } = parentInfo;
    const parentSupplyCount = await prisma.mpsSupply.count({
      where: {
        partName: parentPartName,
        planDate: { gte: monthStart, lte: monthEnd },
      },
    });

    if (parentSupplyCount === 0) {
      throw new BadRequestException(
        `ไม่พบข้อมูล Supply ของ ${parentPartName} ในเดือนนี้ กรุณาสร้าง Supply ของ ${parentPartName} ก่อน`,
      );
    }

    const results = await this.syncChildPartsSupply(
      parentPartName,
      currentMonth,
    );
    const normalizedChild = childPartName.trim().toLowerCase();
    const matched = results.find(
      (r) => r.childPartName?.trim().toLowerCase() === normalizedChild,
    );

    if (!matched || matched.daysSynced === 0) {
      throw new BadRequestException(
        `ไม่สามารถคำนวณ Supply ของ ${childPartName} จาก ${parentPartName} ได้`,
      );
    }

    return {
      success: true,
      parentPartName,
      childPartName: matched.childPartName,
      daysSynced: matched.daysSynced,
      dailyMetrics: matched.dailyMetrics,
    };
  }

  async getLockedDates(partName: string, startDate: string, endDate: string) {
    const start = new Date(startDate);
    const end = new Date(endDate);

    const locks = await prisma.mpsDateLock.findMany({
      where: {
        partName,
        planDate: {
          gte: start,
          lte: end,
        },
        isLocked: true,
      },
    });

    // Also count individually locked transactions per date
    const lockedTransactions = await prisma.mpsProductionTransaction.findMany({
      where: {
        partName,
        planDate: {
          gte: start,
          lte: end,
        },
        isLocked: true,
      },
      select: {
        planDate: true,
      },
    });

    const dateLockStrings = new Set<string>();
    locks.forEach((l) => {
      dateLockStrings.add(l.planDate.toISOString().split('T')[0]);
    });

    const transactionLockCountByDate: Record<string, number> = {};
    lockedTransactions.forEach((t) => {
      const dStr = t.planDate.toISOString().split('T')[0];
      transactionLockCountByDate[dStr] =
        (transactionLockCountByDate[dStr] || 0) + 1;
    });

    return {
      lockedDates: Array.from(dateLockStrings),
      transactionLockCountByDate,
    };
  }

  async toggleDateLock(
    partName: string,
    payload: { date: string; isLocked: boolean; lockAllTransactions?: boolean },
  ) {
    const planDate = new Date(payload.date);
    const result = await prisma.mpsDateLock.upsert({
      where: {
        unique_part_date_lock: {
          partName,
          planDate,
        },
      },
      update: {
        isLocked: payload.isLocked,
      },
      create: {
        partName,
        planDate,
        isLocked: payload.isLocked,
      },
    });

    if (payload.lockAllTransactions) {
      await prisma.mpsProductionTransaction.updateMany({
        where: {
          partName,
          planDate,
        },
        data: {
          isLocked: payload.isLocked,
          lockedAt: payload.isLocked ? new Date() : null,
        },
      });
    }

    return {
      success: true,
      date: payload.date,
      isLocked: payload.isLocked,
    };
  }

  async toggleTransactionLock(partName: string, id: string, isLocked: boolean) {
    const tx = await prisma.mpsProductionTransaction.findFirst({
      where: { id, partName },
    });
    if (!tx) {
      throw new NotFoundException(`Transaction with id ${id} not found.`);
    }

    const updated = await prisma.mpsProductionTransaction.update({
      where: { id },
      data: {
        isLocked,
        lockedAt: isLocked ? new Date() : null,
      },
    });

    return { success: true, transaction: updated };
  }

  async batchLockTransactions(
    partName: string,
    payload: { date: string; isLocked: boolean },
  ) {
    const planDate = new Date(payload.date);
    const result = await prisma.mpsProductionTransaction.updateMany({
      where: {
        partName,
        planDate,
      },
      data: {
        isLocked: payload.isLocked,
        lockedAt: payload.isLocked ? new Date() : null,
      },
    });

    return { success: true, count: result.count, isLocked: payload.isLocked };
  }

  async clearPlans(partName: string, startDate: string, endDate: string) {
    const start = new Date(startDate);
    const end = new Date(endDate);

    // Fetch dates that are locked so we don't delete plans on locked dates
    const dateLocks = await prisma.mpsDateLock.findMany({
      where: {
        partName,
        planDate: { gte: start, lte: end },
        isLocked: true,
      },
    });
    const lockedDates = dateLocks.map((d) => d.planDate);

    const result = await prisma.mpsProductionTransaction.deleteMany({
      where: {
        partName,
        planDate: {
          gte: start,
          lte: end,
          notIn: lockedDates,
        },
        isLocked: false,
      },
    });
    return { success: true, deletedCount: result.count };
  }

  async clearSupply(partName: string, startDate?: string, endDate?: string) {
    const whereClause: any = { partName };
    if (startDate && endDate) {
      whereClause.planDate = {
        gte: new Date(startDate),
        lte: new Date(endDate),
      };
    }

    // Check if there are locked transactions in this range
    const lockedPlansCount = await prisma.mpsProductionTransaction.count({
      where: {
        partName,
        isLocked: true,
        ...(startDate && endDate
          ? { planDate: { gte: new Date(startDate), lte: new Date(endDate) } }
          : {}),
      },
    });

    if (lockedPlansCount > 0) {
      throw new BadRequestException(
        `ไม่สามารถล้างข้อมูล Supply ได้ เนื่องจากมีรายการผลิตที่ถูกล็อกไว้ ${lockedPlansCount} รายการในช่วงวันที่นี้`,
      );
    }

    const result = await prisma.mpsSupply.deleteMany({
      where: whereClause,
    });
    return { success: true, deletedCount: result.count };
  }

  async getToridasMetrics(partName: string, currentMonth: string) {
    let parentPartName = partName;
    let parentBoard = await this.findFlowBoardWithRelations(partName);

    const ownChildren = this.getChildSubBoardNodes(parentBoard);
    const hasChildSubBoardAndMachine =
      ownChildren.length > 0 &&
      Boolean(parentBoard?.nodes.some((n) => this.isMachineNode(n)));

    let targetChild = hasChildSubBoardAndMachine
      ? ownChildren.find(
          (c) => c.name?.trim().toLowerCase() !== partName.trim().toLowerCase(),
        )
      : undefined;

    // If current board doesn't convert into a child sub-board via Toridas, trace upward to parent flow (e.g. BL -> BIL)
    if (!hasChildSubBoardAndMachine) {
      const parentInfo = await this.findParentFlowForChildPart(partName);
      if (parentInfo) {
        parentBoard = parentInfo.parentBoard;
        parentPartName = parentInfo.parentPartName;
        const parentChildren = this.getChildSubBoardNodes(parentBoard);
        targetChild =
          parentChildren.find((c) => c.nodeId === parentInfo.childNodeId) ||
          parentChildren.find(
            (c) =>
              c.name?.trim().toLowerCase() === partName.trim().toLowerCase(),
          );
      }
    }

    const { flowConfig, dailyEntries } = await this.computeParentToridasDaily(
      parentBoard,
      parentPartName,
      currentMonth,
      targetChild,
    );

    const dailyMetrics: Record<string, ToridasDailyResult> = {};
    let totalPieces = 0;
    let totalBoneless = 0;
    let totalOverflow = 0;
    let sumUtil = 0;

    for (const entry of dailyEntries) {
      dailyMetrics[entry.dateStr] = entry.metrics;
      totalPieces += entry.metrics.acceptedPieces;
      totalBoneless += entry.metrics.bonelessOutputKg;
      totalOverflow += entry.metrics.overflowBoneInKg;
      sumUtil += entry.metrics.capacityUtilizationPct;
    }

    const count = Object.keys(dailyMetrics).length;
    return {
      machineCode: flowConfig.machineCode,
      config: flowConfig.toridasCfg,
      summary: {
        totalDays: count,
        totalPieces,
        totalBonelessKg: Number(totalBoneless.toFixed(2)),
        totalOverflowKg: Number(totalOverflow.toFixed(2)),
        avgUtilizationPct: count > 0 ? Number((sumUtil / count).toFixed(1)) : 0,
      },
      daily: dailyMetrics,
    };
  }

  async getICutMetrics(partName: string, currentMonth: string) {
    let targetPart = partName;
    const monthStart = startOfMonth(new Date(currentMonth));
    const monthEnd = endOfMonth(new Date(currentMonth));

    // 1. Fetch Flow Board for targetPart or inspect child sub-board
    let blBoard = await prisma.flowBoard.findFirst({
      where: {
        OR: [
          { name: `Master Production Flow - ${targetPart}` },
          { name: { contains: targetPart } },
        ],
      },
      include: {
        nodes: { include: { nodeType: true } },
        edges: true,
      },
    });

    // Check if current board has ICUT node
    const hasIcutNode = blBoard?.nodes.some(
      (n) =>
        n.nodeType?.typeCode === 'MACHINE' ||
        n.name?.toLowerCase().includes('icut') ||
        n.name?.toLowerCase().includes('i-cut'),
    );

    // If not, inspect if it contains a child sub-board node (e.g. BIL board containing BL node)
    if (!hasIcutNode && blBoard) {
      const childSubBoardNode = blBoard.nodes.find((n) => {
        try {
          const d = JSON.parse(n.data || '{}');
          return !!d.subBoardId;
        } catch (e) {
          return false;
        }
      });
      if (childSubBoardNode) {
        targetPart = childSubBoardNode.name;
        blBoard = await prisma.flowBoard.findFirst({
          where: {
            OR: [
              { name: `Master Production Flow - ${targetPart}` },
              { name: { contains: targetPart } },
            ],
          },
          include: {
            nodes: { include: { nodeType: true } },
            edges: true,
          },
        });
      } else if (partName.toUpperCase() === 'BIL') {
        targetPart = 'BL';
        blBoard = await prisma.flowBoard.findFirst({
          where: {
            OR: [
              { name: `Master Production Flow - BL` },
              { name: { contains: 'BL' } },
            ],
          },
          include: {
            nodes: { include: { nodeType: true } },
            edges: true,
          },
        });
      }
    }

    const icutItemSet = new Set<string>();
    const capacityCfg = await this.getCapacitySettings();
    const icutNodeConfig: any = { ...capacityCfg.icut };

    if (blBoard) {
      const icutNode = blBoard.nodes.find(
        (n) =>
          n.nodeType?.typeCode === 'MACHINE' ||
          n.name?.toLowerCase().includes('icut') ||
          n.name?.toLowerCase().includes('i-cut'),
      );
      if (icutNode) {
        try {
          const mData = JSON.parse(icutNode.data || '{}');
          if (mData['Machines'])
            icutNodeConfig.machinesCount = Number(mData['Machines']);
          if (mData['Effective Hours'])
            icutNodeConfig.hoursPerShift = Number(mData['Effective Hours']);
          if (mData['Max Shifts'])
            icutNodeConfig.maxShifts = Number(mData['Max Shifts']);
          if (mData['Speed (kg/h)'])
            icutNodeConfig.defaultSpeedKgH = Number(mData['Speed (kg/h)']);
        } catch (e) {}

        // Trace downstream: icutNode -> RM BLK -> Item Product
        const outEdges = blBoard.edges.filter((e) => e.source === icutNode.id);
        for (const edge of outEdges) {
          const rmNode = blBoard.nodes.find((n) => n.id === edge.target);
          if (rmNode) {
            const rmEdges = blBoard.edges.filter((e) => e.source === rmNode.id);
            for (const rme of rmEdges) {
              const itemNode = blBoard.nodes.find((n) => n.id === rme.target);
              try {
                const iData = JSON.parse(itemNode?.data || '{}');
                if (Array.isArray(iData.Items)) {
                  for (const itm of iData.Items) {
                    if (itm.erpItemCode) icutItemSet.add(itm.erpItemCode);
                  }
                }
              } catch (e) {}
            }
          }
        }
      }
    }

    // 2. Fetch plans, specs, and item masters
    const [plans, specsArr, itemsArr] = await Promise.all([
      prisma.mpsProductionTransaction.findMany({
        where: {
          partName: targetPart,
          planDate: { gte: monthStart, lte: monthEnd },
        },
        orderBy: { planDate: 'asc' },
      }),
      prisma.productSpec.findMany(),
      prisma.erpItemMaster.findMany({
        select: { erpItemCode: true, erpItemDesc: true },
      }),
    ]);

    const itemDescMap = new Map<string, string>();
    itemsArr.forEach((i) => itemDescMap.set(i.erpItemCode, i.erpItemDesc));

    const specsMap: Record<string, any> = {};
    specsArr.forEach((s) => {
      if (s.iCutSpeed !== null && s.iCutSpeed !== undefined && Number(s.iCutSpeed) > 0) {
        icutItemSet.add(s.erpItemCode);
      }
      specsMap[s.erpItemCode] = {
        ...s,
        itemDesc: itemDescMap.get(s.erpItemCode) || '',
      };
    });

    // Check MachineMaster for ICUT machine configuration if exists
    try {
      const icutMachine = await prisma.machineMaster.findFirst({
        where: { machineType: 'ICUT' },
      });
      if (icutMachine) {
        if (icutMachine.standardSpeedKgHr) {
          icutNodeConfig.defaultSpeedKgH = Number(icutMachine.standardSpeedKgHr);
        }
        if (icutMachine.workingHoursPerShift) {
          icutNodeConfig.hoursPerShift = Number(icutMachine.workingHoursPerShift);
        }
        if (icutMachine.shiftsCount) {
          icutNodeConfig.maxShifts = icutMachine.shiftsCount;
        }
      }
    } catch (e) {}

    // 3. Group plans by dateStr
    const plansByDate: Record<
      string,
      Array<{ itemCode: string; plannedQty: number; itemName?: string }>
    > = {};
    plans.forEach((p) => {
      const dateStr = format(p.planDate, 'yyyy-MM-dd');
      if (!plansByDate[dateStr]) plansByDate[dateStr] = [];
      plansByDate[dateStr].push({
        itemCode: p.itemCode,
        plannedQty: Number(p.plannedQty),
        itemName: itemDescMap.get(p.itemCode) || p.itemCode,
      });
    });

    // 4. Calculate daily metrics
    const dailyMetrics: Record<string, ICutDailyResult> = {};
    let totalMonthPlannedKg = 0;
    let totalMonthRmReqKg = 0;
    let totalMonthBlbKg = 0;
    let totalMonthHours = 0;
    let sumUtil = 0;
    let activeDaysCount = 0;

    for (const [dateStr, dayPlans] of Object.entries(plansByDate)) {
      const res = calculateICutCapacity(
        dayPlans,
        specsMap,
        icutNodeConfig,
        dateStr,
        icutItemSet,
      );
      dailyMetrics[dateStr] = res;

      if (res.totalPlannedKg > 0) {
        totalMonthPlannedKg += res.totalPlannedKg;
        totalMonthRmReqKg += res.totalRmRequiredKg;
        totalMonthBlbKg += res.coProductBlbKg;
        totalMonthHours += res.totalHoursNeeded;
        sumUtil += res.capacityUtilizationPct;
        activeDaysCount++;
      }
    }

    return {
      machineCode: 'ICUT-01',
      config: icutNodeConfig,
      summary: {
        totalActiveDays: activeDaysCount,
        totalPlannedKg: Number(totalMonthPlannedKg.toFixed(2)),
        totalRmRequiredKg: Number(totalMonthRmReqKg.toFixed(2)),
        totalBlbCoproductKg: Number(totalMonthBlbKg.toFixed(2)),
        totalHoursNeeded: Number(totalMonthHours.toFixed(2)),
        avgUtilizationPct:
          activeDaysCount > 0
            ? Number((sumUtil / activeDaysCount).toFixed(1))
            : 0,
      },
      daily: dailyMetrics,
    };
  }
}
