export const RM_SOURCE = {
  INTERNAL: 'INTERNAL',
  EXTERNAL: 'EXTERNAL',
} as const;

export type RmSource = (typeof RM_SOURCE)[keyof typeof RM_SOURCE];

/** Anything that is not explicitly EXTERNAL counts as INTERNAL (legacy rows, null). */
export function normalizeRmSource(value: unknown): RmSource {
  return typeof value === 'string' && value.toUpperCase() === RM_SOURCE.EXTERNAL
    ? RM_SOURCE.EXTERNAL
    : RM_SOURCE.INTERNAL;
}

export function isExternalSource(value: unknown): boolean {
  return normalizeRmSource(value) === RM_SOURCE.EXTERNAL;
}
