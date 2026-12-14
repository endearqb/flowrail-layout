import { compareIds } from "./flow-ports.js";
import { median } from "./flow-order.js";

// Longest-path layers describe the forward drawing constraints, never the physical connections.
const crossAxis = axis => axis === "x" ? "y" : "x";
const sizeOf = axis => axis === "x" ? "width" : "height";

export function rankBranches(component, zones, preserveTurns = false, allowSerial = false, forcedAxis = null) {
  const { nodes, links } = component;
  const incoming = new Map(nodes.map(n => [n, []])), outgoing = new Map(nodes.map(n => [n, []]));
  for (const { source, target } of links) {
    incoming.get(target).push(source);
    outgoing.get(source).push(target);
  }
  const branches = peers => peers.some(peer => peer !== peers[0]);
  if (!allowSerial && !nodes.some(n => branches(outgoing.get(n)) || branches(incoming.get(n)))) return;
  const degree = new Map(nodes.map(n => [n, incoming.get(n).length]));
  const queue = nodes.filter(n => degree.get(n) === 0), rank = new Map(nodes.map(n => [n, 0]));
  for (let i = 0; i < queue.length; i++) {
    const n = queue[i];
    for (const next of outgoing.get(n)) {
      rank.set(next, Math.max(rank.get(next), rank.get(n) + 1));
      degree.set(next, degree.get(next) - 1);
      if (!degree.get(next)) queue.push(next);
    }
  }
  if (queue.length !== nodes.length) return;

  // On a wide fan every destination can be farther sideways than forward.
  // Prefer a unanimous direction; use the spatial vote on a diagonal or mixed train.
  const balance = { x: 0, y: 0 };
  for (const { source, target } of links) {
    balance.x += Math.sign(target.x - source.x);
    balance.y += Math.sign(target.y - source.y);
  }
  let axis = forcedAxis || component.axis;
  const other = crossAxis(axis);
  if (!forcedAxis && Math.abs(balance[axis]) !== links.length && Math.abs(balance[other]) === links.length) axis = other;
  const direction = Math.sign(balance[axis]) || 1, cross = crossAxis(axis);
  // A serial run explicitly drawn across the main flow (e.g. final polishing)
  // carries its own direction. Keep the author's rows and route that train locally.
  if (preserveTurns && nodes.some(n => {
    const ins = incoming.get(n), outs = outgoing.get(n);
    if (ins.length !== 1 || outs.length !== 1) return false;
    const from = ins[0], to = outs[0];
    return from[axis] === n[axis] && n[axis] === to[axis] && (n[cross] - from[cross]) * (to[cross] - n[cross]) > 0;
  })) return;
  const rows = [];
  for (const n of nodes) {
    const layer = rank.get(n);
    if (!rows[layer]) rows[layer] = [];
    rows[layer].push(n);
  }
  for (const row of rows) row.sort((a, b) => a[cross] - b[cross] || direction * (a[axis] - b[axis]) || compareIds(a.id, b.id));

  // Sweep both ways. Keep members of an explicit zone together within the rank.
  // Stable ties preserve the previous sweep's downstream order amongst siblings.
  const order = new Map();
  const record = row => row.forEach((n, i) => order.set(n, (i + 0.5) / row.length));
  rows.forEach(record);
  function sweep(sequence, peers) {
    for (const row of sequence) {
      const key = n => peers.get(n).length ? median(peers.get(n).map(p => order.get(p))) : order.get(n);
      const keys = new Map(row.map(n => [n, key(n)]));
      const groups = new Map();
      for (const n of row) {
        const group = zones.get(n.id) ?? n;
        if (!groups.has(group)) groups.set(group, []);
        groups.get(group).push(n);
      }
      const blocks = [...groups.values()].map(members => ({
        key: median(members.map(n => keys.get(n))), members: members.sort((a, b) => keys.get(a) - keys.get(b)),
      }));
      let i = 0;
      for (const block of blocks.sort((a, b) => a.key - b.key)) for (const n of block.members) row[i++] = n;
      record(row);
    }
  }
  sweep(rows, incoming);
  sweep([...rows].reverse(), outgoing);
  sweep(rows, incoming);
  return { rows, incoming, outgoing, axis, direction,
    start: Math.min(...nodes.map(n => n[axis])), margin: Math.min(...nodes.map(n => n[cross])) };
}

function tarjanSCC(nodes, links) {
  const adj = new Map(nodes.map(n => [n, []]));
  for (const link of links) adj.get(link.source).push(link.target);
  let index = 0;
  const indices = new Map(), low = new Map(), onStack = new Set(), stack = [], sccs = [];
  function visit(v) {
    indices.set(v, index);
    low.set(v, index);
    index++;
    stack.push(v);
    onStack.add(v);
    for (const w of adj.get(v)) {
      if (!indices.has(w)) {
        visit(w);
        low.set(v, Math.min(low.get(v), low.get(w)));
      } else if (onStack.has(w)) {
        low.set(v, Math.min(low.get(v), indices.get(w)));
      }
    }
    if (low.get(v) === indices.get(v)) {
      const comp = new Set();
      while (true) {
        const w = stack.pop();
        onStack.delete(w);
        comp.add(w);
        if (w === v) break;
      }
      sccs.push(comp);
    }
  }
  for (const n of nodes) if (!indices.has(n)) visit(n);
  return sccs;
}

// Compute shortest-hop distances inside an SCC from entry/exit boundary nodes so
// a continuous forward process backbone is kept ahead of high-flow internal recycles.
function bfsDistances(seeds, adj) {
  const dist = new Map(seeds.map(n => [n, 0]));
  const queue = [...seeds];
  for (let i = 0; i < queue.length; i++) {
    const cur = queue[i], nextDist = dist.get(cur) + 1;
    for (const peer of adj.get(cur)) {
      if (!dist.has(peer)) {
        dist.set(peer, nextDist);
        queue.push(peer);
      }
    }
  }
  return dist;
}

function breakCycles(nodes, links, axis, direction) {
  const returns = new Set();
  const sccs = tarjanSCC(nodes, links);
  for (const comp of sccs) {
    if (comp.size <= 1) continue;
    const outAdj = new Map([...comp].map(n => [n, []]));
    const inAdj = new Map([...comp].map(n => [n, []]));
    const hasExtIn = new Set(), hasExtOut = new Set();
    const compLinks = [];
    for (const link of links) {
      const sIn = comp.has(link.source), tIn = comp.has(link.target);
      if (sIn && tIn) {
        outAdj.get(link.source).push(link.target);
        inAdj.get(link.target).push(link.source);
        compLinks.push(link);
      } else if (!sIn && tIn) hasExtIn.add(link.target);
      else if (sIn && !tIn) hasExtOut.add(link.source);
    }
    const entries = [...comp].filter(n => n.type === "input" || hasExtIn.has(n));
    const exits = [...comp].filter(n => n.type === "output" || hasExtOut.has(n));
    const entryDist = entries.length ? bfsDistances(entries, outAdj) : null;
    const exitDist = exits.length ? bfsDistances(exits, inAdj) : null;
    const backboneScore = link => {
      let score = 0;
      if (entryDist) {
        const ds = entryDist.get(link.source), dt = entryDist.get(link.target);
        if (ds !== undefined && dt !== undefined) score += Math.sign(dt - ds);
      }
      if (exitDist) {
        const ds = exitDist.get(link.source), dt = exitDist.get(link.target);
        if (ds !== undefined && dt !== undefined) score += Math.sign(ds - dt);
      }
      return score;
    };
    const priority = [...compLinks].sort((a, b) =>
      backboneScore(b) - backboneScore(a) ||
      (Number(b.edge.data?.flow_rate) || 0) - (Number(a.edge.data?.flow_rate) || 0) ||
      direction * (Math.sign(b.target[axis] - b.source[axis]) - Math.sign(a.target[axis] - a.source[axis])) ||
      compareIds(a.edge.id, b.edge.id));
    const forward = new Map([...comp].map(n => [n, []]));
    for (const link of priority) {
      const reached = new Set([link.target]);
      for (const n of reached) {
        if (n === link.source) break;
        for (const peer of forward.get(n)) reached.add(peer);
      }
      if (reached.has(link.source)) returns.add(link);
      else forward.get(link.source).push(link.target);
    }
  }
  return returns;
}

// Prefer the source-to-sink backbone and larger through-flow at splits and joins.
// A link that closes a directed cycle remains in the engineering graph and takes an outside return.
export function rankProcess(component, zones, style, forcedAxis = null) {
  const { nodes, links, axis, direction } = component;
  const incoming = Map.groupBy(links, link => link.target);
  const hasJoin = [...incoming.values()].some(group => new Set(group.map(e => e.source)).size > 1);
  const returns = breakCycles(nodes, links, axis, direction);
  if (!hasJoin && !returns.size) return;
  const priority = [...links].sort((a, b) => (Number(b.edge.data?.flow_rate) || 0) - (Number(a.edge.data?.flow_rate) || 0) ||
    direction * (Math.sign(b.target[axis] - b.source[axis]) - Math.sign(a.target[axis] - a.source[axis])) ||
    compareIds(a.edge.id, b.edge.id));
  let plan = returns.size || forcedAxis
    ? rankBranches({ ...component, links: links.filter(link => !returns.has(link)) }, zones, false, true, forcedAxis)
    : rankBranches(component, zones);
  if (!plan || (!returns.size && !forcedAxis && plan.rows[0].length < 2)) return;
  if (style === "stages") return { ...plan, returns };
  const prev = new Map(), next = new Map();
  for (const link of priority) {
    if (returns.has(link) || next.has(link.source) || prev.has(link.target)) continue;
    next.set(link.source, link.target);
    prev.set(link.target, link.source);
  }
  // Keep successive equipment in one lane. Start with the layer sweeps' order,
  // which accounts for downstream collectors and explicit process zones.
  const order = new Map();
  for (const row of plan.rows) row.forEach((n, i) => order.set(n, (i + 0.5) / row.length));
  const lanes = [];
  for (const start of nodes.filter(n => !prev.has(n))) {
    const members = [];
    for (let n = start; n; n = next.get(n)) members.push(n);
    lanes.push({ members, order: median(members.map(n => order.get(n))) });
  }
  const cross = crossAxis(plan.axis);
  lanes.sort((a, b) => a.order - b.order || a.members[0][cross] - b.members[0][cross] || compareIds(a.members[0].id, b.members[0].id));
  const trains = lanes.map(lane => lane.members);
  orderProcessTrains(trains, plan.rows, links.filter(link => !returns.has(link)));
  if (style === "transpose") {
    plan.axis = cross;
    plan.start = Math.min(...nodes.map(n => n[cross]));
    plan.margin = Math.min(...nodes.map(n => n[axis]));
  }
  return { ...plan, lanes: trains, returns, prev, next };
}

// Compare each train with its neighbours across the common span of their
// forward links. Move the whole train, including its upstream inlet.
function orderProcessTrains(trains, rows, links) {
  // For very large proposals keep the linear layer sweeps' order instead of
  // testing insertions against every pair of forward edges.
  if (trains.length * links.length ** 2 > 2_000_000) return;
  const stage = new Map(), lane = new Map();
  rows.forEach((row, i) => row.forEach(node => stage.set(node, i)));
  const pairs = [];
  for (const [i, a] of links.entries()) for (let j = 0; j < i; j++) {
    const b = links[j];
    if (a.source === b.source || a.target === b.target) continue;
    const lo = Math.max(stage.get(a.source), stage.get(b.source)), hi = Math.min(stage.get(a.target), stage.get(b.target));
    if (hi <= lo) continue;
    const fraction = (edge, x) => (x - stage.get(edge.source)) / (stage.get(edge.target) - stage.get(edge.source));
    pairs.push([a, b, fraction(a, lo), fraction(b, lo), fraction(a, hi), fraction(b, hi)]);
  }
  const height = (e, t) => lane.get(e.source) * (1 - t) + lane.get(e.target) * t;
  function cost() {
    trains.forEach((members, i) => members.forEach(n => lane.set(n, i)));
    let cuts = 0;
    for (const [a, b, al, bl, ah, bh] of pairs)
      if ((height(a, al) - height(b, bl)) * (height(a, ah) - height(b, bh)) < 0) cuts++;
    return cuts + links.reduce((sum, e) => sum + Math.abs(lane.get(e.source) - lane.get(e.target)), 0) / (1 + links.length * trains.length);
  }
  let best = cost();
  for (const train of [...trains]) {
    const start = trains.indexOf(train);
    let at = start;
    // A bounded insertion neighbourhood keeps dense multi-inlet proposals interactive.
    for (let i = Math.max(0, start - 5); i <= Math.min(trains.length - 1, start + 5); i++) {
      trains.splice(trains.indexOf(train), 1);
      trains.splice(i, 0, train);
      const score = cost();
      if (score < best) { best = score; at = i; }
    }
    trains.splice(trains.indexOf(train), 1);
    trains.splice(at, 0, train);
  }
}

// In an equally readable drawing prefer aligning members of each process stage.
export function stageSpread(plans, graph, positions) {
  const coordsById = positions.size ? positions : new Map(graph.nodes.map(n => [n.id, n.position]));
  let spread = 0;
  for (const { rows, axis } of plans) {
    for (const row of rows) {
      const coords = row.map(n => coordsById.get(n.id)[axis]);
      spread += Math.max(...coords) - Math.min(...coords);
    }
  }
  return spread;
}

// Anchor the most crowded rank. Place each adjoining rank at the medians of
// the already positioned peers, leaving room for the full, port-expanded cards.
export function placeRanks(plan, gap, stageGap, track) {
  const { rows, axis, direction, start, margin, incoming, outgoing } = plan;
  const cross = crossAxis(axis), size = sizeOf(cross), length = sizeOf(axis);
  const span = row => row.reduce((s, n) => s + n[size] + gap, -gap);
  const widths = rows.map(span), widest = Math.max(...widths), anchor = widths.indexOf(widest);
  const center = new Map();
  let cursor = margin;
  for (const n of rows[anchor]) {
    n[cross] = cursor;
    center.set(n, cursor + n[size] / 2);
    cursor += n[size] + gap;
  }
  function pack(row, peers) {
    let next = margin;
    for (const [i, n] of row.entries()) {
      const neighbors = peers.get(n).filter(p => center.has(p));
      const desired = neighbors.length ? median(neighbors.map(p => center.get(p))) : margin + (i + 0.5) * widest / row.length;
      n[cross] = Math.max(next, Math.round(desired - n[size] / 2));
      center.set(n, n[cross] + n[size] / 2);
      next = n[cross] + n[size] + gap;
    }
  }
  for (let i = anchor - 1; i >= 0; i--) pack(rows[i], outgoing);
  for (let i = anchor + 1; i < rows.length; i++) pack(rows[i], incoming);
  if (plan.lanes) {
    let lane = margin;
    for (const members of plan.lanes) {
      const width = Math.max(...members.map(n => n[size]));
      for (const n of members) n[cross] = Math.round(lane + (width - n[size]) / 2);
      lane += width + gap;
    }
  }
  let stage = start;
  const spatialRows = direction > 0 ? rows : [...rows].reverse();
  for (const [i, row] of spatialRows.entries()) {
    for (const n of row) n[axis] = stage;
    const upstream = direction > 0 ? row : (spatialRows[i + 1] ?? []);
    const lanes = Math.max(1, ...upstream.map(n => outgoing.get(n).length));
    stage += Math.max(...row.map(n => n[length])) + Math.max(stageGap, (lanes + 1) * track);
  }
  // Grow a mixed manual/automatic train relative to its closest fixed stage and lane.
  // Take every offset before moving anything, including when card sizes change on pass two.
  if (plan.anchors?.size) {
    const anchors = rows.flatMap((row, rank) => row.filter(n => plan.anchors.has(n)).map(n => ({
      rank, lane: n[cross], dx: n.placed.x - n.x, dy: n.placed.y - n.y,
    })));
    for (const [rank, row] of rows.entries()) {
      const distance = Math.min(...anchors.map(a => Math.abs(a.rank - rank)));
      const nearest = anchors.filter(a => Math.abs(a.rank - rank) === distance);
      for (const n of row) {
        if (plan.anchors.has(n)) Object.assign(n, n.placed);
        else {
          const a = nearest.reduce((best, next) => Math.abs(next.lane - n[cross]) < Math.abs(best.lane - n[cross]) ? next : best);
          n.x += a.dx;
          n.y += a.dy;
        }
      }
    }
  }
}
