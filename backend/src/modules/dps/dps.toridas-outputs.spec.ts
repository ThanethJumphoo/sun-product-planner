import { BadRequestException } from '@nestjs/common';
import prisma from '../../lib/prisma';
import { DpsService } from './dps.service';

jest.mock('../mps/utils/toridasCapacity', () => ({
  // Machine takes everything offered: by-product = 10% of the input
  calculateToridasCapacity: jest.fn((offeredKg: number) => ({
    toridasInputKg: offeredKg,
    bonelessOutputKg: offeredKg * 0.7,
    byProducts: [
      {
        name: 'เอ็นข้อไก่',
        itemCode: 'T1',
        yieldPercent: 10,
        weightKg: offeredKg * 0.1,
      },
    ],
  })),
}));

describe('DpsService.getToridasOutputs', () => {
  afterEach(() => jest.restoreAllMocks());

  const makeService = () =>
    new DpsService({
      findFlowBoardWithRelations: jest.fn(async () => ({ nodes: [] })),
      getChildSubBoardNodes: jest.fn(() => [
        { nodeId: 'n1', name: 'BL', subBoardId: 2, data: {} },
      ]),
      extractToridasFlowConfig: jest.fn(async () => ({
        hasMachine: true,
        inputSplitFactor: 1,
        toridasCfg: {},
      })),
    } as any);

  it('splits the day by-products to sublots by the RM each sublot sends to BL ("Part BL" rows)', async () => {
    jest.spyOn(prisma.dpsSupplyTransaction, 'findMany').mockResolvedValue([
      { sublot: '1', supplyWeight: 1000, count: 500, avgWeight: 2 },
      { sublot: '2', supplyWeight: 1000, count: 500, avgWeight: 2 },
      { sublot: 'EXT-X', supplyWeight: 999, count: 0, avgWeight: 0 },
    ] as any);
    // System and manual rows count the same: they are what BL gets
    jest.spyOn(prisma.dpsRmTransfer, 'findMany').mockResolvedValue([
      { sublot: '1', type: 'OUT', rmSize: 'S', qty: 300, sourceDest: 'Part BL', isAutoLeftover: true },
      { sublot: '1', type: 'OUT', rmSize: 'L', qty: 100, sourceDest: 'Part BL', isAutoLeftover: false },
      { sublot: '2', type: 'OUT', rmSize: 'S', qty: 1000, sourceDest: 'Part BL', isAutoLeftover: true },
    ] as any);
    jest.spyOn(prisma.dpsSupplyTransaction, 'findFirst').mockResolvedValue(null);

    const res = await makeService().getToridasOutputs('BIL', '2026-11-26');

    // Sent: sublot 1 = 400, sublot 2 = 1000 -> 140 kg by-product in total
    expect(res.day).toEqual([
      { name: 'เอ็นข้อไก่', itemCode: 'T1', yieldPercent: 10, weightKg: 140 },
    ]);
    expect(res.sublots['1'][0].weightKg).toBe(40);
    expect(res.sublots['2'][0].weightKg).toBe(100);
    expect(res.sublots['EXT-X']).toBeUndefined();
  });

  it('no "Part BL" rows: BL gets nothing (and nothing is generated)', async () => {
    jest.spyOn(prisma.dpsSupplyTransaction, 'findMany').mockResolvedValue([
      { sublot: '1', supplyWeight: 1000, count: 500, avgWeight: 2 },
    ] as any);
    jest.spyOn(prisma.dpsRmTransfer, 'findMany').mockResolvedValue([]);
    jest.spyOn(prisma.dpsSupplyTransaction, 'findFirst').mockResolvedValue(null);

    const res = await makeService().getToridasOutputs('BIL', '2026-11-26');
    expect(res.day).toEqual([]);
    expect(res.runs).toEqual([]);
  });

  it('returns nothing for a part without Toridas children', async () => {
    const service = new DpsService({
      findFlowBoardWithRelations: jest.fn(async () => null),
    } as any);
    expect(await service.getToridasOutputs('FILLET', '2026-11-26')).toEqual({
      sublots: {},
      day: [],
      runs: [],
    });
  });
});

describe('DpsService.pushSupplyToChildParts (BIL Auto Allocate -> BL DPS supply)', () => {
  afterEach(() => jest.restoreAllMocks());

  const makeService = (children: string[]) =>
    new DpsService({
      findFlowBoardWithRelations: jest.fn(async () => ({ nodes: [] })),
      getChildSubBoardNodes: jest.fn(() =>
        children.map((name, i) => ({
          nodeId: `n${i}`,
          name,
          subBoardId: i,
          data: {},
        })),
      ),
    } as any) as any;

  it('saves the child supply from what the parent sends and keeps its External RM sublots', async () => {
    const service = makeService(['BL']);
    jest.spyOn(service, 'getChildPartSublotSupply').mockResolvedValue([
      { sublot: '1', count: 500, avgWeight: 2, supplyWeight: 300 },
      { sublot: '2', count: 500, avgWeight: 2, supplyWeight: 0 }, // nothing sent, not in BL yet
      { sublot: '3', count: 500, avgWeight: 2, supplyWeight: 0 }, // nothing sent, BL allocated on it
      { sublot: '4', count: 500, avgWeight: 2, supplyWeight: 0 }, // nothing sent, BL has it, no allocations
    ]);
    jest.spyOn(prisma.dpsSupplyTransaction, 'findMany').mockResolvedValue([
      { sublot: '3', count: 1, avgWeight: 2, supplyWeight: 50 },
      { sublot: '4', count: 1, avgWeight: 2, supplyWeight: 70 },
      { sublot: 'EXT-AB', count: 0, avgWeight: 0, supplyWeight: 200 },
    ] as any);
    jest.spyOn(prisma.dpsDemandTransaction, 'findMany').mockResolvedValue([{ sublot: '3' }] as any);
    jest.spyOn(prisma.dpsDemandTransaction, 'count').mockResolvedValue(4);
    jest.spyOn(prisma.dpsRmTransfer, 'count').mockResolvedValue(0);
    const save = jest
      .spyOn(service, 'saveDpsSupply')
      .mockResolvedValue({ success: true });

    const res = await service.pushSupplyToChildParts('BIL', '2026-11-26');

    expect(save).toHaveBeenCalledWith('BL', '2026-11-26', [
      { sublot: '1', count: 500, avgWeight: 2, supplyWeight: 300 },
      { sublot: '3', count: 500, avgWeight: 2, supplyWeight: 0 },
      { sublot: 'EXT-AB', count: 0, avgWeight: 0, supplyWeight: 200 },
    ]);
    expect(res).toEqual([
      { partName: 'BL', totalKg: 300, sublots: 2, hasAllocations: true },
    ]);
  });

  it('parent sends nothing any more: the child supply of the day is cleared', async () => {
    const service = makeService(['BL']);
    jest.spyOn(service, 'getChildPartSublotSupply').mockResolvedValue([
      { sublot: '1', count: 500, avgWeight: 2, supplyWeight: 0 },
    ]);
    jest.spyOn(prisma.dpsSupplyTransaction, 'findMany').mockResolvedValue([
      { sublot: '1', count: 1, avgWeight: 2, supplyWeight: 300 },
    ] as any);
    jest.spyOn(prisma.dpsDemandTransaction, 'findMany').mockResolvedValue([]);
    const save = jest.spyOn(service, 'saveDpsSupply').mockResolvedValue({ success: true });

    const res = await service.pushSupplyToChildParts('BIL', '2026-11-26');

    expect(save).toHaveBeenCalledWith('BL', '2026-11-26', []);
    expect(res[0]).toMatchObject({ partName: 'BL', totalKg: 0 });
  });

  it('parent supply cleared: the child internal sublots go, External RM stays', async () => {
    const service = makeService(['BL']);
    jest
      .spyOn(service, 'getChildPartSublotSupply')
      .mockRejectedValue(new BadRequestException('ไม่พบ Supply ใน DPS ของ BIL'));
    jest.spyOn(prisma.dpsSupplyTransaction, 'count').mockResolvedValue(0);
    jest.spyOn(prisma.dpsSupplyTransaction, 'findMany').mockResolvedValue([
      { sublot: '1', count: 1, avgWeight: 2, supplyWeight: 300 },
      { sublot: 'EXT-AB', count: 0, avgWeight: 0, supplyWeight: 200 },
    ] as any);
    jest.spyOn(prisma.dpsDemandTransaction, 'findMany').mockResolvedValue([]);
    const save = jest.spyOn(service, 'saveDpsSupply').mockResolvedValue({ success: true });

    await service.pushSupplyToChildParts('BIL', '2026-11-26');

    expect(save).toHaveBeenCalledWith('BL', '2026-11-26', [
      { sublot: 'EXT-AB', count: 0, avgWeight: 0, supplyWeight: 200 },
    ]);
  });

  it('skips a child that is not fed through a machine', async () => {
    const service = makeService(['WING']);
    jest
      .spyOn(service, 'getChildPartSublotSupply')
      .mockRejectedValue(
        new BadRequestException(
          'ไม่พบเครื่องจักรระหว่าง BIL → WING ใน Production Flow',
        ),
      );
    jest.spyOn(prisma.dpsSupplyTransaction, 'findMany').mockResolvedValue([]);
    jest.spyOn(prisma.dpsSupplyTransaction, 'count').mockResolvedValue(3); // BIL has supply
    const save = jest.spyOn(service, 'saveDpsSupply');

    const res = await service.pushSupplyToChildParts('BIL', '2026-11-26');

    expect(save).not.toHaveBeenCalled();
    expect(res[0]).toMatchObject({
      partName: 'WING',
      skipped: expect.stringContaining('เครื่องจักร'),
    });
  });
});

describe('DpsService.childSizeSplit (BL sizes from the "Part BL" rows of BIL)', () => {
  afterEach(() => jest.restoreAllMocks());
  const day = new Date('2026-11-26T00:00:00.000Z');

  it('maps the BIL size of each row to the BL size; "All" rows go to Unsize', async () => {
    const service = new DpsService({} as any) as any;
    jest.spyOn(prisma.partRmSizeMapping, 'findMany').mockResolvedValue([
      { parentPartName: 'BIL', childPartName: 'BL', parentRmSizeId: 1, childRmSizeId: 11 },
      { parentPartName: 'BIL', childPartName: 'BL', parentRmSizeId: 2, childRmSizeId: 12 },
    ] as any);
    jest.spyOn(prisma.partRmSize, 'findMany').mockImplementation(((args: any) =>
      Promise.resolve(
        args.where.partName === 'BIL'
          ? [
              { id: 1, minSize: null, maxSize: 180 },
              { id: 2, minSize: 180, maxSize: 210 },
            ]
          : [
              { id: 11, minSize: null, maxSize: 140 },
              { id: 12, minSize: 140, maxSize: 160 },
            ],
      )) as any);
    const rows = jest.spyOn(prisma.dpsRmTransfer, 'findMany').mockResolvedValue([
      { sublot: '1', rmSize: '<180g', qty: 70, sourceDest: 'Part BL' },
      { sublot: '1', rmSize: '180-210g', qty: 30, sourceDest: 'Part BL' },
      { sublot: '2', rmSize: 'All', qty: 40, sourceDest: 'Part BL' },
    ] as any);

    const res = await service.childSizeSplit('BL', day);

    expect(rows).toHaveBeenCalledWith({
      where: { partName: 'BIL', planDate: day, sourceDest: 'Part BL' },
    });
    expect(res.bySublot).toEqual({
      '1': [
        { partRmSizeId: 11, kg: 70 },
        { partRmSizeId: 12, kg: 30 },
      ],
      '2': [{ partRmSizeId: null, kg: 40 }],
    });
  });

  it('no mapping: null (Weight Distribution is used)', async () => {
    const service = new DpsService({} as any) as any;
    jest.spyOn(prisma.partRmSizeMapping, 'findMany').mockResolvedValue([]);
    expect(await service.childSizeSplit('BL', day)).toBeNull();
  });
});
