import { BadRequestException } from '@nestjs/common';
import {
  assertTransferRules,
  internalSublotOrder,
  withCarryIn,
  buildLeftoverTransfers,
  sublotLeftover,
} from './rmTransferRules';

describe('RM transfer cross-day rules', () => {
  const day = ['2', 'EXT-AB12', '10', '1'];

  it('orders internal sublots numerically and leaves external RM out', () => {
    expect(internalSublotOrder(day)).toEqual(['1', '2', '10']);
  });

  it('only the last sublot can send to Next Day', () => {
    expect(() =>
      assertTransferRules('10', day, [
        { type: 'OUT', rmSize: '40-45g', qty: 100, sourceDest: 'Next Day' },
      ]),
    ).not.toThrow();
    expect(() =>
      assertTransferRules('2', day, [
        { type: 'OUT', rmSize: '40-45g', qty: 100, sourceDest: 'Next Day' },
      ]),
    ).toThrow(BadRequestException);
  });

  it('only the first sublot can receive from Previous Day', () => {
    expect(() =>
      assertTransferRules('1', day, [
        { type: 'IN', rmSize: '40-45g', qty: 50, sourceDest: 'Previous Day' },
      ]),
    ).not.toThrow();
    expect(() =>
      assertTransferRules('2', day, [
        { type: 'IN', rmSize: '40-45g', qty: 50, sourceDest: 'Previous Day' },
      ]),
    ).toThrow(BadRequestException);
  });

  it('same-day transfers must go to another existing sublot', () => {
    expect(() =>
      assertTransferRules('1', day, [
        { type: 'OUT', rmSize: '40-45g', qty: 5, sourceDest: 'Sublot 2' },
      ]),
    ).not.toThrow();
    expect(() =>
      assertTransferRules('1', day, [
        { type: 'OUT', rmSize: '40-45g', qty: 5, sourceDest: 'Sublot 9' },
      ]),
    ).toThrow(BadRequestException);
    expect(() =>
      assertTransferRules('1', day, [
        { type: 'OUT', rmSize: '40-45g', qty: 5, sourceDest: 'Sublot 1' },
      ]),
    ).toThrow(BadRequestException);
  });

  it('carry-in lands on the first sublot and replaces manual Previous Day rows', () => {
    const result = withCarryIn(
      {
        '1': [
          {
            type: 'IN',
            rmSize: '40-45g',
            qty: 999,
            sourceDest: 'Previous Day',
          },
          { type: 'OUT', rmSize: '40-45g', qty: 10, sourceDest: 'Sublot 2' },
        ],
        '2': [],
      },
      {
        firstSublot: '1',
        carryIn: [{ id: 'x', rmSize: '45-50g', qty: 300, fromSublot: '5' }],
      },
    );
    expect(result['1']).toEqual([
      { type: 'OUT', rmSize: '40-45g', qty: 10, sourceDest: 'Sublot 2' },
      { type: 'IN', rmSize: '45-50g', qty: 300, sourceDest: 'Previous Day' },
    ]);
  });

  it('keeps manual Previous Day rows when nothing was carried in', () => {
    const rows = [
      { type: 'IN', rmSize: '40-45g', qty: 50, sourceDest: 'Previous Day' },
    ];
    const result = withCarryIn(
      { '1': rows },
      { firstSublot: '1', carryIn: [] },
    );
    expect(result['1']).toEqual(rows);
  });
});

describe('Auto Transfer of leftover RM', () => {
  it('takes RM used by allocations without a matching size from the remaining sizes', () => {
    expect(
      sublotLeftover(
        [
          { name: '100-200g', remaining: 100 },
          { name: '200-300g', remaining: 50 },
          { name: 'EXT', remaining: 999, isExternal: true },
        ],
        120,
      ),
    ).toEqual([{ rmSize: '200-300g', qty: 30 }]);
  });

  it('moves every sublot leftover to the last sublot, which sends the day total to Next Day', () => {
    const res = buildLeftoverTransfers(['1', '2', '3'], {
      '1': [{ rmSize: '100-200g', qty: 100 }],
      '2': [
        { rmSize: '100-200g', qty: 50 },
        { rmSize: '200-300g', qty: 20 },
      ],
      '3': [{ rmSize: '200-300g', qty: 10 }],
    });
    expect(res.rows).toEqual([
      {
        sublot: '1',
        type: 'OUT',
        rmSize: '100-200g',
        qty: 100,
        sourceDest: 'Sublot 3',
      },
      {
        sublot: '2',
        type: 'OUT',
        rmSize: '100-200g',
        qty: 50,
        sourceDest: 'Sublot 3',
      },
      {
        sublot: '2',
        type: 'OUT',
        rmSize: '200-300g',
        qty: 20,
        sourceDest: 'Sublot 3',
      },
      {
        sublot: '3',
        type: 'OUT',
        rmSize: '100-200g',
        qty: 150,
        sourceDest: 'Next Day',
      },
      {
        sublot: '3',
        type: 'OUT',
        rmSize: '200-300g',
        qty: 30,
        sourceDest: 'Next Day',
      },
    ]);
    expect(res.totalKg).toBe(180);
  });

  it('leaves the RM child parts take (Toridas) out, proportionally', () => {
    const res = buildLeftoverTransfers(
      ['1', '2'],
      {
        '1': [{ rmSize: 'A', qty: 300 }],
        '2': [{ rmSize: 'A', qty: 100 }],
      },
      300,
    );
    expect(res.totalKg).toBe(100);
    expect(res.rows).toEqual([
      {
        sublot: '1',
        type: 'OUT',
        rmSize: 'A',
        qty: 75,
        sourceDest: 'Sublot 2',
      },
      {
        sublot: '2',
        type: 'OUT',
        rmSize: 'A',
        qty: 100,
        sourceDest: 'Next Day',
      },
    ]);
  });

  it('shows the RM child parts take as "Part <child>" rows per sublot and size', () => {
    const res = buildLeftoverTransfers(
      ['1', '2'],
      {
        '1': [{ rmSize: 'A', qty: 300 }],
        '2': [{ rmSize: 'A', qty: 100 }],
      },
      300,
      [{ partName: 'BL', kg: 300 }],
    );
    expect(res.totalKg).toBe(100);
    expect(res.rows.filter((r) => r.sourceDest === 'Part BL')).toEqual([
      {
        sublot: '1',
        type: 'OUT',
        rmSize: 'A',
        qty: 225,
        sourceDest: 'Part BL',
      },
      { sublot: '2', type: 'OUT', rmSize: 'A', qty: 75, sourceDest: 'Part BL' },
    ]);
    // Next-day rows are unchanged by the extra rows
    expect(res.rows.filter((r) => r.sourceDest !== 'Part BL')).toHaveLength(2);
  });

  it('sends nothing when everything is used', () => {
    expect(buildLeftoverTransfers(['1'], { '1': [] }).rows).toEqual([]);
  });
});
