import { compareIds } from "./flow-ports.js";

// Work on the author's stage coordinates, before cards and labels stretch the gaps.
// A complete sweep can move several stages of a branch together. Accept it only
// when crossings improve, or when the same crossings need less lateral travel.
export const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b),
    mid = Math.floor(sorted.length / 2);
  return (sorted[mid] + sorted[Math.floor((sorted.length - 1) / 2)]) / 2;
};

function quality(links, axis, cross) {
  let crossings = 0,
    span = 0;
  const lateral = (a, b, stage) => a[cross] + ((stage - a[axis]) * (b[cross] - a[cross])) / (b[axis] - a[axis]);
  for (const [i, { source: a, target: b }] of links.entries()) {
    span += Math.abs(b[cross] - a[cross]);
    for (let j = 0; j < i; j++) {
      const { source: c, target: d } = links[j];
      if (a === c || a === d || b === c || b === d) continue;
      const lo = Math.max(Math.min(a[axis], b[axis]), Math.min(c[axis], d[axis]));
      const hi = Math.min(Math.max(a[axis], b[axis]), Math.max(c[axis], d[axis]));
      if (lo < hi && (lateral(a, b, lo) - lateral(c, d, lo)) * (lateral(a, b, hi) - lateral(c, d, hi)) < 0) crossings++;
    }
  }
  return { crossings, span };
}

function orderLayers(boxes, edges, authored, axis, direction) {
  const cross = axis === "y" ? "x" : "y";
  const links = edges.filter(({ source, target }) => direction * (target[axis] - source[axis]) > 0);
  const incoming = new Map(boxes.map((n) => [n, []])),
    outgoing = new Map(boxes.map((n) => [n, []]));
  for (const { source, target } of links) {
    incoming.get(target).push(source);
    outgoing.get(source).push(target);
  }
  if (!boxes.some((n) => incoming.get(n).length > 1)) return;
  // A local horizontal process train (e.g. RO) keeps its orientation inside a vertical drawing.
  const fixed = new Set(boxes.filter((n) => n.locked || !authored.has(n.id)));
  for (const { source, target } of edges)
    if (source[axis] === target[axis]) {
      fixed.add(source);
      fixed.add(target);
    }
  const layers = new Map();
  for (const n of boxes) {
    if (!layers.has(n[axis])) layers.set(n[axis], []);
    layers.get(n[axis]).push(n);
  }
  const rows = [...layers.entries()].sort(([a], [b]) => direction * (a - b)).map(([, row]) => row);
  const original = boxes.map((n) => n[cross]),
    before = quality(links, axis, cross);
  const destination = new Map();
  for (const row of [...rows].reverse()) {
    const movable = row.filter((n) => !fixed.has(n) && outgoing.get(n).length);
    const slots = movable.map((n) => n[cross]).sort((a, b) => a - b);
    const key = (n) => median(outgoing.get(n).map((next) => destination.get(next)));
    movable.sort((a, b) => key(a) - key(b) || a[cross] - b[cross]);
    movable.forEach((n, i) => {
      n[cross] = slots[i];
    });
    for (const n of row)
      destination.set(
        n,
        incoming.get(n).length > 1 || outgoing.get(n).length !== 1 ? n[cross] : destination.get(outgoing.get(n)[0]),
      );
  }
  // Carry the upstream lane down a serial train, and centre a collector on its feeder lanes.
  for (const row of rows) {
    const ordered = [...row].sort((a, b) => a[cross] - b[cross]);
    // Both middle lanes minimise total travel for an even fan-in. Prefer an
    // actual feeder's lane so one water pipe can run straight into the tank.
    const desired = ordered.map((n) => {
      const peers = incoming.get(n);
      if (fixed.has(n) || !peers.length) return n[cross];
      const slots = peers.map((peer) => peer[cross]).sort((a, b) => a - b);
      const lower = slots[Math.floor((slots.length - 1) / 2)],
        upper = slots[Math.floor(slots.length / 2)];
      return Math.abs(n[cross] - lower) <= Math.abs(n[cross] - upper) ? lower : upper;
    });
    if (desired.every((v, i) => !i || v > desired[i - 1]))
      ordered.forEach((n, i) => {
        n[cross] = desired[i];
      });
  }
  const after = quality(links, axis, cross);
  if (after.crossings > before.crossings || (after.crossings === before.crossings && after.span >= before.span)) {
    boxes.forEach((n, i) => {
      n[cross] = original[i];
    });
  }
}

export function processComponents(boxes, edges) {
  const incident = new Map(boxes.map((n) => [n, []])),
    seen = new Set();
  for (const e of edges) {
    incident.get(e.source).push(e);
    incident.get(e.target).push(e);
  }
  const components = [];
  for (const start of boxes) {
    if (seen.has(start)) continue;
    const nodes = [],
      links = new Set(),
      pending = [start];
    seen.add(start);
    let vote = 0;
    while (pending.length) {
      const n = pending.pop();
      nodes.push(n);
      for (const e of incident.get(n)) {
        if (links.has(e)) continue;
        links.add(e);
        const peer = e.source === n ? e.target : e.source;
        vote += Math.sign(
          Math.abs(n.y - peer.y) / (n.height + peer.height) - Math.abs(n.x - peer.x) / (n.width + peer.width),
        );
        if (!seen.has(peer)) {
          seen.add(peer);
          pending.push(peer);
        }
      }
    }
    const axis = vote >= 0 ? "y" : "x";
    const direction =
      Math.sign([...links].reduce((sum, { source, target }) => sum + Math.sign(target[axis] - source[axis]), 0)) || 1;
    components.push({ nodes, links: [...links], axis, direction });
  }
  return components;
}

export function orderBranches(components, authored) {
  if (!authored.size) return;
  const groups = new Map();
  for (const { nodes, links, axis, direction } of components) {
    const key = axis + direction;
    if (!groups.has(key)) groups.set(key, { nodes: [], links: [], axis, direction });
    const group = groups.get(key);
    group.nodes.push(...nodes);
    group.links.push(...links);
  }
  for (const { nodes, links, axis, direction } of groups.values()) orderLayers(nodes, links, authored, axis, direction);
}

// A pipe running upstream is a recycle only if its target can feed its source.
// A diagonal side process or an independent train flowing in reverse stays ordinary.
export function recycleSides(components) {
  const sides = new Map();
  for (const { nodes, links, axis, direction } of components) {
    const outgoing = new Map(nodes.map((n) => [n, []])), incident = new Map(nodes.map((n) => [n, []]));
    for (const link of links) {
      outgoing.get(link.source).push(link.target);
      incident.get(link.source).push(link);
      incident.get(link.target).push(link);
    }
    // Read the flow direction from the neighbouring pipes first. In a folded
    // (serpentine) drawing every other band runs against the component's axis.
    const local = ({ source, target }) => {
      let sum = 0;
      for (const other of [...incident.get(source), ...incident.get(target)]) {
        if ((other.source === source && other.target === target) || (other.source === target && other.target === source)) continue;
        sum += Math.sign(other.target[axis] - other.source[axis]);
      }
      return Math.sign(sum) || direction;
    };
    const detected = [];
    for (const link of links) {
      const { edge, source, target } = link;
      if ((target[axis] - source[axis]) * local(link) >= 0) continue;
      const seen = new Set([target]),
        pending = [target];
      while (pending.length && !seen.has(source)) {
        for (const next of outgoing.get(pending.pop())) {
          if (!seen.has(next)) {
            seen.add(next);
            pending.push(next);
          }
        }
      }
      if (!seen.has(source)) continue;
      const cross = axis === "y" ? "x" : "y";
      const bank = nodes.filter((n) => (n[axis] - source[axis]) * (n[axis] - target[axis]) <= 0);
      const left = Math.min(source[cross], target[cross]) - Math.min(...bank.map((n) => n[cross]));
      const right = Math.max(...bank.map((n) => n[cross])) - Math.max(source[cross], target[cross]);
      const preferredSide = axis === "y" ? (right <= left ? "right" : "left") : right <= left ? "bottom" : "top";
      detected.push({
        edge,
        lo: Math.min(source[axis], target[axis]),
        hi: Math.max(source[axis], target[axis]),
        span: Math.abs(source[axis] - target[axis]),
        flow: Number(edge.data?.flow_rate) || 0,
        left,
        right,
        preferredSide,
      });
    }
    if (detected.length <= 1) {
      for (const item of detected) sides.set(item.edge.id, item.preferredSide);
      continue;
    }
    // Interval-graph 2-coloring splits overlapping recycles across both faces of the train,
    // preferring shorter internal recycles on top/left and longer outer loops on bottom/right.
    const [sideA, sideB] = axis === "y" ? ["left", "right"] : ["top", "bottom"];
    const overlaps = (a, b) => Math.max(a.lo, b.lo) < Math.min(a.hi, b.hi);
    const assigned = { [sideA]: [], [sideB]: [] };
    detected.sort((a, b) => a.span - b.span || b.flow - a.flow || compareIds(a.edge.id, b.edge.id));
    for (const item of detected) {
      const conflictA = assigned[sideA].filter((other) => overlaps(item, other)).length;
      const conflictB = assigned[sideB].filter((other) => overlaps(item, other)).length;
      const chooseA = conflictA !== conflictB ? conflictA < conflictB : item.left <= item.right;
      const chosen = chooseA ? sideA : sideB;
      sides.set(item.edge.id, chosen);
      assigned[chosen].push(item);
    }
  }
  return sides;
}

// A reactor train may receive both an internal recycle from its last stage and
// an underflow from a downstream side process. Recognise the hydraulic paths
// and their local main axis, independent of equipment names or layer numbers.
export function returnTrains(links) {
  const incoming = Map.groupBy(links, e => e.target), outgoing = Map.groupBy(links, e => e.source);
  const trains = [];
  for (const [head, feeds] of incoming) {
    if (feeds.length < 2) continue;
    for (const inner of feeds) {
      const tail = inner.source, dx = tail.placed.x - head.placed.x, dy = tail.placed.y - head.placed.y;
      const horizontal = Math.abs(dx) >= Math.abs(dy);
      const axis = horizontal ? "x" : "y", cross = horizontal ? "y" : "x";
      const direction = Math.sign(tail.placed[axis] - head.placed[axis]);
      const band = (horizontal ? head.height : head.width) / 2;
      const onRow = n => Math.abs(n.placed[cross] - head.placed[cross]) <= band;
      if (!direction || !onRow(tail)) continue;
      // Follow only forward, nearly collinear stages between the two endpoints.
      const parents = new Map([[head, null]]);
      for (const node of parents.keys()) for (const { target } of outgoing.get(node) ?? []) {
        if (!parents.has(target) && direction * (target.placed[axis] - node.placed[axis]) > 0 &&
            direction * (target.placed[axis] - tail.placed[axis]) <= 0 && onRow(target))
          parents.set(target, node);
      }
      if (!parents.has(tail) || parents.get(tail) === head) continue;
      const members = new Set();
      for (let n = tail; n; n = parents.get(n)) members.add(n);
      const row = [...members].map(n => n.id);
      const downstream = new Set([tail]);
      for (const n of downstream) for (const { target } of outgoing.get(n) ?? []) {
        if (!parents.has(target)) downstream.add(target);
      }
      const outer = feeds.filter(e => downstream.has(e.source) && !onRow(e.source) &&
        direction * (e.source.placed[axis] - tail.placed[axis]) >= 0);
      if (!outer.length) continue;
      // Protect only the row and stages on a path from its tail back to its
      // head. Feeds, outlets and neighbouring merges remain separate subgraphs.
      const back = new Set(outer.map(e => e.source));
      for (const n of back) for (const {source} of incoming.get(n) ?? []) {
        if (source !== tail && downstream.has(source)) back.add(source);
      }
      for (const n of back) members.add(n);
      const sides = horizontal ? ["top", "bottom"] : ["left", "right"];
      const along = horizontal ? ["left", "right"] : ["top", "bottom"];
      const side = sides[Number(outer[0].source.placed[cross] > head.placed[cross])];
      const opposite = sides.find(s => s !== side);
      const corridors = new Map([[inner.edge.id, { from: opposite, to: opposite, axis, row }]]);
      for (const e of outer) corridors.set(e.edge.id, { from: along[Number(direction < 0)], to: sides[Number(e.source.placed[cross] > head.placed[cross])], axis, row });
      trains.push({members, corridors});
      break;
    }
  }
  return trains;
}
