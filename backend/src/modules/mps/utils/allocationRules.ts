/**
 * RM allocation rules shared by MPS auto-generate and DPS auto-allocate.
 * Extracted from autoGeneratePlan.ts without behaviour changes, so both screens
 * apply the same Product Spec rules (RM size priority, size-specific yield,
 * I-Cut capacity, external RM restriction).
 */

export interface SpecRule {
  priority: number;
  rmSize: string;
  yieldPercent: number;
}

export interface PreparedSpecRules {
  parsedRmSizes: any[];
  precomputedRules: SpecRule[];
  isUnsizeAllowed: boolean;
}

export interface RmBucket {
  id: any;
  name: string;
  minSize: number;
  percent: number;
  remaining: number;
  isExternal?: boolean;
  [key: string]: any;
}

export interface BucketMatch {
  bucket: RmBucket;
  specificYield: number;
  priority: number;
}

/** Parses ProductSpec.rmSizesJson into priority-sorted rules (string or {rmSize, priority, yieldPercent}). */
export function prepareSpecRules(
  rmSizesJson: string | null | undefined,
  specYieldPercent: number | null | undefined,
): PreparedSpecRules {
  let parsedRmSizes: any[] = [];
  try {
    parsedRmSizes = JSON.parse(rmSizesJson || '[]');
  } catch (e) {
    parsedRmSizes = [];
  }

  const parsedRules: SpecRule[] = [];
  let isUnsizeAllowed = parsedRmSizes.length === 0;
  const defaultYield = specYieldPercent || 100;

  for (let idx = 0; idx < parsedRmSizes.length; idx++) {
    const item: any = parsedRmSizes[idx];
    if (typeof item === 'object' && item !== null) {
      const szStr = String(item.rmSize || '').trim();
      if (szStr === 'Unsize' || szStr === 'All' || !szStr) isUnsizeAllowed = true;
      parsedRules.push({
        priority: Number(item.priority || idx + 1),
        rmSize: szStr,
        yieldPercent:
          item.yieldPercent !== undefined ? Number(item.yieldPercent) : defaultYield,
      });
    } else {
      const szStr = String(item).trim();
      if (szStr === 'Unsize' || szStr === 'All') isUnsizeAllowed = true;
      parsedRules.push({
        priority: idx + 1,
        rmSize: szStr,
        yieldPercent: defaultYield,
      });
    }
  }
  parsedRules.sort((a, b) => a.priority - b.priority);

  return { parsedRmSizes, precomputedRules: parsedRules, isUnsizeAllowed };
}

/**
 * Daily I-Cut hour capacity: CAPACITY settings (all three keys) win, otherwise the sum of
 * ICUT MachineMaster rows, otherwise unlimited (Infinity).
 */
export function computeICutDailyCapacity(
  capacitySettings: Array<{ key: string; value: string }>,
  icutMachines: any[],
): { maxICutHoursPerDay: number; defaultICutSpeedKgH: number } {
  const capMap = new Map<string, number>();
  for (const s of capacitySettings) {
    const val = Number(s.value);
    if (!isNaN(val) && val > 0) {
      capMap.set(s.key, val);
    }
  }

  let maxICutHoursPerDay = Infinity;
  if (
    capMap.has('icut_machines_count') &&
    capMap.has('icut_hours_per_shift') &&
    capMap.has('icut_max_shifts')
  ) {
    maxICutHoursPerDay =
      capMap.get('icut_machines_count')! *
      capMap.get('icut_hours_per_shift')! *
      capMap.get('icut_max_shifts')!;
  } else if (icutMachines.length > 0) {
    maxICutHoursPerDay = icutMachines.reduce(
      (sum, m) =>
        sum +
        Number(m.machinesCount || 1) *
          Number(m.workingHoursPerShift || 8) *
          Number(m.shiftsCount || 1),
      0,
    );
  }
  const defaultICutSpeedKgH =
    capMap.get('icut_default_speed_kg_h') ??
    (icutMachines[0]?.standardSpeedKgHr ? Number(icutMachines[0].standardSpeedKgHr) : 0);

  return { maxICutHoursPerDay, defaultICutSpeedKgH };
}

/** Display name of a PartRmSize: "min-maxg", ">ming", "<maxg" or "Unsize". */
export function rmSizeLabel(rm: { minSize?: any; maxSize?: any }): string {
  return rm.minSize && rm.maxSize
    ? `${rm.minSize}-${rm.maxSize}g`
    : rm.minSize
      ? `>${rm.minSize}g`
      : rm.maxSize
        ? `<${rm.maxSize}g`
        : 'Unsize';
}

/** Chicken weight range x RM size percentage matrix for one part. */
export function buildWdMatrix(chickenWeights: any[], rmSizes: any[], distributions: any[]) {
  return chickenWeights.map((cw: any) => ({
    chickenWeight: cw,
    rmSizes: rmSizes.map((rm: any) => {
      const existingDist = distributions.find(
        (d: any) => d.chickenWeightId === cw.id && d.partRmSizeId === rm.id,
      );
      return {
        rmSize: rm,
        distributionId: existingDist?.id || null,
        percent: existingDist?.percent || 0,
      };
    }),
  }));
}

/**
 * Splits an RM weight into size buckets using the matrix row matching the bird average weight.
 * No matching row (or no matrix) -> a single "Unsize" bucket holding the whole weight.
 */
export function buildRmBuckets(
  wdMatrix: ReturnType<typeof buildWdMatrix>,
  avgWeight: number,
  totalWeight: number,
): RmBucket[] {
  const roundedAvgWeight = Number(Number(avgWeight).toFixed(2));
  const row = wdMatrix.find(
    (r: any) =>
      roundedAvgWeight >= Number(r.chickenWeight.minWeight) &&
      roundedAvgWeight <= Number(r.chickenWeight.maxWeight),
  );

  if (row && row.rmSizes) {
    return row.rmSizes
      .map((rmDist: any) => {
        const rm = rmDist.rmSize;
        const percent = Number(rmDist.percent) || 0;
        return {
          id: rm.id,
          name: rmSizeLabel(rm),
          minSize: rm.minSize || 0,
          percent,
          remaining: (percent / 100) * totalWeight,
        };
      })
      .filter((s: any) => s.percent > 0)
      .sort((a: any, b: any) => a.minSize - b.minSize);
  }
  if (totalWeight > 0) {
    return [{ id: 'Unsize', name: 'Unsize', minSize: 0, percent: 100, remaining: totalWeight }];
  }
  return [];
}

/**
 * Buckets a product item may consume, with the yield to use, sorted by rule priority (1 first).
 * External RM buckets are only usable by items with isExternalRm = true.
 */
export function matchBucketsForSpec(
  buckets: RmBucket[],
  spec: {
    isExternalRm?: boolean | null;
    precomputedRules?: SpecRule[];
    isUnsizeAllowed?: boolean;
    parsedRmSizes?: any[];
  },
  yieldPercent: number,
): BucketMatch[] {
  const parsedRules = spec.precomputedRules || [];
  const allowedSizes = spec.parsedRmSizes || [];
  const isUnsizeAllowed = spec.isUnsizeAllowed ?? allowedSizes.length === 0;

  const matched: BucketMatch[] = [];
  for (const b of buckets) {
    if (b.remaining <= 0) continue;

    // CRITICAL REQUIREMENT:
    // External RM can ONLY be consumed by items with Allow External RM (spec.isExternalRm === true)
    if (b.isExternal && !spec.isExternalRm) {
      continue;
    }

    const bNameWithoutG = b.name.replace(/g$/i, '').trim();
    const bIdStr = String(b.id);

    if (isUnsizeAllowed) {
      matched.push({ bucket: b, specificYield: yieldPercent, priority: 999 });
      continue;
    }

    const matchRule = parsedRules.find(
      (r) =>
        r.rmSize === bIdStr ||
        r.rmSize === b.name ||
        r.rmSize === bNameWithoutG ||
        r.rmSize.replace(/\s+/g, '') === bNameWithoutG.replace(/\s+/g, ''),
    );

    if (matchRule) {
      matched.push({
        bucket: b,
        specificYield: matchRule.yieldPercent || yieldPercent,
        priority: matchRule.priority,
      });
    }
  }

  matched.sort((a, b) => a.priority - b.priority);
  return matched;
}
