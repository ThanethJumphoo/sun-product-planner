import { isICutItem } from './icutCapacity';
import { calculateToridasCapacity } from './toridasCapacity';
import { generateAutoPlanOnServer } from './autoGeneratePlan';
import prisma from '../../../lib/prisma';

describe('MPS Capacity & Auto-Generate Logic', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('isICutItem', () => {
    it('identifies I-Cut item from ProductSpec iCutSpeed > 0', () => {
      expect(isICutItem('999999', { iCutSpeed: 450 })).toBe(true);
    });

    it('identifies I-Cut item from FlowBoard icutItemSet', () => {
      const set = new Set(['ITEM-FROM-FLOW']);
      expect(isICutItem('ITEM-FROM-FLOW', undefined, set)).toBe(true);
      expect(isICutItem('OTHER-ITEM', undefined, set)).toBe(false);
    });
  });

  describe('calculateToridasCapacity', () => {
    it('settings that are not configured (undefined) keep the defaults instead of giving NaN', () => {
      const withUndefined = calculateToridasCapacity(
        5000,
        2.5,
        {
          speedPerMachineHr: 1500,
          machinesPerLine: undefined,
          totalLines: 3,
          effectiveHoursPerShift: 9.58,
          workersPerLine: undefined,
          deboningYieldPercent: undefined,
          legQuarterRatioPercent: undefined,
        },
        '2026-12-02',
      );
      const defaults = calculateToridasCapacity(5000, 2.5, {}, '2026-12-02');
      expect(Number.isFinite(withUndefined.toridasInputKg)).toBe(true);
      expect(withUndefined.toridasInputKg).toBeGreaterThan(0);
      expect(withUndefined).toEqual(defaults);
    });

    it('does not fallback to 2.8 when avgWeightKg is missing (0)', () => {
      const result = calculateToridasCapacity(5000, 0, {}, '2026-10-01');
      expect(result.missingAvgWeight).toBe(true);
      expect(result.toridasInputKg).toBe(0);
      expect(result.bonelessOutputKg).toBe(0);
      expect(result.shiftsNeeded).toBe(0);
    });

    it('computes capacity normally when avgWeightKg > 0', () => {
      const result = calculateToridasCapacity(
        5000,
        2.5,
        {
          speedPerMachineHr: 1500,
          machinesPerLine: 4,
          totalLines: 3,
          effectiveHoursPerShift: 9.58,
          deboningYieldPercent: 80,
          legQuarterRatioPercent: 25,
        },
        '2026-10-01',
      );
      expect(result.missingAvgWeight).toBeFalsy();
      expect(result.toridasInputKg).toBeGreaterThan(0);
      expect(result.bonelessOutputKg).toBeGreaterThan(0);
    });
  });

  describe('generateAutoPlanOnServer', () => {
    it('respects I-Cut hours limit configured in SystemSetting (CAPACITY)', async () => {
      jest.spyOn(prisma.mpsSupply, 'findMany').mockResolvedValue([
        { planDate: new Date('2026-10-05T00:00:00.000Z'), supplyWeight: 50000 } as any,
      ]);
      jest.spyOn(prisma.demandPlanLine, 'findMany').mockResolvedValue([
        {
          soNumber: 'SO-1',
          lineNumber: '1',
          itemCode: 'ICUT-ITEM-1',
          shipDate: new Date('2026-10-06T00:00:00.000Z'),
          priority: 1,
          planQty: 5000,
        } as any,
      ]);
      jest.spyOn(prisma.productSpec, 'findMany').mockResolvedValue([
        {
          erpItemCode: 'ICUT-ITEM-1',
          itemCategory: 'product',
          yieldPercent: 100,
          iCutSpeed: 500,
          leadMinDays: 1,
          leadMaxDays: 1,
          rmSizesJson: '[]',
        } as any,
      ]);
      jest.spyOn(prisma.chickenWeight, 'findMany').mockResolvedValue([]);
      jest.spyOn(prisma.partRmSize, 'findMany').mockResolvedValue([]);
      jest.spyOn(prisma.partWeightDistribution, 'findMany').mockResolvedValue([]);
      jest.spyOn(prisma.weeklyChickenReceiving, 'findMany').mockResolvedValue([]);
      jest.spyOn(prisma.monthlyChickenReceiving, 'findMany').mockResolvedValue([]);
      jest.spyOn(prisma.mpsProductionTransaction, 'findMany').mockResolvedValue([]);
      jest.spyOn(prisma.flowBoard, 'findMany').mockResolvedValue([]);
      jest.spyOn(prisma.externalRmSupply, 'findMany').mockResolvedValue([]);
      jest.spyOn(prisma.mpsDateLock, 'findMany').mockResolvedValue([]);
      jest.spyOn(prisma.erpItemMaster, 'findMany').mockResolvedValue([]);
      jest.spyOn(prisma.erpSaleOrderHeader, 'findMany').mockResolvedValue([]);
      jest.spyOn(prisma.erpSaleOrderLine, 'findMany').mockResolvedValue([
        {
          erpLineNumber: '1',
          erpItemCode: 'ICUT-ITEM-1',
          scheduleShipDate: new Date('2026-10-06T00:00:00.000Z'),
          header: { erpOrderNumber: 'SO-1' },
        } as any,
      ]);
      // Configure I-Cut capacity to 1 machine * 4 hours * 1 shift = 4 hours -> max 2000 kg at 500 kg/hr
      jest.spyOn(prisma.systemSetting, 'findMany').mockResolvedValue([
        { key: 'icut_machines_count', value: '1' } as any,
        { key: 'icut_hours_per_shift', value: '4' } as any,
        { key: 'icut_max_shifts', value: '1' } as any,
        { key: 'icut_default_speed_kg_h', value: '500' } as any,
      ]);
      jest.spyOn(prisma.machineMaster, 'findMany').mockResolvedValue([]);

      const res = await generateAutoPlanOnServer('BL', '2026-10-01');
      const totalPlanned = res.generatedTransactions.reduce(
        (sum, t) => sum + Number(t.plannedQty),
        0,
      );
      expect(totalPlanned).toBe(2000);
    });
  });

  describe('External RM (rmSource)', () => {
    const DAY = new Date('2026-10-05T00:00:00.000Z');
    const SHIP = new Date('2026-10-06T00:00:00.000Z');

    const mockCommon = (opts: {
      internalKg: number;
      externalKg: number;
      demands: { so: string; item: string; qty: number }[];
      existingPlans?: any[];
    }) => {
      jest.spyOn(prisma.mpsSupply, 'findMany').mockResolvedValue(
        opts.internalKg > 0 ? [{ planDate: DAY, supplyWeight: opts.internalKg } as any] : [],
      );
      jest.spyOn(prisma.demandPlanLine, 'findMany').mockResolvedValue(
        opts.demands.map((d, i) => ({
          soNumber: d.so, lineNumber: '1', itemCode: d.item, shipDate: SHIP, priority: i + 1, planQty: d.qty,
        })) as any,
      );
      jest.spyOn(prisma.productSpec, 'findMany').mockResolvedValue([
        { erpItemCode: 'EXT-OK', itemCategory: 'product', yieldPercent: 100, leadMinDays: 1, leadMaxDays: 1, rmSizesJson: '[]', isExternalRm: true },
        { erpItemCode: 'INT-ONLY', itemCategory: 'product', yieldPercent: 100, leadMinDays: 1, leadMaxDays: 1, rmSizesJson: '[]', isExternalRm: false },
      ] as any);
      for (const m of ['chickenWeight', 'partRmSize', 'partWeightDistribution', 'weeklyChickenReceiving', 'monthlyChickenReceiving', 'flowBoard', 'mpsDateLock', 'erpItemMaster', 'erpSaleOrderHeader', 'systemSetting', 'machineMaster']) {
        jest.spyOn((prisma as any)[m], 'findMany').mockResolvedValue([]);
      }
      jest.spyOn(prisma.mpsProductionTransaction, 'findMany').mockResolvedValue(opts.existingPlans || []);
      jest.spyOn(prisma.externalRmSupply, 'findMany').mockResolvedValue(
        opts.externalKg > 0
          ? [{ date: DAY, partRmSizeId: null, rmSizeName: 'Unsize', quantityKg: opts.externalKg, supplierName: 'SUP' } as any]
          : [],
      );
      jest.spyOn(prisma.erpSaleOrderLine, 'findMany').mockResolvedValue(
        opts.demands.map(d => ({
          erpLineNumber: '1', erpItemCode: d.item, scheduleShipDate: SHIP, header: { erpOrderNumber: d.so },
        })) as any,
      );
    };

    it('plans External RM only for items with Allow External RM and tags them EXTERNAL', async () => {
      mockCommon({
        internalKg: 0,
        externalKg: 1000,
        demands: [
          { so: 'SO-INT', item: 'INT-ONLY', qty: 500 },
          { so: 'SO-EXT', item: 'EXT-OK', qty: 500 },
        ],
      });

      const res = await generateAutoPlanOnServer('BIL', '2026-10-01');
      const intPlans = res.generatedTransactions.filter(t => t.itemCode === 'INT-ONLY');
      const extPlans = res.generatedTransactions.filter(t => t.itemCode === 'EXT-OK');
      expect(intPlans).toHaveLength(0);
      expect(extPlans.reduce((s, t) => s + Number(t.plannedQty), 0)).toBe(500);
      expect(extPlans.every(t => t.rmSource === 'EXTERNAL')).toBe(true);
    });

    it('a locked EXTERNAL plan consumes External RM, not the internal chicken RM', async () => {
      mockCommon({
        internalKg: 1000,
        externalKg: 500,
        demands: [{ so: 'SO-INT', item: 'INT-ONLY', qty: 1000 }],
        existingPlans: [
          {
            planDate: DAY, soNumber: 'SO-OLD', lineNumber: '1', itemCode: 'EXT-OK',
            plannedQty: 500, allocatedRmSize: null, rmSource: 'EXTERNAL', isLocked: true, splitIndex: 0,
          },
        ],
      });

      const res = await generateAutoPlanOnServer('BIL', '2026-10-01');
      const intPlans = res.generatedTransactions.filter(t => t.itemCode === 'INT-ONLY');
      expect(intPlans.reduce((s, t) => s + Number(t.plannedQty), 0)).toBe(1000);
      expect(intPlans.every(t => t.rmSource === 'INTERNAL')).toBe(true);
    });
  });

  describe('Existing plans of the month (re-generate)', () => {
    const DAY = new Date('2026-10-05T00:00:00.000Z');
    const SHIP = new Date('2026-10-06T00:00:00.000Z');

    const mockMonth = (existingPlans: any[]) => {
      jest.spyOn(prisma.mpsSupply, 'findMany').mockResolvedValue([
        { planDate: DAY, supplyWeight: 10000 } as any,
      ]);
      jest.spyOn(prisma.demandPlanLine, 'findMany').mockResolvedValue([
        { soNumber: 'SO-A', lineNumber: '1', itemCode: 'ITEM-A', shipDate: SHIP, priority: 1, planQty: 20000 },
      ] as any);
      jest.spyOn(prisma.productSpec, 'findMany').mockResolvedValue([
        { erpItemCode: 'ITEM-A', itemCategory: 'product', yieldPercent: 100, leadMinDays: 1, leadMaxDays: 1, rmSizesJson: '[]' },
        { erpItemCode: 'ITEM-L', itemCategory: 'product', yieldPercent: 100, leadMinDays: 1, leadMaxDays: 1, rmSizesJson: '[]' },
      ] as any);
      for (const m of ['chickenWeight', 'partRmSize', 'partWeightDistribution', 'weeklyChickenReceiving', 'monthlyChickenReceiving', 'flowBoard', 'externalRmSupply', 'mpsDateLock', 'erpItemMaster', 'erpSaleOrderHeader', 'systemSetting', 'machineMaster']) {
        jest.spyOn((prisma as any)[m], 'findMany').mockResolvedValue([]);
      }
      // 1st call = plans of this month, 2nd call = lookback window (none)
      jest
        .spyOn(prisma.mpsProductionTransaction, 'findMany')
        .mockImplementation(((args: any) =>
          Promise.resolve(args?.select ? [] : existingPlans)) as any);
      jest.spyOn(prisma.erpSaleOrderLine, 'findMany').mockResolvedValue([
        { erpLineNumber: '1', erpItemCode: 'ITEM-A', scheduleShipDate: SHIP, header: { erpOrderNumber: 'SO-A' } },
      ] as any);
    };
    const totalFor = (res: any, item: string) =>
      res.generatedTransactions
        .filter((t: any) => t.itemCode === item)
        .reduce((sum: number, t: any) => sum + Number(t.plannedQty), 0);

    it('re-generating gives the same plan: unlocked plans that will be replaced do not consume RM', async () => {
      mockMonth([]);
      const first = await generateAutoPlanOnServer('BIL', '2026-10-01');
      const firstTotal = totalFor(first, 'ITEM-A');
      expect(firstTotal).toBe(10000);

      jest.restoreAllMocks();
      mockMonth(
        first.generatedTransactions.map((t: any) => ({
          ...t, planDate: new Date(`${t.planDate}T00:00:00.000Z`), isLocked: false,
        })),
      );
      const second = await generateAutoPlanOnServer('BIL', '2026-10-01');
      expect(totalFor(second, 'ITEM-A')).toBe(firstTotal);
    });

    it('a locked plan consumes its RM only once', async () => {
      const bucketId = (await (async () => {
        mockMonth([]);
        const r = await generateAutoPlanOnServer('BIL', '2026-10-01');
        jest.restoreAllMocks();
        return r.generatedTransactions[0].allocatedRmSize;
      })());
      mockMonth([
        {
          planDate: DAY, soNumber: 'SO-L', lineNumber: '1', itemCode: 'ITEM-L',
          plannedQty: 3000, allocatedRmSize: bucketId, rmSource: 'INTERNAL', isLocked: true, splitIndex: 0,
        },
      ]);
      const res = await generateAutoPlanOnServer('BIL', '2026-10-01');
      // 10,000 supply - 3,000 locked = 7,000 left (was 4,000 when deducted twice)
      expect(totalFor(res, 'ITEM-A')).toBe(7000);
    });
  });
});
