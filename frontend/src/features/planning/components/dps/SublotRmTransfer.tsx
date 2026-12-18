"use client";

import React, { useState } from 'react';
import { ArrowDownToLine, ArrowUpFromLine, Plus, Trash2, Pencil, Check, X, Shuffle } from 'lucide-react';
import {
  CrossDayInfo,
  IncomingRow,
  incomingForSublot,
  incomingSourceLabel,
  isToPartDest,
  NEXT_DAY,
  outgoingDestLabel,
  PREVIOUS_DAY,
  shortDate,
  TO_PART_PREFIX,
  sublotPosition,
  TransferRow,
} from '@/features/planning/utils/rmTransfers';

/** A row as saved: one movement from a source sublot to a destination */
export interface TransferRowInput {
  type: 'IN' | 'OUT';
  rmSize: string;
  qty: number;
  sourceDest: string;
}

interface Draft {
  rmSize: string;
  qty: string;
  sourceDest: string;
}

const AUTO_CONFIRM =
  'รายการนี้มาจาก Auto Transfer (เนื้อเหลือ)\n' +
  'ถ้าแก้หรือลบ รายการ Auto ทั้งหมดของวันนั้นจะเปลี่ยนเป็นรายการปกติ และระบบจะไม่คำนวณทับอีก\n' +
  '(กด "ส่งเนื้อเหลือไปวันถัดไป" ได้อีกครั้งเพื่อส่งเฉพาะเนื้อที่ยังเหลือ)\n\nต้องการทำต่อหรือไม่?';

const partConfirm = (child: string) =>
  `รายการนี้มาจาก Auto (RM ที่ส่งให้ ${child} ผ่าน Toridas)\n` +
  `ถ้าแก้หรือลบ รายการ Auto ทั้งหมดของวันนี้ (รวมรายการส่งให้ ${child}) จะเปลี่ยนเป็นรายการปกติ และระบบจะไม่คำนวณทับอีก\n` +
  `DPS ${child} จะได้ RM ตามรายการส่งให้ ${child} ที่เหลืออยู่ทันที (ลบหมด = ${child} ไม่ได้ RM วันนี้)\n\nต้องการทำต่อหรือไม่?`;

// Same columns on both sides so Incoming and Outgoing rows line up: RM Size | Qty | Date · Sublot | actions
const ROW_GRID = 'grid grid-cols-[minmax(0,1fr)_6rem_minmax(0,1.4fr)_4.5rem] items-center gap-2';
const FIELD = 'w-full min-w-0 text-sm border border-slate-200 rounded p-1.5 bg-white';
const READ = 'w-full min-w-0 truncate text-sm px-1.5 py-1.5';
const kg = (n: number) => Number(n || 0).toLocaleString(undefined, { maximumFractionDigits: 2 });

function ColumnHeader({ placeLabel }: { placeLabel: string }) {
  return (
    <div className={`${ROW_GRID} px-2 pb-1 text-[11px] font-semibold uppercase tracking-wide text-slate-400`}>
      <span>RM Size</span>
      <span className="text-right">Qty (kg)</span>
      <span>{placeLabel}</span>
      <span />
    </div>
  );
}

function EmptyRows({ text }: { text: string }) {
  return (
    <div className="text-center py-6 bg-slate-50 rounded-lg border border-dashed border-slate-200">
      <p className="text-sm text-slate-400 font-medium">{text}</p>
    </div>
  );
}

function Note({ children, tone = 'slate' }: { children: React.ReactNode; tone?: 'slate' | 'emerald' }) {
  return (
    <p
      className={`text-xs rounded px-2 py-1 ${
        tone === 'emerald' ? 'text-emerald-700 bg-emerald-50 border border-emerald-100' : 'text-slate-500'
      }`}
    >
      {children}
    </p>
  );
}

function IconButton({
  onClick, title, tone, children, disabled,
}: { onClick: () => void; title: string; tone: 'edit' | 'delete' | 'ok' | 'cancel'; children: React.ReactNode; disabled?: boolean }) {
  const cls = {
    edit: 'text-slate-400 hover:text-primary hover:bg-primary/10',
    delete: 'text-red-400 hover:text-red-600 hover:bg-red-50',
    ok: 'text-emerald-600 hover:bg-emerald-50',
    cancel: 'text-slate-400 hover:bg-slate-100',
  }[tone];
  return (
    <button type="button" onClick={onClick} title={title} disabled={disabled} className={`p-1 rounded transition-colors disabled:opacity-40 ${cls}`}>
      {children}
    </button>
  );
}

export default function SublotRmTransfer({
  sublot,
  allSublots,
  rmSizes = ['<40g', '40-45g', '45-50g', '50-55g', '55-60g', '60-65g', '65-70g', '>70g'],
  transfers = [],
  allTransfers = {},
  crossDay = null,
  planDate,
  onCreate,
  onUpdate,
  onDelete,
  isBusy = false,
  onAutoTransfer,
  onClearAutoTransfer,
  isAutoTransferring = false,
  hasAutoTransfers = false,
  readOnly = false,
}: {
  sublot: string;
  allSublots: string[];
  rmSizes?: string[];
  /** Saved rows of this sublot */
  transfers?: TransferRow[];
  /** Saved rows of every sublot of the day (incoming rows come from the other sublots) */
  allTransfers?: Record<string, TransferRow[]>;
  /** RM carried in from / sent to the neighbouring production days */
  crossDay?: CrossDayInfo | null;
  /** Date of the DPS day (yyyy-MM-dd), shown with the sublot of each row */
  planDate?: string;
  /** Row CRUD, saved right away; resolve true when it worked */
  onCreate?: (row: TransferRowInput) => Promise<boolean>;
  onUpdate?: (id: string, row: Partial<TransferRowInput>) => Promise<boolean>;
  onDelete?: (id: string) => Promise<boolean>;
  isBusy?: boolean;
  /** Auto Transfer: send the RM left after allocation to the next production day */
  onAutoTransfer?: () => void;
  onClearAutoTransfer?: () => void;
  isAutoTransferring?: boolean;
  /** The day already has Auto Transfer rows */
  hasAutoTransfers?: boolean;
  /** No DPS.EDIT permission: view only */
  readOnly?: boolean;
}) {
  const { first, isFirst: isFirstSublot, isLast: isLastSublot } = sublotPosition(sublot, allSublots, crossDay);
  const carryIn = isFirstSublot ? crossDay?.carryIn ?? [] : [];
  const hasCarryIn = carryIn.length > 0;
  const otherSublots = allSublots.filter(s => s !== sublot).map(s => `Sublot ${s}`);
  // RM can also go to child parts through Toridas (internal sublots only)
  const partDests = sublot.startsWith('EXT-') ? [] : (crossDay?.childParts ?? []).map(p => `${TO_PART_PREFIX}${p}`);
  const sublotDests = isLastSublot ? [NEXT_DAY] : otherSublots;
  const canEdit = !readOnly && !isBusy && !!onUpdate;

  // Only the last sublot sends to the next day; the others send to sublots of the same day
  const nextSublot = allSublots[allSublots.indexOf(sublot) + 1];
  const defaultOutgoingDest = isLastSublot ? NEXT_DAY : (nextSublot ? `Sublot ${nextSublot}` : otherSublots[0]);
  const canAddOutgoing = isLastSublot || otherSublots.length > 0 || partDests.length > 0;

  // Which row is being edited ("in:<id>", "out:<id>", "new:IN", "new:OUT") and its values
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft>({ rmSize: '', qty: '', sourceDest: '' });

  const sizeOptions = (current?: string) => [...new Set([...rmSizes, ...(current ? [current] : [])])];

  const startEdit = (key: string, values: Draft, isAuto: boolean, confirmText = AUTO_CONFIRM) => {
    if (isAuto && !window.confirm(confirmText)) return;
    setEditing(key);
    setDraft(values);
  };
  const cancelEdit = () => setEditing(null);

  const parsedQty = () => {
    const qty = Number(draft.qty);
    return Number.isFinite(qty) && qty > 0 ? Number(qty.toFixed(2)) : null;
  };

  const saveDraft = async (save: (qty: number) => Promise<boolean>) => {
    const qty = parsedQty();
    if (qty === null) {
      window.alert('จำนวน (kg) ต้องมากกว่า 0');
      return;
    }
    if (await save(qty)) setEditing(null);
  };

  const remove = async (id: string, isAuto: boolean, label: string, confirmText = AUTO_CONFIRM) => {
    if (!onDelete) return;
    if (isAuto ? !window.confirm(confirmText) : !window.confirm(`ลบรายการ ${label}?`)) return;
    await onDelete(id);
  };

  const incomingTransfers = incomingForSublot(sublot, transfers, allTransfers, allSublots, crossDay);
  const outgoingTransfers = transfers.filter(t => t.type === 'OUT');

  // ── Incoming ──
  const renderIncoming = (t: IncomingRow) => {
    const key = `in:${t.id}`;
    const source = incomingSourceLabel(t, planDate, crossDay);
    const isEditing = editing === key;
    const recordId = t.sourceId || t.id;
    const isAutoRecord = !!t.sourceAuto;
    return (
      <div
        key={t.id}
        className={`${ROW_GRID} p-2 rounded-lg border ${
          isEditing ? 'bg-white border-primary/40 ring-1 ring-primary/20'
            : t.notCounted ? 'bg-amber-50 border-amber-200 opacity-70'
            : isAutoRecord ? 'bg-violet-50 border-violet-200' : 'bg-slate-50 border-slate-200'
        }`}
        title={t.notCounted ? 'Not counted: replaced by the RM carried in from the previous production day' : undefined}
      >
        {isEditing ? (
          <>
            <select value={draft.rmSize} onChange={e => setDraft({ ...draft, rmSize: e.target.value })} className={FIELD}>
              {sizeOptions(draft.rmSize).map(s => <option key={s} value={s}>{s}</option>)}
            </select>
            <input type="number" min={0} step="0.01" value={draft.qty} autoFocus
              onChange={e => setDraft({ ...draft, qty: e.target.value })}
              onKeyDown={e => { if (e.key === 'Enter') void saveDraft(qty => onUpdate!(recordId, { rmSize: draft.rmSize, qty })); if (e.key === 'Escape') cancelEdit(); }}
              className={`${FIELD} text-right font-medium text-emerald-700`} />
            <div className={`${READ} text-slate-600`} title={source}>{source}</div>
            <div className="flex justify-end gap-0.5">
              <IconButton tone="ok" title="บันทึก" disabled={isBusy} onClick={() => void saveDraft(qty => onUpdate!(recordId, { rmSize: draft.rmSize, qty }))}><Check size={15} /></IconButton>
              <IconButton tone="cancel" title="ยกเลิก" onClick={cancelEdit}><X size={15} /></IconButton>
            </div>
          </>
        ) : (
          <>
            <div className={`${READ} text-slate-700`}>{t.rmSize}</div>
            <div className={`${READ} text-right font-medium ${t.notCounted ? 'line-through text-slate-400' : 'text-emerald-700'}`}>{kg(t.qty)}</div>
            <div className={`${READ} text-slate-600`} title={source}>{t.notCounted ? `${source} (not counted)` : source}</div>
            <div className="flex justify-end items-center gap-0.5">
              {isAutoRecord && <span className="px-1 py-0.5 rounded text-[10px] font-semibold bg-violet-100 text-violet-700">Auto</span>}
              {canEdit && (
                <>
                  <IconButton tone="edit" title={t.isAuto ? 'แก้ที่ต้นทาง (มีผลทั้งต้นทางและปลายทาง)' : 'แก้ไข'}
                    onClick={() => startEdit(key, { rmSize: t.rmSize, qty: String(t.qty), sourceDest: t.sourceDest }, isAutoRecord)}>
                    <Pencil size={13} />
                  </IconButton>
                  <IconButton tone="delete" title="ลบ (มีผลทั้งต้นทางและปลายทาง)" onClick={() => void remove(recordId, isAutoRecord, `${t.rmSize} ${kg(t.qty)} kg จาก ${source}`)}>
                    <Trash2 size={13} />
                  </IconButton>
                </>
              )}
            </div>
          </>
        )}
      </div>
    );
  };

  // ── Outgoing ──
  const renderOutgoing = (t: TransferRow) => {
    const key = `out:${t.id}`;
    const isEditing = editing === key;
    const isAutoRow = !!t.autoLeftover;
    const isPartRow = isToPartDest(t.sourceDest);
    const childName = isPartRow ? t.sourceDest.slice(TO_PART_PREFIX.length) : '';
    const confirmText = isPartRow ? partConfirm(childName) : AUTO_CONFIRM;
    // An old row may still send a middle sublot to Next Day: show it so it can be fixed
    const invalidNextDay = t.sourceDest === NEXT_DAY && !isLastSublot;
    // A row to a child part stays a row to a child part (and the other way round)
    const destinations = isPartRow ? partDests : sublotDests;
    const dest = outgoingDestLabel(t.sourceDest, planDate, crossDay);
    return (
      <div
        key={t.id}
        className={`${ROW_GRID} p-2 rounded-lg border ${
          isEditing ? 'bg-white border-primary/40 ring-1 ring-primary/20'
            : invalidNextDay ? 'bg-red-50 border-red-200'
            : isPartRow ? 'bg-teal-50 border-teal-200'
            : isAutoRow ? 'bg-violet-50 border-violet-200' : 'bg-slate-50 border-slate-200'
        }`}
        title={invalidNextDay ? 'Only the last sublot can send RM to the next day'
          : isPartRow ? `RM ที่ส่งให้ ${childName} ผ่าน Toridas — DPS ${childName} ได้ RM ตามรายการเหล่านี้${isAutoRow ? ' (คำนวณโดย Auto)' : ''}`
          : isAutoRow ? 'Auto Transfer (leftover RM)' : undefined}
      >
        {isEditing ? (
          <>
            <select value={draft.rmSize} onChange={e => setDraft({ ...draft, rmSize: e.target.value })} className={FIELD}>
              {sizeOptions(draft.rmSize).map(s => <option key={s} value={s}>{s}</option>)}
            </select>
            <input type="number" min={0} step="0.01" value={draft.qty} autoFocus
              onChange={e => setDraft({ ...draft, qty: e.target.value })}
              onKeyDown={e => { if (e.key === 'Enter') void saveDraft(qty => onUpdate!(t.id, { rmSize: draft.rmSize, qty, sourceDest: draft.sourceDest })); if (e.key === 'Escape') cancelEdit(); }}
              className={`${FIELD} text-right font-medium text-blue-700`} />
            <select value={draft.sourceDest} onChange={e => setDraft({ ...draft, sourceDest: e.target.value })} className={FIELD}>
              {[...new Set([...destinations, draft.sourceDest])].map(d => (
                <option key={d} value={d}>{outgoingDestLabel(d, planDate, crossDay)}</option>
              ))}
            </select>
            <div className="flex justify-end gap-0.5">
              <IconButton tone="ok" title="บันทึก" disabled={isBusy} onClick={() => void saveDraft(qty => onUpdate!(t.id, { rmSize: draft.rmSize, qty, sourceDest: draft.sourceDest }))}><Check size={15} /></IconButton>
              <IconButton tone="cancel" title="ยกเลิก" onClick={cancelEdit}><X size={15} /></IconButton>
            </div>
          </>
        ) : (
          <>
            <div className={`${READ} text-slate-700`}>{t.rmSize}</div>
            <div className={`${READ} text-right font-medium text-blue-700`}>{kg(t.qty)}</div>
            <div className={`${READ} ${invalidNextDay ? 'text-red-700' : 'text-slate-600'}`} title={dest}>{dest}</div>
            <div className="flex justify-end items-center gap-0.5">
              {isPartRow && <span className="px-1 py-0.5 rounded text-[10px] font-semibold bg-teal-100 text-teal-700">{isAutoRow ? 'Auto' : childName}</span>}
              {isAutoRow && !isPartRow && <span className="px-1 py-0.5 rounded text-[10px] font-semibold bg-violet-100 text-violet-700">Auto</span>}
              {canEdit && (
                <>
                  <IconButton tone="edit" title="แก้ไข (มีผลทั้งต้นทางและปลายทาง)"
                    onClick={() => startEdit(key, { rmSize: t.rmSize, qty: String(t.qty), sourceDest: invalidNextDay ? (otherSublots[0] ?? t.sourceDest) : t.sourceDest }, isAutoRow, confirmText)}>
                    <Pencil size={13} />
                  </IconButton>
                  <IconButton tone="delete" title="ลบ (มีผลทั้งต้นทางและปลายทาง)" onClick={() => void remove(t.id, isAutoRow, `${t.rmSize} ${kg(t.qty)} kg ไป ${dest}`, confirmText)}>
                    <Trash2 size={13} />
                  </IconButton>
                </>
              )}
            </div>
          </>
        )}
      </div>
    );
  };

  // ── New row (bottom of a list) ──
  const renderNewRow = (type: 'IN' | 'OUT') => {
    if (editing !== `new:${type}`) return null;
    const save = () => void saveDraft(qty => onCreate!({ type, rmSize: draft.rmSize, qty, sourceDest: draft.sourceDest }));
    return (
      <div className={`${ROW_GRID} p-2 rounded-lg border bg-white border-primary/40 ring-1 ring-primary/20`}>
        <select value={draft.rmSize} onChange={e => setDraft({ ...draft, rmSize: e.target.value })} className={FIELD}>
          {sizeOptions().map(s => <option key={s} value={s}>{s}</option>)}
        </select>
        <input type="number" min={0} step="0.01" value={draft.qty} autoFocus placeholder="kg"
          onChange={e => setDraft({ ...draft, qty: e.target.value })}
          onKeyDown={e => { if (e.key === 'Enter') save(); if (e.key === 'Escape') cancelEdit(); }}
          className={`${FIELD} text-right font-medium ${type === 'IN' ? 'text-emerald-700' : 'text-blue-700'}`} />
        {type === 'IN' ? (
          <div className={`${READ} text-slate-600`}>
            {incomingSourceLabel({ id: '', type: 'IN', rmSize: '', qty: 0, sourceDest: PREVIOUS_DAY }, planDate, crossDay)}
          </div>
        ) : (
          <select value={draft.sourceDest} onChange={e => setDraft({ ...draft, sourceDest: e.target.value })} className={FIELD}>
            {[...sublotDests, ...partDests].map(d => (
              <option key={d} value={d}>{outgoingDestLabel(d, planDate, crossDay)}</option>
            ))}
          </select>
        )}
        <div className="flex justify-end gap-0.5">
          <IconButton tone="ok" title="บันทึก" disabled={isBusy} onClick={save}><Check size={15} /></IconButton>
          <IconButton tone="cancel" title="ยกเลิก" onClick={cancelEdit}><X size={15} /></IconButton>
        </div>
      </div>
    );
  };

  const startNew = (type: 'IN' | 'OUT') => {
    setEditing(`new:${type}`);
    setDraft({ rmSize: rmSizes[0] ?? '', qty: '', sourceDest: type === 'IN' ? PREVIOUS_DAY : defaultOutgoingDest ?? '' });
  };

  const canCreate = !readOnly && !isBusy && !!onCreate;

  return (
    <div className="bg-white border border-slate-200 rounded-xl overflow-hidden mt-6">
      <div className="flex items-center justify-between p-4 border-b border-slate-100 bg-slate-50/50">
        <div>
          <h3 className="font-bold text-slate-800">RM Transfer (Sublot {sublot})</h3>
          <p className="text-xs text-slate-500 mt-1">
            เพิ่ม / แก้ / ลบ แล้วบันทึกทันที — มีผลทั้ง Sublot ต้นทางและปลายทาง (รวมวันผลิตถัดไป). RM ข้ามวันได้เฉพาะจาก
            Sublot สุดท้ายไป Sublot แรกของวันผลิตถัดไป
          </p>
        </div>
        {!readOnly && (
          <div className="flex items-center gap-2 shrink-0">
            {hasAutoTransfers && onClearAutoTransfer && (
              <button
                onClick={onClearAutoTransfer}
                disabled={isBusy || isAutoTransferring}
                className="px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50 disabled:opacity-50"
                title="Remove the Auto Transfer rows of this day (manual rows stay)"
              >
                Clear Auto
              </button>
            )}
            {onAutoTransfer && (
              <button
                onClick={onAutoTransfer}
                disabled={isBusy || isAutoTransferring}
                className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-violet-200 bg-violet-50 text-violet-700 hover:bg-violet-100 disabled:opacity-50"
                title="Send the RM left after the saved allocations to the next production day (via the last sublot)"
              >
                <Shuffle size={14} />
                {isAutoTransferring ? 'Working...' : 'ส่งเนื้อเหลือไปวันถัดไป'}
              </button>
            )}
          </div>
        )}
      </div>

      <div className="flex flex-col lg:flex-row divide-y lg:divide-y-0 lg:divide-x divide-slate-100">
        {/* INCOMING SECTION */}
        <div className="flex-1 min-w-0 p-4">
          <div className="flex items-center justify-between mb-3 h-7">
            <h4 className="text-sm font-bold text-emerald-700 flex items-center gap-2">
              <div className="p-1 bg-emerald-100 rounded">
                <ArrowDownToLine size={14} />
              </div>
              RM Received (Incoming)
            </h4>
            {canCreate && isFirstSublot && !hasCarryIn && (
              <button
                onClick={() => startNew('IN')}
                className="p-1 text-emerald-600 hover:bg-emerald-50 rounded transition-colors"
                title="Add RM received from the previous day"
              >
                <Plus size={16} />
              </button>
            )}
          </div>

          <ColumnHeader placeLabel="From (Date · Sublot)" />

          {incomingTransfers.length === 0 && editing !== 'new:IN' ? (
            <EmptyRows text="No incoming RM" />
          ) : (
            <div className="space-y-2">
              {incomingTransfers.map(renderIncoming)}
              {renderNewRow('IN')}
            </div>
          )}

          <div className="mt-3 space-y-1">
            {hasCarryIn && (
              <Note tone="emerald">
                RM sent to &quot;Next Day&quot; on {shortDate(crossDay?.previousDate)} arrives here automatically.
              </Note>
            )}
            {isFirstSublot && !hasCarryIn && crossDay?.previousDate && (
              <Note>
                Nothing was sent to &quot;Next Day&quot; on the previous production day ({shortDate(crossDay.previousDate)}).
                Add RM received from the previous day manually if needed.
              </Note>
            )}
            {!isFirstSublot && first && <Note>RM from the previous day arrives on Sublot {first} only.</Note>}
          </div>
        </div>

        {/* OUTGOING SECTION */}
        <div className="flex-1 min-w-0 p-4">
          <div className="flex items-center justify-between mb-3 h-7">
            <h4 className="text-sm font-bold text-blue-700 flex items-center gap-2">
              <div className="p-1 bg-blue-100 rounded">
                <ArrowUpFromLine size={14} />
              </div>
              RM Transferred (Outgoing)
            </h4>
            {canCreate && canAddOutgoing && (
              <button
                onClick={() => startNew('OUT')}
                className="p-1 text-blue-600 hover:bg-blue-50 rounded transition-colors"
                title="Add Outgoing RM"
              >
                <Plus size={16} />
              </button>
            )}
          </div>

          <ColumnHeader placeLabel="To (Date · Sublot)" />

          {outgoingTransfers.length === 0 && editing !== 'new:OUT' ? (
            <EmptyRows text="No outgoing RM" />
          ) : (
            <div className="space-y-2">
              {outgoingTransfers.map(renderOutgoing)}
              {renderNewRow('OUT')}
            </div>
          )}

          <div className="mt-3 space-y-1">
            {isLastSublot && (
              <Note>
                {crossDay?.nextDate
                  ? <>&quot;Next Day&quot; arrives on {outgoingDestLabel(NEXT_DAY, planDate, crossDay)} (first sublot of the next production day).</>
                  : <>No next production day with supply yet — RM sent to &quot;Next Day&quot; arrives once that day has supply.</>}
              </Note>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
