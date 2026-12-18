import { BadRequestException } from '@nestjs/common';

/** Input checks for the DPS endpoints. Each throws BadRequestException with a Thai message. */

type Row = Record<string, unknown>;

export function requireDate(date: unknown): string {
  const str = typeof date === 'string' ? date.split('T')[0] : '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(str) || isNaN(new Date(str).getTime())) {
    throw new BadRequestException('ต้องระบุวันที่ในรูปแบบ YYYY-MM-DD');
  }
  return str;
}

export function requireSublot(sublot: unknown, label = 'Sublot'): string {
  const str = typeof sublot === 'string' ? sublot.trim() : '';
  if (!str) throw new BadRequestException(`ต้องระบุ ${label}`);
  if (str.length > 100)
    throw new BadRequestException(`${label} ยาวเกิน 100 ตัวอักษร`);
  return str;
}

function requireArray(body: unknown, what: string): Row[] {
  if (!Array.isArray(body)) {
    throw new BadRequestException(`ข้อมูล ${what} ต้องเป็นรายการ (array)`);
  }
  body.forEach((row, i) => {
    if (!row || typeof row !== 'object' || Array.isArray(row)) {
      throw new BadRequestException(
        `${what} แถวที่ ${i + 1}: ข้อมูลไม่ถูกต้อง`,
      );
    }
  });
  return body as Row[];
}

function nonNegative(
  value: unknown,
  field: string,
  rowLabel: string,
  required = false,
) {
  if (value === undefined || value === null || value === '') {
    if (required)
      throw new BadRequestException(`${rowLabel}: ต้องระบุ ${field}`);
    return;
  }
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) {
    throw new BadRequestException(
      `${rowLabel}: ${field} ต้องเป็นตัวเลขที่ไม่ติดลบ`,
    );
  }
}

function text(value: unknown, field: string, rowLabel: string, max = 100) {
  if (typeof value !== 'string' && typeof value !== 'number') {
    throw new BadRequestException(`${rowLabel}: ต้องระบุ ${field}`);
  }
  const str = String(value).trim();
  if (!str) throw new BadRequestException(`${rowLabel}: ต้องระบุ ${field}`);
  if (str.length > max)
    throw new BadRequestException(
      `${rowLabel}: ${field} ยาวเกิน ${max} ตัวอักษร`,
    );
}

export function validateSupplies(body: unknown): Row[] {
  const rows = requireArray(body, 'Supply');
  const seen = new Set<string>();
  rows.forEach((r, i) => {
    const label = `Supply แถวที่ ${i + 1}`;
    text(r.sublot, 'Sublot', label);
    const key = String(r.sublot).trim();
    if (seen.has(key))
      throw new BadRequestException(`${label}: Sublot "${key}" ซ้ำ`);
    seen.add(key);
    nonNegative(r.count, 'จำนวนไก่', label);
    nonNegative(r.avgWeight, 'น้ำหนักเฉลี่ย', label);
    nonNegative(r.supplyWeight, 'RM (kg)', label);
    nonNegative(r.totalWeight, 'น้ำหนักรวม (kg)', label);
  });
  return rows;
}

export function validateDemands(body: unknown): Row[] {
  const rows = requireArray(body, 'Demand');
  rows.forEach((r, i) => {
    const label = `Demand แถวที่ ${i + 1}`;
    text(r.soNumber, 'SO Number', label);
    text(r.itemCode, 'Item Code', label, 50);
    nonNegative(r.plannedQty, 'จำนวน', label, true);
  });
  return rows;
}

export function validateTransfers(body: unknown): Row[] {
  const rows = requireArray(body, 'RM Transfer');
  rows.forEach((r, i) => {
    if (r.isAuto) return; // auto-IN rows are rebuilt by the server and ignored on save
    const label = `RM Transfer แถวที่ ${i + 1}`;
    if (r.type !== 'IN' && r.type !== 'OUT') {
      throw new BadRequestException(`${label}: ประเภทต้องเป็น IN หรือ OUT`);
    }
    text(r.rmSize, 'RM Size', label);
    text(r.sourceDest, 'ต้นทาง/ปลายทาง', label);
    // 0 kg rows are allowed (a row the user added but has not filled in yet)
    nonNegative(r.qty, 'จำนวน (kg)', label);
  });
  return rows;
}

/** One RM transfer row (create / update). `partial` = update: only the fields sent are checked. */
export function validateTransferRow(
  body: unknown,
  partial = false,
): { type?: 'IN' | 'OUT'; rmSize?: string; qty?: number; sourceDest?: string } {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new BadRequestException('ข้อมูล RM Transfer ไม่ถูกต้อง');
  }
  const r = body as Record<string, unknown>;
  const out: {
    type?: 'IN' | 'OUT';
    rmSize?: string;
    qty?: number;
    sourceDest?: string;
  } = {};
  const label = 'RM Transfer';
  if (!partial || r.type !== undefined) {
    if (r.type !== 'IN' && r.type !== 'OUT') {
      throw new BadRequestException(`${label}: ประเภทต้องเป็น IN หรือ OUT`);
    }
    out.type = r.type;
  }
  if (!partial || r.rmSize !== undefined) {
    text(r.rmSize, 'RM Size', label);
    out.rmSize = String(r.rmSize).trim();
  }
  if (!partial || r.sourceDest !== undefined) {
    text(r.sourceDest, 'ต้นทาง/ปลายทาง', label);
    out.sourceDest = String(r.sourceDest).trim();
  }
  if (!partial || r.qty !== undefined) {
    nonNegative(r.qty, 'จำนวน (kg)', label);
    out.qty = Number(r.qty);
  }
  return out;
}

export function validateAutoAllocateBody(body: unknown): {
  allocations?: Record<string, Row[]>;
  transfers?: Record<string, Row[]>;
} {
  if (body === undefined || body === null) return {};
  if (typeof body !== 'object' || Array.isArray(body)) {
    throw new BadRequestException('ข้อมูล Auto Allocate ไม่ถูกต้อง');
  }
  const b = body as Record<string, unknown>;
  const asMap = (
    value: unknown,
    what: string,
    check: (rows: unknown) => Row[],
  ) => {
    if (value === undefined || value === null) return undefined;
    if (typeof value !== 'object' || Array.isArray(value)) {
      throw new BadRequestException(`ข้อมูล ${what} ไม่ถูกต้อง`);
    }
    const out: Record<string, Row[]> = {};
    for (const [sublot, rows] of Object.entries(
      value as Record<string, unknown>,
    )) {
      out[sublot] = check(rows);
    }
    return out;
  };
  return {
    // Unsaved screen state: only the shape is checked here, the service skips rows with qty <= 0
    allocations: asMap(b.allocations, 'Allocation', (rows) =>
      requireArray(rows, 'Allocation'),
    ),
    transfers: asMap(b.transfers, 'RM Transfer', (rows) =>
      requireArray(rows, 'RM Transfer'),
    ),
  };
}
