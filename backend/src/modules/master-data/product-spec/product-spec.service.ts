import { BadRequestException, Injectable } from '@nestjs/common';
import prisma from '../../../lib/prisma';
import { pickFlowBoardForPart } from '../../mps/utils/flowBoardLookup';
import {
  activeOutputs,
  loadOutputRules,
  OutputRuleRow,
  resolveBoardOutputs,
} from './outputRules';

/** % of one board RM co/by output of a Process/Machine, as edited on the Product Spec page. */
export interface OutputRuleInput {
  sourceNodeId: string;
  rmNodeId: string;
  /** null = Yield Percent of the board */
  yieldPercent: number | null;
}

@Injectable()
export class ProductSpecService {
  async getAssignedItemsByPart() {
    // 1. Get all ITEM nodes
    const itemNodes = await prisma.flowNode.findMany({
      where: {
        nodeType: { typeCode: 'ITEM' }
      },
      include: {
        board: true
      }
    });

    const partToItems: Record<string, { code: string, category: string | null }[]> = {};
    const allAssignedItemCodes = new Set<string>();

    for (const node of itemNodes) {
      // Board name usually looks like "Master Production Flow - Fillet"
      // Let's extract the part name. It's usually after the " - "
      const boardName = node.board?.name || '';
      const parts = boardName.split(' - ');
      let partName = parts.length > 1 ? parts[parts.length - 1] : 'Unknown';

      if (!partToItems[partName]) {
        partToItems[partName] = [];
      }

      // parse data to find Items
      try {
        const dynamicData = JSON.parse(node.data);
        if (dynamicData && dynamicData.Items && Array.isArray(dynamicData.Items)) {
          for (const item of dynamicData.Items) {
            if (item.erpItemCode) {
              partToItems[partName].push({
                code: item.erpItemCode,
                category: dynamicData.itemCategory || null
              });
              allAssignedItemCodes.add(item.erpItemCode);
            }
          }
        }
      } catch (e) {
        // ignore JSON parse error
      }
    }

    return { partToItems, allAssignedItemCodes: Array.from(allAssignedItemCodes) };
  }

  async getItemsForPart(partName: string, onlyIcut = false) {
    const { partToItems, allAssignedItemCodes } = await this.getAssignedItemsByPart();

    if (partName === 'Item Unassigned') {
      // Find all ERP items that are NOT in allAssignedItemCodes
      const allItems = await prisma.erpItemMaster.findMany({
        select: { erpItemCode: true, erpItemDesc: true, erpItemUom: true, erpSecondaryUom: true, erpConversionRate: true }
      });
      const unassignedItems = allItems.filter(item => !allAssignedItemCodes.includes(item.erpItemCode));
      const unassignedCodes = unassignedItems.map(i => i.erpItemCode);

      const specs = await prisma.productSpec.findMany({
        where: { erpItemCode: { in: unassignedCodes } },
        select: { erpItemCode: true, iCutSpeed: true, yieldPercent: true, itemCategory: true, productType: true }
      });
      const specMap = new Map(specs.map(s => [s.erpItemCode, s]));

      let results = unassignedItems.map(item => {
        const spec = specMap.get(item.erpItemCode);
        return {
          ...item,
          defaultItemCategory: spec?.itemCategory || null,
          iCutSpeed: spec?.iCutSpeed !== null && spec?.iCutSpeed !== undefined ? Number(spec.iCutSpeed) : null,
          yieldPercent: spec?.yieldPercent !== null && spec?.yieldPercent !== undefined ? Number(spec.yieldPercent) : null,
          productSpec: spec || null
        };
      });

      if (onlyIcut) {
        results = results.filter(i => i.iCutSpeed !== null && i.iCutSpeed > 0);
      }
      return results;
    } else {
      const itemsMap = partToItems[partName] || [];
      if (itemsMap.length === 0) return [];
      
      const targetItemCodes = Array.from(new Set(itemsMap.map(i => i.code)));

      // Fetch full item details
      const dbItems = await prisma.erpItemMaster.findMany({
        where: { erpItemCode: { in: targetItemCodes } },
        select: { erpItemCode: true, erpItemDesc: true, erpItemUom: true, erpSecondaryUom: true, erpConversionRate: true }
      });

      const specs = await prisma.productSpec.findMany({
        where: { erpItemCode: { in: targetItemCodes } },
        select: { erpItemCode: true, iCutSpeed: true, yieldPercent: true, itemCategory: true, productType: true }
      });
      const specMap = new Map(specs.map(s => [s.erpItemCode, s]));
      
      let results = dbItems.map(item => {
        const match = itemsMap.find(i => i.code === item.erpItemCode);
        const spec = specMap.get(item.erpItemCode);
        return {
          ...item,
          defaultItemCategory: match ? match.category : (spec?.itemCategory || null),
          iCutSpeed: spec?.iCutSpeed !== null && spec?.iCutSpeed !== undefined ? Number(spec.iCutSpeed) : null,
          yieldPercent: spec?.yieldPercent !== null && spec?.yieldPercent !== undefined ? Number(spec.yieldPercent) : null,
          productSpec: spec || null
        };
      });

      if (onlyIcut) {
        results = results.filter(i => i.iCutSpeed !== null && i.iCutSpeed > 0);
      }

      return results;
    }
  }

  async getSpec(erpItemCode: string) {
    // We use @ts-ignore because Prisma client might not be generated yet during this session
    // @ts-ignore
    return prisma.productSpec.findUnique({
      where: { erpItemCode }
    });
  }

  async saveSpec(erpItemCode: string, data: any) {
    const serializedRmSizes = data.rmSizesJson 
      ? (typeof data.rmSizesJson === 'string' ? data.rmSizesJson : JSON.stringify(data.rmSizesJson))
      : null;

    // @ts-ignore
    return prisma.productSpec.upsert({
      where: { erpItemCode },
      update: {
        itemCategory: data.itemCategory,
        productType: data.productType,
        yieldPercent: data.yieldPercent !== undefined ? Number(data.yieldPercent) : null,
        manSpeed: data.manSpeed !== undefined ? Number(data.manSpeed) : null,
        iCutSpeed: data.iCutSpeed !== undefined ? Number(data.iCutSpeed) : null,
        leadMinDays: data.leadMinDays !== undefined ? Number(data.leadMinDays) : null,
        leadMaxDays: data.leadMaxDays !== undefined ? Number(data.leadMaxDays) : null,
        isExternalRm: data.isExternalRm === true,
        rmSizesJson: serializedRmSizes
      },
      create: {
        erpItemCode,
        itemCategory: data.itemCategory,
        productType: data.productType,
        yieldPercent: data.yieldPercent !== undefined ? Number(data.yieldPercent) : null,
        manSpeed: data.manSpeed !== undefined ? Number(data.manSpeed) : null,
        iCutSpeed: data.iCutSpeed !== undefined ? Number(data.iCutSpeed) : null,
        leadMinDays: data.leadMinDays !== undefined ? Number(data.leadMinDays) : null,
        leadMaxDays: data.leadMaxDays !== undefined ? Number(data.leadMaxDays) : null,
        isExternalRm: data.isExternalRm === true,
        rmSizesJson: serializedRmSizes
      }
    });
  }

  // ---------------------------------------------------------------------------
  // Co-/By-products of a main product (Flow Board defaults + Product Spec changes)
  // ---------------------------------------------------------------------------

  private async loadPartBoard(partName: string) {
    if (!partName || partName === 'Item Unassigned') return null;
    const boards = await prisma.flowBoard.findMany({
      where: {
        OR: [
          { name: `Master Production Flow - ${partName}` },
          { name: { contains: partName } },
          { name: 'Master Production Flow' },
        ],
      },
      include: { nodes: { include: { nodeType: true } }, edges: true },
    });
    return boards.length > 0 ? pickFlowBoardForPart(boards, partName) || boards[0] : null;
  }

  private async itemDescs(codes: string[]): Promise<Record<string, string>> {
    const unique = Array.from(new Set(codes)).filter(Boolean);
    const result: Record<string, string> = {};
    for (let i = 0; i < unique.length; i += 1000) {
      const rows = await prisma.erpItemMaster.findMany({
        where: { erpItemCode: { in: unique.slice(i, i + 1000) } },
        select: { erpItemCode: true, erpItemDesc: true },
      });
      for (const r of rows) result[r.erpItemCode] = r.erpItemDesc || '';
    }
    return result;
  }

  private toRuleRow(r: any): OutputRuleRow {
    return {
      mainItemCode: r.mainItemCode,
      sourceNodeId: r.sourceNodeId,
      rmNodeId: r.rmNodeId,
      rmName: r.rmName,
      outputType: r.outputType,
      yieldPercent: r.yieldPercent,
      itemCodesJson: r.itemCodesJson,
      isRemoved: r.isRemoved,
    };
  }

  /** Process/Machine groups of a main product with their co/by outputs (board + changes). */
  async getItemOutputs(itemCode: string, partName: string) {
    const board = await this.loadPartBoard(partName);
    if (!board) return { boardName: null, groups: [], itemDescs: {} };
    const rules = await prisma.productOutputRule.findMany({ where: { mainItemCode: itemCode } });
    const resolved = resolveBoardOutputs(board.nodes, board.edges, rules.map((r) => this.toRuleRow(r)));
    const groups = resolved.byMain[itemCode] || [];
    const codes = groups.flatMap((g) => g.outputs.flatMap((o) => [...o.items, ...o.boardItems]));
    return { boardName: board.name, groups, itemDescs: await this.itemDescs(codes) };
  }

  /**
   * Saves the % of the co/by outputs of a main product. RM and items always follow the board;
   * a % equal to the board is saved as "use the board".
   */
  async saveItemOutputs(itemCode: string, partName: string, outputs: OutputRuleInput[]) {
    if (!Array.isArray(outputs)) throw new BadRequestException('outputs ต้องเป็น array');
    const board = await this.loadPartBoard(partName);
    if (!board) throw new BadRequestException(`ไม่พบ Flow Board ของ ${partName}`);
    const groups = resolveBoardOutputs(board.nodes, board.edges).byMain[itemCode] || [];

    const rows: OutputRuleRow[] = [];
    for (const o of outputs) {
      const bo = groups
        .find((g) => g.sourceNodeId === o.sourceNodeId)
        ?.outputs.find((x) => x.rmNodeId === o.rmNodeId);
      if (!bo) throw new BadRequestException('ไม่พบ RM นี้ใน Flow Board ของสินค้านี้ (บอร์ดอาจถูกแก้ไข กรุณาโหลดหน้าใหม่)');
      const raw: any = o.yieldPercent;
      const y = raw === null || raw === undefined || raw === '' ? null : Number(raw);
      if (y === null || y === bo.boardYield) continue;
      if (!Number.isFinite(y) || y < 0 || y > 100) {
        throw new BadRequestException(`% Yield ของ ${bo.rmName} ต้องอยู่ระหว่าง 0-100`);
      }
      rows.push({
        mainItemCode: itemCode, sourceNodeId: o.sourceNodeId, rmNodeId: bo.rmNodeId, rmName: bo.rmName,
        outputType: bo.outputType, yieldPercent: y, itemCodesJson: null, isRemoved: false,
      });
    }

    await prisma.$transaction(async (tx) => {
      await tx.productOutputRule.deleteMany({ where: { mainItemCode: itemCode } });
      if (rows.length > 0) await tx.productOutputRule.createMany({ data: rows });
    });
    return this.getItemOutputs(itemCode, partName);
  }

  /** What each main product of the part yields (for Generated Outputs on MPS / DPS). */
  async getPartOutputs(partName: string) {
    const board = await this.loadPartBoard(partName);
    if (!board) return { byMain: {}, itemDescs: {} };
    const resolved = resolveBoardOutputs(board.nodes, board.edges, await loadOutputRules());
    const byMain: Record<string, Array<{ rmName: string; outputType: string; poolKey: string; yieldPercent: number; items: string[] }>> = {};
    const codes: string[] = [];
    for (const [code, groups] of Object.entries(resolved.byMain)) {
      const outs = activeOutputs(groups);
      if (outs.length === 0) continue;
      byMain[code] = outs.map((o) => ({
        rmName: o.rmName, outputType: o.outputType, poolKey: o.poolKey, yieldPercent: o.yieldPercent, items: o.items,
      }));
      outs.forEach((o) => codes.push(...o.items));
    }
    return { byMain, itemDescs: await this.itemDescs(codes) };
  }
}
