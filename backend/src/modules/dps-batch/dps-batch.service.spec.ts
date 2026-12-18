import { BadRequestException } from '@nestjs/common';
import prisma from '../../lib/prisma';
import { DpsBatchService } from './dps-batch.service';

describe('DpsBatchService.createBatches', () => {
  const DATE = '2026-11-26';
  let lines: any[];
  let requests: any[];
  let oracleCalls: { sql: string; binds: any }[];

  // Fake Oracle: recipes listed in `ok` get a batch, `error` get FLAG E, others stay N
  const makeService = (oracle: {
    ok?: string[];
    error?: string[];
    maxBatch?: string | null;
  }) => {
    const inserted: any[] = [];
    const conn = {
      execute: jest.fn(async (sql: string, binds: any) => {
        oracleCalls.push({ sql, binds });
        if (sql.includes('INSERT INTO SG_GME_BATCH_INF')) {
          inserted.push({ ...binds });
          return {};
        }
        if (sql.includes('GME_API_PUB.CREATE_BATCH'))
          return { outBinds: { x_retcode: '0', x_errbuf: '' } };
        if (sql.includes('FROM GME_BATCH_HEADER')) {
          return {
            rows: inserted
              .filter((r) => (oracle.ok || []).includes(r.recipeNo))
              .map((r, i) => ({
                BATCH_NO: `B-${r.recipeNo}-${i}`,
                RECIPE_NO: r.recipeNo,
                RECIPE_VERSION: r.recipeVersion,
              })),
          };
        }
        if (sql.includes('FROM SG_GME_BATCH_INF')) {
          return {
            rows: inserted.map((r) => ({
              RECIPE_NO: r.recipeNo,
              RECIPE_VERSION: r.recipeVersion,
              FLAG: (oracle.ok || []).includes(r.recipeNo)
                ? 'Y'
                : (oracle.error || []).includes(r.recipeNo)
                  ? 'E'
                  : 'N',
              ERROR_MSG: (oracle.error || []).includes(r.recipeNo)
                ? 'EBS error'
                : null,
            })),
          };
        }
        return {};
      }),
      commit: jest.fn(),
    };
    const oracleService: any = {
      executeQuery: jest.fn(async () => [
        { MAX_BATCH: oracle.maxBatch ?? null },
      ]),
      withConnection: jest.fn(async (fn: any) => fn(conn)),
    };
    const settings: any = {
      getSettingByKey: jest.fn(async (_k: string, d: string) => d),
    };
    return { service: new DpsBatchService(oracleService, settings), inserted };
  };

  beforeEach(() => {
    lines = [];
    requests = [];
    oracleCalls = [];
    jest.spyOn(prisma.dpsDemandTransaction, 'findMany').mockResolvedValue([
      {
        itemCode: 'A',
        itemName: 'Item A',
        itemCategory: 'product',
        plannedQty: 100,
        sublot: '1',
      },
      {
        itemCode: 'A',
        itemName: 'Item A',
        itemCategory: 'product',
        plannedQty: 50,
        sublot: '2',
      },
      {
        itemCode: 'B',
        itemName: 'Item B',
        itemCategory: 'product',
        plannedQty: 70,
        sublot: '1',
      },
      {
        itemCode: 'C',
        itemName: 'Item C',
        itemCategory: 'product',
        plannedQty: 30,
        sublot: '2',
      },
      {
        itemCode: 'X',
        itemName: 'Co',
        itemCategory: 'coproduct',
        plannedQty: 10,
        sublot: '1',
      },
    ] as any);
    jest.spyOn(prisma.productSpec, 'findMany').mockResolvedValue([]);
    jest
      .spyOn(prisma.productSpec, 'updateMany')
      .mockResolvedValue({ count: 1 });
    jest
      .spyOn(prisma.dpsBatchRequestLine, 'findMany')
      .mockImplementation((async (args: any) => {
        let rows = lines;
        if (args?.where?.requestId)
          rows = rows.filter((l) => l.requestId === args.where.requestId);
        if (args?.where?.status?.in)
          rows = rows.filter((l) => args.where.status.in.includes(l.status));
        return rows;
      }) as any);
    jest.spyOn(prisma.dpsBatchRequestLine, 'update').mockImplementation((async (
      args: any,
    ) => {
      const l = lines.find((x) => x.id === args.where.id);
      Object.assign(l, args.data);
      return l;
    }) as any);
    jest
      .spyOn(prisma.dpsBatchRequest, 'findMany')
      .mockImplementation((async () => requests) as any);
    jest.spyOn(prisma.dpsBatchRequest, 'create').mockImplementation((async (
      args: any,
    ) => {
      const id = `req-${requests.length + 1}`;
      const req = { id, ...args.data, lines: undefined };
      requests.push(req);
      const created = args.data.lines.create.map((l: any, i: number) => ({
        id: `${id}-l${i}`,
        requestId: id,
        createdAt: new Date(),
        ...l,
      }));
      lines.push(...created);
      return { ...req, lines: created };
    }) as any);
    jest.spyOn(prisma.dpsBatchRequest, 'update').mockImplementation((async (
      args: any,
    ) => {
      const r = requests.find((x) => x.id === args.where.id);
      Object.assign(r, args.data);
      return r;
    }) as any);
    jest
      .spyOn(prisma, '$transaction')
      .mockImplementation((async (arg: any) =>
        typeof arg === 'function' ? arg(prisma) : Promise.all(arg)) as any);
  });

  afterEach(() => jest.restoreAllMocks());

  it('lists one row per product per day (all sublots summed, co-products excluded)', async () => {
    const { service } = makeService({});
    const res = await service.getCandidates('BIL', DATE);
    expect(res.items.map((i) => i.itemCode)).toEqual(['A', 'B', 'C']);
    expect(res.items[0]).toMatchObject({
      plannedQty: 150,
      sublots: ['1', '2'],
      batch: null,
    });
  });

  it('opens one Oracle batch per recipe and maps the batch number to every item of that recipe', async () => {
    const { service, inserted } = makeService({
      ok: ['R1'],
      maxBatch: 'DPS-BIL-20261126-03',
    });
    const res = await service.createBatches(
      'BIL',
      DATE,
      [
        { itemCode: 'A', recipeNo: 'R1', recipeVersion: '1' },
        { itemCode: 'B', recipeNo: 'R1', recipeVersion: '1' },
      ],
      { id: 7, username: 'planner' },
    );
    expect(res.batchName).toBe('DPS-BIL-20261126-04');
    expect(inserted).toHaveLength(1);
    expect(res.status).toBe('DONE');
    expect(
      res.lines.map((l: any) => [l.itemCode, l.status, l.batchNo]),
    ).toEqual([
      ['A', 'SUCCESS', 'B-R1-0'],
      ['B', 'SUCCESS', 'B-R1-0'],
    ]);
    expect(requests[0]).toMatchObject({
      requestedBy: 7,
      requestedByName: 'planner',
    });
  });

  it('reports EBS errors and recipes skipped for having no usable validity rule', async () => {
    const { service } = makeService({ error: ['R2'] });
    const res = await service.createBatches(
      'BIL',
      DATE,
      [
        { itemCode: 'B', recipeNo: 'R2', recipeVersion: '1' },
        { itemCode: 'C', recipeNo: 'R3', recipeVersion: '2' },
      ],
      {},
    );
    expect(res.status).toBe('FAILED');
    const byItem = Object.fromEntries(
      res.lines.map((l: any) => [l.itemCode, l]),
    );
    expect(byItem.B).toMatchObject({ status: 'ERROR', errorMsg: 'EBS error' });
    expect(byItem.C.status).toBe('ERROR');
    expect(byItem.C.errorMsg).toContain('Validity Rule');
  });

  it('never opens a second batch for an item on the same day', async () => {
    const { service } = makeService({ ok: ['R1'] });
    await service.createBatches(
      'BIL',
      DATE,
      [{ itemCode: 'A', recipeNo: 'R1', recipeVersion: '1' }],
      {},
    );
    await expect(
      service.createBatches(
        'BIL',
        DATE,
        [{ itemCode: 'A', recipeNo: 'R1', recipeVersion: '1' }],
        {},
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it('allows a retry after an error', async () => {
    const first = makeService({ error: ['R2'] });
    await first.service.createBatches(
      'BIL',
      DATE,
      [{ itemCode: 'B', recipeNo: 'R2', recipeVersion: '1' }],
      {},
    );
    const second = makeService({ ok: ['R2'] });
    const res = await second.service.createBatches(
      'BIL',
      DATE,
      [{ itemCode: 'B', recipeNo: 'R2', recipeVersion: '1' }],
      {},
    );
    expect(res.lines[0].status).toBe('SUCCESS');
    expect(res.batchName).toBe('DPS-BIL-20261126-02');
  });

  it('reuses the batch already opened today for the same recipe without calling Oracle again', async () => {
    const { service, inserted } = makeService({ ok: ['R1'] });
    await service.createBatches(
      'BIL',
      DATE,
      [{ itemCode: 'A', recipeNo: 'R1', recipeVersion: '1' }],
      {},
    );
    const res = await service.createBatches(
      'BIL',
      DATE,
      [{ itemCode: 'B', recipeNo: 'R1', recipeVersion: '1' }],
      {},
    );
    expect(inserted).toHaveLength(1);
    expect(res.lines[0]).toMatchObject({
      itemCode: 'B',
      status: 'SUCCESS',
      batchNo: 'B-R1-0',
    });
  });

  it('rejects items that are not products in the saved DPS of that day', async () => {
    const { service } = makeService({ ok: ['R1'] });
    await expect(
      service.createBatches(
        'BIL',
        DATE,
        [{ itemCode: 'X', recipeNo: 'R1', recipeVersion: '1' }],
        {},
      ),
    ).rejects.toThrow(BadRequestException);
    expect(oracleCalls).toHaveLength(0);
  });
});
