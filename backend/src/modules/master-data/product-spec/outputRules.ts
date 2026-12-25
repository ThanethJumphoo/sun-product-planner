import prisma from '../../../lib/prisma';
import {
  isItemNode,
  isMachineNode,
  isProcessNode,
} from '../../mps/utils/flowNodes';

/**
 * Co-/By-products of main products.
 *
 * Defaults come from the Flow Board: a Process/Machine has "coproduct"/"byproduct" edges to RM
 * nodes (with Yield Percent), and those RM nodes link to the co/by items. Product Spec can change
 * this per main product (product_output_rules): another %, other items, an RM removed, or an RM
 * added. Items linked to one RM share what it yields (one pool per RM), and the same RM from many
 * main products is one pool.
 *
 * Used by MPS Auto Generate, DPS Auto Allocate, Generated Outputs and the Product Spec page.
 */

export type OutputType = 'coproduct' | 'byproduct';

export interface OutputRuleRow {
  mainItemCode: string;
  sourceNodeId: string;
  rmNodeId: string | null;
  rmName: string;
  outputType: string;
  yieldPercent: number | null;
  itemCodesJson: string | null;
  isRemoved: boolean;
}

export interface ResolvedOutput {
  /** RM co/by node of the board; null = added in Product Spec */
  rmNodeId: string | null;
  rmName: string;
  outputType: OutputType;
  /** Shared pool: same RM (and same items) from any main product */
  poolKey: string;
  /** Yield Percent of the board RM node; null when not on the board */
  boardYield: number | null;
  boardItems: string[];
  /** Values used for the calculation */
  yieldPercent: number;
  items: string[];
  isCustom: boolean;
  yieldOverridden: boolean;
  itemsOverridden: boolean;
  isRemoved: boolean;
}

export interface OutputGroup {
  sourceNodeId: string;
  sourceName: string;
  sourceKind: 'PROCESS' | 'MACHINE';
  outputs: ResolvedOutput[];
}

/** Machine with no main product after it (e.g. Toridas in BIL): yields from its whole day input. */
export interface MachineWideOutput {
  sourceNodeId: string;
  sourceName: string;
  rmName: string;
  outputType: OutputType;
  poolKey: string;
  yieldPercent: number;
  items: string[];
}

export interface BoardOutputs {
  /** main item code -> Process/Machine groups it is made on */
  byMain: Record<string, OutputGroup[]>;
  machineWide: MachineWideOutput[];
}

export interface PoolMaps {
  mainToPools: Record<string, { poolId: string; yieldPercent: number }[]>;
  itemToPools: Record<string, string[]>;
  machinePools: { poolId: string; yieldPercent: number }[];
}

const OUTPUT_HANDLES = new Set(['coproduct', 'byproduct']);

const parseData = (d: any): any => {
  if (!d) return {};
  if (typeof d !== 'string') return d;
  try {
    return JSON.parse(d) || {};
  } catch {
    return {};
  }
};

const uniqueCodes = (codes: any[]): string[] =>
  Array.from(
    new Set(codes.map((c) => String(c ?? '').trim()).filter(Boolean)),
  );

const sameSet = (a: string[], b: string[]) =>
  a.length === b.length && a.every((x) => b.includes(x));

export function parseItemCodes(json: string | null | undefined): string[] | null {
  if (json === null || json === undefined) return null;
  try {
    const v = JSON.parse(json);
    return Array.isArray(v) ? uniqueCodes(v) : null;
  } catch {
    return null;
  }
}

const poolKeyOf = (rmName: string, items: string[], ownPool: boolean) =>
  ownPool ? `${rmName}|${[...items].sort().join(',')}` : rmName;

/** Board co/by outputs of a Process/Machine node, before any Product Spec change. */
interface BoardOutput {
  rmNodeId: string;
  rmName: string;
  outputType: OutputType;
  boardYield: number;
  boardItems: string[];
}

export function resolveBoardOutputs(
  nodes: any[],
  edges: any[],
  rules: OutputRuleRow[] = [],
): BoardOutputs {
  const nodeMap = new Map<string, any>();
  const dataMap = new Map<string, any>();
  for (const n of nodes || []) {
    nodeMap.set(n.id, n);
    dataMap.set(n.id, parseData(n.data));
  }
  const incoming = new Map<string, any[]>();
  const outgoing = new Map<string, any[]>();
  for (const e of edges || []) {
    (incoming.get(e.target) || incoming.set(e.target, []).get(e.target)!).push(e);
    (outgoing.get(e.source) || outgoing.set(e.source, []).get(e.source)!).push(e);
  }
  const inEdges = (id: string) => incoming.get(id) || [];
  const outEdges = (id: string) => outgoing.get(id) || [];
  const isOutputEdge = (e: any) => OUTPUT_HANDLES.has(e.sourceHandle);

  const itemsOfNode = (node: any): string[] => {
    const d = dataMap.get(node.id) || {};
    return Array.isArray(d.Items) ? uniqueCodes(d.Items.map((i: any) => i?.erpItemCode)) : [];
  };
  const productCodesOf = (node: any): string[] => {
    if (!isItemNode(node)) return [];
    const d = dataMap.get(node.id) || {};
    return d.itemCategory === 'product' ? itemsOfNode(node) : [];
  };

  const outputsCache = new Map<string, BoardOutput[]>();
  const boardOutputsOf = (sourceId: string): BoardOutput[] => {
    const cached = outputsCache.get(sourceId);
    if (cached) return cached;
    const list: BoardOutput[] = [];
    for (const e of outEdges(sourceId)) {
      if (!isOutputEdge(e)) continue;
      const rm = nodeMap.get(e.target);
      if (!rm || list.some((o) => o.rmNodeId === rm.id)) continue;
      const items: string[] = [];
      for (const e2 of outEdges(rm.id)) {
        const it = nodeMap.get(e2.target);
        if (it && isItemNode(it)) items.push(...itemsOfNode(it));
      }
      list.push({
        rmNodeId: rm.id,
        rmName: String(rm.name || '').trim() || rm.id,
        outputType: e.sourceHandle as OutputType,
        boardYield: Number(dataMap.get(rm.id)?.['Yield Percent']) || 0,
        boardItems: uniqueCodes(items),
      });
    }
    outputsCache.set(sourceId, list);
    return list;
  };

  // main item -> source nodes (ordered, unique)
  const sourcesByMain = new Map<string, string[]>();
  const addSource = (code: string, sourceId: string) => {
    const list = sourcesByMain.get(code) || [];
    if (!list.includes(sourceId)) list.push(sourceId);
    sourcesByMain.set(code, list);
  };

  // 1. Process: the main product's Process (Item <- RM <- Process; lowest Process number)
  for (const itemNode of nodes || []) {
    const codes = productCodesOf(itemNode);
    if (codes.length === 0) continue;
    let chosen: any = null;
    let minNo = 999999;
    for (const e1 of inEdges(itemNode.id)) {
      const rm = nodeMap.get(e1.source);
      if (!rm) continue;
      for (const e2 of inEdges(rm.id)) {
        const p = nodeMap.get(e2.source);
        if (!p || !isProcessNode(p)) continue;
        const no = Number(dataMap.get(p.id)?.Process) || 999;
        if (no < minNo) {
          minNo = no;
          chosen = p;
        }
      }
    }
    if (chosen) for (const c of codes) addSource(c, chosen.id);
  }

  // 2. Machine: main products made from its product output (Machine -> RM -> [Process ->] Item)
  const machineWide: MachineWideOutput[] = [];
  for (const m of nodes || []) {
    if (!isMachineNode(m)) continue;
    const mains = new Set<string>();
    for (const e of outEdges(m.id)) {
      if (isOutputEdge(e)) continue;
      const rm = nodeMap.get(e.target);
      if (!rm) continue;
      for (const e2 of outEdges(rm.id)) {
        const next = nodeMap.get(e2.target);
        if (!next) continue;
        productCodesOf(next).forEach((c) => mains.add(c));
        if (isProcessNode(next)) {
          for (const e3 of outEdges(next.id)) {
            if (isOutputEdge(e3)) continue;
            const it = nodeMap.get(e3.target);
            if (it) productCodesOf(it).forEach((c) => mains.add(c));
          }
        }
      }
    }
    if (mains.size > 0) {
      for (const c of mains) addSource(c, m.id);
    } else {
      for (const o of boardOutputsOf(m.id)) {
        if (o.boardYield <= 0) continue;
        machineWide.push({
          sourceNodeId: m.id,
          sourceName: String(m.name || '').trim(),
          rmName: o.rmName,
          outputType: o.outputType,
          poolKey: o.rmName,
          yieldPercent: o.boardYield,
          items: o.boardItems,
        });
      }
    }
  }

  // 3. Apply Product Spec changes
  const rulesByMain = new Map<string, OutputRuleRow[]>();
  for (const r of rules || []) {
    const list = rulesByMain.get(r.mainItemCode) || [];
    list.push(r);
    rulesByMain.set(r.mainItemCode, list);
  }

  const byMain: Record<string, OutputGroup[]> = {};
  for (const [code, sourceIds] of sourcesByMain) {
    const mainRules = rulesByMain.get(code) || [];
    byMain[code] = sourceIds.map((sourceId) => {
      const src = nodeMap.get(sourceId);
      const srcRules = mainRules.filter((r) => r.sourceNodeId === sourceId);
      const outputs: ResolvedOutput[] = boardOutputsOf(sourceId).map((o) => {
        const rule = srcRules.find((r) => r.rmNodeId === o.rmNodeId);
        const ruleItems = rule ? parseItemCodes(rule.itemCodesJson) : null;
        const items = ruleItems ?? o.boardItems;
        const itemsOverridden = ruleItems !== null && !sameSet(ruleItems, o.boardItems);
        const yieldOverridden =
          rule?.yieldPercent !== null && rule?.yieldPercent !== undefined &&
          Number(rule.yieldPercent) !== o.boardYield;
        return {
          rmNodeId: o.rmNodeId,
          rmName: o.rmName,
          outputType: o.outputType,
          poolKey: poolKeyOf(o.rmName, items, itemsOverridden),
          boardYield: o.boardYield,
          boardItems: o.boardItems,
          yieldPercent: yieldOverridden ? Number(rule!.yieldPercent) : o.boardYield,
          items,
          isCustom: false,
          yieldOverridden,
          itemsOverridden,
          isRemoved: rule?.isRemoved === true,
        };
      });
      for (const r of srcRules) {
        if (r.rmNodeId) continue;
        const rmName = String(r.rmName || '').trim();
        if (!rmName) continue;
        const items = parseItemCodes(r.itemCodesJson) || [];
        outputs.push({
          rmNodeId: null,
          rmName,
          outputType: r.outputType === 'coproduct' ? 'coproduct' : 'byproduct',
          poolKey: poolKeyOf(rmName, items, true),
          boardYield: null,
          boardItems: [],
          yieldPercent: Number(r.yieldPercent) || 0,
          items,
          isCustom: true,
          yieldOverridden: false,
          itemsOverridden: false,
          isRemoved: r.isRemoved === true,
        });
      }
      return {
        sourceNodeId: sourceId,
        sourceName: String(src?.name || '').trim() || sourceId,
        sourceKind: isProcessNode(src) ? 'PROCESS' : 'MACHINE',
        outputs,
      };
    });
  }

  return { byMain, machineWide };
}

/** Outputs a main product really yields (not removed, % above 0). */
export function activeOutputs(groups: OutputGroup[] | undefined): ResolvedOutput[] {
  const seen = new Set<string>();
  const list: ResolvedOutput[] = [];
  for (const g of groups || []) {
    for (const o of g.outputs) {
      if (o.isRemoved || !(o.yieldPercent > 0) || seen.has(o.poolKey)) continue;
      seen.add(o.poolKey);
      list.push(o);
    }
  }
  return list;
}

/** Pools for the planning calculation (MPS / DPS). */
export function buildPoolMaps(board: BoardOutputs): PoolMaps {
  const mainToPools: PoolMaps['mainToPools'] = {};
  const itemToPools: PoolMaps['itemToPools'] = {};
  const machinePools: PoolMaps['machinePools'] = [];
  const linkItems = (poolKey: string, items: string[]) => {
    for (const code of items) {
      const list = (itemToPools[code] ||= []);
      if (!list.includes(poolKey)) list.push(poolKey);
    }
  };
  for (const [code, groups] of Object.entries(board.byMain)) {
    const outs = activeOutputs(groups);
    if (outs.length === 0) continue;
    mainToPools[code] = outs.map((o) => ({ poolId: o.poolKey, yieldPercent: o.yieldPercent }));
    for (const o of outs) linkItems(o.poolKey, o.items);
  }
  for (const o of board.machineWide) {
    if (!machinePools.some((p) => p.poolId === o.poolKey)) {
      machinePools.push({ poolId: o.poolKey, yieldPercent: o.yieldPercent });
    }
    linkItems(o.poolKey, o.items);
  }
  return { mainToPools, itemToPools, machinePools };
}

/** Items that only come from machines without main products (no limit by pool in DPS). */
export function machineWideItems(board: BoardOutputs): Set<string> {
  return new Set(board.machineWide.flatMap((o) => o.items));
}

export async function loadOutputRules(): Promise<OutputRuleRow[]> {
  let rows: Awaited<ReturnType<typeof prisma.productOutputRule.findMany>>;
  try {
    rows = await prisma.productOutputRule.findMany();
  } catch (e: any) {
    // Table not created yet (migration 2026-12-24_product_output_rules.sql): planning keeps
    // working with the Flow Board values
    if (e?.code === 'P2021') {
      console.warn('product_output_rules table is missing: co/by-products use the Flow Board only');
      return [];
    }
    throw e;
  }
  return rows.map((r) => ({
    mainItemCode: r.mainItemCode,
    sourceNodeId: r.sourceNodeId,
    rmNodeId: r.rmNodeId,
    rmName: r.rmName,
    outputType: r.outputType,
    yieldPercent: r.yieldPercent,
    itemCodesJson: r.itemCodesJson,
    isRemoved: r.isRemoved,
  }));
}
