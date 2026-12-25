"use client";

import React from 'react';
import { Workflow, RotateCcw } from 'lucide-react';

/**
 * Co-/By-products of a main product. RM and items come from the Flow Board (read only);
 * only the % can be changed per main product.
 */
export interface EditOutput {
  key: string;
  sourceNodeId: string;
  rmNodeId: string;
  rmName: string;
  outputType: 'coproduct' | 'byproduct';
  boardYield: number;
  /** null = use the board value */
  yieldPercent: number | null;
  items: string[];
}

export interface EditGroup {
  sourceNodeId: string;
  sourceName: string;
  sourceKind: 'PROCESS' | 'MACHINE';
  outputs: EditOutput[];
}

export interface OutputsState {
  boardName: string | null;
  groups: EditGroup[];
  itemDescs: Record<string, string>;
}

/** API response -> page state (board RM with items only) */
export function toOutputsState(data: any): OutputsState {
  let n = 0;
  return {
    boardName: data?.boardName ?? null,
    itemDescs: data?.itemDescs || {},
    groups: (data?.groups || [])
      .map((g: any) => ({
        sourceNodeId: g.sourceNodeId,
        sourceName: g.sourceName,
        sourceKind: g.sourceKind,
        outputs: (g.outputs || [])
          .filter((o: any) => o.rmNodeId && (o.boardItems || []).length > 0)
          .map((o: any) => ({
            key: `o${n++}`,
            sourceNodeId: g.sourceNodeId,
            rmNodeId: o.rmNodeId,
            rmName: o.rmName,
            outputType: o.outputType,
            boardYield: Number(o.boardYield) || 0,
            yieldPercent: o.yieldOverridden ? o.yieldPercent : null,
            items: o.boardItems || [],
          })),
      }))
      .filter((g: EditGroup) => g.outputs.length > 0),
  };
}

/** Page state -> API payload */
export function toOutputsPayload(state: OutputsState) {
  return state.groups.flatMap(g =>
    g.outputs.map(o => ({
      sourceNodeId: o.sourceNodeId,
      rmNodeId: o.rmNodeId,
      yieldPercent: o.yieldPercent === o.boardYield ? null : o.yieldPercent,
    })),
  );
}

interface Props {
  state: OutputsState | null;
  loading: boolean;
  onChange: (next: OutputsState) => void;
}

export function OutputRulesSection({ state, loading, onChange }: Props) {
  const setYield = (key: string, yieldPercent: number | null) => {
    if (!state) return;
    onChange({
      ...state,
      groups: state.groups.map(g => ({
        ...g,
        outputs: g.outputs.map(o => (o.key === key ? { ...o, yieldPercent } : o)),
      })),
    });
  };

  return (
    <div className="space-y-4 pt-4 border-t border-border">
      <div>
        <h4 className="text-sm font-bold text-slate-900 uppercase tracking-wide flex items-center gap-2">
          <Workflow className="h-4 w-4 text-primary" />
          <span>Co-Product / By-Product</span>
        </h4>
        <p className="text-xs text-muted-foreground mt-0.5">
          ปริมาณที่ได้ = RM ที่ใช้ผลิตสินค้านี้ × % Yield ของ RM นั้น — Item ที่อยู่ใน RM เดียวกันแบ่งกันใช้
          {state?.boardName ? <> · RM และ Item ตาม Flow Board <b>{state.boardName}</b> แก้ได้เฉพาะ % (ค่าที่ไม่แก้ใช้ตามบอร์ดอัตโนมัติ)</> : null}
        </p>
      </div>

      {loading ? (
        <div className="text-xs text-muted-foreground py-4 text-center">กำลังโหลด...</div>
      ) : !state || state.groups.length === 0 ? (
        <div className="text-xs text-slate-400 italic py-4 text-center border border-dashed border-slate-200 rounded-lg">
          สินค้านี้ไม่มี Co/By-product ใน Flow Board ของ Part นี้
        </div>
      ) : (
        state.groups.map(g => (
          <div key={g.sourceNodeId} className="border border-slate-200 rounded-lg overflow-hidden bg-white shadow-sm">
            <div className="px-3 py-2 bg-slate-50 border-b border-slate-200 text-xs font-bold text-slate-800">
              <span className="text-slate-500 font-semibold mr-1">
                {g.sourceKind === 'MACHINE' ? 'เครื่องจักร:' : 'Process:'}
              </span>
              {g.sourceName}
            </div>
            <table className="w-full text-xs">
              <thead className="bg-slate-100 text-slate-700 font-bold border-b border-slate-200">
                <tr>
                  <th className="py-2 px-3 text-left w-44">RM</th>
                  <th className="py-2 px-3 text-left w-28">ประเภท</th>
                  <th className="py-2 px-3 text-right w-20">บอร์ด</th>
                  <th className="py-2 px-3 text-right w-40">% ใช้จริง</th>
                  <th className="py-2 px-3 text-left">Item</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {g.outputs.map(o => {
                  const edited = o.yieldPercent !== null && o.yieldPercent !== o.boardYield;
                  return (
                    <tr key={o.key} className="hover:bg-slate-50">
                      <td className="py-2 px-3 align-top font-semibold text-slate-800">{o.rmName}</td>
                      <td className="py-2 px-3 align-top">
                        <span className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                          o.outputType === 'coproduct' ? 'bg-amber-50 text-amber-700' : 'bg-slate-100 text-slate-600'
                        }`}>
                          {o.outputType === 'coproduct' ? 'Co-Product' : 'By-Product'}
                        </span>
                      </td>
                      <td className="py-2 px-3 text-right align-top text-slate-500">{o.boardYield}%</td>
                      <td className="py-2 px-3 text-right align-top">
                        <div className="flex items-center justify-end gap-1">
                          <div className="relative w-20">
                            <input
                              type="number" step="0.01" min="0" max="100"
                              value={o.yieldPercent ?? o.boardYield}
                              onChange={e => setYield(o.key, e.target.value === '' ? null : Number(e.target.value))}
                              className={`w-full text-right py-1 pr-5 pl-1.5 border rounded font-semibold focus:ring-1 focus:ring-primary focus:outline-none ${
                                edited ? 'border-amber-400 bg-amber-50 text-amber-900' : 'border-slate-300 text-slate-800'
                              }`}
                            />
                            <span className="absolute right-1.5 top-1 text-slate-400">%</span>
                          </div>
                          {edited ? (
                            <button
                              type="button"
                              title="กลับไปใช้ค่าจาก Flow Board"
                              onClick={() => setYield(o.key, null)}
                              className="p-1 rounded text-slate-400 hover:text-primary hover:bg-primary/10"
                            >
                              <RotateCcw className="h-3.5 w-3.5" />
                            </button>
                          ) : (
                            <span className="w-[22px]" />
                          )}
                        </div>
                      </td>
                      <td className="py-2 px-3 align-top">
                        <div className="flex flex-wrap gap-1">
                          {o.items.map(code => (
                            <span
                              key={code}
                              title={state.itemDescs[code] || ''}
                              className="px-1.5 py-0.5 rounded border border-slate-200 bg-white text-[11px] font-medium text-slate-700"
                            >
                              {code}
                            </span>
                          ))}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ))
      )}
    </div>
  );
}
