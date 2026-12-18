import api from '@/lib/api';

interface ExternalSupplyImpact {
  date: string;
  mps: { externalPlanCount: number; lockedCount: number; plannedQty: number };
  dps: { externalSublots: string[]; allocationCount: number };
  hasImpact: boolean;
}

/**
 * Before an External RM record is edited or deleted, warn when MPS/DPS of that day
 * already plan with External RM. Returns true when the user wants to continue.
 */
export async function confirmExternalSupplyChange(
  id: string,
  action: 'edit' | 'delete',
  baseMessage?: string,
): Promise<boolean> {
  let impact: ExternalSupplyImpact | null = null;
  try {
    const res = await api.get<ExternalSupplyImpact>(
      `/api/v1/external-supply/record/${encodeURIComponent(id)}/impact`,
    );
    impact = res.data;
  } catch {
    impact = null;
  }

  if (!impact?.hasImpact) {
    return baseMessage ? confirm(baseMessage) : true;
  }

  const lines: string[] = [];
  if (baseMessage) lines.push(baseMessage, '');
  lines.push(`⚠️ วันที่ ${impact.date} มีการวางแผนด้วย External RM แล้ว:`);
  if (impact.mps.externalPlanCount > 0) {
    lines.push(
      `• MPS: ${impact.mps.externalPlanCount} รายการ (${impact.mps.plannedQty.toLocaleString()} หน่วย)` +
        (impact.mps.lockedCount > 0 ? ` — ล็อกไว้ ${impact.mps.lockedCount} รายการ` : ''),
    );
  }
  if (impact.dps.externalSublots.length > 0) {
    lines.push(
      `• DPS: Sublot ${impact.dps.externalSublots.join(', ')}` +
        (impact.dps.allocationCount > 0 ? ` (จัดสรรแล้ว ${impact.dps.allocationCount} รายการ)` : ''),
    );
  }
  lines.push(
    '',
    action === 'delete'
      ? 'หลังลบ ควร Auto-generate MPS และสร้าง Supply ของ DPS วันนั้นใหม่'
      : 'หลังแก้ไข ควร Auto-generate MPS และสร้าง Supply ของ DPS วันนั้นใหม่',
    'ต้องการดำเนินการต่อหรือไม่?',
  );
  return confirm(lines.join('\n'));
}
