import {
  bucketsFromSizeKg,
  mapParentToChildSizes,
  parseSizeBreakdown,
  scaleSizeKg,
} from './rmSizeMapping';
import { MpsService } from '../mps.service';

describe('RM size mapping parent -> child (BIL -> BL)', () => {
  // BIL 180Down(1) -> BL 140Down(11), BIL 180-210(2) -> BL 140-160(12); BIL 210Up(3) not mapped
  const mapping = {
    childIdByParentId: new Map<number, number>([
      [1, 11],
      [2, 12],
    ]),
  };
  const blSizes = [
    { id: 11, minSize: null, maxSize: 140 },
    { id: 12, minSize: 140, maxSize: 160 },
  ];

  it('puts each parent size into its mapped child size; unmapped -> Unsize', () => {
    const res = mapParentToChildSizes(
      [
        { parentRmSizeId: 1, kg: 60 },
        { parentRmSizeId: 2, kg: 30 },
        { parentRmSizeId: 3, kg: 10 },
        { parentRmSizeId: null, kg: 5 }, // e.g. an "All" row
      ],
      mapping,
    );
    expect(res).toEqual([
      { partRmSizeId: 11, kg: 60 },
      { partRmSizeId: 12, kg: 30 },
      { partRmSizeId: null, kg: 15 },
    ]);
  });

  it('scales the split to the child RM (after deboning yield) and builds buckets', () => {
    const split = scaleSizeKg(
      [
        { partRmSizeId: 11, kg: 75 },
        { partRmSizeId: 12, kg: 25 },
      ],
      80,
    );
    expect(split).toEqual([
      { partRmSizeId: 11, kg: 60 },
      { partRmSizeId: 12, kg: 20 },
    ]);
    const buckets = bucketsFromSizeKg(split, blSizes);
    expect(buckets.map((b) => [b.id, b.name, b.remaining])).toEqual([
      [11, '<140g', 60],
      [12, '140-160g', 20],
    ]);
    expect(buckets[0].percent).toBeCloseTo(75);
  });

  it('reads the saved JSON, ignoring bad data', () => {
    expect(
      parseSizeBreakdown(
        '[{"partRmSizeId":11,"kg":5},{"partRmSizeId":null,"kg":1}]',
      ),
    ).toEqual([
      { partRmSizeId: 11, kg: 5 },
      { partRmSizeId: null, kg: 1 },
    ]);
    expect(parseSizeBreakdown(null)).toBeNull();
    expect(parseSizeBreakdown('oops')).toBeNull();
    expect(parseSizeBreakdown('[]')).toBeNull();
  });

  it('MPS: parent RM left per size = buckets - plans on that size; unknown size taken smallest first', () => {
    const service = new (MpsService as any)() as any;
    const left = service.parentLeftoverBySize(
      [
        { id: 1, name: '<180g', remaining: 100 },
        { id: 2, name: '180-210g', remaining: 200 },
        { id: 3, name: '>210g', remaining: 50 },
      ],
      new Map<string, number>([
        ['2', 150], // plans on 180-210
        ['', 30], // plans without a size
        ['1,3', 60], // GLOBAL row on two sizes
      ]),
    );
    // size 1: 100 - 60 (from "1,3") - 30 (no size) = 10; size 2: 50; size 3: 50
    expect(left).toEqual([
      { id: 1, kg: 10 },
      { id: 2, kg: 50 },
      { id: 3, kg: 50 },
    ]);
  });
});
