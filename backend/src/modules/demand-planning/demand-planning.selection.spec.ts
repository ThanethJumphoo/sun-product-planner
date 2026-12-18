import { BadRequestException } from '@nestjs/common';
import prisma from '../../lib/prisma';
import { DemandPlanningService } from './demand-planning.service';

describe('DemandPlanningService – MPS Demand modal', () => {
  const service = new DemandPlanningService({} as any);
  let deleted: any[];
  let created: any[];

  beforeEach(() => {
    deleted = [];
    created = [];
    const tx = {
      demandPlanLine: {
        deleteMany: jest.fn(async (args: any) => {
          deleted.push(args.where);
          return { count: args.where.OR?.length ?? 0 };
        }),
        createMany: jest.fn(async (args: any) => {
          created.push(...args.data);
          return { count: args.data.length };
        }),
      },
    };
    jest.spyOn(prisma, '$transaction').mockImplementation((fn: any) => fn(tx));
  });
  afterEach(() => jest.restoreAllMocks());

  it('saves the selected lines and removes only the deselected ones', async () => {
    const res = await service.saveDemandSelection('BIL', {
      lines: [{ soNumber: 'SO1', lineNumber: '1', itemCode: 'A', shipDate: '2026-11-10T00:00:00.000Z', priority: 1, planQty: 120 }],
      removed: [{ soNumber: 'SO2', lineNumber: '1', itemCode: 'B', shipDate: '2026-11-12T00:00:00.000Z' }],
    });

    expect(res).toEqual({ success: true, saved: 1, removed: 1 });
    // first delete = the deselected line only (no date-range / item-code wide delete)
    expect(deleted[0]).toEqual({
      partName: 'BIL',
      OR: [{ soNumber: 'SO2', lineNumber: '1', itemCode: 'B', shipDate: new Date('2026-11-12T00:00:00.000Z') }],
    });
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({ soNumber: 'SO1', itemCode: 'A', priority: 1 });
    expect(Number(created[0].planQty)).toBe(120);
  });

  it('can remove everything (nothing selected)', async () => {
    const res = await service.saveDemandSelection('BIL', {
      lines: [],
      removed: [{ soNumber: 'SO2', itemCode: 'B', shipDate: '2026-11-12' }],
    });
    expect(res.removed).toBe(1);
    expect(created).toHaveLength(0);
  });

  it('rejects a Target Qty that is not above zero', async () => {
    await expect(
      service.saveDemandSelection('BIL', {
        lines: [{ soNumber: 'SO1', itemCode: 'A', shipDate: '2026-11-10', planQty: 0 }],
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('clear with a month only removes lines shipping in that month', async () => {
    const del = jest.spyOn(prisma.demandPlanLine, 'deleteMany').mockResolvedValue({ count: 3 });
    await service.clearDemandPlans('BIL', '2026-11-01', '2026-11-30');
    expect(del).toHaveBeenCalledWith({
      where: {
        partName: 'BIL',
        shipDate: { gte: new Date('2026-11-01T00:00:00.000Z'), lte: new Date('2026-11-30T00:00:00.000Z') },
      },
    });
  });
});
