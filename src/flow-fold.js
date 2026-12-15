// Folded view: collapse computational detail into process units, then lay the
// units out as a water line, a sludge deck below it and two pipe corridors.
// Every rule reads topology, flow rates, transfer groups and concentration
// factors only; no node ID or benchmark name is special.
import { proposedSizes } from "./flow-layout.js";
import { evaluateRouting, routeHydraulicEdges } from "./flow-routing.js";
import { labelSize, portInset } from "./flow-ports.js";
import { compareBy } from "./flow-score.js";
import { routeChannels, evaluateRoutes, placeLabels } from "./flow-channels.js";

const GAP_X = 144, TRACK = 28, STUB = 24;
const flowOf = e => Number(e.data?.flow_rate) || 0;
const H_FACES = new Set(["top", "bottom"]);
const append = (m, k, v) => { if (!m.has(k)) m.set(k, []); m.get(k).push(v); };

// ---------------------------------------------------------------------------
// 1. 语义折叠
// ---------------------------------------------------------------------------
export function foldGraph(graph) {
  const nodes = new Map(graph.nodes.map(n => [n.id, n]));
  const water = graph.edges.filter(e => e.data?.kind !== "transfer" && e.source !== e.target && nodes.has(e.source) && nodes.has(e.target));
  const transfers = graph.edges.filter(e => e.data?.kind === "transfer" && e.source !== e.target);
  const positive = water.map(flowOf).filter(f => f > 0).sort((a, b) => a - b);
  const qRef = positive.length ? positive[Math.floor(positive.length * 0.9)] : 0;
  const micro = new Set(water.filter(e => flowOf(e) > 0 && flowOf(e) <= qRef * 1e-9).map(e => e.id));
  const display = graph.metadata?.transfer_display ?? {};

  // 1a. 层叠柱：同一传质组串成单链（≥3 节点），且相邻两层之间有真实水力边
  const byGroup = new Map();
  for (const t of transfers) append(byGroup, t.data?.group ?? "", t);
  const groups = new Map(), groupOf = new Map();
  const linked = (a, b) => water.some(w => !micro.has(w.id) && ((w.source === a && w.target === b) || (w.source === b && w.target === a)));
  for (const [g, es] of byGroup) {
    const ids = new Set(es.flatMap(e => [e.source, e.target]));
    if (ids.size < 3 || es.length !== ids.size - 1) continue;
    const next = new Map(), indeg = new Map();
    let ok = true;
    for (const e of es) {
      if (next.has(e.source)) ok = false;
      next.set(e.source, e.target);
      indeg.set(e.target, (indeg.get(e.target) ?? 0) + 1);
    }
    const heads = [...ids].filter(id => !indeg.has(id));
    if (!ok || heads.length !== 1 || [...indeg.values()].some(v => v > 1)) continue;
    const order = [heads[0]];
    while (next.has(order.at(-1)) && order.length <= ids.size) order.push(next.get(order.at(-1)));
    if (order.length !== ids.size || order.some(id => groupOf.has(id))) continue;
    if (!order.every((id, i) => i === 0 || linked(order[i - 1], id))) continue;
    const id = "G:" + g;
    const prefix = groupPrefix(order.map(m => nodes.get(m).data?.label ?? m));
    groups.set(id, {
      id, kind: "column", group: g, members: order, internal: [],
      label: `${prefix || display[g]?.label || g} · ${order.length} 层`,
      title: display[g]?.label ?? "",
      volume: order.reduce((s, m) => s + (Number(nodes.get(m).data?.volume) || 0), 0),
    });
    for (const m of order) groupOf.set(m, id);
  }

  // 1b. 计算簇：只靠传质边或微流边（≤ 参考流量 × 1e-9）连在一起的节点
  const parent = new Map();
  const find = x => { while (parent.get(x) !== x) { parent.set(x, parent.get(parent.get(x))); x = parent.get(x); } return x; };
  const union = (a, b) => {
    for (const x of [a, b]) if (!parent.has(x)) parent.set(x, x);
    parent.set(find(a), find(b));
  };
  for (const t of transfers) if (!groupOf.has(t.source) && !groupOf.has(t.target)) union(t.source, t.target);
  for (const e of water) if (micro.has(e.id) && !groupOf.has(e.source) && !groupOf.has(e.target)) union(e.source, e.target);
  const comps = new Map();
  for (const id of parent.keys()) append(comps, find(id), id);
  let ci = 0;
  for (const members of comps.values()) {
    if (members.length < 2) continue;
    members.sort((a, b) => graph.nodes.findIndex(n => n.id === a) - graph.nodes.findIndex(n => n.id === b));
    const id = "C:" + ci++;
    const labels = members.map(m => nodes.get(m).data?.label ?? m);
    const name = groupPrefix(labels) || majorityToken(labels) || "子模型";
    groups.set(id, {
      id, kind: "cluster", members, internal: [],
      label: `${name} 子模型 · ${members.length} 节点`,
      // 计算节点是同一反应器的不同切面，体积不可相加
      volume: Math.max(...members.map(m => Number(nodes.get(m).data?.volume) || 0)),
    });
    for (const m of members) groupOf.set(m, id);
  }

  // 1c. 宏图
  const macroOf = id => groupOf.get(id) ?? id;
  const macroEdges = [];
  for (const e of water) {
    if (micro.has(e.id)) continue;
    const s = macroOf(e.source), t = macroOf(e.target);
    if (s === t) { groups.get(s)?.internal.push(e); continue; }
    macroEdges.push({ id: e.id, source: s, target: t, srcMember: e.source, tgtMember: e.target, data: e.data, role: "water" });
  }

  // 1d. 隐式分离器：同源两条出边一条浓缩（a>1）一条稀释（a<1），且源节点还承担别的功能
  const separators = new Map();
  const outs = new Map();
  for (const e of macroEdges) append(outs, e.source, e);
  for (const [src, list] of outs) {
    const withCt = list.filter(e => e.data?.concentration_transform);
    const sharedOk = groups.has(src) || list.length > 2;
    if (!sharedOk) continue;
    const used = new Set();
    for (const hi of withCt) for (const lo of withCt) {
      if (hi === lo || used.has(hi) || used.has(lo) || hi.srcMember !== lo.srcMember) continue;
      const cts = Object.keys(hi.data.concentration_transform).filter(c => lo.data.concentration_transform[c]);
      const pair = cts.find(c => hi.data.concentration_transform[c].a > 1 && lo.data.concentration_transform[c].a < 1);
      if (!pair) continue;
      used.add(hi); used.add(lo);
      const sid = "S:" + hi.id;
      const aHi = hi.data.concentration_transform[pair].a, aLo = lo.data.concentration_transform[pair].a;
      separators.set(sid, { id: sid, hi: hi.id, lo: lo.id, sub: `底流 ×${fmt(aHi)} · 清液 ×${fmt(aLo)}` });
      macroEdges.push({ id: sid + ":in", source: src, target: sid, srcMember: hi.srcMember, tgtMember: sid,
        data: { flow_rate: flowOf(hi) + flowOf(lo) }, role: "separator" });
      for (const e of [hi, lo]) { e.source = sid; e.srcMember = sid; }
    }
  }

  const macroNodes = [];
  const seen = new Set();
  for (const n of graph.nodes) {
    const id = macroOf(n.id);
    if (seen.has(id)) continue;
    seen.add(id);
    if (groups.has(id)) {
      const g = groups.get(id);
      macroNodes.push({ id, type: "group", kind: g.kind, label: g.label, volume: g.volume, members: g.members });
    } else macroNodes.push({ id, type: n.type, label: n.data?.label ?? id, volume: n.data?.volume ?? null });
  }
  for (const s of separators.values()) macroNodes.push({ id: s.id, type: "separator", label: "固液分离", sub: s.sub, volume: null });

  return { graph, nodes, water, transfers, micro, qRef, groups, groupOf, separators, macroNodes, macroEdges };
}

function fmt(v) { return v >= 10 ? v.toFixed(1) : v >= 1 ? v.toFixed(2) : v.toFixed(3); }
function groupPrefix(labels) {
  let p = labels[0] ?? "";
  for (const l of labels) while (!l.startsWith(p)) p = p.slice(0, -1);
  return p.replace(/[\sA-Za-z0-9_·\-]*$/, "").trim();
}
function majorityToken(labels) {
  const count = new Map();
  for (const l of labels) { const t = l.split(/\s+/)[0]; count.set(t, (count.get(t) ?? 0) + 1); }
  const [tok, c] = [...count].sort((a, b) => b[1] - a[1])[0] ?? [];
  return c >= labels.length / 2 ? tok : "";
}

// ---------------------------------------------------------------------------
// 2. 宏观结构：主水线、回流、侧投加、副线甲板
// ---------------------------------------------------------------------------
export function analyzeMacro(fold) {
  const { macroNodes, macroEdges } = fold;
  const byId = new Map(macroNodes.map(n => [n.id, n]));
  const out = new Map();
  for (const e of macroEdges) append(out, e.source, e);

  // 2a. 主水线：输入→输出简单路径中瓶颈流量最大者，平局取更长
  let best = null, budget = 200000, isEnd;
  const visit = (v, path, edges, bott) => {
    if (--budget < 0) return;
    if (isEnd(v) && path.length > 1) {
      if (!best || bott > best.bott * (1 + 1e-9) || (Math.abs(bott - best.bott) <= best.bott * 1e-9 && path.length > best.path.length))
        best = { bott, path: [...path], edges: [...edges] };
      if (byId.get(v).type === "output" || !out.has(v)) return;
    }
    for (const e of out.get(v) ?? []) {
      if (path.includes(e.target)) continue;
      path.push(e.target); edges.push(e);
      visit(e.target, path, edges, Math.min(bott, flowOf(e)));
      path.pop(); edges.pop();
    }
  };
  // 没有标注进出水节点时，退回入度为 0 的源头与出度为 0 的汇点；全是环时任意节点可作终点
  const indeg = new Map(macroNodes.map(n => [n.id, 0]));
  for (const e of macroEdges) indeg.set(e.target, indeg.get(e.target) + 1);
  let sources = macroNodes.filter(n => n.type === "input" && out.has(n.id));
  if (!sources.length) sources = macroNodes.filter(n => !indeg.get(n.id) && out.has(n.id));
  if (!sources.length && macroEdges.length) sources = [byId.get(macroEdges[0].source)];
  const marked = macroNodes.some(n => n.type === "output" && indeg.get(n.id));
  const sinks = macroNodes.some(n => indeg.get(n.id) && !out.has(n.id));
  isEnd = id => marked ? byId.get(id).type === "output" : sinks ? !out.has(id) : true;
  for (const n of sources) visit(n.id, [n.id], [], Infinity);
  const main = best?.path ?? (macroNodes.length ? [macroNodes[0].id] : []);
  const idx = new Map(main.map((id, i) => [id, i]));
  const forward = new Set((best?.edges ?? []).map(e => e.id));

  // 2b. 主线之间的非前进边 = 管廊边（回流 / 跨越）
  const channel = macroEdges.filter(e => idx.has(e.source) && idx.has(e.target) && !forward.has(e.id));

  // 2c. 侧投加：不在主线上的输入，全部流向主线
  const sideInputs = macroNodes.filter(n => n.type === "input" && !idx.has(n.id) &&
    (out.get(n.id) ?? []).length > 0 && (out.get(n.id) ?? []).every(e => idx.has(e.target))).map(n => n.id);
  const side = new Set(sideInputs);

  // 2d. 副线：其余节点。只有一条入边、来自副线的输出 = 下挂
  const rest = macroNodes.filter(n => !idx.has(n.id) && !side.has(n.id)).map(n => n.id);
  const restSet = new Set(rest);
  const inEdges = new Map();
  for (const e of macroEdges) append(inEdges, e.target, e);
  const pendants = new Map(); // id -> source id
  for (const id of rest) {
    const ins = inEdges.get(id) ?? [];
    if (byId.get(id).type === "output" && ins.length === 1 && restSet.has(ins[0].source) && !(out.get(id) ?? []).length)
      pendants.set(id, ins[0].source);
  }
  const deck = rest.filter(id => !pendants.has(id));
  const deckSet = new Set(deck);

  // 主线连接：进入副线的边看源头位置，返回主线的边看目标位置
  const feeds = [], returns = [];
  for (const e of macroEdges) {
    if (idx.has(e.source) && deckSet.has(e.target)) feeds.push(idx.get(e.source));
    if (deckSet.has(e.source) && idx.has(e.target)) returns.push(idx.get(e.target));
  }
  const mean = a => a.length ? a.reduce((s, v) => s + v, 0) / a.length : 0;
  // 污泥从下游引出又回到上游时副线反向（U 型）
  const reversed = feeds.length > 0 && returns.length > 0 && mean(feeds) > mean(returns);

  return { byId, main, idx, forward, channel, sideInputs, pendants, deck, deckSet, reversed, out, inEdges };
}

function deckOrder(fold, M, reversed) {
  const { deck, deckSet, idx } = M;
  const indeg = new Map(deck.map(id => [id, 0]));
  const succ = new Map();
  for (const e of fold.macroEdges) if (deckSet.has(e.source) && deckSet.has(e.target)) {
    indeg.set(e.target, indeg.get(e.target) + 1);
    append(succ, e.source, e.target);
  }
  const anchor = id => {
    const xs = fold.macroEdges.filter(e => e.target === id && idx.has(e.source)).map(e => idx.get(e.source));
    return xs.length ? Math.max(...xs) : -1;
  };
  const order = [], left = new Set(deck);
  while (left.size) {
    let avail = [...left].filter(id => indeg.get(id) === 0);
    if (!avail.length) avail = [[...left].sort((a, b) => indeg.get(a) - indeg.get(b))[0]];
    // 反向甲板先放挂在主线最下游的节点
    avail.sort((a, b) => reversed ? anchor(b) - anchor(a) : anchor(a) - anchor(b));
    const id = avail[0];
    order.push(id); left.delete(id);
    for (const t of succ.get(id) ?? []) indeg.set(t, indeg.get(t) - 1);
  }
  return order;
}

// 单调回归（PAVA）：最小化 Σw(z−t)²，z 不减
function isotonic(targets, weights) {
  const blocks = [];
  targets.forEach((t, i) => {
    blocks.push({ sum: t * weights[i], w: weights[i], n: 1 });
    while (blocks.length > 1) {
      const b = blocks.at(-1), a = blocks.at(-2);
      if (a.sum / a.w <= b.sum / b.w) break;
      blocks.splice(-2, 2, { sum: a.sum + b.sum, w: a.w + b.w, n: a.n + b.n });
    }
  });
  return blocks.flatMap(b => Array(b.n).fill(b.sum / b.w));
}

// ---------------------------------------------------------------------------
// 3. 组内微观布局（展开视图）
// ---------------------------------------------------------------------------
function innerColumn(g, sizes) {
  const W = Math.max(...g.members.map(m => sizes.get(m).width));
  const rel = new Map(), faces = new Map();
  let y = 0;
  for (const m of g.members) {
    const s = sizes.get(m);
    rel.set(m, { x: (W - s.width) / 2, y });
    y += s.height + 56;
  }
  const at = new Map(g.members.map((m, i) => [m, i]));
  for (const e of g.internal) faces.set(e.id, at.get(e.target) < at.get(e.source) ? { source: "top", target: "bottom" } : { source: "bottom", target: "top" });
  return { rel, faces, width: W, height: y - 56 };
}

function innerCluster(g, fold, sizes, dir) {
  const inside = new Set(g.members);
  const entry = g.members.filter(m => fold.macroEdges.some(e => e.tgtMember === m && !inside.has(e.srcMember)));
  const exit = g.members.filter(m => !entry.includes(m) && fold.macroEdges.some(e => e.srcMember === m && !inside.has(e.tgtMember)));
  // 内部节点按微流链拓扑序
  const chainNext = new Map();
  for (const e of fold.water) if (fold.micro.has(e.id) && inside.has(e.source) && inside.has(e.target)) chainNext.set(e.source, e.target);
  const ordered = [];
  for (let cur = entry[0]; cur && chainNext.has(cur) && ordered.length < g.members.length; cur = chainNext.get(cur)) ordered.push(chainNext.get(cur));
  const internal = [...new Set([...ordered, ...g.members])].filter(m => !entry.includes(m) && !exit.includes(m));
  const k = Math.ceil(internal.length / 2);
  const top = internal.slice(0, k), bottom = internal.slice(k);
  const colW = Math.max(0, ...internal.map(m => sizes.get(m).width));
  const h = list => Math.max(0, ...list.map(m => sizes.get(m).height));
  const ends = [...entry, ...exit];
  const entryW = Math.max(0, ...entry.map(m => sizes.get(m).width)), exitW = Math.max(0, ...exit.map(m => sizes.get(m).width));
  const topH = h(top), botH = h(bottom);
  const midH = h(ends) + 2 * 40;
  const x0 = entryW + (internal.length ? 64 : 120);
  const xExit = x0 + (k ? k * colW + (k - 1) * 48 + 64 : 0);
  const width = xExit + exitW, height = topH + midH + botH;
  const rel = new Map();
  const midY = topH + midH / 2;
  entry.forEach((m, i) => rel.set(m, { x: 0, y: midY - sizes.get(m).height / 2 + i * 70 }));
  exit.forEach((m, i) => rel.set(m, { x: xExit, y: midY - sizes.get(m).height / 2 + i * 70 }));
  top.forEach((m, i) => rel.set(m, { x: x0 + i * (colW + 48), y: topH - sizes.get(m).height }));
  bottom.forEach((m, i) => rel.set(m, { x: x0 + i * (colW + 48), y: topH + midH }));
  if (dir < 0) for (const [m, p] of rel) p.x = width - p.x - sizes.get(m).width;
  const faces = new Map();
  for (const e of g.internal) {
    const a = rel.get(e.source), b = rel.get(e.target);
    const dx = b.x - a.x, dy = b.y - a.y;
    faces.set(e.id, Math.abs(dx) >= Math.abs(dy)
      ? (dx > 0 ? { source: "right", target: "left" } : { source: "left", target: "right" })
      : (dy > 0 ? { source: "bottom", target: "top" } : { source: "top", target: "bottom" }));
  }
  return { rel, faces, width, height };
}

// ---------------------------------------------------------------------------
// 4. 视图构建 + 坐标 + 端口
// ---------------------------------------------------------------------------
const FOLDED_SIZE = { column: { width: 168, height: 196 }, cluster: { width: 248, height: 112 }, separator: { width: 124, height: 56 } };

function viewOf(fold, expanded) {
  const nodes = [], edges = [], overlay = [];
  const memberGroup = new Map();
  for (const n of fold.macroNodes) {
    if (n.type === "group" && expanded) {
      for (const m of n.members) {
        const o = fold.nodes.get(m);
        nodes.push({ id: m, type: o.type, position: { x: 0, y: 0 }, data: { label: o.data?.label ?? m, volume: o.data?.volume } });
        memberGroup.set(m, n.id);
      }
    } else nodes.push({ id: n.id, type: n.type, position: { x: 0, y: 0 }, data: { label: n.label, volume: n.volume }, meta: n });
  }
  for (const e of fold.macroEdges) {
    edges.push({ id: e.id, source: expanded ? e.srcMember : e.source, target: expanded ? e.tgtMember : e.target, data: e.data, role: e.role });
  }
  if (expanded) {
    for (const g of fold.groups.values()) for (const e of g.internal) edges.push({ id: e.id, source: e.source, target: e.target, data: e.data, role: "internal" });
    for (const e of fold.water) if (fold.micro.has(e.id)) overlay.push({ id: e.id, source: e.source, target: e.target, kind: "micro" });
    for (const e of fold.transfers) overlay.push({ id: e.id, source: e.source, target: e.target, kind: "transfer", group: e.data?.group });
  }
  return { nodes, edges, overlay, memberGroup };
}

function arrange(fold, M, { expanded, sides, reversed, slotOrder, bindings, given, feedbackDeck = false, router = "channel" }) {
  const view = viewOf(fold, expanded);
  const graph = { nodes: view.nodes, edges: view.edges };
  const sizes = proposedSizes(graph, bindings).nodes;
  for (const [id, size] of given ?? []) if (sizes.has(id)) sizes.set(id, { ...size });
  for (const n of view.nodes) {
    if (n.type === "group") sizes.set(n.id, { ...FOLDED_SIZE[n.meta.kind] });
    if (n.type === "separator") sizes.set(n.id, { ...FOLDED_SIZE.separator });
  }
  const dir = reversed ? -1 : 1;
  const inner = new Map();
  const macroSize = new Map();
  for (const n of fold.macroNodes) {
    if (n.type === "group" && expanded) {
      const g = fold.groups.get(n.id);
      const lay = g.kind === "column" ? innerColumn(g, sizes) : innerCluster(g, fold, sizes, dir);
      inner.set(n.id, lay);
      macroSize.set(n.id, { width: lay.width, height: lay.height });
    } else macroSize.set(n.id, sizes.get(n.id));
  }
  const { main, idx, forward, channel, sideInputs, pendants, deckSet } = M;
  const order = deckOrder(fold, M, reversed);
  const pos = new Map(); // 宏节点左上角
  const W = id => macroSize.get(id).width, H = id => macroSize.get(id).height;
  const viewEndpoint = (e, end) => (expanded ? e[end === "source" ? "srcMember" : "tgtMember"] : e[end]);

  // 4a. 主线 x
  let x = 0;
  main.forEach((id, i) => {
    if (i > 0) {
      const e = fold.macroEdges.find(f => forward.has(f.id) && f.target === id);
      // 按显示用的两位小数估算标签宽度
      x += Math.max(GAP_X, labelSize({ data: { flow_rate: Number(flowOf(e).toFixed(2)) } }).width + 2 * STUB + 24);
    }
    pos.set(id, { x, y: -H(id) / 2 });
    x += W(id);
  });

  // 4b. 端口面
  const faces = new Map();
  const deckIndex = new Map(order.map((id, i) => [id, i]));
  for (const e of fold.macroEdges) {
    const s = e.source, t = e.target;
    let f;
    if (forward.has(e.id)) f = { source: "right", target: "left" };
    else if (idx.has(s) && idx.has(t)) { const side = sides.get(e.id) ?? "top"; f = { source: side, target: side }; }
    else if (sideInputs.includes(s)) f = { source: "bottom", target: "top" };
    else if (pendants.has(t)) f = { source: "bottom", target: "top" };
    else if (idx.has(s) && deckSet.has(t)) f = { source: "bottom", target: "top" };
    else if (deckSet.has(s) && idx.has(t)) f = { source: "top", target: "bottom" };
    else if (deckSet.has(s) && deckSet.has(t)) {
      // 相邻的副线节点直接相连，其余走甲板下方的管廊
      f = deckIndex.get(t) === deckIndex.get(s) + 1
        ? (reversed ? { source: "left", target: "right" } : { source: "right", target: "left" })
        : { source: "bottom", target: "bottom" };
    } else f = { source: "bottom", target: "top" };
    faces.set(e.id, f);
  }
  for (const lay of inner.values()) for (const [id, f] of lay.faces) faces.set(id, f);

  const topCount = channel.filter(e => faces.get(e.id).source === "top").length;
  const botCount = channel.length - topCount + fold.macroEdges.filter(e => (idx.has(e.source) && deckSet.has(e.target)) || (deckSet.has(e.source) && idx.has(e.target))).length;
  const underCount = fold.macroEdges.filter(e => pendants.has(e.target) || (deckSet.has(e.source) && deckSet.has(e.target) && faces.get(e.id).source === "bottom")).length;

  const viewPos = () => {
    const p = new Map();
    for (const [id, q] of pos) {
      if (inner.has(id)) for (const [m, r] of inner.get(id).rel) p.set(m, { x: q.x + r.x, y: q.y + r.y });
      else p.set(id, { ...q });
    }
    return p;
  };
  const vSize = id => sizes.get(id);

  // 4c. 端口槽位
  const assignSlots = vp => {
    const groupsByFace = new Map();
    for (const e of view.edges) {
      const f = faces.get(e.id);
      for (const end of ["source", "target"]) {
        const other = end === "source" ? e.target : e.source;
        append(groupsByFace, `${e[end]}|${f[end]}`, { e, end, other });
      }
    }
    const routes = new Map(), portsByNode = new Map();
    const center = id => { const q = vp.get(id), s = vSize(id); return { x: q.x + s.width / 2, y: q.y + s.height / 2 }; };
    for (const [key, list] of groupsByFace) {
      const [node, face] = key.split("|");
      const manual = slotOrder?.get(key);
      if (manual) list.sort((a, b) => manual.indexOf(`${a.e.id}:${a.end}`) - manual.indexOf(`${b.e.id}:${b.end}`));
      else list.sort((a, b) => (H_FACES.has(face) ? center(a.other).x - center(b.other).x : center(a.other).y - center(b.other).y) || (a.e.id < b.e.id ? -1 : 1));
      list.forEach((it, k) => {
        const id = `${face}-aw-auto-${k + 1}-${list.length}`;
        if (!routes.has(it.e.id)) routes.set(it.e.id, {});
        routes.get(it.e.id)[it.end + "Handle"] = id;
      });
      // 折叠柱：侧面端口落在对应层的高度
      const meta = view.nodes.find(n => n.id === node)?.meta;
      if (meta?.kind === "column" && !H_FACES.has(face) && list.length) {
        const offsets = new Map();
        for (const it of list) {
          const fe = fold.macroEdges.find(m => m.id === it.e.id);
          const member = it.end === "source" ? fe.srcMember : fe.tgtMember;
          const i = meta.members.indexOf(member);
          offsets.set(it.end + ":" + routes.get(it.e.id)[it.end + "Handle"], 100 * (i + 0.5) / meta.members.length);
        }
        portsByNode.set(node, { width: 0, height: 0, offsets });
      }
    }
    return { routes, portsByNode, groupsByFace };
  };
  const portPoint = (vp, slots, edgeId, end, nodeId) => {
    const handle = slots.routes.get(edgeId)[end + "Handle"];
    const [face, , , k, n] = handle.split("-");
    const pct = slots.portsByNode.get(nodeId)?.offsets.get(end + ":" + handle) ?? 100 * Number(k) / (Number(n) + 1);
    const q = vp.get(nodeId), s = vSize(nodeId);
    return H_FACES.has(face)
      ? { x: q.x + portInset(s.width, pct), y: face === "top" ? q.y : q.y + s.height }
      : { x: face === "left" ? q.x : q.x + s.width, y: q.y + portInset(s.height, pct) };
  };

  // 管廊沿线：两端只算端点所在的成员，中间的组整组算入
  const spanOf = e => {
    const a = idx.get(e.source), b = idx.get(e.target);
    return main.slice(Math.min(a, b), Math.max(a, b) + 1).flatMap(id => {
      if (!inner.has(id)) return [id];
      if (id === e.source) return [viewEndpoint(e, "source")];
      if (id === e.target) return [viewEndpoint(e, "target")];
      return [...inner.get(id).rel.keys()];
    });
  };
  let vp, slots;
  const settle = () => {
    // 主线：逐段对齐进出端口，保证主水线笔直
    for (let i = 1; i < main.length; i++) {
      const e = fold.macroEdges.find(f => forward.has(f.id) && f.target === main[i]);
      const from = portPoint(vp, slots, e.id, "source", viewEndpoint(e, "source"));
      const to = portPoint(vp, slots, e.id, "target", viewEndpoint(e, "target"));
      pos.get(main[i]).y += from.y - to.y;
      vp = viewPos();
    }
    const mainBottom = Math.max(...main.map(id => pos.get(id).y + H(id)));
    // 副线甲板：x 用加权单调回归，y 在主线下方留出管廊
    const sep = i => W(order[i]) / 2 + W(order[i + 1]) / 2 + Math.max(GAP_X, 120);
    const offs = [0];
    for (let i = 0; i + 1 < order.length; i++) offs.push(offs[i] + sep(i));
    const targets = [], weights = [];
    let lastT = null;
    // 目标：本节点端口与所连主线端口同 x（竖线拉直）。进料优先，没有进料才看返回
    order.forEach((id, i) => {
      let sum = 0, w = 0;
      const links = fold.macroEdges.filter(e => e.target === id && idx.has(e.source));
      const rets = fold.macroEdges.filter(e => e.source === id && idx.has(e.target));
      for (const [list, weight] of [[links, 10], [links.length ? [] : rets, 1]]) for (const e of list) {
        const mine = e.target === id ? "target" : "source", theirs = mine === "target" ? "source" : "target";
        const a = portPoint(vp, slots, e.id, theirs, viewEndpoint(e, theirs));
        const b = portPoint(vp, slots, e.id, mine, viewEndpoint(e, mine));
        const c = pos.get(id).x + W(id) / 2;
        sum += weight * (c + a.x - b.x); w += weight;
      }
      const t = w ? sum / w : lastT ?? 0;
      lastT = t;
      targets.push(dir > 0 ? t - offs[i] : -(t + offs[i]));
      weights.push(w || 1e-3);
    });
    const z = isotonic(targets, weights);
    const deckH = Math.max(0, ...order.map(H));
    const deckCenter = mainBottom + (botCount + 3) * TRACK + 40 + deckH / 2;
    order.forEach((id, i) => {
      const cx = dir > 0 ? z[i] + offs[i] : -z[i] - offs[i];
      pos.set(id, { x: cx - W(id) / 2, y: deckCenter - H(id) / 2 });
    });
    vp = viewPos();
    // 侧投加 / 下挂：对齐端口，拉直竖线
    for (const id of sideInputs) {
      const e = fold.macroEdges.find(f => f.source === id);
      const port = portPoint(vp, slots, e.id, "target", viewEndpoint(e, "target"));
      let roof = port.y;
      for (const c of channel) if (faces.get(c.id).source === "top") for (const v of spanOf(c)) roof = Math.min(roof, vp.get(v).y);
      pos.set(id, { x: port.x - W(id) / 2, y: roof - (topCount + 3) * TRACK - 40 - H(id) });
    }
    const deckBottom = Math.max(deckCenter, ...order.map(id => pos.get(id).y + H(id)));
    for (const id of pendants.keys()) {
      const e = fold.macroEdges.find(f => f.target === id);
      vp = viewPos();
      const port = portPoint(vp, slots, e.id, "source", viewEndpoint(e, "source"));
      pos.set(id, { x: port.x - W(id) / 2, y: deckBottom + (underCount + 3) * TRACK + 40 });
    }
    // 下挂输出互不重叠：按 x 排序后依次推开
    const hung = [...pendants.keys()].sort((a, b) => pos.get(a).x - pos.get(b).x);
    for (let i = 1; i < hung.length; i++) {
      const a = pos.get(hung[i - 1]), b = pos.get(hung[i]);
      b.x = Math.max(b.x, a.x + W(hung[i - 1]) + 48);
    }
    vp = viewPos();
  };

  // 初始：先粗放置，算槽位，再对齐两轮
  for (const id of [...order, ...sideInputs, ...pendants.keys()]) if (!pos.has(id)) pos.set(id, { x: 0, y: 400 });
  vp = viewPos();
  slots = assignSlots(vp);
  settle();
  for (let r = 0; r < 2; r++) { slots = assignSlots(vp); settle(); }
  slots = assignSlots(vp);

  // 4d. 组装通用路由所需的 layout
  for (const n of view.nodes) {
    const q = vp.get(n.id);
    n.position = { x: q.x, y: q.y };
  }
  const positions = new Map(view.nodes.map(n => [n.id, n.position]));
  const recycles = new Set(), corridors = new Map();
  for (const e of channel) {
    const span = spanOf(e);
    const f = faces.get(e.id);
    recycles.add(e.id);
    corridors.set(e.id, { axis: "x", row: span, from: f.source, to: f.target });
  }
  // 选项：副线↔主线的长竖线按回流处理（路由器最后排它们的轨道）
  if (feedbackDeck) for (const e of fold.macroEdges)
    if ((deckSet.has(e.source) && idx.has(e.target)) || (idx.has(e.source) && deckSet.has(e.target))) recycles.add(e.id);
  const layout = { positions, routes: slots.routes, portsByNode: slots.portsByNode, recycles, corridors };
  const sizesObj = { nodes: sizes, labels: new Map() };
  const base = { graph, view, layout, sizes: sizesObj, faces: slots.groupsByFace, groupsInner: inner, pos, macroSize };
  if (router !== "channel") return { ...base, quality: evaluateRouting(graph, layout, sizesObj).quality };

  // 4e. 管廊路由
  const fixed = new Map(positions);
  const port = (e, end) => ({ ...portPoint(fixed, slots, e.id, end, e[end]), side: slots.routes.get(e.id)[end + "Handle"].split("-")[0] });
  const macroE = new Map(fold.macroEdges.map(e => [e.id, e]));
  const channelIds = new Set(channel.map(e => e.id));
  const channelOf = e => {
    const m = macroE.get(e.id);
    if (!m) return null;
    if (channelIds.has(e.id)) return { name: faces.get(e.id).source, near: "both" };
    if (sideInputs.includes(m.source)) return { name: "top", near: "target" };
    if (idx.has(m.source) && deckSet.has(m.target)) return { name: "bottom", near: "source" };
    if (deckSet.has(m.source) && idx.has(m.target)) return { name: "bottom", near: "target" };
    if (pendants.has(m.target)) return { name: "under", near: "source" };
    if (deckSet.has(m.source) && deckSet.has(m.target) && faces.get(e.id).source === "bottom") return { name: "under", near: "both" };
    return null;
  };
  const mainView = main.flatMap(id => inner.has(id) ? [...inner.get(id).rel.keys()] : [id]);
  const deckView = order.flatMap(id => inner.has(id) ? [...inner.get(id).rel.keys()] : [id]);
  const channels = {};
  for (const name of ["top", "bottom", "under"]) {
    const xs = view.edges.filter(e => channelOf(e)?.name === name).flatMap(e => [port(e, "source").x, port(e, "target").x]);
    if (!xs.length) continue;
    const lo = Math.min(...xs), hi = Math.max(...xs);
    const overlapping = list => list.filter(id => fixed.get(id).x < hi && fixed.get(id).x + sizes.get(id).width > lo);
    if (name === "under") {
      const rows = overlapping(deckView);
      channels.under = { near: Math.max(...(rows.length ? rows : deckView).map(id => fixed.get(id).y + sizes.get(id).height)), sign: 1 };
      continue;
    }
    const found = overlapping(mainView), rows = found.length ? found : mainView;
    channels[name] = name === "bottom"
      ? { near: Math.max(...rows.map(id => fixed.get(id).y + sizes.get(id).height)), sign: 1 }
      : { near: Math.min(...rows.map(id => fixed.get(id).y)), sign: -1 };
  }
  const { points, planned } = routeChannels(view.edges, port, channelOf, channels);
  const boxes = new Map(view.nodes.map(n => [n.id, { x: fixed.get(n.id).x, y: fixed.get(n.id).y, w: sizes.get(n.id).width, h: sizes.get(n.id).height }]));
  const { quality, gaps } = evaluateRoutes(points, view.edges, boxes);
  const fmt = f => f == null ? "" : `${Number(Number(f).toFixed(2))} m³/h`;
  const labels = placeLabels(points, view.edges, boxes, e => fmt(e.data?.flow_rate));
  const routed = new Map(view.edges.map(e => [e.id, { from: port(e, "source"), to: { ...port(e, "target"), ...points.get(e.id).at(-1) },
    points: points.get(e.id), gaps: gaps.get(e.id), label: labels.get(e.id) }]));
  return { ...base, quality, routed, planned };
}

const better = compareBy("obstructions", "overlaps", "crossings", "bends", "length");

// ---------------------------------------------------------------------------
// 5. 搜索：管廊上/下 × 甲板方向 × 端口顺序，按完整路线评分
// ---------------------------------------------------------------------------
export function foldLayout(graph, { bindings, sizes, expanded = false, router = "channel" } = {}) {
  const fold = foldGraph(graph);
  const M = analyzeMacro(fold);
  const k = M.channel.length;
  let best = null, evals = 0;
  const tryOne = opts => {
    evals++;
    const r = arrange(fold, M, { expanded, bindings, given: sizes?.nodes, router, ...opts });
    if (!best || better(r.quality, best.res.quality) < 0) best = { res: r, opts };
    return r;
  };
  const combos = k <= 6 ? 1 << k : 0;
  for (const feedbackDeck of [false, true]) for (const reversed of [M.reversed, !M.reversed]) {
    if (!M.deck.length && (reversed !== M.reversed || feedbackDeck)) continue;
    if (router === "channel" && feedbackDeck) continue;
    if (combos) {
      for (let mask = 0; mask < combos; mask++) {
        const sides = new Map(M.channel.map((e, i) => [e.id, mask & (1 << i) ? "bottom" : "top"]));
        tryOne({ sides, reversed, feedbackDeck });
      }
    } else {
      const sides = new Map(M.channel.map(e => [e.id, "top"]));
      tryOne({ sides, reversed, feedbackDeck });
      for (const e of M.channel) {
        const s2 = new Map(best.opts.sides); s2.set(e.id, "bottom");
        tryOne({ sides: s2, reversed, feedbackDeck });
      }
    }
  }
  // 端口顺序坐标下降：每个面 ≤4 个端口时穷举排列
  for (let round = 0; round < 2; round++) {
    let improved = false;
    const faces = [...best.res.faces].filter(([, l]) => l.length >= 2 && l.length <= 4);
    for (const [key, list] of faces) {
      const base = list.map(it => `${it.e.id}:${it.end}`);
      for (const perm of permutations(base)) {
        if (perm.join() === base.join()) continue;
        const slotOrder = new Map(best.opts.slotOrder ?? []);
        slotOrder.set(key, perm);
        const before = best;
        tryOne({ ...best.opts, slotOrder });
        if (best !== before) improved = true;
      }
    }
    if (!improved) break;
  }
  const r = best.res;
  const routed = r.routed ?? routeHydraulicEdges(r.graph, r.layout, r.sizes);
  return { fold, macro: M, ...r, routed, opts: best.opts, evals };
}

function* permutations(a) {
  if (a.length <= 1) { yield a; return; }
  for (let i = 0; i < a.length; i++)
    for (const p of permutations([...a.slice(0, i), ...a.slice(i + 1)])) yield [a[i], ...p];
}
