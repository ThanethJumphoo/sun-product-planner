"use client";

import React, { useEffect, useMemo, useState } from 'react';
import { toast } from 'react-hot-toast';
import { ArrowRight, ListOrdered, Save } from 'lucide-react';
import api from '@/lib/api';
import { handleApiError } from '@/utils/api-error';

interface RmSize {
  id: number;
  minSize: string | null;
  maxSize: string | null;
}

interface MappingData {
  parentPartName: string | null;
  parentSizes: RmSize[];
  childSizes: RmSize[];
  mappings: Array<{ parentRmSizeId: number; childRmSizeId: number }>;
}

const formatRange = (s: RmSize) => {
  if (s.minSize !== null && s.maxSize !== null) return `${s.minSize} - ${s.maxSize}`;
  if (s.minSize !== null) return `${s.minSize} Up`;
  if (s.maxSize !== null) return `${s.maxSize} Down`;
  return 'Any';
};

/** Smallest first: "x Down" sizes (no min) come before ranges, "x Up" last */
const sizeOrder = (a: RmSize, b: RmSize) => {
  const key = (s: RmSize) => (s.minSize === null ? -1 : Number(s.minSize));
  return key(a) - key(b) || Number(a.maxSize ?? Infinity) - Number(b.maxSize ?? Infinity);
};

/**
 * RM size mapping of a child part (e.g. BL): which size of the parent part (BIL) lands in which
 * size of this part when RM is sent through Toridas. Hidden for parts not fed by another part.
 */
export function RmSizeMappingManager({ partName, refreshTrigger }: { partName: string; refreshTrigger: number }) {
  const [data, setData] = useState<MappingData | null>(null);
  const [draft, setDraft] = useState<Record<number, number | null>>({});
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    // (the page remounts this component per part, so loading starts true)
    let cancelled = false;
    api.get('/api/v1/part-rm-sizes/mapping', { params: { partName } })
      .then((res) => {
        if (cancelled) return;
        const d: MappingData = res.data;
        setData(d);
        const next: Record<number, number | null> = {};
        d.parentSizes.forEach((p) => {
          next[p.id] = d.mappings.find((m) => m.parentRmSizeId === p.id)?.childRmSizeId ?? null;
        });
        setDraft(next);
      })
      .then(() => { if (!cancelled) setLoadError(null); })
      .catch((err) => {
        if (cancelled) return;
        setData(null);
        setLoadError(handleApiError(err).message || 'โหลด Mapping ไซซ์ไม่สำเร็จ');
      })
      .finally(() => { if (!cancelled) setIsLoading(false); });
    return () => { cancelled = true; };
  }, [partName, refreshTrigger]);

  const parentSizes = useMemo(() => [...(data?.parentSizes ?? [])].sort(sizeOrder), [data]);
  const childSizes = useMemo(() => [...(data?.childSizes ?? [])].sort(sizeOrder), [data]);

  if (loadError) {
    return (
      <div className="px-6 py-3 border-b border-border bg-amber-50 text-xs text-amber-800 shrink-0">
        Mapping ไซซ์: {loadError}
      </div>
    );
  }
  if (isLoading || !data?.parentPartName) return null;

  const saved = (id: number) => data.mappings.find((m) => m.parentRmSizeId === id)?.childRmSizeId ?? null;
  const isDirty = parentSizes.some((p) => (draft[p.id] ?? null) !== saved(p.id));
  const unmapped = parentSizes.filter((p) => draft[p.id] == null).length;

  const mapInOrder = () => {
    const next: Record<number, number | null> = {};
    parentSizes.forEach((p, i) => { next[p.id] = childSizes[i]?.id ?? null; });
    setDraft(next);
  };

  const save = async () => {
    setIsSaving(true);
    try {
      await api.put('/api/v1/part-rm-sizes/mapping',
        { mappings: parentSizes.map((p) => ({ parentRmSizeId: p.id, childRmSizeId: draft[p.id] ?? null })) },
        { params: { partName } });
      setData({
        ...data,
        mappings: parentSizes
          .filter((p) => draft[p.id] != null)
          .map((p) => ({ parentRmSizeId: p.id, childRmSizeId: draft[p.id] as number })),
      });
      toast.success('บันทึก Mapping ไซซ์แล้ว — มีผลเมื่อคำนวณ MPS / DPS ของ ' + data.parentPartName + ' ครั้งถัดไป');
    } catch (err) {
      toast.error(handleApiError(err).message || 'บันทึก Mapping ไม่สำเร็จ');
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div className="bg-white border-b border-border shadow-sm p-6 shrink-0">
      <div className="flex flex-wrap items-start justify-between gap-3 mb-4">
        <div>
          <h2 className="text-lg font-bold text-slate-900">Mapping ไซซ์จาก {data.parentPartName} → {partName}</h2>
          <p className="text-xs text-slate-500 mt-0.5">
            RM ที่ {data.parentPartName} ส่งให้ {partName} ผ่าน Toridas จะลงไซซ์ของ {partName} ตามคู่นี้ (1 ไซซ์ต่อ 1 ไซซ์)
            — ถ้ายังไม่ตั้ง Mapping เลย ระบบใช้ Weight Distribution ของ {partName} ตามน้ำหนักไก่
          </p>
        </div>
        <div className="flex gap-2 shrink-0">
          <button type="button" onClick={mapInOrder} disabled={parentSizes.length === 0 || childSizes.length === 0}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-slate-300 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50">
            <ListOrdered size={15} /> จับคู่ตามลำดับ
          </button>
          <button type="button" onClick={() => void save()} disabled={!isDirty || isSaving}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-slate-900 text-white text-sm font-medium hover:bg-slate-800 disabled:opacity-50">
            <Save size={15} /> {isSaving ? 'กำลังบันทึก...' : 'บันทึก'}
          </button>
        </div>
      </div>

      {parentSizes.length === 0 || childSizes.length === 0 ? (
        <div className="text-sm text-slate-500 italic">
          ต้องมี RM Sizes ทั้งของ {data.parentPartName} และ {partName} ก่อนจึงจะจับคู่ได้
        </div>
      ) : (
        <>
          <div className="grid gap-2 max-w-xl">
            <div className="grid grid-cols-[1fr_auto_1fr] gap-3 px-1 text-xs font-semibold text-slate-500 uppercase">
              <span>ไซซ์ {data.parentPartName}</span><span />
              <span>ไซซ์ {partName}</span>
            </div>
            {parentSizes.map((p) => (
              <div key={p.id} className="grid grid-cols-[1fr_auto_1fr] items-center gap-3">
                <div className="px-3 py-1.5 rounded-md bg-slate-100 border border-slate-200 text-sm font-medium text-slate-700">
                  {formatRange(p)}
                </div>
                <ArrowRight size={16} className="text-slate-400" />
                <select
                  value={draft[p.id] ?? ''}
                  onChange={(e) => setDraft({ ...draft, [p.id]: e.target.value ? Number(e.target.value) : null })}
                  className={`rounded-md border px-2 py-1.5 text-sm bg-white ${draft[p.id] == null ? 'border-amber-300 text-amber-700' : 'border-input text-slate-800'}`}
                >
                  <option value="">— ไม่จับคู่ (ลง Unsize) —</option>
                  {childSizes.map((c) => <option key={c.id} value={c.id}>{formatRange(c)}</option>)}
                </select>
              </div>
            ))}
          </div>
          {unmapped > 0 && unmapped < parentSizes.length && (
            <p className="mt-3 text-xs text-amber-700">
              มี {unmapped} ไซซ์ของ {data.parentPartName} ที่ยังไม่จับคู่ — RM ไซซ์นั้นจะลงเป็น Unsize ของ {partName}
            </p>
          )}
        </>
      )}
    </div>
  );
}
