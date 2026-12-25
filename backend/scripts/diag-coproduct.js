/**
 * Shows where MPS Auto Generate takes a co-/by-product item from (read-only, changes nothing).
 * Run in the backend folder:  node scripts/diag-coproduct.js <partName> <itemCode>
 * e.g.                         node scripts/diag-coproduct.js BL 111119165
 */
const { PrismaClient } = require(require('path').join(process.cwd(), 'node_modules/@prisma/client'));

const [partName, itemCode] = process.argv.slice(2);
if (!partName || !itemCode) {
  console.log('usage: node scripts/diag-coproduct.js <partName> <itemCode>');
  process.exit(1);
}

const prisma = new PrismaClient();
const parse = (d) => { try { return typeof d === 'string' ? JSON.parse(d) : d || {}; } catch { return {}; } };
const code = (n) => String(n?.nodeType?.typeCode || parse(n?.data).nodeTypeCode || '').toUpperCase();
const isMachine = (n) => ['MACHINE', 'EQUIPMENT'].includes(code(n)) || [1003, 2004].includes(n?.nodeTypeId)
  || /machine|icut|toridas/i.test(n?.name || '');
const kind = (n) => (isMachine(n) ? 'MACHINE' : code(n) || `type#${n?.nodeTypeId}`);

(async () => {
  const spec = await prisma.productSpec.findUnique({
    where: { erpItemCode: itemCode },
    select: { erpItemCode: true, itemCategory: true, yieldPercent: true },
  });
  console.log('Product Spec:', spec || '(none)');

  // Same boards MPS loads for the part, and the one it picks
  const boards = await prisma.flowBoard.findMany({
    where: { OR: [{ name: `Master Production Flow - ${partName}` }, { name: { contains: partName } }, { name: 'Master Production Flow' }] },
    include: { nodes: { include: { nodeType: true } }, edges: true },
  });
  const p = partName.trim().toLowerCase();
  const rank = (b) => {
    const name = (b.name || '').trim().toLowerCase();
    const seg = name.split(' - ').map((s) => s.trim());
    if (name === `master production flow - ${p}`) return 1;
    if (name === p) return 2;
    if (seg[seg.length - 1] === p) return 3;
    if (seg.includes(p)) return 4;
    if (name.includes(p)) return 5;
    if (name === 'master production flow') return 6;
    return 99;
  };
  const picked = boards.filter((b) => rank(b) < 99)
    .sort((a, b) => rank(a) - rank(b) || new Date(b.updatedAt || 0) - new Date(a.updatedAt || 0))[0];
  console.log('Boards loaded:', boards.map((b) => `${b.id}:${b.name}`).join(' | '));
  console.log('Board MPS uses for', partName, '=>', picked ? `${picked.id}:${picked.name}` : '(none)');
  if (!picked) return;

  const byId = new Map(picked.nodes.map((n) => [n.id, n]));
  const inEdges = (id) => picked.edges.filter((e) => e.target === id);
  const outEdges = (id) => picked.edges.filter((e) => e.source === id);

  const itemNodes = picked.nodes.filter((n) => (parse(n.data).Items || []).some((i) => i.erpItemCode === itemCode));
  if (itemNodes.length === 0) console.log(`Item ${itemCode} is not in this board`);
  for (const item of itemNodes) {
    console.log(`\nItem node "${item.name}" (category ${parse(item.data).itemCategory})`);
    for (const e1 of inEdges(item.id)) {
      const rm = byId.get(e1.source);
      const rmYield = parse(rm?.data)['Yield Percent'];
      console.log(`  <- RM "${rm?.name}" [${kind(rm)}] yield ${rmYield}%  (pool key "${(rm?.name || '').trim()}")`);
      for (const e2 of inEdges(rm?.id)) {
        const src = byId.get(e2.source);
        console.log(`       <- "${src?.name}" [${kind(src)}] via handle "${e2.sourceHandle}"`);
      }
      // Other RM nodes with the same name share the same pool
      const same = picked.nodes.filter((n) => n.id !== rm?.id && (n.name || '').trim() === (rm?.name || '').trim());
      for (const s of same) {
        const srcs = inEdges(s.id).map((e) => `"${byId.get(e.source)?.name}" [${kind(byId.get(e.source))}] via "${e.sourceHandle}"`);
        console.log(`     same pool name, other node: ${srcs.join(', ') || '(no input)'}`);
      }
    }
  }

  console.log('\nMachine outputs (co/by-product) = pool fed by the WHOLE day supply x yield:');
  for (const m of picked.nodes.filter(isMachine)) {
    for (const e of outEdges(m.id).filter((x) => ['coproduct', 'byproduct'].includes(x.sourceHandle))) {
      const rm = byId.get(e.target);
      console.log(`  "${m.name}" --${e.sourceHandle}--> RM "${rm?.name}" yield ${parse(rm?.data)['Yield Percent']}%`);
    }
  }
})()
  .catch((e) => console.error(e.message))
  .finally(() => prisma.$disconnect());
