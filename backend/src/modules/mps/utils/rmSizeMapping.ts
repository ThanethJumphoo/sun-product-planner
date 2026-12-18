import prisma from '../../../lib/prisma';
import { rmSizeLabel, type RmBucket } from './allocationRules';

/**
 * RM size mapping parent part -> child part (e.g. BIL 180Down -> BL 140Down, 1:1).
 * RM the parent sends to the child through Toridas lands in the mapped child size, so the
 * child's RM sizes follow what the parent really had left (instead of the child's own
 * Weight Distribution). No mapping rows for a child = the old behaviour (Weight Distribution).
 */

export interface SizeRef {
  id: number;
  minSize: unknown;
  maxSize: unknown;
}

/** Child RM per size; partRmSizeId null = "Unsize" (parent size without a mapping) */
export interface SizeKg {
  partRmSizeId: number | null;
  kg: number;
}

export interface ChildSizeMapping {
  parentPartName: string;
  childPartName: string;
  parentSizes: SizeRef[];
  childSizes: SizeRef[];
  /** parent size id -> child size id */
  childIdByParentId: Map<number, number>;
  /** parent size label (normalized) -> parent size id */
  parentIdByLabel: Map<string, number>;
}

export const normalizeSizeLabel = (label: unknown) =>
  (typeof label === 'string' || typeof label === 'number' ? String(label) : '')
    .replace(/[\s-]+/g, '')
    .toLowerCase();

/** The child part's size mapping, or null when none is set (use Weight Distribution). */
export async function loadChildSizeMapping(
  childPartName: string,
): Promise<ChildSizeMapping | null> {
  const rows = await prisma.partRmSizeMapping.findMany({
    where: { childPartName },
  });
  if (rows.length === 0) return null;
  const parentPartName = rows[0].parentPartName;
  const [parentSizes, childSizes] = await Promise.all([
    prisma.partRmSize.findMany({
      where: { partName: parentPartName },
      orderBy: { minSize: 'asc' },
    }),
    prisma.partRmSize.findMany({
      where: { partName: childPartName },
      orderBy: { minSize: 'asc' },
    }),
  ]);
  const childIds = new Set(childSizes.map((s) => s.id));
  const childIdByParentId = new Map<number, number>();
  for (const r of rows) {
    if (r.parentPartName !== parentPartName) continue;
    if (childIds.has(r.childRmSizeId))
      childIdByParentId.set(r.parentRmSizeId, r.childRmSizeId);
  }
  const parentIdByLabel = new Map<string, number>();
  for (const s of parentSizes) {
    parentIdByLabel.set(normalizeSizeLabel(rmSizeLabel(s)), s.id);
    parentIdByLabel.set(String(s.id), s.id);
  }
  return {
    parentPartName,
    childPartName,
    parentSizes,
    childSizes,
    childIdByParentId,
    parentIdByLabel,
  };
}

/** Parent RM per size (by size id; null = unknown size) -> child RM per mapped size. */
export function mapParentToChildSizes(
  parentKg: Array<{ parentRmSizeId: number | null; kg: number }>,
  mapping: Pick<ChildSizeMapping, 'childIdByParentId'>,
): SizeKg[] {
  const byChild = new Map<number | null, number>();
  for (const p of parentKg) {
    const kg = Number(p.kg) || 0;
    if (kg <= 0) continue;
    const childId =
      p.parentRmSizeId === null
        ? null
        : (mapping.childIdByParentId.get(p.parentRmSizeId) ?? null);
    byChild.set(childId, (byChild.get(childId) || 0) + kg);
  }
  return Array.from(byChild, ([partRmSizeId, kg]) => ({ partRmSizeId, kg }));
}

/** Scales a size split so its total is `totalKg` (keeps the proportions). */
export function scaleSizeKg(list: SizeKg[], totalKg: number): SizeKg[] {
  const sum = list.reduce((a, s) => a + s.kg, 0);
  if (sum <= 0 || totalKg <= 0) return [];
  return list.map((s) => ({
    partRmSizeId: s.partRmSizeId,
    kg: Number(((s.kg / sum) * totalKg).toFixed(4)),
  }));
}

/** RM buckets of the child from a size split (same shape as buildRmBuckets). */
export function bucketsFromSizeKg(
  list: SizeKg[],
  childSizes: SizeRef[],
): RmBucket[] {
  const total = list.reduce((a, s) => a + s.kg, 0);
  if (total <= 0) return [];
  const sizeById = new Map(childSizes.map((s) => [s.id, s]));
  return list
    .filter((s) => s.kg > 0)
    .map((s) => {
      const size =
        s.partRmSizeId !== null ? sizeById.get(s.partRmSizeId) : undefined;
      return size
        ? {
            id: size.id,
            name: rmSizeLabel(size),
            minSize: Number(size.minSize) || 0,
            percent: (s.kg / total) * 100,
            remaining: s.kg,
          }
        : {
            id: 'Unsize',
            name: 'Unsize',
            minSize: 0,
            percent: (s.kg / total) * 100,
            remaining: s.kg,
          };
    })
    .sort((a, b) => a.minSize - b.minSize);
}

/** Saved JSON (mps_supplies.size_breakdown) -> list; invalid / empty -> null */
export function parseSizeBreakdown(json: unknown): SizeKg[] | null {
  if (typeof json !== 'string' || !json.trim()) return null;
  try {
    const raw: unknown = JSON.parse(json);
    if (!Array.isArray(raw)) return null;
    const list = (raw as Array<Record<string, unknown> | null>)
      .map((r) => {
        const id = r?.partRmSizeId;
        return {
          partRmSizeId:
            id === null || id === undefined || id === '' ? null : Number(id),
          kg: Number(r?.kg) || 0,
        };
      })
      .filter(
        (r) => r.kg > 0 && (r.partRmSizeId === null || !isNaN(r.partRmSizeId)),
      );
    return list.length > 0 ? list : null;
  } catch {
    return null;
  }
}
