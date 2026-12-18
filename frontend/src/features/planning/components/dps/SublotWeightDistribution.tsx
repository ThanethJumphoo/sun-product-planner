import React, { useState, useEffect, useMemo } from 'react';
import { Calculator, AlertCircle } from 'lucide-react';
import api from '@/lib/api';
import { CrossDayInfo, incomingForSublot } from '@/features/planning/utils/rmTransfers';

// RM yield for an allocation on a given size, matching the backend (allocationRules.matchBucketsForSpec):
// when the spec allows any size (no rules / Unsize / All) use the item yield, otherwise the yield of
// the rule for that size, falling back to the item yield.
function getSizeYield(spec: any, bucket: { id: any; name: string }): number {
  const base = spec?.yieldPercent || 100;
  let rules: any[] = [];
  try {
    rules = JSON.parse(spec?.rmSizesJson || '[]');
  } catch {
    return base;
  }
  if (!Array.isArray(rules) || rules.length === 0) return base;

  const sizeOf = (r: any) => String(typeof r === 'object' && r !== null ? r.rmSize || '' : r).trim();
  if (rules.some((r) => {
    const sz = sizeOf(r);
    return sz === 'Unsize' || sz === 'All' || (typeof r === 'object' && r !== null && !sz);
  })) {
    return base;
  }

  const bName = bucket.name.replace(/g$/i, '').trim();
  const rule = rules.find((r) => {
    const sz = sizeOf(r);
    return sz === String(bucket.id) || sz === bucket.name || sz === bName ||
      sz.replace(/\s+/g, '') === bName.replace(/\s+/g, '');
  });
  if (rule && typeof rule === 'object' && rule.yieldPercent !== undefined) {
    return Number(rule.yieldPercent) || base;
  }
  return base;
}

export default function SublotWeightDistribution({
  partName,
  sublot,
  avgWeight,
  totalWeight,
  allocations,
  transfers,
  allTransfers = {},
  allSublots = [],
  crossDay = null,
  wdMatrix,
  sizeBreakdown = null,
  specs
}: {
  partName: string;
  sublot: string;
  avgWeight: number;
  totalWeight: number;
  allocations?: any[];
  transfers?: any[];
  allTransfers?: Record<string, any[]>;
  allSublots?: string[];
  crossDay?: CrossDayInfo | null;
  wdMatrix?: any;
  /** Child part with a size mapping: RM per size from the parent's sizes (replaces the Weight Distribution) */
  sizeBreakdown?: Array<{ partRmSizeId: number | null; name: string; minSize: number; kg: number }> | null;
  specs?: Record<string, any>;
}) {
  const [isLoading, setIsLoading] = useState(false);

  const supplyBreakdown = useMemo(() => {
    const mappedTotal = (sizeBreakdown || []).reduce((sum, x) => sum + (Number(x.kg) || 0), 0);
    const fromParent = mappedTotal > 0;
    if (!fromParent && (!wdMatrix || !Array.isArray(wdMatrix) || wdMatrix.length === 0 || !avgWeight)) return null;

    // Round to 2 decimal places to match the matrix intervals
    const roundedAvgWeight = Number(Number(avgWeight).toFixed(2));

    // Find matching chicken weight range
    const row = fromParent ? null : wdMatrix.find((r: any) =>
      roundedAvgWeight >= Number(r.chickenWeight.minWeight) && roundedAvgWeight <= Number(r.chickenWeight.maxWeight)
    );

    if (!fromParent && !row) return null;

    // Sizes from the parent part (size mapping) or from the Weight Distribution row
    const rows: any[] = fromParent
      ? (sizeBreakdown || []).map((x) => ({
          rmSize: { id: x.partRmSizeId ?? 'Unsize', name: x.name, minSize: x.minSize },
          percent: ((Number(x.kg) || 0) / mappedTotal) * 100,
        }))
      : row.rmSizes;

    // Calculate RM sizes based on Total Weight
    const sizes = rows.map((rmDist: any) => {
      const rm = rmDist.rmSize;
      const percent = Number(rmDist.percent) || 0;
      const weight = (percent / 100) * totalWeight;
      
      return {
        id: rm.id,
        name: rm.name ?? (rm.minSize && rm.maxSize ? `${rm.minSize}-${rm.maxSize}g` : rm.minSize ? `>${rm.minSize}g` : rm.maxSize ? `<${rm.maxSize}g` : 'Unsize'),
        minSize: rm.minSize || 0,
        percent,
        available: weight,
        used: 0,
        remaining: weight
      };
    }).filter((s: any) => s.percent > 0).sort((a: any, b: any) => a.minSize - b.minSize); // Smallest first
    
    // Incoming transfers (manual + from previous sublots) are applied once, further below.

    // Calculate Used from allocations and outgoing transfers
    let unallocatedUsed = 0;
    if (allocations && specs) {
      for (const plan of allocations) {
        const spec = specs && specs[plan.itemCode];
        const category = plan.itemCategory || spec?.itemCategory || '';
        // Only deduct from RM sizes if it's a main Product (not co/by-product)
        if (category.toLowerCase() !== 'product') continue;
        
        const qty = Number(plan.plannedQty) || 0;
        if (qty > 0) {
          const rmSizeVal = plan.rmSize || plan.allocatedRmSize;
          if (rmSizeVal && rmSizeVal !== 'Unsize' && rmSizeVal !== 'Auto' && rmSizeVal !== 'All') {
            const normalizedRmSize = rmSizeVal.toString().replace(/[\s-]+/g, '').toLowerCase();
            const sizeBucket = sizes.find((s: any) =>
              s.name.replace(/[\s-]+/g, '').toLowerCase() === normalizedRmSize ||
              s.id.toString() === normalizedRmSize
            );
            if (sizeBucket) {
              const requiredRM = qty / (getSizeYield(spec, sizeBucket) / 100);
              sizeBucket.used += requiredRM;
              sizeBucket.remaining -= requiredRM;
            } else {
              unallocatedUsed += qty / ((spec?.yieldPercent || 100) / 100);
            }
          } else {
            unallocatedUsed += qty / ((spec?.yieldPercent || 100) / 100);
          }
        }
      }
    }

    // Apply Outgoing Transfers (- Remaining)
    if (transfers) {
      transfers.filter((t: any) => t.type === 'OUT').forEach((t: any) => {
        const normalizedRmSize = t.rmSize.toString().replace(/[\s-]+/g, '').toLowerCase();
        const sizeBucket = sizes.find((s: any) => s.name.replace(/[\s-]+/g, '').toLowerCase() === normalizedRmSize);
        if (sizeBucket) {
          sizeBucket.used += Number(t.qty || 0);
          sizeBucket.remaining -= Number(t.qty || 0);
        } else {
          unallocatedUsed += Number(t.qty || 0);
        }
      });
    }

    // Apply Incoming Transfers (+ Available, + Remaining): manual rows, other sublots of the
    // same day, and RM carried in from the previous production day (first sublot)
    const activeIncoming = incomingForSublot(
      sublot,
      transfers || [],
      allTransfers || {},
      allSublots,
      crossDay,
    ).filter((t) => !t.notCounted);

    activeIncoming.forEach((t: any) => {
      const normalizedRmSize = t.rmSize.toString().replace(/[\s-]+/g, '').toLowerCase();
      const sizeBucket = sizes.find((s: any) => s.name.replace(/[\s-]+/g, '').toLowerCase() === normalizedRmSize);
      if (sizeBucket) {
        sizeBucket.available += Number(t.qty || 0);
        sizeBucket.remaining += Number(t.qty || 0);
      }
    });

    return {
      chickenWeightRange: fromParent ? "ไซซ์ตาม Part ต้นทาง (Mapping)" : `${row.chickenWeight.minWeight} - ${row.chickenWeight.maxWeight} kg`,
      sizes,
      unallocatedUsed
    };
  }, [avgWeight, wdMatrix, sizeBreakdown, totalWeight, allocations, transfers, allTransfers, allSublots, crossDay, sublot, specs]);

  if (isLoading) {
    return <div className="text-sm text-slate-500 animate-pulse">Loading Weight Distribution...</div>;
  }

  if (!supplyBreakdown) {
    return null;
  }

  return (
    <div className="bg-white rounded-xl shadow-sm border border-slate-200 overflow-hidden w-full">
      <div className="bg-slate-100/50 px-4 py-3 border-b border-slate-200 flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Calculator size={16} className="text-blue-600" />
          <h3 className="font-semibold text-sm text-slate-800">Weight Distribution</h3>
        </div>
        <div className="flex items-center gap-3">
          {supplyBreakdown.sizes.some((s: any) => s.remaining <= -0.5) && (
            <span className="text-xs font-semibold text-red-600 bg-red-100 px-2 py-0.5 rounded flex items-center gap-1">
              <AlertCircle size={12} /> Over-allocated
            </span>
          )}
          <span className="text-xs bg-white border border-slate-200 px-2 py-0.5 rounded-full text-slate-600">
            {supplyBreakdown.chickenWeightRange}
          </span>
        </div>
      </div>
      <div className="p-0">
        <table className="w-full text-left text-sm">
          <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 text-xs">
            <tr>
              <th className="px-4 py-2 font-medium">RM Size</th>
              <th className="px-4 py-2 font-medium text-right">%</th>
              <th className="px-4 py-2 font-medium text-right">Available</th>
              <th className="px-4 py-2 font-medium text-right">Remaining</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {supplyBreakdown.sizes.map((s: any, idx: number) => (
              <tr key={idx} className="hover:bg-slate-50">
                <td className="px-4 py-2 text-slate-700">{s.name}</td>
                <td className="px-4 py-2 text-right text-slate-500">{s.percent.toFixed(2)}%</td>
                <td className="px-4 py-2 text-right font-medium text-slate-800">
                  {s.available.toLocaleString(undefined, {minimumFractionDigits: 0, maximumFractionDigits: 0})}
                </td>
                {/* Within half a kg is rounding (shown as 0), not over-allocation */}
                <td className={`px-4 py-2 text-right font-bold ${s.remaining <= -0.5 ? 'text-red-600' : 'text-emerald-600'}`}>
                  {Math.abs(s.remaining) < 0.5 ? 0 : s.remaining.toLocaleString(undefined, {minimumFractionDigits: 0, maximumFractionDigits: 0})}
                </td>
              </tr>
            ))}
            {supplyBreakdown.unallocatedUsed > 0 && (
              <tr className="bg-amber-50/50">
                <td colSpan={3} className="px-4 py-2 text-amber-700 text-right text-xs">
                  Unallocated / Auto Used RM:
                </td>
                <td className="px-4 py-2 text-right font-bold text-amber-700">
                  -{supplyBreakdown.unallocatedUsed.toLocaleString(undefined, {minimumFractionDigits: 0, maximumFractionDigits: 0})}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
