import { Injectable } from '@nestjs/common';
import * as ExcelJS from 'exceljs';
import prisma from '../../lib/prisma';
import { DpsService } from './dps.service';
import {
  isExternalSublot,
  NEXT_DAY,
  PREVIOUS_DAY,
  withCarryIn,
} from './rmTransferRules';
import { calcDpsManpower, ManpowerRoleInput, packCount } from './dpsManpower';

/**
 * DPS Export Excel (one day of one part). Layout follows the old sun-planner export
 * (Shift Summary + Sublot Breakdown), the numbers come from the new system:
 * - shift / farm: daily chicken receiving of the sublot
 * - RM: DPS supply (Production Flow yield), RM transfers incl. cross-day, RM used = kg ÷ Product Spec yield
 * - Batch No: DPS Auto Create Batch (Oracle EBS)
 * - packs: ERP Item Master secondary UOM (kg per bag / carton)
 * - manpower: Manpower roles of the part with the DPS load of each shift
 */

const NO_SHIFT = '-';
const COLORS = {
  navy: 'FF1F497D',
  steel: 'FF4F81BD',
  soft: 'FF5B9BD5',
  shiftBand: 'FFDCE6F1',
  total: 'FFF2F2F2',
  manpower: 'FFE6F2FF',
  warn: 'FFFDE9E7',
};
const THIN: Partial<ExcelJS.Borders> = {
  top: { style: 'thin' },
  left: { style: 'thin' },
  bottom: { style: 'thin' },
  right: { style: 'thin' },
};
const FONT = 'Segoe UI';

type Align = 'left' | 'center' | 'right';
interface Column {
  header: string;
  width?: number;
  align?: Align;
  numFmt?: string;
}

const shiftLabel = (s: string) => (s === NO_SHIFT ? 'ไม่ระบุกะ' : `กะ ${s}`);
const sortShifts = (a: string, b: string) =>
  a === NO_SHIFT ? 1 : b === NO_SHIFT ? -1 : a.localeCompare(b);
const bySublot = (a: string, b: string) =>
  a.localeCompare(b, undefined, { numeric: true });
const round = (n: number, d = 2) => Number(n.toFixed(d));
const shortDate = (d: string | null | undefined) => {
  if (!d) return '';
  const [, m, day] = d.split('-');
  return `${day}/${m}`;
};
const at = (
  date: string | null | undefined,
  sublot: string | null | undefined,
  fallback: string,
) =>
  [shortDate(date), sublot ? `Sublot ${sublot}` : fallback]
    .filter(Boolean)
    .join(' · ');

// Same order line: SO + item, and line number when both sides have one
interface OrderLineKey {
  soNumber: string;
  itemCode: string;
  lineNumber?: string | null;
}
const sameOrderLine = (a: OrderLineKey, b: OrderLineKey) => {
  if (a.soNumber !== b.soNumber || a.itemCode !== b.itemCode) return false;
  const la = a.lineNumber || '-';
  const lb = b.lineNumber || '-';
  return la === '-' || lb === '-' || la === lb;
};

@Injectable()
export class DpsExportService {
  constructor(private readonly dps: DpsService) {}

  async exportDay(
    partName: string,
    dateStr: string,
  ): Promise<{ buffer: Buffer; fileName: string }> {
    const planDate = new Date(dateStr);
    const dayOfWeek = new Date(`${dateStr}T00:00:00Z`).getUTCDay();

    const [
      supplies,
      demands,
      savedTransfers,
      crossDay,
      resolver,
      batchLines,
      toridas,
      roleRows,
      machineRecs,
      overrides,
    ] = await Promise.all([
      this.dps.getSavedDpsSupply(partName, dateStr),
      prisma.dpsDemandTransaction.findMany({ where: { partName, planDate } }),
      prisma.dpsRmTransfer.findMany({
        where: { partName, planDate },
        orderBy: { createdAt: 'asc' },
      }),
      this.dps.getCrossDay(partName, dateStr),
      this.dps.loadRmSizeResolver(partName),
      prisma.dpsBatchRequestLine.findMany({
        where: { partName, planDate, status: 'SUCCESS' },
        orderBy: { createdAt: 'desc' },
      }),
      this.dps.getToridasOutputs(partName, dateStr),
      prisma.manpowerRole.findMany({
        where: { partName },
        orderBy: { orderIndex: 'asc' },
      }),
      prisma.dailyMachineRecord.findMany({
        where: { partName, date: planDate },
        include: { machine: true },
      }),
      prisma.dailyManpowerRecord.findMany({
        where: { partName, date: planDate },
      }),
    ]);

    const globalOrders = demands.filter((d) => d.sublot === 'GLOBAL');
    const allocations = demands
      .filter((d) => d.sublot !== 'GLOBAL' && Number(d.plannedQty) > 0)
      .sort(
        (a, b) =>
          bySublot(a.sublot, b.sublot) || a.itemCode.localeCompare(b.itemCode),
      );

    const itemCodes = Array.from(new Set(demands.map((d) => d.itemCode)));
    const [specs, erpItems] = await Promise.all([
      prisma.productSpec.findMany({
        where: { erpItemCode: { in: itemCodes } },
        select: {
          erpItemCode: true,
          itemCategory: true,
          yieldPercent: true,
          manSpeed: true,
        },
      }),
      prisma.erpItemMaster.findMany({
        where: { erpItemCode: { in: itemCodes } },
        select: {
          erpItemCode: true,
          erpItemDesc: true,
          erpSecondaryUom: true,
          erpConversionRate: true,
        },
      }),
    ]);
    const specMap = new Map(specs.map((s) => [s.erpItemCode, s]));
    const erpMap = new Map(erpItems.map((e) => [e.erpItemCode, e]));
    const batchNoOf = new Map<string, string>();
    for (const l of batchLines) {
      if (!batchNoOf.has(l.itemCode))
        batchNoOf.set(l.itemCode, l.batchNo || 'เปิดแล้ว (ยังไม่มีเลข)');
    }

    const supplyOf = new Map(supplies.map((s) => [s.sublot, s]));
    const shiftOf = (sublot: string) => supplyOf.get(sublot)?.shift || NO_SHIFT;
    const category = (d: { itemCategory: string | null; itemCode: string }) =>
      (
        d.itemCategory ||
        specMap.get(d.itemCode)?.itemCategory ||
        'product'
      ).toLowerCase();
    const yieldOf = (itemCode: string) =>
      Number(specMap.get(itemCode)?.yieldPercent) || 100;
    const descOf = (d: { itemCode: string; itemName?: string | null }) =>
      erpMap.get(d.itemCode)?.erpItemDesc || d.itemName || '-';
    const pack = (itemCode: string) => {
      const e = erpMap.get(itemCode);
      const kgPerPack =
        e?.erpSecondaryUom && e.erpConversionRate
          ? Number(e.erpConversionRate)
          : null;
      return { unit: kgPerPack ? e!.erpSecondaryUom! : '-', kgPerPack };
    };

    // ── RM per sublot ──
    const transfersBySublot: Record<string, typeof savedTransfers> = {};
    savedTransfers.forEach((t) => (transfersBySublot[t.sublot] ||= []).push(t));
    const effective = withCarryIn(transfersBySublot, crossDay);
    const rmIn: Record<string, number> = {};
    const rmOut: Record<string, number> = {};
    for (const [sublot, rows] of Object.entries(effective)) {
      for (const t of rows) {
        const qty = Number(t.qty || 0);
        if (t.type === 'IN') rmIn[sublot] = (rmIn[sublot] || 0) + qty;
        if (t.type === 'OUT') {
          rmOut[sublot] = (rmOut[sublot] || 0) + qty;
          const m = /^Sublot (.+)$/.exec(
            typeof t.sourceDest === 'string' ? t.sourceDest : '',
          );
          if (m) rmIn[m[1]] = (rmIn[m[1]] || 0) + qty;
        }
      }
    }
    const rmUsed: Record<string, number> = {};
    allocations.forEach((a) => {
      if (category(a) !== 'product') return; // co-/by-products come out of the same RM
      rmUsed[a.sublot] =
        (rmUsed[a.sublot] || 0) +
        Number(a.plannedQty) / (yieldOf(a.itemCode) / 100);
    });

    const shifts = Array.from(
      new Set(supplies.map((s) => s.shift || NO_SHIFT)),
    ).sort(sortShifts);

    // ── Manpower per shift ──
    const roles: ManpowerRoleInput[] = roleRows.map((r) => {
      let weekly: Record<number, number> | null = null;
      try {
        weekly = r.weeklyDefaults
          ? (JSON.parse(r.weeklyDefaults) as Record<number, number>)
          : null;
      } catch {
        weekly = null;
      }
      return {
        id: r.id,
        roleName: r.roleName,
        calculationType: r.calculationType,
        defaultWorkers: Number(r.defaultWorkers),
        weeklyDefaults: weekly,
        workingHoursPerShift: Number(r.workingHoursPerShift),
        shiftsCount: r.shiftsCount,
        machineType: r.machineType,
        standardSpeedKgHr: r.standardSpeedKgHr
          ? Number(r.standardSpeedKgHr)
          : null,
      };
    });
    const idleMachineTypes = new Set(
      machineRecs
        .filter((m) => Number(m.plannedLoadKg) <= 0 && !m.isOverridden)
        .map((m) => (m.machine?.machineType || '').toUpperCase()),
    );
    const run = toridas.runs[0];
    const manpower = calcDpsManpower({
      roles,
      shifts,
      runningShifts: shifts.filter(
        (sh) =>
          supplies.some(
            (s) => (s.shift || NO_SHIFT) === sh && s.supplyWeight > 0,
          ) || allocations.some((a) => shiftOf(a.sublot) === sh),
      ),
      lines: allocations
        .filter((a) => category(a) === 'product')
        .map((a) => ({
          shift: shiftOf(a.sublot),
          itemCode: a.itemCode,
          kg: Number(a.plannedQty),
        })),
      manSpeedByItem: new Map(
        specs
          .filter((s) => Number(s.manSpeed) > 0)
          .map((s) => [s.erpItemCode, Number(s.manSpeed)]),
      ),
      dayOfWeek,
      idleMachineTypes,
      toridas: run
        ? {
            shiftsNeeded: toridas.runs.reduce(
              (m, r) => Math.max(m, r.shiftsNeeded),
              0,
            ),
            workersNeeded: toridas.runs.reduce(
              (s, r) => s + r.workersNeeded,
              0,
            ),
          }
        : null,
    });
    const overrideOf = new Map(
      overrides
        .filter((o) => o.isOverridden)
        .map((o) => [o.roleId, Number(o.actualWorkers)]),
    );

    // ── Workbook ──
    const wb = new ExcelJS.Workbook();
    wb.creator = 'Sun Product Planner';
    wb.created = new Date();
    const thaiDate = planDate.toLocaleDateString('th-TH', {
      year: 'numeric',
      month: 'long',
      day: 'numeric',
      timeZone: 'UTC',
    });

    // Sheet 1: Shift summary
    const s1 = wb.addWorksheet('สรุปรายกะ');
    let row = this.title(
      s1,
      'รายงานสรุปผลผลิตรายกะ (Daily Shift Production Summary)',
      9,
      thaiDate,
      partName,
    );

    row = this.section(s1, row, '1. แผนความต้องการสินค้า (Demand Orders)');
    const orderRows = globalOrders.map((o) => {
      const demand = Number(o.plannedQty);
      const done = allocations
        .filter((a) => sameOrderLine(a, o))
        .reduce((s, a) => s + Number(a.plannedQty), 0);
      const status =
        done <= 0
          ? 'ยังไม่จัดสรร'
          : done + 0.01 < demand
            ? 'ไม่ครบ'
            : done > demand + 0.01
              ? 'เกิน'
              : 'ครบ';
      return [
        o.soNumber,
        o.lineNumber,
        o.itemCode,
        descOf(o),
        round(demand),
        round(done),
        round(demand - done),
        status,
      ];
    });
    row = this.table(
      s1,
      row,
      [
        { header: 'SO', align: 'center' },
        { header: 'Line', align: 'center' },
        { header: 'รหัสสินค้า', align: 'center' },
        { header: 'รายละเอียดสินค้า', align: 'left' },
        { header: 'ความต้องการ (kg)', align: 'right', numFmt: '#,##0.00' },
        { header: 'จัดสรรแล้ว (kg)', align: 'right', numFmt: '#,##0.00' },
        { header: 'คงเหลือ (kg)', align: 'right', numFmt: '#,##0.00' },
        { header: 'สถานะ', align: 'center' },
      ],
      orderRows,
      { emptyText: 'ไม่มี Demand ในวันนี้' },
    );

    row = this.section(s1, row + 1, '2. สรุปผลผลิตรายกะ (Production by Shift)');
    if (allocations.length === 0) {
      s1.getCell(`A${row}`).value = 'ไม่มีข้อมูลการจัดสรรผลผลิต';
      s1.getCell(`A${row}`).font = { name: FONT, italic: true };
      row += 2;
    }
    for (const shift of shifts) {
      const lines = allocations.filter((a) => shiftOf(a.sublot) === shift);
      if (lines.length === 0) continue;
      row = this.band(s1, row, shiftLabel(shift), 9);
      const byItem = new Map<
        string,
        { itemCode: string; desc: string; category: string; kg: number }
      >();
      lines.forEach((a) => {
        const e = byItem.get(a.itemCode) ?? {
          itemCode: a.itemCode,
          desc: descOf(a),
          category: category(a),
          kg: 0,
        };
        e.kg += Number(a.plannedQty);
        byItem.set(a.itemCode, e);
      });
      const items = Array.from(byItem.values()).sort((a, b) =>
        a.itemCode.localeCompare(b.itemCode),
      );
      const total = items.reduce((s, i) => s + i.kg, 0);
      row = this.table(
        s1,
        row,
        [
          { header: 'ลำดับ', align: 'center' },
          { header: 'รหัสสินค้า', align: 'center' },
          { header: 'รายละเอียดสินค้า', align: 'left' },
          { header: 'ประเภท', align: 'center' },
          { header: 'น้ำหนักผลิตรวม (kg)', align: 'right', numFmt: '#,##0.00' },
          { header: 'หน่วยแพ็ค', align: 'center' },
          { header: 'kg/แพ็ค', align: 'right', numFmt: '#,##0.###' },
          { header: 'จำนวนแพ็ค', align: 'right', numFmt: '#,##0' },
          { header: 'Batch No', align: 'center' },
        ],
        items.map((it, i) => {
          const p = pack(it.itemCode);
          return [
            i + 1,
            it.itemCode,
            it.desc,
            it.category,
            round(it.kg),
            p.unit,
            p.kgPerPack ?? '-',
            packCount(it.kg, p.kgPerPack) ?? '-',
            batchNoOf.get(it.itemCode) || '-',
          ];
        }),
        {
          totalRow: [
            `รวม${shiftLabel(shift)}`,
            '',
            '',
            '',
            round(total),
            '',
            '',
            '',
            '',
          ],
        },
      );
    }

    row = this.section(s1, row + 1, '3. กำลังคนตามแผนผลิต (Manpower by Shift)');
    if (roles.length === 0) {
      s1.getCell(`A${row}`).value =
        'ยังไม่ได้ตั้งค่าตำแหน่งงานของ Part นี้ (หน้า Manpower Planning)';
      s1.getCell(`A${row}`).font = { name: FONT, italic: true };
      row += 2;
    } else {
      const typeLabel: Record<string, string> = {
        VARIABLE: 'ตามยอดผลิต',
        MACHINE: 'ตามเครื่องจักร',
        FIXED_OVERRIDE: 'คงที่',
      };
      const totals = shifts.map((s) =>
        manpower.reduce((sum, m) => sum + (m.byShift[s] || 0), 0),
      );
      const grand = manpower.reduce((s, m) => s + m.total, 0);
      const planned = manpower.reduce(
        (s, m) => s + (overrideOf.get(m.roleId) ?? m.total),
        0,
      );
      row = this.table(
        s1,
        row,
        [
          { header: 'ตำแหน่ง', align: 'left' },
          { header: 'วิธีคิด', align: 'center' },
          ...shifts.map(
            (s): Column => ({
              header: shiftLabel(s),
              align: 'right',
              numFmt: '#,##0',
            }),
          ),
          { header: 'รวม (คน)', align: 'right', numFmt: '#,##0' },
          { header: 'แผน Manpower (ปรับเอง)', align: 'right', numFmt: '#,##0' },
          { header: 'ที่มาของตัวเลข', align: 'left' },
        ],
        manpower.map((m) => [
          m.roleName,
          typeLabel[m.calculationType] || m.calculationType,
          ...shifts.map((s) => m.byShift[s] || 0),
          m.total,
          overrideOf.has(m.roleId) ? overrideOf.get(m.roleId)! : '-',
          m.basis,
        ]),
        { totalRow: ['รวมทั้งหมด', '', ...totals, grand, planned, ''] },
      );
    }
    this.fitColumns(s1);

    // Sheet 2: RM per sublot
    const s2 = wb.addWorksheet('RM ราย Sublot');
    row = this.title(
      s2,
      'วัตถุดิบแยกราย Sublot (Raw Material by Sublot)',
      10,
      thaiDate,
      partName,
    );
    row = this.section(s2, row, '1. วัตถุดิบเข้าและคงเหลือ');
    const rmRows = supplies.map((s) => {
      const used = rmUsed[s.sublot] || 0;
      const left =
        s.supplyWeight + (rmIn[s.sublot] || 0) - (rmOut[s.sublot] || 0) - used;
      return [
        s.sublot,
        isExternalSublot(s.sublot)
          ? 'External RM'
          : shiftLabel(s.shift || NO_SHIFT),
        s.farmName || '-',
        s.count,
        s.avgWeight,
        round(s.supplyWeight),
        round(rmIn[s.sublot] || 0),
        round(rmOut[s.sublot] || 0),
        round(used),
        round(left),
      ];
    });
    const sum = (i: number) =>
      round(rmRows.reduce((s, r) => s + Number(r[i] || 0), 0));
    row = this.table(
      s2,
      row,
      [
        { header: 'Sublot', align: 'center' },
        { header: 'กะ', align: 'center' },
        { header: 'ฟาร์ม', align: 'left' },
        { header: 'จำนวนตัว', align: 'right', numFmt: '#,##0' },
        { header: 'นน.เฉลี่ย (kg/ตัว)', align: 'right', numFmt: '0.00' },
        { header: 'RM (kg)', align: 'right', numFmt: '#,##0.00' },
        { header: 'รับเข้า (kg)', align: 'right', numFmt: '#,##0.00' },
        { header: 'ส่งออก (kg)', align: 'right', numFmt: '#,##0.00' },
        { header: 'RM ใช้ผลิต (kg)', align: 'right', numFmt: '#,##0.00' },
        { header: 'คงเหลือ (kg)', align: 'right', numFmt: '#,##0.00' },
      ],
      rmRows,
      {
        emptyText: 'ยังไม่มี Supply ในวันนี้',
        totalRow: [
          'รวม',
          '',
          '',
          sum(3),
          '',
          sum(5),
          sum(6),
          sum(7),
          sum(8),
          sum(9),
        ],
        highlight: (r) => Number(r[9]) < -0.01,
      },
    );
    s2.getCell(`A${row}`).value =
      'RM ใช้ผลิต = ยอดผลิตสินค้าหลัก ÷ Yield ของ Product Spec · คงเหลือติดลบ (สีแดง) = จัดสรรเกิน RM ที่มี';
    s2.getCell(`A${row}`).font = {
      name: FONT,
      size: 9,
      italic: true,
      color: { argb: 'FF64748B' },
    };
    row += 2;

    row = this.section(s2, row, '2. การโอนย้าย RM (RM Transfer)');
    const hasCarryIn = crossDay.carryIn.length > 0;
    const moveRows: (string | number)[][] = [];
    crossDay.carryIn.forEach((c) =>
      moveRows.push([
        crossDay.firstSublot || '-',
        'รับ (ยกมา)',
        c.rmSize,
        round(c.qty),
        at(crossDay.previousDate, c.fromSublot, PREVIOUS_DAY),
        at(dateStr, crossDay.firstSublot, ''),
        'อัตโนมัติ',
      ]),
    );
    for (const t of savedTransfers
      .slice()
      .sort((a, b) => bySublot(a.sublot, b.sublot))) {
      const qty = round(Number(t.qty));
      if (t.type === 'IN') {
        const replaced = hasCarryIn && t.sourceDest === PREVIOUS_DAY;
        moveRows.push([
          t.sublot,
          'รับ',
          t.rmSize,
          qty,
          t.sourceDest === PREVIOUS_DAY
            ? at(
                crossDay.previousDate,
                crossDay.previousLastSublot,
                PREVIOUS_DAY,
              )
            : t.sourceDest,
          at(dateStr, t.sublot, ''),
          replaced ? 'กรอกเอง (ไม่นับ: มีเนื้อยกมาแล้ว)' : 'กรอกเอง',
        ]);
      } else {
        const to =
          t.sourceDest === NEXT_DAY
            ? crossDay.nextDate
              ? at(crossDay.nextDate, crossDay.nextFirstSublot, NEXT_DAY)
              : NEXT_DAY
            : at(dateStr, t.sourceDest.replace(/^Sublot /, ''), '');
        moveRows.push([
          t.sublot,
          'ส่ง',
          t.rmSize,
          qty,
          at(dateStr, t.sublot, ''),
          to,
          t.isAutoLeftover ? 'Auto (เนื้อเหลือ)' : 'กรอกเอง',
        ]);
      }
    }
    row = this.table(
      s2,
      row,
      [
        { header: 'Sublot', align: 'center' },
        { header: 'รับ/ส่ง', align: 'center' },
        { header: 'RM Size', align: 'center' },
        { header: 'น้ำหนัก (kg)', align: 'right', numFmt: '#,##0.00' },
        { header: 'จาก (วันที่ · Sublot)', align: 'center' },
        { header: 'ไป (วันที่ · Sublot)', align: 'center' },
        { header: 'ที่มา', align: 'center' },
      ],
      moveRows,
      { emptyText: 'ไม่มีการโอนย้าย RM' },
    );
    this.fitColumns(s2);

    // Sheet 3: Allocation details
    const s3 = wb.addWorksheet('Allocation');
    row = this.title(
      s3,
      'รายละเอียดการจัดสรรผลผลิตราย Sublot (Production Allocation Details)',
      14,
      thaiDate,
      partName,
    );
    const allocRows = allocations.map((a) => {
      const kg = Number(a.plannedQty);
      const isProduct = category(a) === 'product';
      const p = pack(a.itemCode);
      return [
        a.sublot,
        shiftLabel(shiftOf(a.sublot)),
        a.soNumber,
        a.itemCode,
        descOf(a),
        category(a),
        resolver.toName(a.allocatedRmSize) || '-',
        round(kg),
        isProduct ? yieldOf(a.itemCode) : '-',
        isProduct ? round(kg / (yieldOf(a.itemCode) / 100)) : '-',
        p.unit,
        p.kgPerPack ?? '-',
        packCount(kg, p.kgPerPack) ?? '-',
        batchNoOf.get(a.itemCode) || '-',
      ];
    });
    const allocKg = round(
      allocations.reduce((s, a) => s + Number(a.plannedQty), 0),
    );
    const allocRm = round(Object.values(rmUsed).reduce((s, v) => s + v, 0));
    this.table(
      s3,
      row,
      [
        { header: 'Sublot', align: 'center' },
        { header: 'กะ', align: 'center' },
        { header: 'SO', align: 'center' },
        { header: 'รหัสสินค้า', align: 'center' },
        { header: 'รายละเอียดสินค้า', align: 'left' },
        { header: 'ประเภท', align: 'center' },
        { header: 'RM Size', align: 'center' },
        { header: 'น้ำหนักจัดสรร (kg)', align: 'right', numFmt: '#,##0.00' },
        { header: 'Yield (%)', align: 'right', numFmt: '0.##' },
        { header: 'RM ใช้ (kg)', align: 'right', numFmt: '#,##0.00' },
        { header: 'หน่วยแพ็ค', align: 'center' },
        { header: 'kg/แพ็ค', align: 'right', numFmt: '#,##0.###' },
        { header: 'จำนวนแพ็ค', align: 'right', numFmt: '#,##0' },
        { header: 'Batch No', align: 'center' },
      ],
      allocRows,
      {
        emptyText: 'ยังไม่มีการจัดสรร',
        totalRow: [
          'รวม',
          '',
          '',
          '',
          '',
          '',
          '',
          allocKg,
          '',
          allocRm,
          '',
          '',
          '',
          '',
        ],
      },
    );
    this.fitColumns(s3);

    // Sheet 4: Toridas by-products (parent parts only)
    if (toridas.day.length > 0 || toridas.runs.length > 0) {
      const s4 = wb.addWorksheet('Generated Outputs');
      row = this.title(
        s4,
        'ผลผลิตจากเครื่อง Toridas (Generated Outputs)',
        7,
        thaiDate,
        partName,
      );
      row = this.section(s4, row, '1. การเดินเครื่อง');
      row = this.table(
        s4,
        row,
        [
          { header: 'Part ปลายทาง', align: 'center' },
          { header: 'เข้าเครื่อง (kg)', align: 'right', numFmt: '#,##0.00' },
          {
            header: 'เกินกำลังเครื่อง (kg)',
            align: 'right',
            numFmt: '#,##0.00',
          },
          { header: 'Line', align: 'right', numFmt: '#,##0' },
          { header: 'กะ', align: 'right', numFmt: '#,##0' },
          { header: 'คน', align: 'right', numFmt: '#,##0' },
        ],
        toridas.runs.map((r) => [
          r.childPart,
          r.toridasInputKg,
          r.overflowKg,
          r.linesNeeded,
          r.shiftsNeeded,
          r.workersNeeded,
        ]),
        { emptyText: 'ไม่มีเนื้อเหลือเข้าเครื่อง' },
      );
      row = this.section(s4, row + 1, '2. By-product ราย Sublot');
      const bpRows: (string | number)[][] = [];
      Object.keys(toridas.sublots)
        .sort(bySublot)
        .forEach((sublot) =>
          toridas.sublots[sublot].forEach((bp) =>
            bpRows.push([
              sublot,
              shiftLabel(shiftOf(sublot)),
              bp.name,
              bp.itemCode || '-',
              bp.yieldPercent ?? '-',
              bp.weightKg,
            ]),
          ),
        );
      this.table(
        s4,
        row,
        [
          { header: 'Sublot', align: 'center' },
          { header: 'กะ', align: 'center' },
          { header: 'By-product', align: 'left' },
          { header: 'รหัสสินค้า', align: 'center' },
          { header: 'Yield (%)', align: 'right', numFmt: '0.##' },
          { header: 'น้ำหนัก (kg)', align: 'right', numFmt: '#,##0.00' },
        ],
        bpRows,
        {
          emptyText: 'ไม่มี By-product',
          totalRow: [
            'รวมทั้งวัน',
            '',
            '',
            '',
            '',
            round(toridas.day.reduce((s, b) => s + b.weightKg, 0)),
          ],
        },
      );
      this.fitColumns(s4);
    }

    const buffer = Buffer.from(await wb.xlsx.writeBuffer());
    const safePart = partName.replace(/[^A-Za-z0-9_-]+/g, '_');
    return { buffer, fileName: `DPS_${safePart}_${dateStr}.xlsx` };
  }

  // ── Sheet helpers ──

  /** Title banner + info row; returns the next free row */
  private title(
    ws: ExcelJS.Worksheet,
    text: string,
    cols: number,
    thaiDate: string,
    partName: string,
  ) {
    ws.views = [{ showGridLines: true }];
    ws.mergeCells(1, 1, 1, cols);
    const c = ws.getCell(1, 1);
    c.value = text;
    c.font = { name: FONT, size: 16, bold: true, color: { argb: 'FFFFFFFF' } };
    c.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: COLORS.navy },
    };
    c.alignment = { vertical: 'middle', horizontal: 'center' };
    ws.getRow(1).height = 36;
    const info: Array<[string, string]> = [
      ['วันที่ผลิต:', thaiDate],
      ['Part:', partName.toUpperCase()],
      [
        'ออกรายงานเมื่อ:',
        new Date().toLocaleString('th-TH', { timeZone: 'Asia/Bangkok' }),
      ],
    ];
    info.forEach(([label, value], i) => {
      const lc = ws.getCell(3, i * 2 + 1);
      lc.value = label;
      lc.font = { name: FONT, bold: true };
      ws.getCell(3, i * 2 + 2).value = value;
      ws.getCell(3, i * 2 + 2).font = { name: FONT };
    });
    return 5;
  }

  private section(ws: ExcelJS.Worksheet, row: number, text: string) {
    const c = ws.getCell(row, 1);
    c.value = text;
    c.font = { name: FONT, size: 12, bold: true, color: { argb: COLORS.navy } };
    return row + 1;
  }

  private band(ws: ExcelJS.Worksheet, row: number, text: string, cols: number) {
    ws.mergeCells(row, 1, row, cols);
    const c = ws.getCell(row, 1);
    c.value = text;
    c.font = { name: FONT, size: 12, bold: true, color: { argb: COLORS.navy } };
    c.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: COLORS.shiftBand },
    };
    ws.getRow(row).height = 22;
    return row + 1;
  }

  /** Header + rows (+ total row); returns the row after the table plus one blank row */
  private table(
    ws: ExcelJS.Worksheet,
    startRow: number,
    columns: Column[],
    rows: (string | number)[][],
    opts: {
      emptyText?: string;
      totalRow?: (string | number)[];
      highlight?: (r: (string | number)[]) => boolean;
    } = {},
  ) {
    let r = startRow;
    columns.forEach((col, i) => {
      const c = ws.getCell(r, i + 1);
      c.value = col.header;
      c.font = {
        name: FONT,
        size: 10,
        bold: true,
        color: { argb: 'FFFFFFFF' },
      };
      c.fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: COLORS.steel },
      };
      c.alignment = {
        vertical: 'middle',
        horizontal: 'center',
        wrapText: true,
      };
      c.border = THIN;
    });
    ws.getRow(r).height = 24;
    r++;

    if (rows.length === 0 && opts.emptyText) {
      ws.mergeCells(r, 1, r, columns.length);
      const c = ws.getCell(r, 1);
      c.value = opts.emptyText;
      c.font = {
        name: FONT,
        size: 10,
        italic: true,
        color: { argb: 'FF94A3B8' },
      };
      c.alignment = { horizontal: 'center' };
      c.border = THIN;
      return r + 2;
    }

    const writeRow = (
      values: (string | number)[],
      style: 'data' | 'total',
      warn = false,
    ) => {
      values.forEach((v, i) => {
        const col = columns[i];
        const c = ws.getCell(r, i + 1);
        c.value = v;
        c.font = {
          name: FONT,
          size: 10,
          bold: style === 'total',
          color: warn ? { argb: 'FFB91C1C' } : undefined,
        };
        c.border = THIN;
        c.alignment = { vertical: 'middle', horizontal: col?.align ?? 'left' };
        if (typeof v === 'number' && col?.numFmt) c.numFmt = col.numFmt;
        if (style === 'total')
          c.fill = {
            type: 'pattern',
            pattern: 'solid',
            fgColor: { argb: COLORS.total },
          };
        else if (warn)
          c.fill = {
            type: 'pattern',
            pattern: 'solid',
            fgColor: { argb: COLORS.warn },
          };
      });
      r++;
    };
    rows.forEach((values) =>
      writeRow(values, 'data', opts.highlight?.(values) ?? false),
    );
    if (opts.totalRow) writeRow(opts.totalRow, 'total');
    return r + 1;
  }

  private fitColumns(ws: ExcelJS.Worksheet) {
    ws.columns.forEach((column) => {
      let max = 8;
      column.eachCell?.({ includeEmpty: false }, (cell) => {
        if (cell.isMerged) return;
        const len =
          cell.value === null || cell.value === undefined
            ? 0
            : typeof cell.value === 'object'
              ? 10
              : String(cell.value).length;
        if (len > max) max = len;
      });
      column.width = Math.min(Math.max(max + 2, 10), 48);
    });
  }
}
