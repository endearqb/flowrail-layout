// Corridor routing: order every pipe in the corridor above and below the water
// line globally, then share tracks between disjoint pipes (left-edge packing).
// 管廊路由：主线上下两条管廊内的管线做全局轨道排序，再按 left-edge 压缩轨道。
//
// 一条管线在管廊里是「近侧引脚 → 竖线 → 水平轨道 → 竖线 → 引脚」。近侧 = 主线一侧。
// 两条管线 i、j 的水平段区间重叠时，谁的轨道更靠近主线决定交叉数：
//   i 比 j 近：j 的近侧引脚落在 i 的区间内各交叉一次，i 的远侧引脚落在 j 的区间内各交叉一次。
// 交叉数只由两两相对顺序决定，所以全局最优是一个线性排序问题，n 小时用子集 DP 精确求解。
const STUB = 24, TRACK = 28, FIRST = 36;
const horizontal = side => side === "left" || side === "right";
const normal = { left: [-1, 0], right: [1, 0], top: [0, -1], bottom: [0, 1] };
const step = (p, d) => ({ x: p.x + normal[p.side][0] * d, y: p.y + normal[p.side][1] * d });

export function orderNets(nets) {
  const n = nets.length;
  if (n <= 1) return { order: nets.map((_, i) => i), crossings: 0 };
  const inside = (x, net) => x > net.lo + 0.5 && x < net.hi - 0.5;
  const cost = nets.map((a, i) => nets.map((b, j) => {
    if (i === j) return 0;
    const c = b.near.filter(x => inside(x, a)).length + a.far.filter(x => inside(x, b)).length;
    // 平局时短的靠内，形成嵌套
    return c + ((a.hi - a.lo) > (b.hi - b.lo) ? 1e-4 : 0);
  }));
  if (n > 14) {
    const order = nets.map((_, i) => i).sort((a, b) => (nets[a].hi - nets[a].lo) - (nets[b].hi - nets[b].lo));
    return { order, crossings: total(order, cost) };
  }
  const size = 1 << n;
  const dp = new Float64Array(size).fill(Infinity), from = new Int8Array(size).fill(-1);
  dp[0] = 0;
  for (let mask = 0; mask < size; mask++) {
    if (dp[mask] === Infinity) continue;
    for (let k = 0; k < n; k++) {
      if (mask & (1 << k)) continue;
      let add = 0;
      for (let i = 0; i < n; i++) if (mask & (1 << i)) add += cost[i][k];
      const next = mask | (1 << k);
      if (dp[mask] + add < dp[next]) { dp[next] = dp[mask] + add; from[next] = k; }
    }
  }
  const order = [];
  for (let mask = size - 1; mask; mask &= ~(1 << from[mask])) order.unshift(from[mask]);
  return { order, crossings: total(order, cost) };
}
function total(order, cost) {
  let c = 0;
  for (let a = 0; a < order.length; a++) for (let b = a + 1; b < order.length; b++) c += Math.floor(cost[order[a]][order[b]]);
  return c;
}

// edges: 视图管线；port(edge, end) → {x, y, side}；channelOf(edge) → null 或 {name, near: "source"|"target"|"both"}
// channels: { name: { near: y, sign: +1 向下 / -1 向上 } }
export function routeChannels(edges, port, channelOf, channels) {
  const points = new Map(), tracks = new Map();
  const byChannel = new Map();
  for (const e of edges) {
    const c = channelOf(e);
    if (!c) { points.set(e.id, connect(port(e, "source"), port(e, "target"))); continue; }
    if (!byChannel.has(c.name)) byChannel.set(c.name, []);
    const s = port(e, "source"), t = port(e, "target");
    const nearX = [], farX = [];
    for (const [end, p] of [["source", s], ["target", t]]) (c.near === "both" || c.near === end ? nearX : farX).push(p.x);
    byChannel.get(c.name).push({ e, s, t, near: nearX, far: farX, lo: Math.min(s.x, t.x), hi: Math.max(s.x, t.x) });
  }
  let planned = 0;
  for (const [name, nets] of byChannel) {
    const ch = channels[name];
    const { order, crossings } = orderNets(nets);
    planned += crossings;
    const level = new Map();
    const placed = [];
    for (const i of order) {
      const net = nets[i];
      if (net.hi - net.lo < 0.5) continue;
      let t = 0;
      for (const j of placed) {
        const o = nets[j];
        if (net.lo < o.hi + TRACK && o.lo < net.hi + TRACK) t = Math.max(t, level.get(j) + 1);
      }
      level.set(i, t);
      placed.push(i);
    }
    for (const [i, net] of nets.entries()) {
      if (!level.has(i)) { points.set(net.e.id, connect(net.s, net.t)); continue; }
      const y = ch.near + ch.sign * (FIRST + level.get(i) * TRACK);
      tracks.set(net.e.id, { channel: name, level: level.get(i), y });
      points.set(net.e.id, [net.s, { x: net.s.x, y }, { x: net.t.x, y }, net.t]);
    }
  }
  for (const [id, pts] of points) points.set(id, clean(pts));
  return { points, tracks, planned };
}

// 管廊以外的管线：按端口朝向的最短正交连接
// 两端近乎对齐（< 0.5 px，来自加权对齐的舍入）时把终点沿其所在边挪齐，画成一段直线
export function connect(a, b) {
  const hA = horizontal(a.side), hB = horizontal(b.side);
  if (hA && hB && a.side !== b.side && Math.abs(a.y - b.y) < 0.5) b = { ...b, y: a.y };
  if (!hA && !hB && a.side !== b.side && Math.abs(a.x - b.x) < 0.5) b = { ...b, x: a.x };
  if (hA && hB) {
    if (a.side === b.side) {
      const x = a.side === "right" ? Math.max(a.x, b.x) + STUB : Math.min(a.x, b.x) - STUB;
      return [a, { x, y: a.y }, { x, y: b.y }, b];
    }
    if (Math.abs(a.y - b.y) < 1e-6) return [a, b];
    const mx = (a.x + b.x) / 2;
    return [a, { x: mx, y: a.y }, { x: mx, y: b.y }, b];
  }
  if (!hA && !hB) {
    if (a.side === b.side) {
      const y = a.side === "bottom" ? Math.max(a.y, b.y) + STUB + 16 : Math.min(a.y, b.y) - STUB - 16;
      return [a, { x: a.x, y }, { x: b.x, y }, b];
    }
    if (Math.abs(a.x - b.x) < 1e-6) return [a, b];
    const my = (a.y + b.y) / 2;
    return [a, { x: a.x, y: my }, { x: b.x, y: my }, b];
  }
  return hA ? [a, { x: b.x, y: a.y }, b] : [a, { x: a.x, y: b.y }, b];
}

function clean(pts) {
  const out = [];
  for (const p of pts) {
    const q = { x: p.x, y: p.y };
    const last = out.at(-1);
    if (last && Math.abs(last.x - q.x) < 0.01 && Math.abs(last.y - q.y) < 0.01) continue;
    if (out.length >= 2) {
      const a = out.at(-2), b = last;
      if ((Math.abs(a.x - b.x) < 0.01 && Math.abs(b.x - q.x) < 0.01) || (Math.abs(a.y - b.y) < 0.01 && Math.abs(b.y - q.y) < 0.01)) out.pop();
    }
    out.push(q);
  }
  return out;
}

// 与 evaluateRouting 同口径：遮挡、共线重叠、交叉、折弯、总长
export function evaluateRoutes(points, edges, boxes) {
  const segs = [];
  for (const e of edges) {
    const pts = points.get(e.id) ?? [];
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i];
      const h = Math.abs(a.y - b.y) < 0.5;
      segs.push(h ? { h, line: a.y, lo: Math.min(a.x, b.x), hi: Math.max(a.x, b.x), e }
        : { h, line: a.x, lo: Math.min(a.y, b.y), hi: Math.max(a.y, b.y), e });
    }
  }
  const between = (n, a, b) => n > a + 0.5 && n < b - 0.5;
  const gaps = new Map(edges.map(e => [e.id, []]));
  let crossings = 0, overlaps = 0, obstructions = 0, length = 0, bends = 0;
  const hs = segs.filter(s => s.h), vs = segs.filter(s => !s.h);
  for (const h of hs) for (const v of vs) {
    if (h.e === v.e) continue;
    if (between(v.line, h.lo, h.hi) && between(h.line, v.lo, v.hi)) { crossings++; gaps.get(v.e.id).push({ x: v.line, y: h.line }); }
  }
  for (const list of [hs, vs]) for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
    const a = list[i], b = list[j];
    if (a.e !== b.e && Math.abs(a.line - b.line) < 0.5 && Math.min(a.hi, b.hi) - Math.max(a.lo, b.lo) > 1) overlaps++;
  }
  for (const s of segs) {
    length += s.hi - s.lo;
    for (const [id, r] of boxes) {
      if (id === s.e.source || id === s.e.target) continue;
      const hit = s.h ? s.line > r.y && s.line < r.y + r.h && s.lo < r.x + r.w && s.hi > r.x
        : s.line > r.x && s.line < r.x + r.w && s.lo < r.y + r.h && s.hi > r.y;
      if (hit) obstructions++;
    }
  }
  const list = [...boxes.values()];
  for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
    const a = list[i], b = list[j];
    if (a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h) obstructions++;
  }
  for (const e of edges) bends += Math.max(0, (points.get(e.id)?.length ?? 2) - 2);
  const xs = list.flatMap(r => [r.x, r.x + r.w]), ys = list.flatMap(r => [r.y, r.y + r.h]);
  return { quality: { obstructions, overlaps, crossings, bends, length,
    width: Math.max(...xs) - Math.min(...xs), height: Math.max(...ys) - Math.min(...ys) }, gaps };
}

// 标签：沿最长段找不压节点、不压其他标签的位置
export function placeLabels(points, edges, boxes, text) {
  const placed = [], out = new Map();
  const hit = (r, s) => r.x < s.x + s.w && s.x < r.x + r.w && r.y < s.y + s.h && s.y < r.y + r.h;
  const ordered = [...edges].sort((a, b) => longest(points.get(b.id)) - longest(points.get(a.id)));
  for (const e of ordered) {
    const t = text(e);
    if (!t) continue;
    const w = t.length * 6.4 + 10, h = 19;
    const pts = points.get(e.id);
    const segs = [];
    for (let i = 1; i < pts.length; i++) segs.push([pts[i - 1], pts[i]]);
    segs.sort((p, q) => dist(q) - dist(p));
    let best = null;
    for (const [a, b] of segs) {
      if (dist([a, b]) < 30) continue;
      for (const f of [0.5, 0.35, 0.65, 0.2, 0.8]) {
        const c = { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f };
        const r = { x: c.x - w / 2, y: c.y - h / 2, w, h };
        if (placed.some(p => hit(p, r)) || [...boxes.values()].some(bx => hit(bx, r))) continue;
        best = c; placed.push(r); break;
      }
      if (best) break;
    }
    if (!best && segs.length) { const [a, b] = segs[0]; best = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }; }
    out.set(e.id, best);
  }
  return out;
}
const dist = ([a, b]) => Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
function longest(pts = []) { let m = 0; for (let i = 1; i < pts.length; i++) m = Math.max(m, dist([pts[i - 1], pts[i]])); return m; }
export { step };
