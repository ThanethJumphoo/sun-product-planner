/**
 * Pick the Production Flow board of a part from candidate boards.
 * Ranking (best first), ties broken by the most recently updated board:
 *  1. "Master Production Flow - <part>"
 *  2. a board named exactly "<part>"
 *  3. a board whose last " - " segment is "<part>"
 *  4. a board with any " - " segment equal to "<part>"
 *  5. a board whose name contains "<part>" (legacy loose match)
 *  6. the generic "Master Production Flow"
 * Comparison ignores case and surrounding spaces. Returns undefined when nothing matches.
 */
export function pickFlowBoardForPart<
  T extends { name?: string | null; updatedAt?: Date | string | null },
>(boards: T[], partName: string): T | undefined {
  const part = partName.trim().toLowerCase();
  if (!part) return undefined;

  const rank = (b: T): number => {
    const name = (b.name || '').trim().toLowerCase();
    if (!name) return 99;
    const segments = name.split(' - ').map((s) => s.trim());
    if (name === `master production flow - ${part}`) return 1;
    if (name === part) return 2;
    if (segments[segments.length - 1] === part) return 3;
    if (segments.includes(part)) return 4;
    if (name.includes(part)) return 5;
    if (name === 'master production flow') return 6;
    return 99;
  };
  const time = (b: T) => (b.updatedAt ? new Date(b.updatedAt).getTime() : 0);

  return [...boards]
    .map((b) => ({ b, r: rank(b) }))
    .filter((x) => x.r < 99)
    .sort((x, y) => x.r - y.r || time(y.b) - time(x.b))[0]?.b;
}
