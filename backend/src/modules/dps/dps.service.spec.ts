import { DpsService } from './dps.service';
import prisma from '../../lib/prisma';

describe('DpsService.autoAllocate', () => {
  let service: DpsService;
  let created: Record<string, any[]>;
  let autoTransfers: any[];
  // No Flow Board -> no child parts taking leftover RM
  const mpsService: any = { findFlowBoardWithRelations: jest.fn(async () => null) };

  const mockDay = (opts: {
    spec: any;
    conversionRate?: number;
    capacity?: Array<{ key: string; value: string }>;
  }) => {
    jest.spyOn(prisma.dpsSupplyTransaction, 'findMany').mockResolvedValue([
      { sublot: '1', supplyWeight: 1000, avgWeight: 2, count: 500 } as any,
      { sublot: '2', supplyWeight: 1000, avgWeight: 2, count: 500 } as any,
    ]);
    jest.spyOn(prisma.dpsDemandTransaction, 'findMany').mockImplementation(((args: any) =>
      Promise.resolve(
        args.where.sublot === 'GLOBAL'
          ? [{ soNumber: 'SO1', itemCode: 'A', itemName: 'Item A', itemCategory: 'product', plannedQty: 900, sublot: 'GLOBAL' }]
          : [],
      )) as any);
    jest.spyOn(prisma.externalRmSupply, 'findMany').mockResolvedValue([]);
    jest.spyOn(prisma.chickenWeight, 'findMany').mockResolvedValue([
      { id: 1, minWeight: 1.5, maxWeight: 2.5 } as any,
    ]);
    jest.spyOn(prisma.partRmSize, 'findMany').mockResolvedValue([
      { id: 10, minSize: 100, maxSize: 200 } as any,
      { id: 11, minSize: 200, maxSize: 300 } as any,
    ]);
    jest.spyOn(prisma.partWeightDistribution, 'findMany').mockResolvedValue([
      { id: 1, chickenWeightId: 1, partRmSizeId: 10, percent: 50 } as any,
      { id: 2, chickenWeightId: 1, partRmSizeId: 11, percent: 50 } as any,
    ]);
    jest.spyOn(prisma.systemSetting, 'findMany').mockResolvedValue((opts.capacity || []) as any);
    jest.spyOn(prisma.machineMaster, 'findMany').mockResolvedValue([]);
    jest.spyOn(prisma.flowBoard, 'findMany').mockResolvedValue([]);
    jest.spyOn(prisma.productSpec, 'findMany').mockResolvedValue([
      { erpItemCode: 'A', itemCategory: 'product', isExternalRm: false, ...opts.spec } as any,
    ]);
    jest.spyOn(prisma.dpsRmTransfer, 'findMany').mockResolvedValue([]);
    // No neighbouring production days unless a test says otherwise
    jest.spyOn(prisma.dpsSupplyTransaction, 'findFirst').mockResolvedValue(null);
    jest.spyOn(prisma.erpItemMaster, 'findMany').mockResolvedValue([
      { erpItemCode: 'A', erpConversionRate: opts.conversionRate ?? null } as any,
    ]);
    jest.spyOn(prisma, '$transaction').mockImplementation((async (fn: any) =>
      fn({
        dpsDemandTransaction: {
          deleteMany: jest.fn(),
          createMany: jest.fn(({ data }: any) => {
            for (const row of data) (created[row.sublot] ||= []).push(row);
          }),
        },
        dpsRmTransfer: {
          deleteMany: jest.fn(),
          createMany: jest.fn(({ data }: any) => {
            autoTransfers.push(...data);
          }),
        },
      })) as any);
    jest.spyOn(prisma.dpsDemandTransaction, 'count').mockResolvedValue(0);
  };

  beforeEach(() => {
    // No RM size mapping: sizes come from the Weight Distribution
    jest.spyOn(prisma.partRmSizeMapping, 'findMany').mockResolvedValue([]);
    service = new DpsService(mpsService);
    created = {};
    autoTransfers = [];
  });

  afterEach(() => jest.restoreAllMocks());

  // Sizes are stored as part_rm_sizes.id (D10); map back to names for readable assertions
  const sizeName: Record<string, string> = { '10': '100-200g', '11': '200-300g' };
  const rows = (sublot: string) =>
    (created[sublot] || []).map((r) => [sizeName[r.allocatedRmSize] ?? r.allocatedRmSize, Number(r.plannedQty)]);

  it('uses RM size priority and size-specific yield from Product Spec', async () => {
    mockDay({
      spec: {
        yieldPercent: 80,
        rmSizesJson: JSON.stringify([
          { rmSize: '11', priority: 1, yieldPercent: 50 },
          { rmSize: '10', priority: 2, yieldPercent: 100 },
        ]),
      },
    });

    const res = await service.autoAllocate('BIL', '2026-11-24');

    // Priority 1 (200-300g @50%) in both sublots first: 500 RM -> 250 each, then 100-200g @100%
    expect(rows('1')).toEqual([['200-300g', 250], ['100-200g', 400]]);
    expect(rows('2')).toEqual([['200-300g', 250]]);
    expect(res.shortages).toEqual([]);
  });

  it('rounds down to full batches (erpConversionRate)', async () => {
    mockDay({ spec: { yieldPercent: 100, rmSizesJson: '[]' }, conversionRate: 300 });

    await service.autoAllocate('BIL', '2026-11-24');

    const all = [...(created['1'] || []), ...(created['2'] || [])].filter((r) => r.allocatedRmSize !== '-');
    for (const r of all) {
      expect(Number(r.plannedQty) % 300).toBe(0);
    }
  });

  it('keeps existing allocations and deducts their RM', async () => {
    mockDay({
      spec: {
        yieldPercent: 80,
        rmSizesJson: JSON.stringify([
          { rmSize: '11', priority: 1, yieldPercent: 50 },
          { rmSize: '10', priority: 2, yieldPercent: 100 },
        ]),
      },
    });

    await service.autoAllocate('BIL', '2026-11-24', {
      '1': [{ soNumber: 'SO1', itemCode: 'A', itemCategory: 'product', plannedQty: 250, rmSize: '200-300g' }],
    });

    // Existing 250 kept; its 500 RM of 200-300g in sublot 1 is used up
    expect(rows('1')).toEqual([['200-300g', 250], ['100-200g', 400]]);
    expect(rows('2')).toEqual([['200-300g', 250]]);
  });

  it('applies RM transfers: OUT leaves the sublot and arrives on the target sublot', async () => {
    mockDay({
      spec: {
        yieldPercent: 80,
        rmSizesJson: JSON.stringify([
          { rmSize: '11', priority: 1, yieldPercent: 50 },
          { rmSize: '10', priority: 2, yieldPercent: 100 },
        ]),
      },
    });

    await service.autoAllocate('BIL', '2026-11-24', undefined, {
      '1': [{ type: 'OUT', rmSize: '200-300g', qty: 500, sourceDest: 'Sublot 2' }],
    });

    // Sublot 1 has no 200-300g left; sublot 2 now has 1000 kg of it (-> 500 @50%)
    expect(rows('1')).toEqual([['100-200g', 400]]);
    expect(rows('2')).toEqual([['200-300g', 500]]);
  });

  it('uses saved transfers when the screen sends none', async () => {
    mockDay({ spec: { yieldPercent: 100, rmSizesJson: JSON.stringify(['10']) } });
    jest.spyOn(prisma.dpsRmTransfer, 'findMany').mockResolvedValue([
      { sublot: '1', type: 'OUT', rmSize: '100-200g', qty: 500, sourceDest: 'Next Day' } as any,
    ]);

    const res = await service.autoAllocate('BIL', '2026-11-24');

    // Only sublot 2's 100-200g (500) is usable for the 900 demand; the 400 shortage is
    // reported but not saved (D7)
    expect(res.shortages).toEqual([{ soNumber: 'SO1', lineNumber: '-', itemCode: 'A', shortQty: 400 }]);
    expect(rows('1')).toEqual([]);
    expect(rows('2')).toEqual([['100-200g', 500]]);
  });

  it('adds RM sent to "Next Day" by the previous production day to the first sublot, replacing manual Previous Day rows', async () => {
    mockDay({ spec: { yieldPercent: 100, rmSizesJson: JSON.stringify(['10']) } });
    // Previous production day = 2026-11-21 (no supply on the 22nd/23rd)
    jest.spyOn(prisma.dpsSupplyTransaction, 'findFirst').mockImplementation(((args: any) =>
      Promise.resolve(args.where.planDate.lt ? { planDate: new Date('2026-11-21') } : null)) as any);
    jest.spyOn(prisma.dpsRmTransfer, 'findMany').mockImplementation(((args: any) =>
      Promise.resolve(
        args.where.sourceDest === 'Next Day' && args.where.planDate.toISOString().startsWith('2026-11-21')
          ? [{ id: 't1', sublot: '3', type: 'OUT', rmSize: '100-200g', qty: 200, sourceDest: 'Next Day' }]
          : [],
      )) as any);

    const res = await service.autoAllocate('BIL', '2026-11-24', undefined, {
      // manual Previous Day row is replaced by the 200 kg carried in
      '1': [{ type: 'IN', rmSize: '100-200g', qty: 5000, sourceDest: 'Previous Day' }],
      '2': [{ type: 'OUT', rmSize: '100-200g', qty: 500, sourceDest: 'Next Day' }],
    });

    // Usable 100-200g: sublot 1 = 500 + 200 carried in, sublot 2 = 0 -> 200 short of 900
    expect(rows('1')).toEqual([['100-200g', 700]]);
    expect(rows('2')).toEqual([]);
    expect(res.shortages).toEqual([{ soNumber: 'SO1', lineNumber: '-', itemCode: 'A', shortQty: 200 }]);
  });

  it('sends the RM left after allocation on to the next day (Auto Transfer)', async () => {
    mockDay({ spec: { yieldPercent: 100, rmSizesJson: JSON.stringify(['10']) } });
    // 900 demand from 100-200g only: sublot 1 has 500, sublot 2 has 500 -> 100 of 100-200g left,
    // and the 200-300g of both sublots (500 + 500) is unused
    const res: any = await service.autoAllocate('BIL', '2026-11-24');

    const fmt = (r: any) => [r.sublot, r.rmSize, r.qty, r.sourceDest, r.isAutoLeftover];
    expect(autoTransfers.map(fmt)).toEqual([
      ['1', '200-300g', 500, 'Sublot 2', true],
      ['2', '200-300g', 1000, 'Next Day', true],
      ['2', '100-200g', 100, 'Next Day', true],
    ]);
    expect(res.leftover.totalKg).toBe(1100);
  });

  it('leftoverOnly keeps the saved allocations and only rebuilds the auto transfers', async () => {
    mockDay({ spec: { yieldPercent: 100, rmSizesJson: JSON.stringify(['10']) } });
    jest.spyOn(prisma.dpsDemandTransaction, 'findMany').mockImplementation(((args: any) =>
      Promise.resolve(
        args.where.sublot === 'GLOBAL'
          ? []
          : [{ sublot: '1', soNumber: 'SO1', itemCode: 'A', itemCategory: 'product', plannedQty: 400, allocatedRmSize: '10' }],
      )) as any);

    const res: any = await service.autoTransferLeftover('BIL', '2026-11-24');

    expect(created).toEqual({}); // allocations untouched
    expect(res.leftover.totalKg).toBe(1600); // 2000 RM - 400 used
  });

  it('caps I-Cut items by daily I-Cut hours and reports the shortage', async () => {
    mockDay({
      spec: { yieldPercent: 100, rmSizesJson: '[]', iCutSpeed: 100 },
      capacity: [
        { key: 'icut_machines_count', value: '1' },
        { key: 'icut_hours_per_shift', value: '1' },
        { key: 'icut_max_shifts', value: '1' },
      ],
    });

    const res = await service.autoAllocate('BIL', '2026-11-24');

    // 1 h x 100 kg/h = 100 kg producible, the remaining 800 is a shortage and is not saved
    expect(res.icutHoursUsed).toBe(1);
    expect(res.shortages).toEqual([{ soNumber: 'SO1', lineNumber: '-', itemCode: 'A', shortQty: 800 }]);
    const saved = [...(created['1'] || []), ...(created['2'] || [])];
    expect(saved.reduce((sum, r) => sum + Number(r.plannedQty), 0)).toBe(100);
  });

  it('keeps order lines separate and stores RM size as id (D8, D10)', async () => {
    mockDay({ spec: { yieldPercent: 100, rmSizesJson: JSON.stringify(['10']) } });
    jest.spyOn(prisma.dpsDemandTransaction, 'findMany').mockImplementation(((args: any) =>
      Promise.resolve(
        args.where.sublot === 'GLOBAL'
          ? [
              { soNumber: 'SO1', lineNumber: '1', itemCode: 'A', itemCategory: 'product', plannedQty: 300, sublot: 'GLOBAL' },
              { soNumber: 'SO1', lineNumber: '2', itemCode: 'A', itemCategory: 'product', plannedQty: 200, sublot: 'GLOBAL' },
            ]
          : [],
      )) as any);

    await service.autoAllocate('BIL', '2026-11-24', {
      '1': [{ soNumber: 'SO1', lineNumber: '1', itemCode: 'A', itemCategory: 'product', plannedQty: 300, rmSize: '100-200g' }],
    });

    const all = [...(created['1'] || []), ...(created['2'] || [])];
    // Line 1 is already fully allocated, only line 2 gets new rows
    expect(all.filter((r) => r.lineNumber === '1').reduce((s, r) => s + Number(r.plannedQty), 0)).toBe(300);
    expect(all.filter((r) => r.lineNumber === '2').reduce((s, r) => s + Number(r.plannedQty), 0)).toBe(200);
    expect(all.every((r) => r.allocatedRmSize === '10')).toBe(true);
  });
  describe('co-/by-products', () => {
    // Process P1 -> RM -> main A; P1 -coproduct-> RM เศษ (10%) -> X
    const board = {
      id: 1,
      name: 'Master Production Flow - BIL',
      nodes: [
        { id: 'P1', name: 'Process 1', nodeType: { typeCode: 'PROCESS' }, data: JSON.stringify({ Process: 1 }) },
        { id: 'RM1', name: 'RM', nodeType: { typeCode: 'RM' }, data: '{}' },
        { id: 'IA', name: 'A', nodeType: { typeCode: 'ITEM' }, data: JSON.stringify({ itemCategory: 'product', Items: [{ erpItemCode: 'A' }] }) },
        { id: 'SCRAP', name: 'เศษ', nodeType: { typeCode: 'RM' }, data: JSON.stringify({ 'Yield Percent': 10 }) },
        { id: 'IX', name: 'X', nodeType: { typeCode: 'ITEM' }, data: JSON.stringify({ itemCategory: 'coproduct', Items: [{ erpItemCode: 'X' }] }) },
      ],
      edges: [
        { source: 'P1', target: 'RM1', sourceHandle: 'product' },
        { source: 'RM1', target: 'IA' },
        { source: 'P1', target: 'SCRAP', sourceHandle: 'coproduct' },
        { source: 'SCRAP', target: 'IX' },
      ],
    };
    const setup = (rules: any[] = []) => {
      mockDay({ spec: { yieldPercent: 100, rmSizesJson: '[]' } });
      jest.spyOn(prisma.flowBoard, 'findMany').mockResolvedValue([board] as any);
      jest.spyOn(prisma.productOutputRule, 'findMany').mockResolvedValue(rules);
      jest.spyOn(prisma.dpsDemandTransaction, 'findMany').mockImplementation(((args: any) =>
        Promise.resolve(
          args.where.sublot === 'GLOBAL'
            ? [
                { soNumber: 'SO1', itemCode: 'A', itemName: 'A', itemCategory: 'product', plannedQty: 900, sublot: 'GLOBAL' },
                { soNumber: 'SO2', itemCode: 'X', itemName: 'X', itemCategory: 'coproduct', plannedQty: 200, sublot: 'GLOBAL' },
              ]
            : [],
        )) as any);
    };
    const xRows = () =>
      Object.entries(created).flatMap(([sublot, list]) =>
        list.filter((r) => r.itemCode === 'X').map((r) => [sublot, Number(r.plannedQty)]),
      );

    it('allocates only what the main product yields in the sublot (Flow Board %)', async () => {
      setup();
      const res: any = await service.autoAllocate('BIL', '2026-11-24');
      // A uses 900 kg RM of sublot 1 -> X = 90 kg there, nothing in sublot 2
      expect(xRows()).toEqual([['1', 90]]);
      expect(res.shortages).toEqual([expect.objectContaining({ itemCode: 'X', shortQty: 110 })]);
    });

    it('uses the % set in Product Spec', async () => {
      setup([
        {
          mainItemCode: 'A', sourceNodeId: 'P1', rmNodeId: 'SCRAP', rmName: 'เศษ', outputType: 'coproduct',
          yieldPercent: 20, itemCodesJson: null, isRemoved: false,
        },
      ]);
      const res: any = await service.autoAllocate('BIL', '2026-11-24');
      expect(xRows()).toEqual([['1', 180]]);
      expect(res.shortages).toEqual([expect.objectContaining({ itemCode: 'X', shortQty: 20 })]);
    });
  });
});

describe('DpsService.getMpsSyncStatus (D9)', () => {
  afterEach(() => jest.restoreAllMocks());

  it('reports changed, new and removed lines', async () => {
    jest.spyOn(prisma.mpsProductionTransaction, 'findMany').mockResolvedValue([
      { soNumber: 'SO1', lineNumber: '1', itemCode: 'A', plannedQty: 120 },
      { soNumber: 'SO3', lineNumber: '1', itemCode: 'C', plannedQty: 50 },
    ] as any);
    jest.spyOn(prisma.dpsDemandTransaction, 'findMany').mockResolvedValue([
      { soNumber: 'SO1', lineNumber: '1', itemCode: 'A', plannedQty: 100 },
      { soNumber: 'SO2', lineNumber: '1', itemCode: 'B', plannedQty: 80 },
    ] as any);

    const res = await new DpsService({} as any).getMpsSyncStatus('BIL', '2026-11-24');

    expect(res.inSync).toBe(false);
    expect(res.changes).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'CHANGED', soNumber: 'SO1', dpsQty: 100, mpsQty: 120 }),
      expect.objectContaining({ type: 'REMOVED_FROM_MPS', soNumber: 'SO2', mpsQty: 0 }),
      expect.objectContaining({ type: 'NEW_IN_MPS', soNumber: 'SO3', dpsQty: 0 }),
    ]));
  });

  it('is in sync when nothing was picked yet', async () => {
    jest.spyOn(prisma.mpsProductionTransaction, 'findMany').mockResolvedValue([]);
    jest.spyOn(prisma.dpsDemandTransaction, 'findMany').mockResolvedValue([]);
    const res = await new DpsService({} as any).getMpsSyncStatus('BIL', '2026-11-24');
    expect(res).toEqual({ hasDemands: false, inSync: true, changes: [] });
  });
});

describe('DpsService External RM sublot names', () => {
  const service = new DpsService({} as any);
  const es = (id: string, rmSizeName: string, supplierName = '') => ({ id, rmSizeName, supplierName });

  it('uses the plain name when unique and adds an id tag only for duplicates', () => {
    const list = [es('aaaa1111-x', '40-45g', 'SUP'), es('bbbb2222-y', '40-45g', 'SUP'), es('cccc3333-z', '50-55g')];
    const names = service.assignExternalSublotNames(list);
    expect(names.get('cccc3333-z')).toBe('EXT-50-55g');
    expect(names.get('aaaa1111-x')).toBe('EXT-40-45g-SUP #aaaa11');
    expect(names.get('bbbb2222-y')).toBe('EXT-40-45g-SUP #bbbb22');
  });

  it('keeps a saved name when other external records are deleted', () => {
    const before = [es('aaaa1111', '40-45g'), es('bbbb2222', '50-55g')];
    // Legacy naming saved "#2" for the second record of the day
    const saved = ['EXT-50-55g #2'];
    expect(service.resolveExternalSupply('EXT-50-55g #2', before)?.id).toBe('bbbb2222');
    // First record deleted: the saved sublot still points to the same record and keeps its name
    const after = [es('bbbb2222', '50-55g')];
    expect(service.resolveExternalSupply('EXT-50-55g #2', after)?.id).toBe('bbbb2222');
    expect(service.assignExternalSublotNames(after, saved).get('bbbb2222')).toBe('EXT-50-55g #2');
  });

  it('returns nothing for a sublot whose record no longer exists', () => {
    expect(service.resolveExternalSupply('EXT-60-65g', [es('a1', '40-45g')])).toBeUndefined();
  });
});
