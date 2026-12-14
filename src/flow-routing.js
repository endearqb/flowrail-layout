import { compareIds, connectedPorts, labelSize, nodeSize, portInset } from "./flow-ports.js";

// Geometry is in flow coordinates, before the viewport transform. Keep room for
// the widest hydraulic band and its arrow even when a result changes the flow.
const PAD = 12,
  STUB = 24,
  TRACK = 28;
const normal = { left: [-1, 0], right: [1, 0], top: [0, -1], bottom: [0, 1] };
const horizontal = (side) => side === "left" || side === "right";
const step = (p, distance) => ({ x: p.x + normal[p.side][0] * distance, y: p.y + normal[p.side][1] * distance });
const distance = (a, b) => Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
const between = (n, a, b) => n > Math.min(a, b) + 0.5 && n < Math.max(a, b) - 0.5;
const extent = (a, b, c, d) => Math.min(Math.max(a, b), Math.max(c, d)) - Math.max(Math.min(a, b), Math.min(c, d));

function simplify(points) {
  const result = [];
  for (const p of points) {
    const b = result.at(-1),
      a = result.at(-2);
    if (b && distance(b, p) < 0.001) continue;
    if (a && ((a.x === b.x && b.x === p.x) || (a.y === b.y && b.y === p.y))) {
      // Reversing at a stub would send the pipe back through its own arrow or card.
      if ((b.x - a.x) * (p.x - b.x) + (b.y - a.y) * (p.y - b.y) <= 0) return null;
      result.pop();
    }
    result.push(p);
  }
  return result.length > 1 ? result : null;
}

function segment(a, b) {
  const h = Math.abs(a.y - b.y) <= 0.5 && Math.abs(a.x - b.x) >= Math.abs(a.y - b.y);
  return {
    h,
    line: h ? a.y : a.x,
    lo: h ? Math.min(a.x, b.x) : Math.min(a.y, b.y),
    hi: h ? Math.max(a.x, b.x) : Math.max(a.y, b.y),
  };
}
function hits(s, r) {
  return s.h
    ? s.line > r.top && s.line < r.bottom && s.lo < r.right && s.hi > r.left
    : s.line > r.left && s.line < r.right && s.lo < r.bottom && s.hi > r.top;
}
function intersect(a, b) {
  if (a.h === b.h || !between(a.line, b.lo, b.hi) || !between(b.line, a.lo, a.hi)) return null;
  return a.h ? { x: b.line, y: a.line } : { x: a.line, y: b.line };
}
const sharedTrack = (a, b) => a.h === b.h && Math.abs(a.line - b.line) < 0.5 && extent(a.lo, a.hi, b.lo, b.hi) > 1;
const pipeSegments = points => points.slice(1).map((p, i) => segment(points[i], p));

// Move a shared straight onto its own parallel track. Interior segments can
// slide between two existing turns; at an actual handle keep a straight stub.
function offsetTrack(points, index, offset) {
  const a = points[index], b = points[index + 1], h = segment(a, b).h;
  const along = h ? "x" : "y", across = h ? "y" : "x";
  const jog = Math.sign(b[along] - a[along]) * STUB;
  const first = index === 0, last = index + 2 === points.length;
  if (Math.abs(b[along] - a[along]) <= STUB * (Number(first) + Number(last))) return;
  const near = { ...a, [along]: a[along] + (first ? jog : 0) };
  const far = { ...b, [along]: b[along] - (last ? jog : 0) };
  return simplify([...points.slice(0, index), ...(first ? [a, near] : []),
    { ...near, [across]: near[across] + offset }, { ...far, [across]: far[across] + offset },
    ...(last ? [far, b] : []), ...points.slice(index + 2)]);
}

function lowerLine(list, line) {
  let lo = 0, hi = list.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (list[mid].line < line) lo = mid + 1; else hi = mid; }
  return lo;
}

function dedupeCoords(set, pinA, pinB) {
  const sorted = [...set].sort((a, b) => a - b), result = [];
  for (const v of sorted) {
    const isPin = v === pinA || v === pinB, last = result.at(-1);
    if (last !== undefined && Math.abs(v - last) < 0.5) {
      if (isPin) {
        if (last === pinA || last === pinB) { if (v !== last) result.push(v); }
        else result[result.length - 1] = v;
      }
      continue;
    }
    result.push(v);
  }
  return result;
}

function separateTracks(pipes, boxes) {
  const runs = new Map(pipes.map(p => [p, pipeSegments(p.points)]));
  const shared = new Set();
  const sorted = [...runs].flatMap(([pipe, lines]) => lines.map(s => ({ ...s, pipe })))
    .sort((a, b) => Number(a.h) - Number(b.h) || a.line - b.line);
  for (const [i, s] of sorted.entries()) for (let j = i + 1; j < sorted.length; j++) {
    const t = sorted[j];
    if (t.h !== s.h || t.line - s.line >= 0.5) break;
    if (s.pipe !== t.pipe && sharedTrack(s, t)) { shared.add(s.pipe); shared.add(t.pipe); }
  }
  // Inspect both participants, including a short pipe drawn before a long collector.
  // Prefer the offset with fewer shared runs, then the fewest crossings.
  for (const pipe of [...pipes].reverse()) {
    if (!shared.has(pipe) || pipe.corridor) continue;
    const byAxis = { h: [], v: [] };
    for (const other of pipes) {
      if (other === pipe) continue;
      for (const t of runs.get(other)) (t.h ? byAxis.h : byAxis.v).push(t);
    }
    byAxis.h.sort((a, b) => a.line - b.line);
    byAxis.v.sort((a, b) => a.line - b.line);
    const obstacles = boxes.map(r => {
      const pad = r.id === pipe.edge.source || r.id === pipe.edge.target ? 0 : PAD;
      return { left: r.left - pad, right: r.right + pad, top: r.top - pad, bottom: r.bottom + pad };
    });
    const conflicts = s => {
      const list = s.h ? byAxis.h : byAxis.v;
      let count = 0;
      for (let k = lowerLine(list, s.line - 0.5); k < list.length && list[k].line - s.line < 0.5; k++) {
        if (sharedTrack(s, list[k])) count++;
      }
      return count;
    };
    const crossings = lines => {
      let cuts = 0;
      for (const s of lines) {
        const list = s.h ? byAxis.v : byAxis.h;
        for (let k = lowerLine(list, s.lo + 0.5); k < list.length && list[k].line < s.hi - 0.5; k++) {
          if (intersect(s, list[k])) cuts++;
        }
      }
      return cuts;
    };
    for (let i = runs.get(pipe).length - 1; i >= 0; i--) {
      const current = runs.get(pipe);
      if (!current[i] || !conflicts(current[i])) continue;
      const initial = current.reduce((n, s) => n + conflicts(s), 0);
      let bestCount = initial, fewestCuts = Infinity, bestPoints;
      for (const offset of [-TRACK, TRACK, -PAD, PAD, -2 * TRACK, 2 * TRACK, -3 * TRACK, 3 * TRACK, -4 * TRACK, 4 * TRACK]) {
        const points = offsetTrack(pipe.points, i, offset);
        if (!points) continue;
        const lines = pipeSegments(points);
        if (lines.some(s => obstacles.some(r => hits(s, r)))) continue;
        const count = lines.reduce((n, s) => n + conflicts(s), 0);
        if (count >= initial || count > bestCount) continue;
        const cuts = crossings(lines);
        if (count < bestCount || cuts < fewestCuts) { bestCount = count; fewestCuts = cuts; bestPoints = points; }
      }
      if (bestPoints) { pipe.points = bestPoints; runs.set(pipe, pipeSegments(bestPoints)); }
    }
  }
  return runs;
}
// Segments already routed. Each orientation is kept sorted by its line, so a
// candidate finds its near-parallel runs and the perpendicular runs it may cut
// by binary search instead of a scan. The matching costs are added in routing
// order, which keeps the floating-point sum identical to a plain scan.
class Tracks {
  constructor() { this.all = []; this.byLine = new Map([[true, []], [false, []]]); }
  add(s) {
    const list = this.byLine.get(s.h), entry = { s, order: this.all.length };
    list.splice(lowerBound(list, s.line), 0, entry);
    this.all.push(s);
  }
  cost(s) {
    const found = [];
    const parallel = this.byLine.get(s.h);
    for (let i = lowerBound(parallel, s.line - PAD); i < parallel.length && parallel[i].s.line < s.line + PAD; i++) {
      const { s: t, order } = parallel[i];
      if (Math.abs(s.line - t.line) < PAD) found.push([order, Math.max(0, extent(s.lo, s.hi, t.lo, t.hi)) * 64]);
    }
    const across = this.byLine.get(!s.h);
    for (let i = lowerBound(across, s.lo); i < across.length && across[i].s.line <= s.hi; i++) {
      const { s: t, order } = across[i];
      if (intersect(s, t)) found.push([order, 55]);
    }
    let cost = 0;
    for (const [, value] of found.sort((a, b) => a[0] - b[0])) cost += value;
    return cost;
  }
}
function lowerBound(list, line) {
  let lo = 0, hi = list.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (list[mid].s.line < line) lo = mid + 1; else hi = mid; }
  return lo;
}
const trackCost = (s, used) => used.cost(s);

// A local 2×2 compares two source slots and their two destination slots.
// If A turns first, its transverse segment can cut B's departure, and B's
// transverse segment can cut A's arrival. The two wings can reuse tracks.
function planDepartures(pipes) {
  const wings = new Map();
  for (const p of pipes) {
    const { from, to } = p;
    const axis = horizontal(from.side) ? "x" : "y", cross = axis === "x" ? "y" : "x";
    const sign = from.side === "right" || from.side === "bottom" ? 1 : -1;
    const room = (to[axis] - from[axis]) * sign;
    if (p.feedback || horizontal(from.side) !== horizontal(to.side) || from.side === to.side || room <= 2 * STUB) continue;
    const delta = to[cross] - from[cross];
    if (Math.abs(delta) <= 0.5) continue;
    const key = JSON.stringify([p.edge.source, from.side, Math.sign(delta)]);
    if (!wings.has(key)) wings.set(key, []);
    wings.get(key).push({ pipe: p, start: from[cross], end: to[cross], room });
  }
  const cuts = (a, b) => Number(between(b.start, a.start, a.end)) + Number(between(a.end, b.start, b.end));
  for (const fan of wings.values()) {
    if (fan.length < 2 || fan.every(p => p.pipe.edge.target === fan[0].pipe.edge.target)) continue;
    fan.sort((a, b) => Math.abs(b.end - b.start) - Math.abs(a.end - a.start) || compareIds(a.pipe.edge.id, b.pipe.edge.id));
    // Swap only for a strict improvement. Since the rails are adjacent, every
    // other pipe retains its turn order relative to both.
    for (let end = fan.length - 1; end > 0;) {
      let last = 0;
      for (let i = 0; i < end; i++) {
        const a = fan[i], b = fan[i + 1];
        if (cuts(b, a) >= cuts(a, b)) continue;
        fan[i] = b;
        fan[i + 1] = a;
        last = i;
      }
      end = last;
    }
    const room = Math.min(...fan.map(p => p.room)) - 2 * STUB;
    const pitch = Math.min(TRACK, room / (fan.length - 1));
    if (pitch < PAD) continue;
    fan.forEach(({ pipe }, i) => { pipe.departure = STUB + i * pitch; });
  }
}

// Visibility-grid search is only needed when simple jogs are all obstructed.
// Each state records its arrival axis so a turn has its own cost.
function aroundObstacles(a, b, xs, ys, obstacles, used, from, to) {
  const queue = [],
    costs = new Map(),
    previous = new Map();
  function push(item) {
    let i = queue.length;
    queue.push(item);
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (queue[parent].priority <= item.priority) break;
      queue[i] = queue[parent];
      i = parent;
    }
    queue[i] = item;
  }
  function pop() {
    const first = queue[0],
      last = queue.pop();
    if (!queue.length) return first;
    let i = 0;
    while (2 * i + 1 < queue.length) {
      let child = 2 * i + 1;
      if (child + 1 < queue.length && queue[child + 1].priority < queue[child].priority) child++;
      if (queue[child].priority >= last.priority) break;
      queue[i] = queue[child];
      i = child;
    }
    queue[i] = last;
    return first;
  }
  const start = { i: xs.indexOf(a.x), j: ys.indexOf(a.y), h: null, cost: 0, priority: 0, key: -1 };
  push(start);
  costs.set(start.key, 0);
  while (queue.length) {
    const cur = pop();
    if (cur.cost !== costs.get(cur.key)) continue;
    const p = { x: xs[cur.i], y: ys[cur.j] };
    if (p.x === b.x && p.y === b.y) {
      const points = [];
      for (let n = cur; n; n = previous.get(n.key)) points.push({ x: xs[n.i], y: ys[n.j] });
      return points.reverse();
    }
    for (const [di, dj] of [
      [-1, 0],
      [1, 0],
      [0, -1],
      [0, 1],
    ]) {
      const i = cur.i + di,
        j = cur.j + dj,
        h = di !== 0;
      if (i < 0 || i >= xs.length || j < 0 || j >= ys.length) continue;
      const q = { x: xs[i], y: ys[j] },
        s = segment(p, q);
      // Enter and leave the grid without doubling back through a real handle.
      if (cur === start && di*normal[from.side][0] + dj*normal[from.side][1] < 0) continue;
      if (q.x === b.x && q.y === b.y && di*normal[to.side][0] + dj*normal[to.side][1] > 0) continue;
      if (obstacles.some((r) => hits(s, r))) continue;
      const cost = cur.cost + distance(p, q) + (cur.h !== null && cur.h !== h ? 28 : 0) + trackCost(s, used);
      const key = (j * xs.length + i) * 2 + Number(h);
      if (cost >= (costs.get(key) ?? Infinity)) continue;
      costs.set(key, cost);
      previous.set(key, cur);
      push({ i, j, h, key, cost, priority: cost + distance(q, b) });
    }
  }
  return null;
}

function route(pipe, boxes, used) {
  const { from, to, edge, approach, feedback } = pipe;
  const a = step(from, STUB),
    b = step(to, STUB);
  const obstacles = boxes.map((r) => {
    const pad = r.id === edge.source || r.id === edge.target ? 0 : PAD;
    return { left: r.left - pad, right: r.right + pad, top: r.top - pad, bottom: r.bottom + pad };
  });
  const faced = normal[from.side][0] + normal[to.side][0] === 0 && normal[from.side][1] + normal[to.side][1] === 0;
  // A recycle with both ports on the outside face can turn directly onto the side rail.
  const facingReturn = feedback && from.side !== to.side;
  const sx = horizontal(from.side),
    forward = (to.x - from.x) * normal[from.side][0] + (to.y - from.y) * normal[from.side][1] > 0;
  let best,
    bestCost = Infinity,
    leastBlocked,
    leastHits = Infinity;
  function consider(raw) {
    const points = simplify(raw);
    if (!points) return false;
    const lines = [];
    let blocked = 0,
      congestion = 0,
      length = 0;
    for (let i = 1; i < points.length; i++) lines.push(segment(points[i - 1], points[i]));
    // A blocked candidate only competes on its hit count: stop counting once
    // it cannot beat the least blocked so far, and skip the congestion cost.
    for (const s of lines) {
      for (const r of obstacles) if (hits(s, r)) blocked++;
      if (blocked >= leastHits) return false;
    }
    if (blocked) {
      leastBlocked = points;
      leastHits = blocked;
      return false;
    }
    for (const [i, s] of lines.entries()) {
      congestion += trackCost(s, used);
      length += distance(points[i], points[i + 1]);
    }
    const cost = length + 28 * (points.length - 2) + congestion;
    if (cost < bestCost) {
      best = points;
      bestCost = cost;
    }
    return congestion === 0;
  }
  if (pipe.corridor) {
    const { axis, row } = pipe.corridor;
    const cross = axis === "x" ? "y" : "x";
    const sign = to.side === "top" || to.side === "left" ? -1 : 1;
    const boundary = Math.max(...boxes.filter(r => row.includes(r.id)).map(r => sign * r[to.side]));
    // Reserve a visible gutter along the entire row. An off-row underflow
    // can turn directly toward the head at the elevation of its source.
    const outer = Math.max(boundary + 3 * TRACK, sign * a[cross], sign * b[cross]);
    for (let lane = 0; lane < 5; lane++) {
      const rail = sign * (outer + lane * TRACK);
      if (consider([from, a, { ...a, [cross]: rail }, { ...b, [cross]: rail }, b, to])) return best;
    }
    if (best) return best;
  }
  if (faced && forward && !feedback) {
    if (Math.abs(sx ? from.y - to.y : from.x - to.x) <= 0.5) {
      // Draw the straight exactly orthogonal: both ports are computed separately
      // and may differ by rounding. Move the arrow tip, at most half a pixel.
      const end = sx ? { ...to, y: from.y } : { ...to, x: from.x };
      if (consider([from, end])) { pipe.to = end; return best; }
    } else {
      const jog = (turn) => sx
        ? [from, a, { x: turn.x, y: from.y }, { x: turn.x, y: to.y }, b, to]
        : [from, a, { x: from.x, y: turn.y }, { x: to.x, y: turn.y }, b, to];
      if (pipe.departure !== undefined && consider(jog(step(from, pipe.departure)))) return best;
      const room = sx ? Math.abs(from.x - to.x) : Math.abs(from.y - to.y);
      if (consider(jog(step(to, Math.min(approach || 40, room - STUB))))) return best;
    }
  }
  const xs = new Set([a.x, b.x]),
    ys = new Set([a.y, b.y]);
  for (const r of obstacles) {
    xs.add(r.left - PAD);
    xs.add(r.right + PAD);
    ys.add(r.top - PAD);
    ys.add(r.bottom + PAD);
  }
  for (const s of used.all) {
    const coords = s.h ? ys : xs;
    coords.add(s.line - TRACK);
    coords.add(s.line + TRACK);
  }
  const xsList = dedupeCoords(xs, a.x, b.x), ysList = dedupeCoords(ys, a.y, b.y);
  if (!facingReturn) {
    consider([from, a, { x: b.x, y: a.y }, b, to]);
    consider([from, a, { x: a.x, y: b.y }, b, to]);
  }
  for (const x of xsList) {
    if (facingReturn && !sx && x >= Math.min(a.x, b.x) - PAD && x <= Math.max(a.x, b.x) + PAD) continue;
    if (!facingReturn || !sx) consider([from, a, { x, y: a.y }, { x, y: b.y }, b, to]);
  }
  for (const y of ysList) {
    if (facingReturn && sx && y >= Math.min(a.y, b.y) - PAD && y <= Math.max(a.y, b.y) + PAD) continue;
    if (!facingReturn || sx) consider([from, a, { x: a.x, y }, { x: b.x, y }, b, to]);
  }
  if (!best) {
    const steps = aroundObstacles(a, b, xsList, ysList, obstacles, used, from, to);
    if (steps) consider([from, ...steps, to]);
  }
  // Manually overlapping cards can physically enclose a port. Keep its real endpoints reachable.
  return best ?? leastBlocked ?? [from, a, { x: b.x, y: a.y }, b, to];
}

function labelPoint(pipe, boxes, labels, segments) {
  const { points, size, gaps } = pipe;
  const bounds = (p) => ({
    left: p.x - size.width / 2 - 4,
    right: p.x + size.width / 2 + 4,
    top: p.y - size.height / 2 - 4,
    bottom: p.y + size.height / 2 + 4,
  });
  const hitsRect = (o, r) => o.left < r.right && o.right > r.left && o.top < r.bottom && o.bottom > r.top;
  const overlaps = (r) => boxes.some((o) => hitsRect(o, r)) || labels.some((o) => hitsRect(o, r));
  const crosses = (r) =>
    gaps.some((g) => g.x + PAD > r.left && g.x - PAD < r.right && g.y + PAD > r.top && g.y - PAD < r.bottom) ||
    segments.some((other) => other.owner !== pipe && hits(other, r));
  let best,
    bestScore = Infinity;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1],
      b = points[i],
      s = segment(a, b),
      length = s.hi - s.lo;
    if (length < 1) continue;
    const half = (s.h ? size.width : size.height) / 2;
    for (const fraction of [0.5, 0.25, 0.75, 0.125, 0.875]) {
      const p = { x: a.x + (b.x - a.x) * fraction, y: a.y + (b.y - a.y) * fraction };
      const r = bounds(p);
      const clearance = Math.min(fraction, 1 - fraction) * length - half;
      const score =
        (overlaps(r) ? 1e7 : 0) + (crosses(r) ? 1e5 : 0) + Math.max(0, 20 - clearance) * 100 + i + Math.abs(0.5 - fraction);
      if (score < bestScore) {
        bestScore = score;
        best = { p, r };
      }
    }
  }
  // A fixed vertical train may have less than a label's height above or
  // below a delay. Use the clear side of that port without moving the train.
  if (!best || overlaps(best.r)) {
    for (const [id, port] of [[pipe.edge.source, pipe.from], [pipe.edge.target, pipe.to]]) {
      if (horizontal(port.side)) continue;
      const delay = boxes.find(b => b.id === id && b.delay);
      if (!delay) continue;
      const offset = size.width / 2 + 8;
      for (const y of [port.y, port.y - normal[port.side][1] * size.height / 2]) {
        for (const x of [delay.right + offset, delay.left - offset]) {
          const p = { x, y }, r = bounds(p);
          if (overlaps(r) || crosses(r)) continue;
          labels.push(r);
          return p;
        }
      }
    }
  }
  if (!best) return points[0];
  labels.push(best.r);
  return best.p;
}

function routePipes(graph, layout, sizes) {
  const boxes = graph.nodes.map((n) => {
    const size = sizes.nodes.get(n.id) ?? nodeSize(n),
      ports = layout.portsByNode.get(n.id);
    const { x: left, y: top } = layout.positions.get(n.id) ?? n.position;
    return {
      id: n.id,
      delay: n.type === "hydraulic_delay",
      left,
      top,
      right: left + Math.max(size.width, ports?.width ?? 0),
      bottom: top + Math.max(size.height, ports?.height ?? 0),
    };
  });
  const byId = new Map(boxes.map((n) => [n.id, n]));
  const anchor = connectedPorts(graph.edges, layout.routes, layout.portsByNode);
  function port(edge, end) {
    const n = byId.get(edge[end]),
      { side, percent: fraction } = anchor(edge, end);
    if (horizontal(side))
      return { side, x: side === "left" ? n.left : n.right, y: n.top + portInset(n.bottom - n.top, fraction) };
    return { side, x: n.left + portInset(n.right - n.left, fraction), y: side === "top" ? n.top : n.bottom };
  }
  const pipes = graph.edges
    .filter((e) => e.data?.kind !== "transfer" && byId.has(e.source) && byId.has(e.target))
    .map((edge) => ({
      edge,
      from: port(edge, "source"),
      to: port(edge, "target"),
      approach: layout.routes.get(edge.id)?.approach,
      size: sizes.labels.get(edge.id) ?? labelSize(edge),
      feedback: layout.recycles.has(edge.id) || layout.corridors?.has(edge.id),
      gaps: [],
    }));
  planDepartures(pipes);
  pipes.sort(
    (a, b) =>
      Number(a.feedback) - Number(b.feedback) ||
      distance(a.from, a.to) - distance(b.from, b.to) ||
      compareIds(a.edge.id, b.edge.id),
  );
  const tracks = new Tracks();
  for (const p of pipes) {
    const c = layout.corridors?.get(p.edge.id);
    if (c && p.from.side === c.from && p.to.side === c.to) p.corridor = c;
    p.points = route(p, boxes, tracks);
    for (const s of pipeSegments(p.points)) tracks.add(s);
  }
  const runs = separateTracks(pipes, boxes);
  const segments = [], hSegs = [], vSegs = [];
  for (const p of pipes) {
    for (const s of runs.get(p)) {
      const item = { ...s, owner: p };
      segments.push(item);
      (item.h ? hSegs : vSegs).push(item);
    }
  }
  hSegs.sort((a, b) => a.line - b.line);
  vSegs.sort((a, b) => a.line - b.line);
  for (const h of hSegs) {
    for (let i = lowerLine(vSegs, h.lo + 0.5); i < vSegs.length && vSegs[i].line < h.hi - 0.5; i++) {
      const v = vSegs[i];
      if (between(h.line, v.lo, v.hi)) v.owner.gaps.push({ x: v.line, y: h.line });
    }
  }
  return { pipes, boxes, segments, hSegs, vSegs };
}

export function routeHydraulicEdges(graph, layout, sizes) {
  const { pipes, boxes, segments } = routePipes(graph, layout, sizes);
  const labels = [], result = new Map();
  for (const p of pipes)
    result.set(p.edge.id, {
      points: p.points,
      from: p.from,
      to: p.to,
      gaps: p.gaps,
      label: labelPoint(p, boxes, labels, segments),
    });
  return result;
}

function boxLower(list, key, value) {
  let lo = 0, hi = list.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (list[mid][key] < value) lo = mid + 1; else hi = mid; }
  return lo;
}

// Host arrangement compares the final orthogonal centerlines, including pairs
// that share a source. Ordinary canvas renders never run a candidate search.
export function evaluateRouting(graph, layout, sizes = { nodes: new Map(), labels: new Map() }) {
  const { pipes, boxes, segments, hSegs, vSegs } = routePipes(graph, layout, sizes);
  const countOverlaps = list => {
    let count = 0;
    for (let i = 0; i < list.length; i++) {
      const s = list[i];
      for (let j = i + 1; j < list.length; j++) {
        const t = list[j];
        if (t.line - s.line >= 0.5) break;
        if (s.owner !== t.owner && extent(s.lo, s.hi, t.lo, t.hi) > 1) count++;
      }
    }
    return count;
  };
  const overlaps = countOverlaps(hSegs) + countOverlaps(vSegs);
  const boxesByLeft = [...boxes].sort((a, b) => a.left - b.left);
  const boxesByTop = [...boxes].sort((a, b) => a.top - b.top);
  const maxW = Math.max(0, ...boxes.map(r => r.right - r.left));
  const maxH = Math.max(0, ...boxes.map(r => r.bottom - r.top));
  let obstructions = 0;
  for (const s of hSegs) {
    const { source, target } = s.owner.edge;
    for (let i = boxLower(boxesByTop, "top", s.line - maxH); i < boxesByTop.length && boxesByTop[i].top < s.line; i++) {
      const r = boxesByTop[i];
      if (r.id !== source && r.id !== target && s.line < r.bottom && s.lo < r.right && s.hi > r.left) obstructions++;
    }
  }
  for (const s of vSegs) {
    const { source, target } = s.owner.edge;
    for (let i = boxLower(boxesByLeft, "left", s.line - maxW); i < boxesByLeft.length && boxesByLeft[i].left < s.line; i++) {
      const r = boxesByLeft[i];
      if (r.id !== source && r.id !== target && s.line < r.right && s.lo < r.bottom && s.hi > r.top) obstructions++;
    }
  }
  for (let i = 0; i < boxesByLeft.length; i++) {
    const r = boxesByLeft[i];
    for (let j = i + 1; j < boxesByLeft.length; j++) {
      const other = boxesByLeft[j];
      if (other.left >= r.right) break;
      if (r.top < other.bottom && r.bottom > other.top) obstructions++;
    }
  }
  let length = 0;
  for (const s of segments) length += s.hi - s.lo;
  return {
    pipes,
    quality: {
      obstructions,
      overlaps,
      crossings: pipes.reduce((sum, p) => sum + p.gaps.length, 0),
      width: Math.max(...boxes.map(r => r.right)) - Math.min(...boxes.map(r => r.left)),
      height: Math.max(...boxes.map(r => r.bottom)) - Math.min(...boxes.map(r => r.top)),
      bends: pipes.reduce((sum, p) => sum + p.points.length - 2, 0),
      length,
    },
  };
}

export function routingQuality(graph, layout, sizes = { nodes: new Map(), labels: new Map() }) {
  return evaluateRouting(graph, layout, sizes).quality;
}
