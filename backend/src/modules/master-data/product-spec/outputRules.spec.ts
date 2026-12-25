import {
  activeOutputs,
  buildPoolMaps,
  OutputRuleRow,
  resolveBoardOutputs,
} from './outputRules';

const node = (id: string, typeCode: string, data: any = {}, name = id) => ({
  id,
  name,
  nodeType: { typeCode },
  data: JSON.stringify(data),
});
const edge = (source: string, target: string, sourceHandle?: string) => ({ source, target, sourceHandle });

// Process P1 -> RM -> main A, B; P1 -coproduct-> RM เศษ (2%) -> X, Y
// I-CUT machine -> RM BLK -> main C; I-CUT -byproduct-> RM BLB (18%) -> Z
// Toridas machine -> RM PART BL (no main); Toridas -byproduct-> RM กระดูก (10%) -> W
const nodes = [
  node('P1', 'PROCESS', { Process: 1 }, 'Process 1'),
  node('RM1', 'RM'),
  node('IA', 'ITEM', { itemCategory: 'product', Items: [{ erpItemCode: 'A' }, { erpItemCode: 'B' }] }),
  node('SCRAP', 'RM', { 'Yield Percent': 2 }, 'เศษ'),
  node('IX', 'ITEM', { itemCategory: 'coproduct', Items: [{ erpItemCode: 'X' }, { erpItemCode: 'Y' }] }),
  node('ICUT', 'MACHINE', {}, 'I-CUT Machine'),
  node('BLK', 'RM'),
  node('IC', 'ITEM', { itemCategory: 'product', Items: [{ erpItemCode: 'C' }] }),
  node('BLB', 'RM', { 'Yield Percent': 18 }, 'RM BLB'),
  node('IZ', 'ITEM', { itemCategory: 'coproduct', Items: [{ erpItemCode: 'Z' }] }),
  node('TRD', 'MACHINE', {}, 'Toridas'),
  node('PART', 'RM'),
  node('BONE', 'RM', { 'Yield Percent': 10 }, 'กระดูก'),
  node('IW', 'ITEM', { itemCategory: 'byproduct', Items: [{ erpItemCode: 'W' }] }),
];
const edges = [
  edge('P1', 'RM1', 'product'),
  edge('RM1', 'IA'),
  edge('P1', 'SCRAP', 'coproduct'),
  edge('SCRAP', 'IX'),
  edge('ICUT', 'BLK', 'product'),
  edge('BLK', 'IC'),
  edge('ICUT', 'BLB', 'byproduct'),
  edge('BLB', 'IZ'),
  edge('TRD', 'PART', 'product'),
  edge('TRD', 'BONE', 'byproduct'),
  edge('BONE', 'IW'),
];

const rule = (r: Partial<OutputRuleRow>): OutputRuleRow => ({
  mainItemCode: 'A',
  sourceNodeId: 'P1',
  rmNodeId: 'SCRAP',
  rmName: 'เศษ',
  outputType: 'coproduct',
  yieldPercent: null,
  itemCodesJson: null,
  isRemoved: false,
  ...r,
});

describe('resolveBoardOutputs', () => {
  it('without Product Spec changes gives the Flow Board values', () => {
    const res = resolveBoardOutputs(nodes, edges);
    expect(res.byMain.A).toHaveLength(1);
    expect(res.byMain.A[0]).toMatchObject({ sourceNodeId: 'P1', sourceKind: 'PROCESS' });
    expect(res.byMain.A[0].outputs[0]).toMatchObject({
      rmName: 'เศษ', poolKey: 'เศษ', yieldPercent: 2, boardYield: 2, items: ['X', 'Y'], isCustom: false,
    });
    expect(res.byMain.C[0]).toMatchObject({ sourceNodeId: 'ICUT', sourceKind: 'MACHINE' });
    expect(res.byMain.C[0].outputs[0]).toMatchObject({ rmName: 'RM BLB', yieldPercent: 18, items: ['Z'] });
    // Toridas has no main product after it: yields from the whole day
    expect(res.machineWide).toEqual([
      expect.objectContaining({ sourceNodeId: 'TRD', rmName: 'กระดูก', yieldPercent: 10, items: ['W'] }),
    ]);

    const pools = buildPoolMaps(res);
    expect(pools.mainToPools.A).toEqual([{ poolId: 'เศษ', yieldPercent: 2 }]);
    expect(pools.mainToPools.B).toEqual([{ poolId: 'เศษ', yieldPercent: 2 }]);
    expect(pools.itemToPools.X).toEqual(['เศษ']);
    expect(pools.machinePools).toEqual([{ poolId: 'กระดูก', yieldPercent: 10 }]);
  });

  it('% changed for one main product: same shared pool, own %', () => {
    const res = resolveBoardOutputs(nodes, edges, [rule({ yieldPercent: 3 })]);
    const pools = buildPoolMaps(res);
    expect(pools.mainToPools.A).toEqual([{ poolId: 'เศษ', yieldPercent: 3 }]);
    expect(pools.mainToPools.B).toEqual([{ poolId: 'เศษ', yieldPercent: 2 }]);
    expect(res.byMain.A[0].outputs[0]).toMatchObject({ yieldOverridden: true, boardYield: 2 });
  });

  it('other items get their own pool; a removed RM yields nothing', () => {
    const res = resolveBoardOutputs(nodes, edges, [
      rule({ itemCodesJson: JSON.stringify(['X']) }),
      rule({ mainItemCode: 'B', isRemoved: true }),
    ]);
    const pools = buildPoolMaps(res);
    expect(pools.mainToPools.A).toEqual([{ poolId: 'เศษ|X', yieldPercent: 2 }]);
    expect(pools.mainToPools.B).toBeUndefined();
    expect(pools.itemToPools.X).toEqual(['เศษ|X']);
    expect(pools.itemToPools.Y).toBeUndefined();
  });

  it('an RM added in Product Spec is used; a value equal to the board is not a change', () => {
    const res = resolveBoardOutputs(nodes, edges, [
      rule({ yieldPercent: 2, itemCodesJson: JSON.stringify(['Y', 'X']) }),
      rule({ rmNodeId: null, rmName: 'หนัง', outputType: 'byproduct', yieldPercent: 5, itemCodesJson: JSON.stringify(['S']) }),
    ]);
    const out = res.byMain.A[0].outputs;
    expect(out[0]).toMatchObject({ yieldOverridden: false, itemsOverridden: false, poolKey: 'เศษ' });
    expect(out[1]).toMatchObject({ isCustom: true, rmName: 'หนัง', yieldPercent: 5, items: ['S'], boardYield: null });
    expect(activeOutputs(res.byMain.A).map((o) => o.poolKey)).toEqual(['เศษ', 'หนัง|S']);
    expect(buildPoolMaps(res).itemToPools.S).toEqual(['หนัง|S']);
  });
});
