// Cross-day RM transfer rules (same as backend dps/rmTransferRules.ts):
// - only the LAST internal sublot of a day sends RM to "Next Day";
// - it arrives automatically on the FIRST internal sublot of the next production day;
// - when that automatic carry-in exists, manual "Previous Day" rows are not counted.
// External RM sublots (EXT-…) take no part in cross-day transfers.

export const NEXT_DAY = 'Next Day';
export const PREVIOUS_DAY = 'Previous Day';
/** "Part <child>": parent RM the child part takes through Toridas (system row, or set by the user) */
export const TO_PART_PREFIX = 'Part ';
export const isToPartDest = (dest: unknown) => String(dest ?? '').startsWith(TO_PART_PREFIX);

export interface TransferRow {
  id: string;
  type: 'IN' | 'OUT';
  rmSize: string;
  qty: number;
  sourceDest: string;
  /** Computed on screen (incoming from another sublot / previous day), never saved */
  isAuto?: boolean;
  /** Saved row created by Auto Transfer (leftover RM); rebuilt by the system, read-only */
  autoLeftover?: boolean;
}

/** Result of Auto Transfer returned by Auto Allocate / the Auto Transfer button / saves */
export interface LeftoverResult {
  totalKg: number;
  nextDay: Array<{ rmSize: string; qty: number }>;
  nextDate: string | null;
  reservedForChildKg: number;
  nextDayChanged: boolean;
  nextDayHasAllocations: boolean;
}

export interface CrossDayInfo {
  previousDate: string | null;
  nextDate: string | null;
  firstSublot: string | null;
  lastSublot: string | null;
  /** Last internal sublot of the previous production day */
  previousLastSublot?: string | null;
  /** First internal sublot of the next production day */
  nextFirstSublot?: string | null;
  carryIn: Array<{ id: string; rmSize: string; qty: number; fromSublot: string; isAuto?: boolean }>;
  /** Child parts this part feeds through Toridas (destinations "Part <child>") */
  childParts?: string[];
}

export interface IncomingRow extends TransferRow {
  /** Manual "Previous Day" row replaced by the automatic carry-in */
  notCounted?: boolean;
  /** Saved row behind this incoming line (the OUT row of the source sublot / previous day) */
  sourceId?: string;
  /** That saved row is an Auto Transfer row */
  sourceAuto?: boolean;
}

/** "dd/MM · Sublot x" (date part left out when unknown) */
export const dateSublotLabel = (date: string | null | undefined, sublot: string | null | undefined, fallback = '') => {
  const d = shortDate(date);
  const s = sublot ? `Sublot ${sublot}` : fallback;
  return [d, s].filter(Boolean).join(' · ');
};

/** Where an incoming row comes from, as date + sublot */
export function incomingSourceLabel(t: TransferRow, planDate: string | null | undefined, crossDay?: CrossDayInfo | null) {
  if (t.sourceDest === PREVIOUS_DAY) {
    return dateSublotLabel(crossDay?.previousDate, crossDay?.previousLastSublot, PREVIOUS_DAY);
  }
  if (t.sourceDest.startsWith('Sublot ')) return dateSublotLabel(planDate, t.sourceDest.slice(7));
  return t.sourceDest; // carry-in rows are labelled already
}

/** Where an outgoing row goes to, as date + sublot */
export function outgoingDestLabel(dest: string, planDate: string | null | undefined, crossDay?: CrossDayInfo | null) {
  if (dest === NEXT_DAY) {
    return crossDay?.nextDate ? dateSublotLabel(crossDay.nextDate, crossDay.nextFirstSublot, NEXT_DAY) : NEXT_DAY;
  }
  if (dest.startsWith('Sublot ')) return dateSublotLabel(planDate, dest.slice(7));
  if (isToPartDest(dest)) {
    return [shortDate(planDate), `DPS ${dest.slice(TO_PART_PREFIX.length)} (Toridas)`].filter(Boolean).join(' · ');
  }
  return dest;
}

export const isExternalSublot = (sublot: string) => String(sublot || '').startsWith('EXT-');

/** 'yyyy-MM-dd' -> 'dd/MM' */
export const shortDate = (d: string | null | undefined) => {
  if (!d) return '';
  const [, m, day] = d.split('-');
  return day && m ? `${day}/${m}` : d;
};

/** First / last internal sublot of the day (allSublots comes sorted from the server). */
export function sublotPosition(sublot: string, allSublots: string[], crossDay?: CrossDayInfo | null) {
  const internal = allSublots.filter((s) => !isExternalSublot(s));
  const first = crossDay?.firstSublot ?? internal[0] ?? null;
  const last = crossDay?.lastSublot ?? internal[internal.length - 1] ?? null;
  return { first, last, isFirst: sublot === first, isLast: sublot === last };
}

/**
 * Incoming RM of a sublot: manual rows, automatic rows from other sublots of the same day,
 * and (first sublot) the RM carried in from the previous production day.
 */
export function incomingForSublot(
  sublot: string,
  transfers: TransferRow[],
  allTransfers: Record<string, TransferRow[]>,
  allSublots: string[],
  crossDay?: CrossDayInfo | null,
): IncomingRow[] {
  const { isFirst } = sublotPosition(sublot, allSublots, crossDay);
  const carryIn = isFirst ? crossDay?.carryIn ?? [] : [];
  const hasCarryIn = carryIn.length > 0;

  const manual: IncomingRow[] = transfers
    .filter((t) => t.type === 'IN' && !t.isAuto)
    .map((t) => ({ ...t, notCounted: hasCarryIn && t.sourceDest === PREVIOUS_DAY, sourceId: t.id, sourceAuto: !!t.autoLeftover }));

  const sameDay: IncomingRow[] = [];
  Object.entries(allTransfers).forEach(([sourceSublot, rows]) => {
    if (sourceSublot === sublot) return;
    (rows || []).forEach((t) => {
      if (t.type === 'OUT' && t.sourceDest === `Sublot ${sublot}`) {
        sameDay.push({
          id: `auto-${t.id}`,
          type: 'IN',
          rmSize: t.rmSize,
          qty: Number(t.qty) || 0,
          sourceDest: `Sublot ${sourceSublot}`,
          isAuto: true,
          sourceId: t.id,
          sourceAuto: !!t.autoLeftover,
        });
      }
    });
  });

  const carried: IncomingRow[] = carryIn.map((c) => ({
    id: `carry-${c.id}`,
    type: 'IN',
    rmSize: c.rmSize,
    qty: c.qty,
    sourceDest: `${shortDate(crossDay?.previousDate)} · Sublot ${c.fromSublot}`,
    isAuto: true,
    sourceId: c.id,
    sourceAuto: !!c.isAuto,
  }));

  return [...manual, ...carried, ...sameDay];
}
