/**
 * Manpower of a DPS day per shift. Same role setup and formulas as the Manpower module
 * (manpower_roles), but the load comes from the DPS allocations of each shift instead of MPS:
 * - VARIABLE: ceil( sum(kg / (Product Spec man speed || role speed)) / working hours )
 * - MACHINE:  role headcount per running shift (weekly default for the weekday, else default);
 *             Toridas uses the machine run of the day (lines x workers per line) when known
 * - FIXED_OVERRIDE: role headcount per running shift (weekly default, else default)
 * A role works at most `shiftsCount` shifts (as in the Manpower module, day total = base x shifts).
 */

export interface ManpowerRoleInput {
  id: number;
  roleName: string;
  calculationType: string;
  defaultWorkers: number;
  weeklyDefaults: Record<number, number> | null;
  workingHoursPerShift: number;
  shiftsCount: number;
  machineType: string | null;
  standardSpeedKgHr: number | null;
}

export interface ShiftLoadLine {
  shift: string;
  itemCode: string;
  kg: number;
}

export interface ShiftManpowerRow {
  roleId: number;
  roleName: string;
  calculationType: string;
  /** Workers per shift */
  byShift: Record<string, number>;
  total: number;
  /** How the number was found, for the report */
  basis: string;
}

export interface DpsManpowerInput {
  roles: ManpowerRoleInput[];
  /** Shifts of the day, in order (A, B, …) */
  shifts: string[];
  /** Shifts that run (have RM or production); default = shifts with load lines */
  runningShifts?: string[];
  /** Cutting load: main products only (co-/by-products come out of the same cut) */
  lines: ShiftLoadLine[];
  /** Product Spec man speed (kg/hr per person) by item */
  manSpeedByItem: Map<string, number>;
  /** 0 = Sunday … 6 = Saturday */
  dayOfWeek: number;
  /** Machine types switched off for the day in Machine Capacity (planned load 0, not overridden) */
  idleMachineTypes?: Set<string>;
  /** Toridas run of the day (parent parts) */
  toridas?: { shiftsNeeded: number; workersNeeded: number } | null;
}

const baseWorkers = (role: ManpowerRoleInput, dayOfWeek: number) => {
  const weekly = role.weeklyDefaults?.[dayOfWeek];
  return weekly !== undefined && weekly !== null
    ? Number(weekly)
    : Number(role.defaultWorkers || 0);
};

export function calcDpsManpower(input: DpsManpowerInput): ShiftManpowerRow[] {
  const { roles, shifts, lines, manSpeedByItem, dayOfWeek } = input;
  const kgByShift: Record<string, number> = {};
  lines.forEach((l) => (kgByShift[l.shift] = (kgByShift[l.shift] || 0) + l.kg));
  const runningShifts = input.runningShifts
    ? shifts.filter((s) => input.runningShifts!.includes(s))
    : shifts.filter((s) => (kgByShift[s] || 0) > 0);

  return roles.map((role) => {
    const byShift: Record<string, number> = Object.fromEntries(
      shifts.map((s) => [s, 0]),
    );
    let basis = '';

    if (role.calculationType === 'VARIABLE') {
      const hours = Number(role.workingHoursPerShift || 0);
      for (const shift of shifts) {
        if (hours <= 0) break;
        let neededHours = 0;
        for (const l of lines.filter((x) => x.shift === shift)) {
          const speed =
            manSpeedByItem.get(l.itemCode) ||
            Number(role.standardSpeedKgHr || 0);
          if (speed > 0) neededHours += l.kg / speed;
        }
        byShift[shift] = neededHours > 0 ? Math.ceil(neededHours / hours) : 0;
      }
      basis = `kg สินค้าหลัก ÷ Man Speed (Product Spec, ไม่มีใช้ ${role.standardSpeedKgHr ?? 0} kg/ชม.) ÷ ${hours} ชม.`;
    } else if (role.calculationType === 'MACHINE') {
      const type = (role.machineType || '').toUpperCase();
      const idle = type && input.idleMachineTypes?.has(type);
      if (type === 'TORIDAS' && input.toridas) {
        const { shiftsNeeded, workersNeeded } = input.toridas;
        const perShift =
          shiftsNeeded > 0 ? Math.ceil(workersNeeded / shiftsNeeded) : 0;
        runningShifts
          .slice(0, shiftsNeeded)
          .forEach((s) => (byShift[s] = perShift));
        basis = `เครื่อง Toridas ${shiftsNeeded} กะ · ${workersNeeded} คน/วัน (จากเนื้อเหลือเข้าเครื่อง)`;
      } else if (!idle) {
        const base = baseWorkers(role, dayOfWeek);
        runningShifts
          .slice(0, Math.max(1, role.shiftsCount || 1))
          .forEach((s) => (byShift[s] = Math.ceil(base)));
        basis = `${base} คน/กะ (สูงสุด ${role.shiftsCount || 1} กะ)`;
      } else {
        basis = 'เครื่องไม่เดินวันนี้ (Machine Capacity)';
      }
    } else {
      const base = baseWorkers(role, dayOfWeek);
      runningShifts
        .slice(0, Math.max(1, role.shiftsCount || 1))
        .forEach((s) => (byShift[s] = Math.round(base)));
      basis = `${base} คน/กะ (สูงสุด ${role.shiftsCount || 1} กะ)`;
    }

    const total = Object.values(byShift).reduce((sum, n) => sum + n, 0);
    return {
      roleId: role.id,
      roleName: role.roleName,
      calculationType: role.calculationType,
      byShift,
      total,
      basis,
    };
  });
}

/** Packs (bag / carton) of an item: ceil(kg / kg per pack). Pack size from the ERP secondary UOM. */
export function packCount(
  kg: number,
  kgPerPack: number | null | undefined,
): number | null {
  if (!kgPerPack || kgPerPack <= 0 || kg <= 0) return null;
  return Math.ceil(Number((kg / kgPerPack).toFixed(6)));
}
