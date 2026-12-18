import { BadRequestException } from '@nestjs/common';
import {
  requireDate,
  validateSupplies,
  validateDemands,
  validateTransfers,
  validateAutoAllocateBody,
} from './dps.validation';

describe('DPS input validation', () => {
  it('requires a YYYY-MM-DD date', () => {
    expect(requireDate('2026-11-25')).toBe('2026-11-25');
    expect(requireDate('2026-11-25T00:00:00.000Z')).toBe('2026-11-25');
    expect(() => requireDate(undefined)).toThrow(BadRequestException);
    expect(() => requireDate('25/11/2026')).toThrow(BadRequestException);
  });

  it('rejects negative or duplicate supply rows', () => {
    expect(validateSupplies([{ sublot: '1', count: 10, avgWeight: 2.5, supplyWeight: 100 }])).toHaveLength(1);
    expect(() => validateSupplies([{ sublot: '1', supplyWeight: -1 }])).toThrow(BadRequestException);
    expect(() => validateSupplies([{ sublot: '1' }, { sublot: '1' }])).toThrow(BadRequestException);
    expect(() => validateSupplies({ sublot: '1' })).toThrow(BadRequestException);
  });

  it('requires SO, item and a non-negative qty on demand rows', () => {
    expect(validateDemands([{ soNumber: 'SO1', itemCode: 'A', plannedQty: 0 }])).toHaveLength(1);
    expect(() => validateDemands([{ soNumber: 'SO1', itemCode: 'A' }])).toThrow(BadRequestException);
    expect(() => validateDemands([{ soNumber: 'SO1', itemCode: 'A', plannedQty: 'abc' }])).toThrow(BadRequestException);
  });

  it('checks manual transfers and ignores auto rows', () => {
    expect(validateTransfers([{ type: 'IN', rmSize: '40-45g', qty: 0, sourceDest: 'Previous Day' }])).toHaveLength(1);
    expect(validateTransfers([{ isAuto: true }])).toHaveLength(1);
    expect(() => validateTransfers([{ type: 'X', rmSize: 'a', qty: 1, sourceDest: 'b' }])).toThrow(BadRequestException);
    expect(() => validateTransfers([{ type: 'OUT', rmSize: 'a', qty: -5, sourceDest: 'b' }])).toThrow(BadRequestException);
  });

  it('accepts an empty auto-allocate body and rejects a malformed one', () => {
    expect(validateAutoAllocateBody(undefined)).toEqual({});
    expect(validateAutoAllocateBody({ allocations: { '1': [] } }).allocations).toEqual({ '1': [] });
    expect(() => validateAutoAllocateBody({ allocations: { '1': 'x' } })).toThrow(BadRequestException);
  });
});
