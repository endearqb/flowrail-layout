// Seeded random process graphs for the property tests: a random forward tree
// plus joins, recycles and sometimes one manually fixed card.
export function rng(seed) {
  let s = seed >>> 0;
  return () => { s = (s + 0x6D2B79F5) >>> 0; let t = s; t = Math.imul(t ^ t >>> 15, t | 1); t ^= t + Math.imul(t ^ t >>> 7, t | 61); return ((t ^ t >>> 14) >>> 0) / 4294967296; };
}
export function randomGraph(seed, { size = 12 } = {}) {
  const r = rng(seed), int = n => Math.floor(r() * n);
  const n = 4 + int(size);
  const nodes = [], edges = [];
  const labels = ["格栅", "沉砂池", "调节池", "厌氧池", "缺氧池", "好氧池", "二沉池", "滤池", "消毒池", "泵房", "污泥浓缩", "RO", "UF"];
  for (let i = 0; i < n; i++) {
    const label = r() < 0.8 ? labels[int(labels.length)] + i : "N" + i;
    nodes.push({ id: "n" + i, type: i ? "tank" : "input", position: { x: int(8) * 220, y: int(6) * 120 }, data: { label } });
  }
  const add = (a, b, flow) => { if (a !== b && !edges.some(e => e.source === "n" + a && e.target === "n" + b)) edges.push({ id: "e" + edges.length, source: "n" + a, target: "n" + b, data: { flow_rate: flow } }); };
  for (let i = 1; i < n; i++) add(int(i), i, 10 + int(90)); // a random tree, flowing forward
  for (let k = int(3); k > 0; k--) { const a = int(n), b = int(n); add(Math.min(a, b), Math.max(a, b), 5 + int(20)); } // joins
  for (let k = int(3); k > 0; k--) { const a = int(n), b = int(n); add(Math.max(a, b), Math.min(a, b), 5 + int(20)); } // recycles
  const hints = {};
  if (r() < 0.3) hints["n" + int(n)] = null;
  return { nodes, edges, ui_state: { layout_hints: hints } };
}
