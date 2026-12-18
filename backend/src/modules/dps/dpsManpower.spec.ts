import { calcDpsManpower, ManpowerRoleInput, packCount } from './dpsManpower';
import { dominantShift } from './dps.service';

const role = (r: Partial<ManpowerRoleInput>): ManpowerRoleInput => ({
  id: 1,
  roleName: 'role',
  calculationType: 'VARIABLE',
  defaultWorkers: 0,
  weeklyDefaults: null,
  workingHoursPerShift: 10,
  shiftsCount: 1,
  machineType: null,
  standardSpeedKgHr: 45,
  ...r,
});

describe('calcDpsManpower', () => {
  it('VARIABLE: kg ÷ man speed (spec, else role speed) ÷ hours, per shift', () => {
    const [cut] = calcDpsManpower({
      roles: [role({})],
      shifts: ['A', 'B'],
      lines: [
        { shift: 'A', itemCode: 'X', kg: 900 }, // spec 30 kg/h -> 30 h
        { shift: 'A', itemCode: 'Y', kg: 450 }, // role 45 kg/h -> 10 h
        { shift: 'B', itemCode: 'Y', kg: 90 }, // 2 h
      ],
      manSpeedByItem: new Map([['X', 30]]),
      dayOfWeek: 1,
    });
    expect(cut.byShift).toEqual({ A: 4, B: 1 }); // ceil(40/10), ceil(2/10)
    expect(cut.total).toBe(5);
  });

  it('FIXED / MACHINE: headcount per running shift, at most shiftsCount shifts, weekday default first', () => {
    const rows = calcDpsManpower({
      roles: [
        role({
          id: 1,
          calculationType: 'FIXED_OVERRIDE',
          defaultWorkers: 6,
          shiftsCount: 1,
        }),
        role({
          id: 2,
          calculationType: 'MACHINE',
          machineType: 'XRAY',
          defaultWorkers: 5,
          shiftsCount: 2,
          weeklyDefaults: { 1: 3 },
        }),
        role({
          id: 3,
          calculationType: 'MACHINE',
          machineType: 'BELT',
          defaultWorkers: 7,
          shiftsCount: 2,
        }),
      ],
      shifts: ['A', 'B', '-'],
      lines: [
        { shift: 'A', itemCode: 'X', kg: 100 },
        { shift: 'B', itemCode: 'X', kg: 100 },
      ],
      manSpeedByItem: new Map(),
      dayOfWeek: 1,
      idleMachineTypes: new Set(['BELT']),
    });
    expect(rows[0].byShift).toEqual({ A: 6, B: 0, '-': 0 });
    expect(rows[1].byShift).toEqual({ A: 3, B: 3, '-': 0 });
    expect(rows[2].total).toBe(0); // machine planned idle for the day
  });

  it('Toridas uses the machine run of the day', () => {
    const [t] = calcDpsManpower({
      roles: [
        role({
          calculationType: 'MACHINE',
          machineType: 'TORIDAS',
          defaultWorkers: 5,
          shiftsCount: 2,
        }),
      ],
      shifts: ['A', 'B'],
      lines: [
        { shift: 'A', itemCode: 'X', kg: 100 },
        { shift: 'B', itemCode: 'X', kg: 100 },
      ],
      manSpeedByItem: new Map(),
      dayOfWeek: 1,
      toridas: { shiftsNeeded: 1, workersNeeded: 15 },
    });
    expect(t.byShift).toEqual({ A: 15, B: 0 });
  });
});

describe('packCount / dominantShift', () => {
  it('rounds packs up from kg per pack (ERP secondary UOM)', () => {
    expect(packCount(101, 5)).toBe(21);
    expect(packCount(100, 5)).toBe(20);
    expect(packCount(100, null)).toBeNull();
    expect(packCount(0, 5)).toBeNull();
  });

  it('takes the shift with the most birds', () => {
    expect(dominantShift({ A: 100, B: 3000 })).toBe('B');
    expect(dominantShift({})).toBeNull();
  });
});

describe('calcDpsManpower running shifts', () => {
  it('a shift with RM but no main products still runs its fixed / machine roles', () => {
    const rows = calcDpsManpower({
      roles: [
        role({ id: 1, calculationType: 'VARIABLE' }),
        role({
          id: 2,
          calculationType: 'MACHINE',
          machineType: 'XRAY',
          defaultWorkers: 5,
          shiftsCount: 2,
        }),
      ],
      shifts: ['A', 'B'],
      runningShifts: ['A', 'B'],
      lines: [{ shift: 'A', itemCode: 'X', kg: 450 }],
      manSpeedByItem: new Map(),
      dayOfWeek: 1,
    });
    expect(rows[0].byShift).toEqual({ A: 1, B: 0 });
    expect(rows[1].byShift).toEqual({ A: 5, B: 5 });
  });
});
