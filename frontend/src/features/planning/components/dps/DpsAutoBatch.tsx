"use client";

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { format } from 'date-fns';
import { Factory, RefreshCw, Send, CheckCircle2, AlertTriangle, Clock, History, X } from 'lucide-react';
import { toast } from 'react-hot-toast';
import api from '@/lib/api';
import { handleApiError } from '@/utils/api-error';

interface BatchStatus {
  status: 'SUCCESS' | 'ERROR' | 'PENDING';
  batchNo: string | null;
  recipeNo: string;
  recipeVersion: string;
  errorMsg: string | null;
  sentAt: string;
}

interface Candidate {
  itemCode: string;
  itemName: string;
  plannedQty: number;
  sublots: string[];
  defaultRecipeNo: string | null;
  defaultRecipeVersion: string | null;
  batch: BatchStatus | null;
}

interface ErpRecipe {
  recipeId: number;
  recipeNo: string;
  recipeVersion: string;
  description: string;
  lineType: number;
  hasValidityRule: boolean;
}

interface BatchRequest {
  id: string;
  batchName: string;
  status: string;
  requestedByName: string | null;
  createdAt: string;
  lines: Array<{ itemCode: string; status: string; batchNo: string | null; recipeNo: string; recipeVersion: string; errorMsg: string | null }>;
}

interface BatchResult {
  batchName: string;
  status: string;
  lines: Array<{ itemCode: string; itemName?: string | null; status: string; batchNo: string | null; recipeNo: string; recipeVersion: string; errorMsg: string | null }>;
}

const recipeKey = (no: string, version: string) => `${no}|${version}`;

/**
 * Auto Create Batch: opens one Oracle EBS batch per recipe for the products of the DPS day.
 * Quantities are not sent; the shop floor enters them in EBS.
 */
export function DpsAutoBatch({
  partName,
  currentDay,
  savedOrders,
  hasUnsavedChanges,
  canSend,
}: {
  partName: string;
  currentDay: Date;
  /** Saved DPS orders; a new value means allocations were saved, so the list is reloaded */
  savedOrders: unknown;
  hasUnsavedChanges: boolean;
  canSend: boolean;
}) {
  const dateStr = format(currentDay, 'yyyy-MM-dd');
  const base = `/api/v1/dps/${encodeURIComponent(partName)}/batch`;

  const [selectedRecipe, setSelectedRecipe] = useState<Record<string, string>>({});
  const [checked, setChecked] = useState<Record<string, boolean>>({});
  const [isSending, setIsSending] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  // Result of the last send / status check: shows the EBS Batch No of each item
  const [result, setResult] = useState<BatchResult | null>(null);

  const candidatesQuery = useQuery({
    queryKey: ['dps-batch', partName, dateStr],
    queryFn: async () => {
      const [candRes, histRes] = await Promise.all([
        api.get(`${base}/candidates`, { params: { date: dateStr } }),
        api.get(base, { params: { date: dateStr } }),
      ]);
      return {
        items: (candRes.data?.items || []) as Candidate[],
        enabled: candRes.data?.enabled !== false,
        history: (histRes.data || []) as BatchRequest[],
      };
    },
  });
  const { refetch: refetchCandidates } = candidatesQuery;
  const items = useMemo(() => candidatesQuery.data?.items ?? [], [candidatesQuery.data]);
  const enabled = candidatesQuery.data?.enabled ?? true;
  const history = candidatesQuery.data?.history ?? [];
  const isLoading = candidatesQuery.isFetching;

  // Saved allocations changed -> reload the day's products (the first load is done by useQuery)
  const lastSavedOrders = useRef(savedOrders);
  useEffect(() => {
    if (lastSavedOrders.current === savedOrders) return;
    lastSavedOrders.current = savedOrders;
    refetchCandidates();
  }, [savedOrders, refetchCandidates]);

  // Items that can still get a batch today
  const openItems = useMemo(
    () => items.filter((it) => !it.batch || it.batch.status === 'ERROR'),
    [items],
  );
  const openCodes = openItems.map((it) => it.itemCode).sort().join(',');

  const recipesQuery = useQuery({
    queryKey: ['dps-batch-recipes', partName, openCodes],
    queryFn: async () => {
      const res = await api.get(`${base}/recipes`, { params: { itemCodes: openCodes } });
      return (res.data || {}) as Record<string, ErpRecipe[]>;
    },
    enabled: enabled && openCodes.length > 0,
    staleTime: 5 * 60 * 1000,
    retry: false,
  });
  const recipes = recipesQuery.data ?? {};
  const isLoadingRecipes = recipesQuery.isFetching;
  const recipeError = recipesQuery.error
    ? handleApiError(recipesQuery.error).message || 'ดึง Recipe จาก Oracle ไม่สำเร็จ'
    : null;

  // Selected recipe: the user's choice, else the last used one, else the only usable one
  const recipeFor = (it: Candidate): string => {
    if (it.itemCode in selectedRecipe) return selectedRecipe[it.itemCode];
    const list = recipes[it.itemCode] || [];
    const remembered = list.find(
      (r) => r.recipeNo === it.defaultRecipeNo && r.recipeVersion === it.defaultRecipeVersion,
    );
    const usable = list.filter((r) => r.lineType === 1 && r.hasValidityRule);
    const pick = remembered || (usable.length === 1 ? usable[0] : undefined);
    return pick ? recipeKey(pick.recipeNo, pick.recipeVersion) : '';
  };

  const reload = () => {
    refetchCandidates();
    if (enabled && openCodes) recipesQuery.refetch();
  };

  const toSend = openItems.filter((it) => checked[it.itemCode]);
  const missingRecipe = toSend.filter((it) => !recipeFor(it));

  const openConfirm = () => {
    if (hasUnsavedChanges) {
      toast.error('มี Allocation ที่ยังไม่ได้บันทึก กรุณาบันทึกก่อนเปิด Batch');
      return;
    }
    if (toSend.length === 0) {
      toast.error('กรุณาเลือกสินค้าที่จะเปิด Batch');
      return;
    }
    if (missingRecipe.length > 0) {
      toast.error(`ยังไม่ได้เลือก Recipe: ${missingRecipe.map((i) => i.itemCode).join(', ')}`);
      return;
    }
    setShowConfirm(true);
  };

  const send = async () => {
    setIsSending(true);
    try {
      const lines = toSend.map((it) => {
        const [recipeNo, recipeVersion] = recipeFor(it).split('|');
        return { itemCode: it.itemCode, recipeNo, recipeVersion };
      });
      const res = await api.post(base, { lines }, { params: { date: dateStr } });
      const data = res.data as BatchResult;
      const ok = (data.lines || []).filter((l) => l.status === 'SUCCESS');
      const total = (data.lines || []).length;
      const batchNos = Array.from(new Set(ok.map((l) => l.batchNo).filter(Boolean)));
      const nosText = batchNos.length ? ` · Batch No ${batchNos.join(', ')}` : '';
      if (data.status === 'DONE') toast.success(`เปิด Batch สำเร็จ ${ok.length}/${total} รายการ${nosText}`, { duration: 7000 });
      else if (data.status === 'PARTIAL') toast(`เปิด Batch สำเร็จ ${ok.length}/${total} รายการ${nosText}`, { icon: '⚠️', duration: 7000 });
      else toast.error('เปิด Batch ไม่สำเร็จ — ดูสาเหตุในหน้าต่างผลลัพธ์', { duration: 7000 });
      setResult(data);
      setShowConfirm(false);
      setChecked({});
      await refetchCandidates();
    } catch (error) {
      toast.error(handleApiError(error).message || 'ส่งเปิด Batch ไม่สำเร็จ', { duration: 7000 });
    } finally {
      setIsSending(false);
    }
  };

  const refreshRequest = async (requestId: string) => {
    try {
      const res = await api.post(`${base}/${encodeURIComponent(requestId)}/refresh`);
      await refetchCandidates();
      toast.success('อัปเดตสถานะจาก Oracle แล้ว');
      if (res.data?.lines) setResult(res.data as BatchResult);
    } catch (error) {
      toast.error(handleApiError(error).message || 'อัปเดตสถานะไม่สำเร็จ');
    }
  };

  const allOpenChecked = openItems.length > 0 && openItems.every((it) => checked[it.itemCode]);

  const statusCell = (it: Candidate) => {
    const b = it.batch;
    if (!b) return <span className="text-xs text-slate-400">ยังไม่เปิด</span>;
    if (b.status === 'SUCCESS') {
      return (
        <div className="text-xs">
          <span className="inline-flex items-center gap-1 font-semibold text-emerald-700">
            <CheckCircle2 size={13} /> {b.batchNo || 'เปิดแล้ว'}
          </span>
          <div className="text-[10px] text-slate-400">Recipe {b.recipeNo} v{b.recipeVersion}</div>
          {b.errorMsg && <div className="text-[10px] text-amber-600">{b.errorMsg}</div>}
        </div>
      );
    }
    if (b.status === 'PENDING') {
      return <span className="inline-flex items-center gap-1 text-xs font-semibold text-amber-700"><Clock size={13} /> กำลังรอผล</span>;
    }
    return (
      <div className="text-xs text-rose-700">
        <span className="inline-flex items-center gap-1 font-semibold"><AlertTriangle size={13} /> ไม่สำเร็จ (ส่งใหม่ได้)</span>
        <div className="text-[10px] text-rose-600 max-w-[320px] whitespace-normal">{b.errorMsg}</div>
      </div>
    );
  };

  return (
    <div className="bg-white border border-slate-200 rounded-xl overflow-hidden mt-6">
      <div className="px-4 py-3 border-b border-slate-200 bg-slate-50 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Factory size={16} className="text-slate-500" />
          <div>
            <h3 className="font-semibold text-sm text-slate-800">Auto Create Batch (Oracle EBS) — {format(currentDay, 'dd MMM yyyy')}</h3>
            <p className="text-[11px] text-slate-500">สรุปสินค้าที่ผลิตทั้งวัน (ทุก Sublot) · 1 Recipe = 1 Batch · จำนวนผลิตให้หน้างานกรอกใน EBS</p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={() => setShowHistory((v) => !v)}
            className="flex items-center gap-1.5 px-3 py-1.5 bg-white border border-slate-300 text-slate-700 text-xs font-medium rounded-lg hover:bg-slate-50"
          >
            <History size={14} /> ประวัติ ({history.length})
          </button>
          <button
            onClick={reload}
            disabled={isLoading}
            className="flex items-center gap-1.5 px-3 py-1.5 bg-white border border-slate-300 text-slate-700 text-xs font-medium rounded-lg hover:bg-slate-50 disabled:opacity-50"
          >
            <RefreshCw size={14} className={isLoading || isLoadingRecipes ? 'animate-spin' : ''} /> รีเฟรช
          </button>
          {canSend && enabled && (
            <button
              onClick={openConfirm}
              disabled={isSending || toSend.length === 0}
              className="flex items-center gap-1.5 px-3 py-1.5 bg-primary text-white text-xs font-medium rounded-lg hover:bg-primary/90 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <Send size={14} /> เปิด Batch ({toSend.length})
            </button>
          )}
        </div>
      </div>

      {!enabled && (
        <div className="px-4 py-2 text-xs bg-slate-100 text-slate-600 border-b border-slate-200">
          ฟีเจอร์นี้ถูกปิดอยู่ (System Settings: erp_batch_enabled = false)
        </div>
      )}
      {hasUnsavedChanges && (
        <div className="px-4 py-2 text-xs bg-amber-50 text-amber-800 border-b border-amber-200">
          มี Allocation ที่ยังไม่ได้บันทึก — รายการด้านล่างคำนวณจากข้อมูลที่บันทึกแล้วเท่านั้น
        </div>
      )}
      {recipeError && (
        <div className="px-4 py-2 text-xs bg-rose-50 text-rose-700 border-b border-rose-200 flex items-center justify-between gap-2">
          <span>{recipeError}</span>
          <button onClick={() => recipesQuery.refetch()} className="underline">ลองใหม่</button>
        </div>
      )}

      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="bg-slate-50 text-xs text-slate-500 border-b border-slate-200">
            <tr>
              <th className="px-3 py-2 w-10">
                <input
                  type="checkbox"
                  checked={allOpenChecked}
                  disabled={!canSend || !enabled || openItems.length === 0}
                  onChange={(e) => {
                    const v = e.target.checked;
                    setChecked(Object.fromEntries(openItems.map((it) => [it.itemCode, v])));
                  }}
                />
              </th>
              <th className="px-3 py-2 text-left font-medium">Item</th>
              <th className="px-3 py-2 text-right font-medium">ยอด DPS (kg)</th>
              <th className="px-3 py-2 text-left font-medium">Sublot</th>
              <th className="px-3 py-2 text-left font-medium min-w-[260px]">Recipe</th>
              <th className="px-3 py-2 text-left font-medium">สถานะ / Batch No</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {items.length === 0 && (
              <tr>
                <td colSpan={6} className="px-4 py-6 text-center text-xs text-slate-400">
                  {isLoading ? 'กำลังโหลด...' : 'ยังไม่มีสินค้า (Product) ที่บันทึก Allocation ในวันนี้'}
                </td>
              </tr>
            )}
            {items.map((it) => {
              const isOpen = !it.batch || it.batch.status === 'ERROR';
              const list = recipes[it.itemCode];
              const chosen = recipeFor(it);
              const selected = list?.find((r) => recipeKey(r.recipeNo, r.recipeVersion) === chosen);
              return (
                <tr key={it.itemCode} className={checked[it.itemCode] ? 'bg-primary/5' : ''}>
                  <td className="px-3 py-2 text-center">
                    <input
                      type="checkbox"
                      checked={!!checked[it.itemCode]}
                      disabled={!canSend || !enabled || !isOpen}
                      onChange={(e) => setChecked((prev) => ({ ...prev, [it.itemCode]: e.target.checked }))}
                    />
                  </td>
                  <td className="px-3 py-2">
                    <div className="font-semibold text-slate-800">{it.itemCode}</div>
                    <div className="text-[11px] text-slate-500 truncate max-w-[260px]" title={it.itemName}>{it.itemName}</div>
                  </td>
                  <td className="px-3 py-2 text-right tabular-nums">{it.plannedQty.toLocaleString(undefined, { maximumFractionDigits: 2 })}</td>
                  <td className="px-3 py-2 text-xs text-slate-500">{it.sublots.join(', ')}</td>
                  <td className="px-3 py-2">
                    {!isOpen ? (
                      <span className="text-xs text-slate-500">{it.batch?.recipeNo} v{it.batch?.recipeVersion}</span>
                    ) : list === undefined ? (
                      <span className="text-xs text-slate-400">{isLoadingRecipes ? 'กำลังดึง Recipe...' : '-'}</span>
                    ) : list.length === 0 ? (
                      <span className="text-xs text-rose-600">ไม่พบ Recipe ที่ Active ใน Oracle</span>
                    ) : (
                      <div className="space-y-1">
                        <select
                          className="w-full text-xs border border-slate-200 rounded p-1.5 bg-white disabled:bg-slate-50"
                          value={chosen}
                          disabled={!canSend || !enabled}
                          onChange={(e) => setSelectedRecipe((prev) => ({ ...prev, [it.itemCode]: e.target.value }))}
                        >
                          <option value="">-- เลือก Recipe --</option>
                          {list.map((r) => (
                            <option key={recipeKey(r.recipeNo, r.recipeVersion)} value={recipeKey(r.recipeNo, r.recipeVersion)}>
                              {r.recipeNo} v{r.recipeVersion}{r.description ? ` — ${r.description}` : ''}{!r.hasValidityRule ? ' (ไม่มี Validity Rule)' : ''}
                            </option>
                          ))}
                        </select>
                        {selected && !selected.hasValidityRule && (
                          <div className="text-[10px] text-amber-600">Recipe นี้ไม่มี Validity Rule (Production, Preference 1) — EBS จะไม่สร้าง Batch</div>
                        )}
                        {selected && selected.lineType !== 1 && (
                          <div className="text-[10px] text-amber-600">สินค้านี้ไม่ใช่ผลผลิตหลักใน Recipe นี้</div>
                        )}
                      </div>
                    )}
                  </td>
                  <td className="px-3 py-2">{statusCell(it)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {showHistory && (
        <div className="border-t border-slate-200 bg-slate-50/60 p-4 space-y-3">
          {history.length === 0 && <p className="text-xs text-slate-400">ยังไม่มีการเปิด Batch ในวันนี้</p>}
          {history.map((h) => (
            <div key={h.id} className="bg-white border border-slate-200 rounded-lg p-3 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <span className="font-semibold text-slate-800">{h.batchName}</span>
                  <span className={`ml-2 px-1.5 py-0.5 rounded text-[10px] font-semibold ${h.status === 'DONE' ? 'bg-emerald-50 text-emerald-700' : h.status === 'PARTIAL' ? 'bg-amber-50 text-amber-700' : h.status === 'SENDING' ? 'bg-slate-100 text-slate-600' : 'bg-rose-50 text-rose-700'}`}>{h.status}</span>
                  <span className="ml-2 text-slate-500">{format(new Date(h.createdAt), 'dd/MM/yyyy HH:mm')} · {h.requestedByName || '-'}</span>
                </div>
                {canSend && h.lines.some((l) => l.status === 'PENDING') && (
                  <button onClick={() => refreshRequest(h.id)} className="text-primary underline">ตรวจสถานะจาก Oracle</button>
                )}
              </div>
              <ul className="mt-2 space-y-0.5 text-slate-600">
                {h.lines.map((l) => (
                  <li key={l.itemCode}>
                    {l.itemCode} · Recipe {l.recipeNo} v{l.recipeVersion} · {l.status}
                    {l.batchNo && <> · Batch No <b className="text-emerald-700">{l.batchNo}</b></>}
                    {l.errorMsg ? ` · ${l.errorMsg}` : ''}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}

      {showConfirm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 backdrop-blur-sm p-4">
          <div className="bg-white rounded-xl shadow-xl w-full max-w-lg overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between">
              <h3 className="font-bold text-slate-800">ยืนยันเปิด Batch ใน Oracle EBS</h3>
              <button onClick={() => setShowConfirm(false)} disabled={isSending} className="text-slate-400 hover:text-slate-600"><X size={18} /></button>
            </div>
            <div className="p-5 space-y-3 text-sm">
              <p className="text-slate-600">
                Part <b>{partName}</b> · วันที่ <b>{format(currentDay, 'dd/MM/yyyy')}</b> · {toSend.length} สินค้า ·{' '}
                {new Set(toSend.map((it) => recipeFor(it))).size} Recipe (= จำนวน Batch)
              </p>
              <ul className="max-h-60 overflow-y-auto border border-slate-200 rounded-lg divide-y divide-slate-100 text-xs">
                {toSend.map((it) => {
                  const [no, ver] = (recipeFor(it) || '|').split('|');
                  return (
                    <li key={it.itemCode} className="px-3 py-2 flex justify-between gap-2">
                      <span><b>{it.itemCode}</b> {it.itemName}</span>
                      <span className="text-slate-500 whitespace-nowrap">{no} v{ver}</span>
                    </li>
                  );
                })}
              </ul>
              <p className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-lg p-2">
                Batch จะถูกสร้างใน EBS จริงและยกเลิกจากระบบนี้ไม่ได้ · แต่ละสินค้าเปิดได้ 1 Batch ต่อวัน
              </p>
            </div>
            <div className="px-5 py-3 border-t border-slate-100 bg-slate-50 flex justify-end gap-2">
              <button onClick={() => setShowConfirm(false)} disabled={isSending} className="px-4 py-2 text-sm bg-white border border-slate-200 rounded-lg">ยกเลิก</button>
              <button onClick={send} disabled={isSending} className="px-4 py-2 text-sm bg-primary text-white rounded-lg flex items-center gap-2 disabled:opacity-50">
                {isSending ? <RefreshCw size={14} className="animate-spin" /> : <Send size={14} />} ยืนยันเปิด Batch
              </button>
            </div>
          </div>
        </div>
      )}
      {result && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 backdrop-blur-sm p-4">
          <div className="bg-white rounded-xl shadow-xl w-full max-w-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between">
              <div>
                <h3 className="font-bold text-slate-800">
                  {result.status === 'DONE' ? 'เปิด Batch สำเร็จ' : result.status === 'PARTIAL' ? 'เปิด Batch สำเร็จบางรายการ' : result.status === 'FAILED' ? 'เปิด Batch ไม่สำเร็จ' : 'ผลการเปิด Batch'}
                </h3>
                <p className="text-[11px] text-slate-500">อ้างอิงการส่ง: {result.batchName}</p>
              </div>
              <button onClick={() => setResult(null)} className="text-slate-400 hover:text-slate-600"><X size={18} /></button>
            </div>
            <div className="p-5">
              <table className="w-full text-xs border border-slate-200 rounded-lg overflow-hidden">
                <thead className="bg-slate-50 text-slate-500">
                  <tr>
                    <th className="px-3 py-2 text-left font-medium">Item</th>
                    <th className="px-3 py-2 text-left font-medium">Recipe</th>
                    <th className="px-3 py-2 text-left font-medium">Batch No</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {result.lines.map((l) => (
                    <tr key={l.itemCode}>
                      <td className="px-3 py-2">
                        <div className="font-semibold text-slate-800">{l.itemCode}</div>
                        {l.itemName && <div className="text-[10px] text-slate-500">{l.itemName}</div>}
                      </td>
                      <td className="px-3 py-2 text-slate-600 whitespace-nowrap">{l.recipeNo} v{l.recipeVersion}</td>
                      <td className="px-3 py-2">
                        {l.status === 'SUCCESS' ? (
                          <span className="inline-flex items-center gap-1 text-sm font-bold text-emerald-700 select-all">
                            <CheckCircle2 size={14} /> {l.batchNo || 'เปิดแล้ว (ยังไม่ได้เลข)'}
                          </span>
                        ) : l.status === 'PENDING' ? (
                          <span className="inline-flex items-center gap-1 font-semibold text-amber-700"><Clock size={13} /> กำลังรอผล</span>
                        ) : (
                          <span className="inline-flex items-center gap-1 font-semibold text-rose-700"><AlertTriangle size={13} /> ไม่สำเร็จ</span>
                        )}
                        {l.errorMsg && <div className="text-[10px] text-slate-500 mt-0.5 whitespace-normal">{l.errorMsg}</div>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="px-5 py-3 border-t border-slate-100 bg-slate-50 flex justify-end">
              <button onClick={() => setResult(null)} className="px-4 py-2 text-sm bg-primary text-white rounded-lg">ปิด</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
