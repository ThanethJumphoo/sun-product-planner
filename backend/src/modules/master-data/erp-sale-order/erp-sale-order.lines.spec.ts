import { Logger } from '@nestjs/common';
import prisma from '../../../lib/prisma';
import { ErpSaleOrderService } from './erp-sale-order.service';
import { activeLineWhere, isInactiveLineStatus } from './line-status';

describe('Sale order lines deleted / cancelled in Oracle', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation();
    jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    jest.spyOn(Logger.prototype, 'error').mockImplementation();
  });
  afterEach(() => jest.restoreAllMocks());

  const makeService = (oracleLineIds: number[] | Error) =>
    new ErpSaleOrderService(
      {
        executeQuery: jest.fn(async () => {
          if (oracleLineIds instanceof Error) throw oracleLineIds;
          return oracleLineIds.map((id) => ({ LINE_ID: id }));
        }),
      } as any,
      {} as any,
      {} as any,
    ) as any;

  it('marks ERP lines that are gone from Oracle as DELETED (manual / Excel lines untouched)', async () => {
    jest.spyOn(prisma.erpSaleOrderLine, 'findMany').mockResolvedValue([
      { id: 'a', erpOrderLineId: '101' },
      { id: 'b', erpOrderLineId: '102' }, // deleted in Oracle
      { id: 'c', erpOrderLineId: 'MANUAL_1' },
    ] as any);
    const update = jest
      .spyOn(prisma.erpSaleOrderLine, 'updateMany')
      .mockResolvedValue({ count: 1 });

    const n = await makeService([101]).markDeletedLines('2026-12-01');

    expect(n).toBe(1);
    expect(update).toHaveBeenCalledWith({
      where: { id: { in: ['b'] } },
      data: { erpLineStatus: 'DELETED', lastSyncedAt: expect.any(Date) },
    });
  });

  it('marks nothing when Oracle cannot be read, or when most lines look gone', async () => {
    const lines = Array.from({ length: 30 }, (_, i) => ({ id: `x${i}`, erpOrderLineId: String(i + 1) }));
    jest.spyOn(prisma.erpSaleOrderLine, 'findMany').mockResolvedValue(lines as any);
    const update = jest.spyOn(prisma.erpSaleOrderLine, 'updateMany');

    expect(await makeService(new Error('ORA-12541')).markDeletedLines('2026-12-01')).toBe(0);
    expect(await makeService([1, 2, 3]).markDeletedLines('2026-12-01')).toBe(0);
    expect(update).not.toHaveBeenCalled();
  });

  it('cancelled / deleted lines are not demand; unknown status (null) still is', () => {
    expect(isInactiveLineStatus('CANCELLED')).toBe(true);
    expect(isInactiveLineStatus('DELETED')).toBe(true);
    expect(isInactiveLineStatus('BOOKED')).toBe(false);
    expect(isInactiveLineStatus(null)).toBe(false);
    expect(activeLineWhere().OR).toContainEqual({ erpLineStatus: null });
  });
});
