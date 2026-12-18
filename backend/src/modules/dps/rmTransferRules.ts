import { BadRequestException } from '@nestjs/common';

/**
 * Cross-day RM transfer rules (DPS):
 * - Only the LAST sublot of a day can send RM to "Next Day".
 * - What the previous production day sent to "Next Day" arrives on the FIRST sublot of the
 *   next production day (the next day that has internal supply) as an automatic incoming transfer.
 * - When such automatic carry-in exists, manual "Previous Day" incoming rows are not counted
 *   (the carry-in replaces them); without it, manual "Previous Day" rows still work.
 * External RM sublots (EXT-…) take no part in cross-day transfers.
 */
export const NEXT_DAY = 'Next Day';
export const PREVIOUS_DAY = 'Previous Day';

/**
 * Outgoing rows "Part <child>": RM of a parent part (BIL) that its child part (BL) takes
 * through Toridas.
 * - System rows (isAutoLeftover): written from the RM left after allocation, rescaled to what
 *   the child really takes; a result only, never an input.
 * - Rows the user created / edited (isAutoLeftover false): the user decides what the child
 *   gets; they are RM leaving the sublot and the child's supply follows them.
 */
export const TO_PART_PREFIX = 'Part ';
export const toPartDest = (partName: string) => `${TO_PART_PREFIX}${partName}`;
export const isToPartDest = (dest: unknown) =>
  typeof dest === 'string' && dest.startsWith(TO_PART_PREFIX);

export const isExternalSublot = (sublot: string) =>
  String(sublot || '').startsWith('EXT-');

/** Internal sublots of a day in production order (1, 2, …, 10). */
export function internalSublotOrder(sublots: string[]): string[] {
  return Array.from(new Set(sublots))
    .filter((s) => s && !isExternalSublot(s))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
}

export interface CarryInRow {
  id: string;
  rmSize: string;
  qty: number;
  fromSublot: string;
  /** The source row is an Auto Transfer row of the previous day */
  isAuto?: boolean;
}

export interface CrossDayInfo {
  previousDate: string | null;
  nextDate: string | null;
  firstSublot: string | null;
  lastSublot: string | null;
  /** Last internal sublot of the previous production day (where manual "Previous Day" RM comes from) */
  previousLastSublot?: string | null;
  /** First internal sublot of the next production day (where "Next Day" RM arrives) */
  nextFirstSublot?: string | null;
  carryIn: CarryInRow[];
}

interface TransferLike {
  type?: string;
  rmSize?: unknown;
  qty?: unknown;
  sourceDest?: unknown;
  isAuto?: boolean;
  autoLeftover?: boolean;
}

/**
 * Transfers used for RM calculation: manual "Previous Day" rows are dropped when there is
 * carry-in, and the carry-in is added to the first sublot as incoming rows.
 */
export function withCarryIn<T extends TransferLike>(
  transfersBySublot: Record<string, T[]>,
  crossDay: Pick<CrossDayInfo, 'firstSublot' | 'carryIn'>,
): Record<string, Array<T | TransferLike>> {
  const hasCarryIn = crossDay.carryIn.length > 0;
  const result: Record<string, Array<T | TransferLike>> = {};
  for (const [sublot, rows] of Object.entries(transfersBySublot)) {
    result[sublot] = (rows || []).filter(
      (t) =>
        !t.isAuto &&
        !(hasCarryIn && t.type === 'IN' && t.sourceDest === PREVIOUS_DAY),
    );
  }
  if (hasCarryIn && crossDay.firstSublot) {
    const first = crossDay.firstSublot;
    result[first] = [
      ...(result[first] || []),
      ...crossDay.carryIn.map((c) => ({
        type: 'IN',
        rmSize: c.rmSize,
        qty: c.qty,
        sourceDest: PREVIOUS_DAY,
      })),
    ];
  }
  return result;
}

/** Checks the rows of one sublot before they are saved. */
export function assertTransferRules(
  sublot: string,
  daySublots: string[],
  transfers: TransferLike[],
) {
  const internal = internalSublotOrder(daySublots);
  const first = internal[0];
  const last = internal[internal.length - 1];
  const all = new Set(daySublots);

  for (const t of transfers) {
    if (t.isAuto || t.autoLeftover) continue;
    const dest = String(t.sourceDest ?? '');
    if (t.type === 'IN') {
      if (dest !== PREVIOUS_DAY) {
        throw new BadRequestException(
          `Sublot ${sublot}: รับ RM เข้ามาเองได้เฉพาะจาก "${PREVIOUS_DAY}" (RM จาก Sublot อื่นจะขึ้นให้อัตโนมัติ)`,
        );
      }
      if (sublot !== first) {
        throw new BadRequestException(
          `รับ RM ข้ามวันได้เฉพาะ Sublot แรกของวัน (Sublot ${first ?? '-'})`,
        );
      }
    } else if (t.type === 'OUT') {
      if (dest === NEXT_DAY) {
        if (sublot !== last) {
          throw new BadRequestException(
            `ส่ง RM ข้ามวันได้เฉพาะ Sublot สุดท้ายของวัน (Sublot ${last ?? '-'}) — Sublot ${sublot} ส่งได้เฉพาะไป Sublot อื่นในวันเดียวกัน`,
          );
        }
        continue;
      }
      const m = /^Sublot (.+)$/.exec(dest);
      if (!m || !all.has(m[1])) {
        throw new BadRequestException(
          `Sublot ${sublot}: ไม่พบปลายทาง "${dest}" ในวันนี้`,
        );
      }
      if (m[1] === sublot) {
        throw new BadRequestException(
          `Sublot ${sublot}: ส่ง RM ให้ Sublot ตัวเองไม่ได้`,
        );
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Auto Transfer of leftover RM (after allocation)
// ---------------------------------------------------------------------------

export interface SizeQty {
  rmSize: string;
  qty: number;
}

export interface LeftoverTransferRow {
  sublot: string;
  type: 'OUT';
  rmSize: string;
  qty: number;
  sourceDest: string;
}

const floor2 = (n: number) => Math.floor(n * 100 + 1e-6) / 100;

/**
 * Internal RM left in one sublot: bucket remainders minus RM used by allocations whose size
 * is not a bucket of the sublot (taken from the sizes in order, like a transfer OUT).
 */
export function sublotLeftover(
  buckets: Array<{ name: string; remaining: number; isExternal?: boolean }>,
  unmatchedUsedKg = 0,
): SizeQty[] {
  const sizes = buckets
    .filter((b) => !b.isExternal)
    .map((b) => ({ rmSize: b.name, qty: Math.max(0, b.remaining) }));
  let left = Math.max(0, unmatchedUsedKg);
  for (const s of sizes) {
    if (left <= 0) break;
    const take = Math.min(s.qty, left);
    s.qty -= take;
    left -= take;
  }
  return sizes.filter((s) => s.qty > 0.004);
}

/**
 * Transfers that move the leftover on: every sublot before the last sends its leftover to the
 * last sublot, and the last sublot sends the day's total leftover to "Next Day".
 * `reservedKg` (RM the child parts take through Toridas first) is taken out proportionally.
 */
export function buildLeftoverTransfers(
  internalSublots: string[],
  leftoverBySublot: Record<string, SizeQty[]>,
  reservedKg = 0,
  /** Who takes the reserved RM (split of reservedKg): adds "Part <child>" rows per sublot/size */
  reservedByChild: Array<{ partName: string; kg: number }> = [],
): { rows: LeftoverTransferRow[]; totalKg: number; nextDay: SizeQty[] } {
  const last = internalSublots[internalSublots.length - 1];
  if (!last) return { rows: [], totalKg: 0, nextDay: [] };

  const grossKg = internalSublots.reduce(
    (sum, s) =>
      sum + (leftoverBySublot[s] || []).reduce((a, r) => a + r.qty, 0),
    0,
  );
  const keepRatio =
    grossKg > 0 ? Math.max(0, grossKg - Math.max(0, reservedKg)) / grossKg : 0;

  const rows: LeftoverTransferRow[] = [];
  const childTotal = reservedByChild.reduce((a, c) => a + Math.max(0, c.kg), 0);
  const nextDayBySize = new Map<string, number>();
  for (const sublot of internalSublots) {
    for (const r of leftoverBySublot[sublot] || []) {
      const reservedQty = r.qty * (1 - keepRatio);
      if (childTotal > 0 && reservedQty > 0) {
        for (const c of reservedByChild) {
          const childQty = floor2(
            (reservedQty * Math.max(0, c.kg)) / childTotal,
          );
          if (childQty <= 0) continue;
          rows.push({
            sublot,
            type: 'OUT',
            rmSize: r.rmSize,
            qty: childQty,
            sourceDest: toPartDest(c.partName),
          });
        }
      }
      const qty = floor2(r.qty * keepRatio);
      if (qty <= 0) continue;
      if (sublot !== last) {
        rows.push({
          sublot,
          type: 'OUT',
          rmSize: r.rmSize,
          qty,
          sourceDest: `Sublot ${last}`,
        });
      }
      nextDayBySize.set(r.rmSize, (nextDayBySize.get(r.rmSize) || 0) + qty);
    }
  }
  const nextDay = Array.from(nextDayBySize, ([rmSize, qty]) => ({
    rmSize,
    qty: Number(qty.toFixed(2)),
  }));
  for (const n of nextDay) {
    rows.push({
      sublot: last,
      type: 'OUT',
      rmSize: n.rmSize,
      qty: n.qty,
      sourceDest: NEXT_DAY,
    });
  }
  return {
    rows,
    totalKg: Number(nextDay.reduce((a, n) => a + n.qty, 0).toFixed(2)),
    nextDay,
  };
}
