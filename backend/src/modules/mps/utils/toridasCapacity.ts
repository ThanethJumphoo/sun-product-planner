export interface ToridasConfig {
  speedPerMachineHr?: number;
  machinesPerLine?: number;
  totalLines?: number;
  effectiveHoursPerShift?: number;
  workersPerLine?: number;
  deboningYieldPercent?: number;
  legQuarterRatioPercent?: number;
  byProducts?: ToridasByProduct[];
}

export interface ToridasByProduct {
  name: string;
  itemCode?: string;
  yieldPercent: number;
  weightKg?: number;
}

export interface ToridasDailyResult {
  dateStr: string;
  chickenCount: number;
  avgWeightKg: number;
  pieceWeightKg: number;
  offeredPieces: number;
  acceptedPieces: number;
  overflowPieces: number;
  shiftsNeeded: number;
  linesNeeded: number;
  workersNeeded: number;
  capacityUtilizationPct: number;
  toridasInputKg: number;
  bonelessOutputKg: number;
  overflowBoneInKg: number;
  byProducts: ToridasByProduct[];
  missingAvgWeight?: boolean;
}

export const DEFAULT_TORIDAS_CONFIG: Required<Omit<ToridasConfig, 'byProducts'>> & { byProducts?: ToridasByProduct[] } = {
  speedPerMachineHr: 1500,
  machinesPerLine: 4,
  totalLines: 3,
  effectiveHoursPerShift: 9.58,
  workersPerLine: 5,
  deboningYieldPercent: 80,
  legQuarterRatioPercent: 25,
};

export const DEFAULT_TORIDAS_BYPRODUCTS: ToridasByProduct[] = [
  {
    name: 'กระดูกน่องสะโพกติดข้อเต็ม',
    itemCode: '111119187',
    yieldPercent: 20.6,
  },
  {
    name: 'หนังติดมันเกรด A',
    itemCode: '111119118',
    yieldPercent: 2.8,
  },
  {
    name: 'เศษ BL No.2',
    itemCode: '111119140',
    yieldPercent: 0.4,
  },
  {
    name: 'เอ็นข้อไก่ (Knee Tendon)',
    itemCode: '111118201',
    yieldPercent: 0.8,
  },
];

/**
 * Calculates Toridas deboning machine line capacity, manpower, and output.
 */
export function calculateToridasCapacity(
  offeredWeightKg: number,
  avgWeightKg: number,
  config: ToridasConfig = {},
  dateStr: string = ''
): ToridasDailyResult {
  // A setting that is not configured (undefined/null/not a number/<= 0) keeps its default.
  // Spreading it as-is would overwrite the default with undefined and turn every result into NaN.
  const cfg: typeof DEFAULT_TORIDAS_CONFIG = { ...DEFAULT_TORIDAS_CONFIG };
  for (const [key, value] of Object.entries(config || {})) {
    if (key === 'byProducts') {
      if (Array.isArray(value)) cfg.byProducts = value;
      continue;
    }
    const n = Number(value);
    if (value !== null && value !== undefined && Number.isFinite(n) && n > 0) (cfg as any)[key] = n;
  }

  const capPerLinePerShift = cfg.speedPerMachineHr * cfg.machinesPerLine * cfg.effectiveHoursPerShift; // 57,480 pcs
  const max1ShiftPcs = capPerLinePerShift * cfg.totalLines; // 172,440 pcs
  const max2ShiftPcs = max1ShiftPcs * 2; // 344,880 pcs

  // Weight of one bone-in leg piece:
  // If avgWeightKg is missing (<= 0), do NOT hardcode a fallback; return zero capacity with missingAvgWeight flag.
  if (!avgWeightKg || avgWeightKg <= 0 || offeredWeightKg <= 0) {
    const byProdDefs = cfg.byProducts || DEFAULT_TORIDAS_BYPRODUCTS;
    return {
      dateStr,
      chickenCount: 0,
      avgWeightKg: avgWeightKg || 0,
      pieceWeightKg: 0,
      offeredPieces: 0,
      acceptedPieces: 0,
      overflowPieces: 0,
      shiftsNeeded: 0,
      linesNeeded: 0,
      workersNeeded: 0,
      capacityUtilizationPct: 0,
      toridasInputKg: 0,
      bonelessOutputKg: 0,
      overflowBoneInKg: offeredWeightKg > 0 ? offeredWeightKg : 0,
      byProducts: byProdDefs.map((bp) => ({
        name: bp.name,
        itemCode: bp.itemCode,
        yieldPercent: bp.yieldPercent,
        weightKg: 0,
      })),
      missingAvgWeight: offeredWeightKg > 0 && (!avgWeightKg || avgWeightKg <= 0),
    };
  }

  const legRatio = (cfg.legQuarterRatioPercent || 25) / 100;
  const pieceWeightKg = Math.max(0.1, (avgWeightKg * legRatio) / 2);

  // Convert offered weight to pieces
  const offeredPieces = Math.round(offeredWeightKg / pieceWeightKg);
  const chickenCount = Math.round(offeredPieces / 2);

  // Determine shifts (1 or 2)
  const shiftsNeeded = offeredPieces > max1ShiftPcs ? 2 : 1;
  const maxPlantCapPieces = shiftsNeeded === 1 ? max1ShiftPcs : max2ShiftPcs;

  // Filter capacity
  const acceptedPieces = Math.min(offeredPieces, maxPlantCapPieces);
  const overflowPieces = Math.max(0, offeredPieces - maxPlantCapPieces);

  // Line & Worker allocation
  const pcsPerShift = Math.ceil(acceptedPieces / shiftsNeeded);
  const linesNeeded = acceptedPieces > 0 ? Math.min(cfg.totalLines, Math.max(1, Math.ceil(pcsPerShift / capPerLinePerShift))) : 0;
  const workersNeeded = linesNeeded * cfg.workersPerLine * shiftsNeeded;

  const totalCapAvailable = linesNeeded * capPerLinePerShift * shiftsNeeded;
  const capacityUtilizationPct = totalCapAvailable > 0
    ? Number(((acceptedPieces / totalCapAvailable) * 100).toFixed(1))
    : 0;

  const toridasInputKg = Number((acceptedPieces * pieceWeightKg).toFixed(2));
  const overflowBoneInKg = Number((overflowPieces * pieceWeightKg).toFixed(2));
  const bonelessOutputKg = Number((toridasInputKg * (cfg.deboningYieldPercent / 100)).toFixed(2));

  // By-products generated from Toridas deboning (configurable or default)
  const templateByProducts = (cfg.byProducts && cfg.byProducts.length > 0) ? cfg.byProducts : DEFAULT_TORIDAS_BYPRODUCTS;
  const byProducts: ToridasByProduct[] = templateByProducts.map(bp => ({
    name: bp.name,
    itemCode: bp.itemCode,
    yieldPercent: bp.yieldPercent,
    weightKg: Number((toridasInputKg * (bp.yieldPercent / 100)).toFixed(2)),
  }));

  return {
    dateStr,
    chickenCount,
    avgWeightKg: Number(avgWeightKg.toFixed(2)),
    pieceWeightKg: Number(pieceWeightKg.toFixed(3)),
    offeredPieces,
    acceptedPieces,
    overflowPieces,
    shiftsNeeded,
    linesNeeded,
    workersNeeded,
    capacityUtilizationPct,
    toridasInputKg,
    bonelessOutputKg,
    overflowBoneInKg,
    byProducts,
  };
}
