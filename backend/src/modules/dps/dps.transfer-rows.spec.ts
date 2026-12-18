import { BadRequestException } from '@nestjs/common';
import prisma from '../../lib/prisma';
import { DpsService } from './dps.service';

describe('DpsService.mutateTransferRow (RM Transfer CRUD)', () => {
  afterEach(() => jest.restoreAllMocks());

  const day = new Date('2026-11-25T00:00:00.000Z');
  const makeService = () => {
    const service = new DpsService({
      findFlowBoardWithRelations: jest.fn(async () => null),
    } as any) as any;
    jest.spyOn(service, 'refreshAutoTransfersIfAny').mockResolvedValue(null);
    jest.spyOn(service, 'pushSupplyToChildParts').mockResolvedValue([]);
    jest
      .spyOn(service, 'getCrossDay')
      .mockResolvedValue({ nextDate: '2026-11-26' });
    jest
      .spyOn(prisma.dpsSupplyTransaction, 'findMany')
      .mockResolvedValue([
        { sublot: '1' },
        { sublot: '2' },
        { sublot: '14' },
      ] as any);
    jest.spyOn(prisma.dpsDemandTransaction, 'count').mockResolvedValue(3);
    return service;
  };

  it('editing an Auto row turns the day into normal rows and keeps the edit', async () => {
    const service = makeService();
    jest.spyOn(prisma.dpsRmTransfer, 'findFirst').mockResolvedValue({
      id: 'r1',
      partName: 'BIL',
      planDate: day,
      sublot: '1',
      type: 'OUT',
      rmSize: '50-55g',
      qty: 958.4,
      sourceDest: 'Sublot 14',
      isAutoLeftover: true,
    } as any);
    const detach = jest
      .spyOn(prisma.dpsRmTransfer, 'updateMany')
      .mockResolvedValue({ count: 8 });
    const update = jest
      .spyOn(prisma.dpsRmTransfer, 'update')
      .mockResolvedValue({} as any);

    const res = await service.mutateTransferRow('BIL', {
      kind: 'update',
      id: 'r1',
      row: { qty: 500 },
    });

    expect(detach).toHaveBeenCalledWith({
      where: { partName: 'BIL', planDate: day, isAutoLeftover: true },
      data: { isAutoLeftover: false },
    });
    expect(update).toHaveBeenCalledWith({
      where: { id: 'r1' },
      data: {
        type: 'OUT',
        rmSize: '50-55g',
        qty: 500,
        sourceDest: 'Sublot 14',
        isAutoLeftover: false,
      },
    });
    expect(res.detachedAuto).toBe(true);
    // Day no longer automatic: no rebuild that would overwrite the edit
    expect(service.refreshAutoTransfersIfAny).not.toHaveBeenCalled();
    // The parent's RM left changed: child parts get the new RM
    expect(service.pushSupplyToChildParts).toHaveBeenCalledWith(
      'BIL',
      '2026-11-25',
    );
  });

  it('deleting a "Part BL" row: the day leaves Auto (no rebuild) and BL gets the new RM', async () => {
    const service = makeService();
    jest.spyOn(prisma.dpsRmTransfer, 'findFirst').mockResolvedValue({
      id: 'p1',
      partName: 'BIL',
      planDate: day,
      sublot: '1',
      type: 'OUT',
      rmSize: '310-330g',
      qty: 6605.73,
      sourceDest: 'Part BL',
      isAutoLeftover: true,
    } as any);
    jest.spyOn(prisma.dpsRmTransfer, 'updateMany').mockResolvedValue({ count: 11 });
    const del = jest.spyOn(prisma.dpsRmTransfer, 'delete').mockResolvedValue({} as any);

    const res = await service.mutateTransferRow('BIL', { kind: 'delete', id: 'p1' });

    expect(del).toHaveBeenCalledWith({ where: { id: 'p1' } });
    expect(res.detachedAuto).toBe(true);
    // Not rebuilt (the deleted row would come back), BL follows the rows left
    expect(service.refreshAutoTransfersIfAny).not.toHaveBeenCalled();
    expect(service.pushSupplyToChildParts).toHaveBeenCalledWith('BIL', '2026-11-25');
  });

  it('rejects RM to a part that is not fed through Toridas, and switching a Part row to a sublot', async () => {
    const service = makeService();
    jest.spyOn(service, 'toridasChildParts').mockResolvedValue(['BL']);
    await expect(
      service.mutateTransferRow('BIL', {
        kind: 'create',
        date: '2026-11-25',
        sublot: '1',
        row: { type: 'OUT', rmSize: 'All', qty: 10, sourceDest: 'Part XX' },
      }),
    ).rejects.toThrow(BadRequestException);

    jest.spyOn(prisma.dpsRmTransfer, 'findFirst').mockResolvedValue({
      id: 'p1', partName: 'BIL', planDate: day, sublot: '1', type: 'OUT',
      rmSize: 'All', qty: 10, sourceDest: 'Part BL', isAutoLeftover: false,
    } as any);
    await expect(
      service.mutateTransferRow('BIL', {
        kind: 'update',
        id: 'p1',
        row: { sourceDest: 'Sublot 2' },
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('moving a row to "Next Day" refreshes the next production day', async () => {
    const service = makeService();
    jest.spyOn(prisma.dpsRmTransfer, 'findFirst').mockResolvedValue({
      id: 'r2',
      partName: 'BIL',
      planDate: day,
      sublot: '14',
      type: 'OUT',
      rmSize: '>70g',
      qty: 10,
      sourceDest: 'Sublot 2',
      isAutoLeftover: false,
    } as any);
    jest.spyOn(prisma.dpsRmTransfer, 'update').mockResolvedValue({} as any);

    const res = await service.mutateTransferRow('BIL', {
      kind: 'update',
      id: 'r2',
      row: { sourceDest: 'Next Day' },
    });

    expect(res.nextDay).toEqual({ date: '2026-11-26', hasAllocations: true });
    expect(service.refreshAutoTransfersIfAny).toHaveBeenCalledWith(
      'BIL',
      '2026-11-26',
    );
  });

  it('keeps the cross-day rules: a middle sublot cannot send to "Next Day"', async () => {
    const service = makeService();
    const create = jest.spyOn(prisma.dpsRmTransfer, 'create');
    await expect(
      service.mutateTransferRow('BIL', {
        kind: 'create',
        date: '2026-11-25',
        sublot: '2',
        row: { type: 'OUT', rmSize: '50-55g', qty: 5, sourceDest: 'Next Day' },
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(create).not.toHaveBeenCalled();
  });

  it('deletes a row of another part only when it belongs to the part', async () => {
    const service = makeService();
    jest.spyOn(prisma.dpsRmTransfer, 'findFirst').mockResolvedValue(null);
    await expect(
      service.mutateTransferRow('BIL', { kind: 'delete', id: 'x' }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});
