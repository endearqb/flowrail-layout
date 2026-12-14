import { autoPort, automatic, compareIds, autoPortOffset, connectedPorts, faceOf, labelSize, nodeSize, portInset } from "./flow-ports.js";
import { evaluateRouting } from "./flow-routing.js";
import { placeRanks, rankBranches, rankProcess, stageSpread } from "./flow-layers.js";
import { distributionPlans, foldDistribution } from "./flow-compact.js";
import { orderBranches, processComponents, recycleSides, returnTrains } from "./flow-order.js";
import { aspectLabel, aspectRank, boundsOf, DEFAULT_ASPECTS, foldLayouts, normalizeAspects, packComponentLayouts, packDirectionalLayouts, stretchLayouts } from "./flow-aspect.js";
import { anyBetter, anyWorse, compareBy, conflictOrder, larger, smaller } from "./flow-score.js";
export { autoPortOffset, connectedPorts, labelSize, nodeSize, portInset } from "./flow-ports.js";

// All lengths are unzoomed border-box pixels, including labels.
const HORIZONTAL = 144;
const VERTICAL = 80;
const BRANCH = 48;
const LABEL_MARGIN = 20;
const LANE = 28; // room for the widest arrowhead (24 px) between adjacent ports
const otherAxis = axis => axis === "x" ? "y" : "x";
const extent = axis => axis === "x" ? "width" : "height";

function append(map, key, value) {
  if (!map.has(key)) map.set(key, []);
  map.get(key).push(value);
}

// When several nodes have exactly the same hint, establish a local order from
// their hydraulic links. Parallel sources share a column; cycles get a stable cut.
function separateCoincident(boxes, edges) {
  const rows = new Map();
  for (const box of boxes) append(rows, JSON.stringify([box.x, box.y]), box);
  for (const group of rows.values()) {
    if (group.length < 2 || !group.some(n => n.managed)) continue;
    const pending = new Set(group);
    const incoming = new Map();
    for (const { source, target } of edges) {
      if (pending.has(source) && pending.has(target) && source !== target) append(incoming, target, source);
    }
    let rank = 0;
    while (pending.size) {
      let layer = [...pending].filter(n => !(incoming.get(n) ?? []).some(p => pending.has(p)));
      if (!layer.length) layer = [pending.values().next().value];
      let lane = rank === 0 && group.some(n => n.locked) ? 1 : 0;
      layer.forEach(n => {
        if (!n.locked) { n.x += rank; n.y += lane++; }
        pending.delete(n);
      });
      rank++;
    }
  }
}

function axisBetween(a, b) {
  return Math.abs(a.x - b.x) / (a.width + b.width + 2 * BRANCH) >=
    Math.abs(a.y - b.y) / (a.height + b.height + 2 * BRANCH) ? "x" : "y";
}
function portAxis(id) {
  if (/^(left|right)(?:-|$)/.test(id)) return "x";
  if (/^(top|bottom)(?:-|$)/.test(id)) return "y";
  return null;
}
// A bank of tanks on the same row feeds the facing side of the collector, even
// when the outside tank is much farther to the left or right than the collector.
function bankAxis(hub, peer, peers) {
  if (peers.length < 2) return null;
  for (const axis of ["y", "x"]) {
    const cross = otherAxis(axis);
    if (Math.abs(peer[axis] - hub[axis]) < 1) continue;
    if (peers.some(p => p !== peer && Math.abs(p[axis] - peer[axis]) < 1 &&
        Math.abs(p[cross] - peer[cross]) >= 1)) return axis;
  }
  return null;
}

// Relax constraints in spatial order rather than flow order, so recycles are
// ordinary edges. Nodes that shared a row/column keep that alignment.
function spread(boxes, links, axis) {
  const groups = new Map();
  for (const n of boxes) append(groups, n[axis], n);
  const rows = [...groups].sort(([a], [b]) => a - b);
  function separation(prev, n) {
    if (!prev.managed && !n.managed) return;
    const rule = links.get(prev)?.get(n);
    if ((rule?.axis ?? axisBetween(n, prev)) !== axis) return;
    if (!rule) {
      const [first, second] = n[cross] < prev[cross] ? [n, prev] : [prev, n];
      const clearance = Math.max(BRANCH, first.after[cross] + second.before[cross] + 8);
      if (second[cross] - first[cross] >= first[extent(cross)] + clearance) return;
    }
    return prev[extent(axis)] + Math.max(rule?.gap ?? BRANCH, prev.after[axis] + n.before[axis] + 8);
  }
  // Without a link rule, two cards interact only when their cross distance is
  // below the largest card plus the largest clearance. Look up those by binary
  // search, and add the linked cards. The sweeps take a max or a min over the
  // candidates, so a smaller candidate set gives exactly the same positions.
  const cross = otherAxis(axis), breadth = extent(cross);
  const reach = Math.max(0, ...boxes.map(n => n[breadth])) + Math.max(BRANCH,
    Math.max(0, ...boxes.map(n => n.after[cross])) + Math.max(0, ...boxes.map(n => n.before[cross])) + 8);
  const across = [...boxes].sort((a, b) => a[cross] - b[cross]);
  const near = new Map();
  function nearby(n) {
    if (near.has(n)) return near.get(n);
    let lo = 0, hi = across.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (across[mid][cross] <= n[cross] - reach) lo = mid + 1; else hi = mid; }
    const found = new Set(links.get(n)?.keys());
    for (let i = lo; i < across.length && across[i][cross] < n[cross] + reach; i++) found.add(across[i]);
    near.set(n, found);
    return found;
  }
  // Reserve space on the near side of a fixed card too. A forward-only sweep
  // would push the following card, which a drag or a group move just pinned.
  const ceilings = new Map();
  if (boxes.some(n => n.locked)) {
    const bounded = new Map();
    for (const [hint, group] of [...rows].reverse()) {
      let bound = group.some(n => n.locked) ? hint : Infinity;
      for (const n of group) for (const next of nearby(n)) {
        if (!bounded.has(next)) continue;
        const gap = separation(n, next);
        if (gap !== undefined) bound = Math.min(bound, bounded.get(next) - gap - n.shift[axis]);
      }
      if (Number.isFinite(bound)) {
        ceilings.set(hint, bound);
        for (const n of group) bounded.set(n, n.locked ? n.placed[axis] : bound + n.shift[axis]);
      }
    }
  }
  const placed = new Set();
  let last = -Infinity;
  for (const [hint, group] of rows) {
    // Stretching one row must not collapse two distinct author hints into one.
    let position = Math.max(last + 1, hint);
    for (const n of group) {
      if (n.locked) continue;
      for (const prev of nearby(n)) {
        if (!placed.has(prev)) continue;
        const gap = separation(prev, n);
        if (gap !== undefined) position = Math.max(position, prev.placed[axis] + gap - n.shift[axis]);
      }
    }
    position = Math.min(position, ceilings.get(hint) ?? Infinity);
    for (const n of group) if (!n.locked) n.placed[axis] = position + n.shift[axis];
    for (const n of group) placed.add(n);
    last = position;
  }
}

const percentAt = (length, offset) => 100 * (offset - 1) / (length - 2);

function centreNewChains(edges, routes, authored) {
  for (const axis of ["x", "y"]) {
    const chains = new Map(), targets = new Set();
    for (const {edge, source, target} of edges) {
      const route = routes.get(edge.id);
      if (route?.axis !== axis || !authored.has(source.id) || !authored.has(target.id)) continue;
      if (faceOf(route.sourceHandle, "source") === faceOf(route.targetHandle, "target")) continue;
      const cross = otherAxis(axis);
      if (source[cross] !== target[cross] || autoPortOffset(route.sourceHandle) !== 50 || autoPortOffset(route.targetHandle) !== 50) continue;
      append(chains, source, target); append(chains, target, source); targets.add(target);
    }
    const seen = new Set(), cross = otherAxis(axis), dimension = extent(cross);
    for (const first of [...chains.keys()].sort((a,b) => Number(targets.has(a)) - Number(targets.has(b)))) {
      if (seen.has(first)) continue;
      const pending = [first];
      while (pending.length) {
        const box = pending.pop();
        if (seen.has(box)) continue;
        seen.add(box);
        box.shift[cross] = (first[dimension] - box[dimension]) / 2;
        pending.push(...chains.get(box));
      }
    }
  }
}

function remainingBranches(component, ranking, existingTrain, corridors) {
  const anchored = new Set(), internal = new Set();
  const overlaps = (a, b) => a !== b && a.placed.x < b.placed.x + b.width && b.placed.x < a.placed.x + a.width &&
    a.placed.y < b.placed.y + b.height && b.placed.y < a.placed.y + a.height;
  const keep = n => { n.locked = true; Object.assign(n, n.placed); };
  for (const train of returnTrains(component.links)) {
    const nodes = [...train.members];
    if (nodes.some((a, i) => nodes.slice(i + 1).some(b => overlaps(a, b)))) continue;
    for (const n of nodes) { keep(n); anchored.add(n); }
    for (const link of component.links) {
      if (!train.members.has(link.source) || !train.members.has(link.target)) continue;
      internal.add(link);
      const e = link.edge, c = train.corridors.get(e.id);
      existingTrain.add(e.id);
      if (c && (ranking || (faceOf(e.sourceHandle, "source") === c.from && faceOf(e.targetHandle, "target") === c.to))) corridors.set(e.id, c);
    }
  }
  if (!internal.size) return [component];
  const rest = component.links.filter(link => !internal.has(link));
  const nodes = [...new Set(rest.flatMap(link => [link.source, link.target]))];
  return processComponents(nodes, rest).filter(branch => {
    // A clear, already positioned feed or outlet can keep its original run.
    // Forks, joins and overlapping attachments are ranked against the fixed row.
    const serial = new Set(branch.links.map(e => e.source)).size === branch.links.length &&
      new Set(branch.links.map(e => e.target)).size === branch.links.length;
    if (!serial || branch.nodes.some(n => !anchored.has(n) && component.nodes.some(b => overlaps(n, b)))) return true;
    branch.nodes.forEach(keep);
    for (const {edge} of branch.links) existingTrain.add(edge.id);
    return false;
  });
}

/**
 * Place cards and choose automatic ports. `options`:
 * - `authored`: Set of node IDs this pass may move (default none).
 * - `edited`: Set of node IDs the author just added or moved (default `authored`).
 * - `ranking`: `"arrange"`, `"automatic"` or undefined (draw only).
 * - `lanes`: process-lane style for multi-inlet trains, or false.
 * The former positional form `flowLayout(graph, sizes, authored, edited, ranking, lanes)` still works.
 */
export function flowLayout(graph, sizes = { nodes: new Map(), labels: new Map() }, options = {}, ...positional) {
  const { authored: authoredNodes = new Set(), edited: editedNodes = authoredNodes, ranking, lanes: processLanes = false, axis: forcedAxis = null } =
    options instanceof Set ? { authored: options, edited: positional[0], ranking: positional[1], lanes: positional[2] } : options;
  const positions = new Map(), routes = new Map(), portsByNode = new Map();
  const hydraulic = graph.edges.filter(e => e.data?.kind !== "transfer");
  const managed = new Set(authoredNodes);
  for (const e of hydraulic) {
    if (automatic(e.sourceHandle) || automatic(e.targetHandle)) { managed.add(e.source); managed.add(e.target); }
  }
  const hints = graph.ui_state?.layout_hints ?? {};
  const boxes = graph.nodes.map(n => {
    const hint = Object.hasOwn(hints, n.id) ? hints[n.id] : undefined;
    const position = ranking === "automatic" && authoredNodes.has(n.id) && hint ? hint : n.position;
    return { id: n.id, type: n.type, x: position.x, y: position.y, ...(sizes.nodes.get(n.id) ?? nodeSize(n)), locked: hint === null,
      managed: managed.has(n.id), placed: { x: n.position.x, y: n.position.y }, shift: {x:0, y:0}, before: { x: 0, y: 0 }, after: { x: 0, y: 0 } };
  });
  const byId = new Map(boxes.map(n => [n.id, n]));
  const edges = hydraulic.map(edge => ({ edge, source: byId.get(edge.source), target: byId.get(edge.target) }))
    .filter(item => item.source && item.target && item.source !== item.target);
  separateCoincident(boxes, edges);
  const components = processComponents(boxes, edges);
  const connected = components.length === 1 && edges.length > 0;
  const plans = [], rankedAxes = new Map(), sidePorts = new Map(), unranked = [], withReturns = [];
  const corridors = new Map(), existingTrain = new Set();
  let tryProcess = false;
  const zones = new Map();
  if (ranking) {
    for (const zone of graph.ui_state?.zones ?? []) {
      for (const id of zone.node_ids) zones.set(id, zone.id);
    }
  }
  const place = plan => placeRanks(plan, BRANCH, plan.axis === "x" ? HORIZONTAL : VERTICAL, LANE);
  for (const component of components.flatMap(c => remainingBranches(c, ranking, existingTrain, corridors))) {
    if (forcedAxis) component.axis = forcedAxis;
    const eligible = ranking && component.nodes.some(n => authoredNodes.has(n.id));
    const plan = eligible && ((processLanes && rankProcess(component, zones, processLanes, forcedAxis)) ||
      rankBranches(component, zones, ranking === "automatic", Boolean(forcedAxis), forcedAxis));
    if (eligible && (!plan || plan.rows[0].length > 1) && component.links.length > 1) tryProcess = true;
    if (plan) {
      plan.anchors = new Set(component.nodes.filter(n => n.locked || !authoredNodes.has(n.id)));
      plans.push(plan);
      place(plan);
      for (const link of component.links) {
        const { edge, source, target } = link;
        rankedAxes.set(edge.id, plan.axis);
        if (!plan.lanes || plan.returns.has(link) || plan.next.get(source) === target) continue;
        const cross = otherAxis(plan.axis);
        const delta = target[cross] - source[cross];
        if (!delta) continue;
        const sides = cross === "x" ? ["left", "right"] : ["top", "bottom"];
        sidePorts.set(edge.id, {
          from: plan.next.has(source) && sides[Number(delta > 0)],
          to: plan.prev.has(target) && sides[Number(delta < 0)],
        });
      }
      if (plan.returns?.size) withReturns.push({ ...component, axis: plan.axis, direction: plan.direction });
    } else if (eligible && ranking === "automatic") {
      // A new recycle may close a formerly layered DAG. Route it around the
      // approved drawing, not the original hints from its first authoring batch.
      for (const n of component.nodes) Object.assign(n, n.placed);
      separateCoincident(component.nodes, component.links);
      unranked.push(...processComponents(component.nodes, component.links));
    } else unranked.push(component);
  }
  const unrankedAuthors = ranking === "automatic" ? editedNodes : authoredNodes;
  orderBranches(unranked, unrankedAuthors);
  const recycles = recycleSides(unranked.concat(withReturns));
  if (!managed.size) return { positions, routes, portsByNode, recycles, corridors, connected, plans };
  const incoming = new Map(), outgoing = new Map();
  for (const { source, target } of edges) {
    append(incoming, target, source);
    append(outgoing, source, target);
  }
  const faces = new Map();
  const keepsLane = box => !authoredNodes.has(box.id) ||
    (!editedNodes.has(box.id) && box.x === box.placed.x && box.y === box.placed.y);
  for (const { edge, source, target } of edges) {
    if (!automatic(edge.sourceHandle) && !automatic(edge.targetHandle)) continue;
    const fixed = [edge.sourceHandle, edge.targetHandle].find(id => !automatic(id));
    // An untouched diagonal keeps its approved orientation as labels stretch the
    // canvas. Moving a node or creating a bank of parallel streams can choose afresh.
    const keepAxis = autoPort.test(edge.sourceHandle) && autoPort.test(edge.targetHandle) && keepsLane(source) && keepsLane(target);
    let axis = portAxis(fixed) ?? rankedAxes.get(edge.id) ?? (keepAxis ? portAxis(edge.sourceHandle) : null) ??
      bankAxis(target, source, incoming.get(target)) ?? bankAxis(source, target, outgoing.get(source)) ?? axisBetween(source, target);
    // An approved U turn (both automatic ends on one face, e.g. a folded band)
    // keeps that face on reopening, even when the two cards line up exactly.
    const uTurn = keepAxis && !ranking && !recycles.has(edge.id) &&
      faceOf(edge.sourceHandle, "source") === faceOf(edge.targetHandle, "target");
    if (source[axis] === target[axis] && !uTurn) axis = otherAxis(axis);
    const forward = target[axis] >= source[axis];
    const sides = axis === "x" ? ["left", "right"] : ["top", "bottom"];
    // Keep the main water pipe on its own face. A new recycle docks at the
    // outer side of both tanks; already approved and manual handles keep their sides.
    let from = sides[forward ? 1 : 0], to = sides[forward ? 0 : 1];
    if (sidePorts.has(edge.id)) {
      const side = sidePorts.get(edge.id);
      from = side.from || from;
      to = side.to || to;
    } else if (uTurn || (keepAxis && !ranking && portAxis(edge.sourceHandle) !== portAxis(edge.targetHandle))) {
      from = faceOf(edge.sourceHandle, "source");
      to = faceOf(edge.targetHandle, "target");
    }
    if (recycles.has(edge.id) && !fixed) {
      const existing = !authoredNodes.has(source.id) && !authoredNodes.has(target.id);
      const keepSides = keepAxis && ranking !== "arrange" &&
        (existing || faceOf(edge.sourceHandle, "source") === faceOf(edge.targetHandle, "target"));
      from = keepSides ? faceOf(edge.sourceHandle, "source") : recycles.get(edge.id);
      to = keepSides ? faceOf(edge.targetHandle, "target") : recycles.get(edge.id);
    }
    if (existingTrain.has(edge.id)) {
      if (edge.sourceHandle) from = faceOf(edge.sourceHandle, "source");
      if (edge.targetHandle) to = faceOf(edge.targetHandle, "target");
      const c = corridors.get(edge.id);
      if (c) { from = c.from; to = c.to; }
    }
    const route = { axis, approach: 0, sourceHandle: edge.sourceHandle, targetHandle: edge.targetHandle };
    routes.set(edge.id, route);
    for (const [end, box, peer, face] of [
      ["source", source, target, from], ["target", target, source, to],
    ]) {
      if (!automatic(edge[end + "Handle"])) continue;
      append(faces, JSON.stringify([box.id, face]), {
        end, face, peer, box, edge, route, cross: otherAxis(portAxis(face)),
        arch: recycles.has(edge.id) && from === to,
      });
    }
  }
  // A manually chosen handle keeps its side and ID. Reserve its share of a
  // mixed face as well, including handles deliberately shared by several edges.
  for (const edge of graph.edges) {
    for (const end of ["source", "target"]) {
      const id = edge[end + "Handle"] ?? null;
      if (automatic(id) && edge.data?.kind !== "transfer") continue;
      const face = faceOf(id, end);
      const ports = faces.get(JSON.stringify([edge[end], face]));
      if (!ports || ports.some(p => p.fixed && p.handle === id && p.end === end)) continue;
      const peer = byId.get(edge[end === "source" ? "target" : "source"]);
      if (peer) ports.push({ end, fixed: true, handle: id, face, peer, box: byId.get(edge[end]), edge, cross: ports[0].cross, arch: false });
    }
  }
  // Order a face by the peers' centres, so a tall or wide peer does not swap
  // past its neighbour. Same-face recycle arches nest inside each other along
  // the outer gutter so outer-rail drops never cross inner-rail horizontals.
  const centres = new Map(boxes.map(n => [n, { x: n.x + n.width / 2, y: n.y + n.height / 2 }]));
  for (const ports of faces.values()) {
    const { cross, box } = ports[0];
    const size = extent(cross);
    if (!portsByNode.has(box.id)) portsByNode.set(box.id, { width: 0, height: 0, offsets: new Map() });
    const faceSize = portsByNode.get(box.id);
    const boxCross = centres.get(box)[cross];
    const portKey = p => {
      const peerCross = centres.get(p.peer)[cross];
      const side = Math.abs(peerCross - boxCross) <= 0.5 ? 0 : Math.sign(peerCross - boxCross);
      const arch = Boolean(p.arch);
      const sub = side === -1 ? (arch ? 0 : 1) : side === 1 ? (arch ? 1 : 0) : 0;
      const coord = arch && side !== 0 ? -peerCross : peerCross;
      return [side, sub, coord];
    };
    ports.sort((a, b) => {
      const ka = portKey(a), kb = portKey(b);
      return ka[0] - kb[0] || ka[1] - kb[1] || ka[2] - kb[2] || compareIds(a.edge.id, b.edge.id);
    });
    // Flow labels sit on the straight leaving their source. Size a split for
    // adjacent labels even when its branches end at different tanks.
    const lastByPeer = new Map();
    let lastSource;
    let pitch = LANE;
    for (const [index, p] of ports.entries()) {
      const half = (sizes.labels.get(p.edge.id) ?? labelSize(p.edge))[size] / 2;
      for (const last of [lastByPeer.get(p.peer), p.end === "source" && lastSource]) {
        if (last) pitch = Math.max(pitch, (last.half + half + 8) / (index - last.index));
      }
      const current = { index, half };
      lastByPeer.set(p.peer, current);
      if (p.end === "source") lastSource = current;
    }
    if (ports.length > 1) {
      faceSize[size] = Math.max(faceSize[size], (ports.length + 1) * pitch);
      box[size] = Math.max(box[size], faceSize[size]);
    }
    ports.forEach((p, i) => {
      if (p.fixed) faceSize.offsets.set(p.end + ":" + p.handle, 100 * (i + 1) / (ports.length + 1));
      else p.route[p.end + "Handle"] = p.face + "-aw-auto-" + (i + 1) + "-" + ports.length;
    });
    // Outside sources turn closest to the collector. Each approach gets its own rail.
    const inputs = ports.filter(p => p.end === "target" && !p.fixed && !p.arch);
    const ranks = new Map([...new Set([box[cross], ...inputs.map(p => p.peer[cross])])]
      .sort((a, b) => a - b).map((v, i) => [v, i]));
    const distance = p => Math.abs(ranks.get(p.peer[cross]) - ranks.get(box[cross]));
    inputs.sort((a, b) => distance(b) - distance(a));
    inputs.forEach((p, i) => { if (inputs.length > 1) p.route.approach = 40 + i * LANE; });
  }
  plans.forEach(place);
  centreNewChains(plans.length ? edges.filter(({ edge }) => !rankedAxes.has(edge.id)) : edges, routes, unrankedAuthors);
  const links = new Map(boxes.map(n => [n, new Map()]));
  const port = connectedPorts(graph.edges, routes, portsByNode);
  function commonPort(source, target, edge, route, placed) {
    const axis = route.axis, cross = otherAxis(axis), size = extent(cross);
    const s = port(edge, "source"), t = port(edge, "target");
    if (portAxis(s.side) !== axis || portAxis(t.side) !== axis || s.side === t.side) return null;
    const a = placed ? source.placed[cross] : source[cross] + source.shift[cross];
    const b = placed ? target.placed[cross] : target[cross] + target.shift[cross];
    const lo = Math.max(a, b) + 12, hi = Math.min(a + source[size], b + target[size]) - 12;
    if (lo > hi) return null;
    const first = a + portInset(source[size], s.percent);
    const last = b + portInset(target[size], t.percent);
    if (!s.movable && !t.movable && Math.abs(first - last) > 0.5) return null;
    const desired = !t.movable ? last : first;
    if ((!s.movable || !t.movable) && (desired < lo || desired > hi)) return null;
    const common = Math.max(lo, Math.min(hi, desired));
    if (placed) {
      const forward = s.side === "bottom" || s.side === "right";
      const start = forward ? source : target, finish = forward ? target : source;
      const near = start.placed[axis] + start[extent(axis)], far = finish.placed[axis];
      if (far <= near || boxes.some(n => n !== source && n !== target &&
        n.placed[axis] < far && n.placed[axis] + n[extent(axis)] > near &&
        n.placed[cross] - 12 < common && common < n.placed[cross] + n[size] + 12)) return null;
    }
    return common;
  }
  for (const { edge, source, target } of edges) {
    const route = routes.get(edge.id);
    if (!route || corridors.has(edge.id)) continue;
    if (recycles.has(edge.id) && faceOf(route.sourceHandle, "source") === faceOf(route.targetHandle, "target")) continue;
    const axis = route.axis, cross = otherAxis(axis);
    const common = commonPort(source, target, edge, route, false);
    const sourceOffset = common === null ? portInset(source[extent(cross)], port(edge, "source").percent) :
      common - source[cross] - source.shift[cross];
    const targetOffset = portInset(target[extent(cross)], port(edge, "target").percent);
    if (common === null && Math.abs(source[cross] + source.shift[cross] + sourceOffset -
      target[cross] - target.shift[cross] - targetOffset) > 0.5) route.approach ||= 40;
    const label = sizes.labels.get(edge.id) ?? labelSize(edge);
    const half = label[extent(cross)] / 2;
    source.before[cross] = Math.max(source.before[cross], half - sourceOffset);
    source.after[cross] = Math.max(source.after[cross], half + sourceOffset - source[extent(cross)]);
    // An elbow reserves an approach after the label-bearing straight, including
    // the handle overhang and the rounded corner.
    const gap = Math.max(axis === "x" ? HORIZONTAL : VERTICAL, label[extent(axis)] + 2 * LABEL_MARGIN) +
      (route.approach ? route.approach + 24 : 0);
    const rule = { axis, gap: Math.max(gap, links.get(source).get(target)?.gap ?? 0) };
    links.get(source).set(target, rule);
    links.get(target).set(source, rule);
  }
  spread(boxes, links, "x");
  spread(boxes, links, "y");
  for (const n of boxes) positions.set(n.id, n.placed);
  for (const {edge, source, target} of edges) {
    const route = routes.get(edge.id);
    if (!route) continue;
    const cross = otherAxis(route.axis), size = extent(cross), common = commonPort(source, target, edge, route, true);
    if (common === null) continue;
    for (const [end, box] of [["source", source], ["target", target]]) {
      const { id, movable } = port(edge, end);
      if (movable) portsByNode.get(box.id).offsets.set(end + ":" + id, percentAt(box[size], common - box.placed[cross]));
    }
    route.approach = 0;
  }
  return { positions, routes, portsByNode, recycles, corridors, connected, plans, tryProcess };
}

// An edit can span several components. Follow only hydraulic links from this batch;
// an unrelated component's positions and port numbers must never enter the receipt.
function growthScope(graph, topology) {
  const added = new Set(topology.filter(op => op.kind === "add_node").map(op => op.id));
  const changedEdges = new Set(topology.filter(op => op.id && (op.kind === "add_edge" || op.kind === "reconnect_edge")).map(op => op.id));
  if (!added.size && !changedEdges.size) return;
  const incident = new Map(), touched = new Set(added);
  for (const e of graph.edges) {
    if (e.data?.kind === "transfer") continue;
    append(incident, e.source, e);
    append(incident, e.target, e);
    if (changedEdges.has(e.id)) { touched.add(e.source); touched.add(e.target); }
  }
  const edges = new Set();
  for (const id of touched) for (const e of incident.get(id) ?? []) {
    touched.add(e.source);
    touched.add(e.target);
    edges.add(e.id);
  }
  const hints = graph.ui_state?.layout_hints ?? {};
  const nodes = new Set([...touched].filter(id => Object.hasOwn(hints, id) ? hints[id] !== null : added.has(id)));
  // A delay inserted between two legacy nodes shares their coordinate system.
  // Saving only the stretched midpoint can put it past the downstream node on
  // reopen. Keep the hint and let the canvas space all three nodes together.
  for (const op of topology) {
    if (op.kind !== "add_node" || op.type !== "hydraulic_delay") continue;
    const links = incident.get(op.id) ?? [];
    const from = links.find(e => e.target === op.id), to = links.find(e => e.source === op.id);
    if (links.length === 2 && from && to && topology.some(t => t.kind === "reconnect_edge" && t.id === from.id) &&
        !Object.hasOwn(hints, from.source) && !Object.hasOwn(hints, to.target)) nodes.delete(op.id);
  }
  return { nodes, edges };
}

// Freeze the host's proposed positions and ports together with its reviewed edits.
// Only the sparse patch is included in the approval receipt.
export function proposalFlowLayout(graph, topology, changes, viewport, bindings, { aspects = DEFAULT_ASPECTS, fit = false, direction = null } = {}) {
  const proposal = prepareProposal(graph, topology, changes, viewport, bindings);
  if (!proposal) return;
  // Mixed edits and incremental construction must keep their original scope.
  if (!proposal.arrange || topology.length !== 1 || changes.length) return finishProposal(proposal, proposal.selected);
  return stableArrangement(proposal, normalizeAspects(aspects), fit, direction);
}

const arrangement = [{ kind: "arrange_layout", id: "graph" }];

/** Share the first layered pass, routed choices and sizes across the preview thumbnails. */
export function proposalFlowChoices(graph, viewport, bindings, aspects = DEFAULT_ASPECTS) {
  const proposal = prepareProposal(graph, arrangement, [], viewport, bindings);
  const evaluate = evaluateGeometry(proposal.sizes);
  const drawOf = patch => {
    const copy = copyGeometry(graph);
    if (patch) applyFlowLayout(copy, patch);
    const { layout, pipes } = evaluate(copy);
    return { layout, pipes };
  };
  const specs = [
    { frame: "viewport", patch: stableArrangement(proposal, normalizeAspects([viewport]), true) },
    { frame: "horizontal", patch: stableArrangement(proposal, [], false, "x") },
    { frame: "vertical", patch: stableArrangement(proposal, [], false, "y") },
    ...normalizeAspects(aspects).map(aspect => ({
      frame: aspectLabel(aspect),
      aspect,
      patch: stableArrangement(proposal, [aspect], false),
    })),
  ];
  const options = specs.map(spec => spec.patch ? { ...spec, ...drawOf(spec.patch) } : spec);
  const original = options.some(o => o.patch) ? drawOf(null) : null;
  return { sizes: proposal.sizes, original, options };
}

/** Share the first layered pass and routed scores across the on-demand previews. */
export function proposalFlowAlternatives(graph, viewport, bindings, aspects = DEFAULT_ASPECTS) {
  const proposal = prepareProposal(graph, arrangement, [], viewport, bindings);
  return normalizeAspects(aspects).map(aspect => ({ aspect, patch: stableArrangement(proposal, [aspect], false) }));
}

// Reopening a saved fold can change the dominant direction or expose another
// spacing pass. Confirm only a fixed point, never an intermediate revision.
// Each pass uses exactly the positions and handles that would have been saved.
function stableArrangement(first, frames, fit, direction = null) {
  const { graph, sizes, viewport } = first;
  let trial = first;
  for (let pass = 0; pass < 6; pass++) {
    const { graph: current, base, selected, connected, protectedTrain } = trial;
    if (!trial.hasWater || ((frames.length || direction) && protectedTrain)) return;
    const next = direction
      ? directionPatch(base, selected, direction, sizes, connected)
      : frames.length ? aspectPatch(base, selected, frames, sizes, fit ? viewport : undefined, connected) : selected;
    const patch = finishProposal(trial, next);
    if (!patch) return current === graph ? undefined : savedGeometryPatch(graph, current);
    const copy = copyGeometry(current);
    applyFlowLayout(copy, patch);
    trial = prepareProposal(copy, arrangement, [], viewport, undefined, sizes);
  }
  // A cycle or a non-converging stretch must not generate a fresh edit on every click.
}

// Every stage before the aspect fold: scope, layered placement, distribution
// folds, process trains and side feeds.
function prepareProposal(graph, topology, changes, viewport, bindings, measurements) {
  const arrange = topology.some(op => op.kind === "arrange_layout");
  const spatial = arrange || topology.some(op => ["add_node", "move_node", "add_edge", "reconnect_edge", "delete_edge", "delete_node", "rename_node"].includes(op.kind));
  if (!spatial && !changes.some(op => op.field === "flow_rate" || op.field === "volume")) return;
  const edited = new Set(topology.filter(op => op.kind === "add_node" || op.kind === "move_node").map(op => op.id));
  const scope = arrange ? undefined : growthScope(graph, topology);
  const authored = arrange ? new Set(graph.nodes.filter(n => graph.ui_state?.layout_hints?.[n.id] !== null).map(n => n.id)) : scope?.nodes ?? edited;
  const ranking = arrange ? "arrange" : scope?.nodes.size || scope?.edges.size ? "automatic" : undefined;
  // One size table per proposal: every stage measures the same cards, and the
  // routed score of a geometry is cached on it (see `scorer`).
  const sizes = measurements ?? proposedSizes(graph, bindings);
  const layout = flowLayout(graph, sizes, { authored, edited, ranking });
  // Score neighbouring branches with both established return corridors in
  // place, even when a generic whole-graph layout would keep the old ports.
  const returnPorts = ranking && layout.corridors.size ? layoutPatch(graph, {
    positions: new Map(), routes: new Map([...layout.corridors.keys()].map(id => [id, layout.routes.get(id)])),
  }, scope) : undefined;
  const base = returnPorts ? copyGeometry(graph) : graph;
  applyFlowLayout(base, returnPorts);
  const distribution = viewport && ranking ? distributionPlans(graph, scope) : [];
  let selected = distribution.length ? viewportPatch(base, layout, distribution, viewport, sizes, scope, authored) :
    standardPatch(base, layout, scope, authored, edited, sizes);
  if (layout.tryProcess) selected = processPatch(base, selected, ranking, authored, edited, scope, viewport, sizes);
  if (ranking && layout.corridors.size) selected = placeSideFeeds(base, selected, layout.corridors, authored, scope, sizes);
  if (ranking === "arrange" && !distribution.length) selected = tightenSideFeeds(base, selected, layout.corridors, authored, scope, sizes);
  return { graph, base, returnPorts, scope, sizes, selected, arrange, viewport,
    connected: layout.connected, protectedTrain: layout.corridors.size > 0,
    hasWater: graph.edges.some(e => e.data?.kind !== "transfer" && e.source !== e.target) };
}

// Express the chosen patch against the caller's graph.
function finishProposal({ graph, base, returnPorts, scope }, selected) {
  if (!returnPorts) return selected;
  const result = copyGeometry(base);
  applyFlowLayout(result, selected);
  return savedGeometryPatch(graph, result, scope);
}

// Expand the flow naturally along `targetAxis` ("x" horizontal or "y" vertical)
// without stretching blank space solely to hit a box aspect ratio.
function directionPatch(graph, selected, targetAxis, sizes, connected) {
  const base = copyGeometry(graph);
  applyFlowLayout(base, selected);
  const locked = base.nodes.filter(n => base.ui_state?.layout_hints?.[n.id] === null);
  const authored = new Set(base.nodes.filter(n => !locked.includes(n)).map(n => n.id));
  const cross = otherAxis(targetAxis);
  const alignedCount = g => {
    const pos = new Map(g.nodes.map(n => [n.id, n.position]));
    let count = 0;
    for (const e of g.edges) {
      if (e.data?.kind === "transfer" || e.source === e.target) continue;
      const s = pos.get(e.source), t = pos.get(e.target);
      if (s && t && Math.abs(t[targetAxis] - s[targetAxis]) >= Math.abs(t[cross] - s[cross])) count++;
    }
    return count;
  };
  const score = scorer(sizes, (q, g) => ({
    ...q,
    aligned: alignedCount(g),
    elongation: targetAxis === "x" ? q.width / Math.max(1, q.height) : q.height / Math.max(1, q.width),
  }));
  const compare = compareBy("obstructions", "crossings", "overlaps", (q, b) => b.aligned - q.aligned, "bends", larger("elongation", 0.02));
  const original = score(graph), layered = score(base);
  const safe = q => !anyWorse(q, original) && !anyWorse(q, layered);
  let best = graph, quality = original;
  if (safe(layered) && compare(layered, quality) < 0) { best = base; quality = layered; }

  const candidates = [];
  if (connected) {
    for (const lanes of [false, "lanes", "stages"]) {
      candidates.push({ from: base, result: flowLayout(base, sizes, { authored, ranking: "arrange", axis: targetAxis, lanes }) });
    }
    const clean = copyGeometry(base);
    for (const e of clean.edges) {
      if (e.data?.kind === "transfer") continue;
      if (automatic(e.sourceHandle)) delete e.sourceHandle;
      if (automatic(e.targetHandle)) delete e.targetHandle;
    }
    for (const lanes of [false, "lanes", "stages"]) {
      candidates.push({ from: clean, result: flowLayout(clean, sizes, { authored, ranking: "arrange", axis: targetAxis, lanes }) });
    }
    for (const fold of foldLayouts(base, sizes)) {
      if (fold.bands === 1 && fold.axis === targetAxis) candidates.push({ from: base, result: { positions: fold.positions, routes: new Map() }, resetPorts: true });
    }
  } else {
    const aligned = copyGeometry(base);
    const expanded = flowLayout(aligned, sizes, { authored, ranking: "arrange", axis: targetAxis });
    applyFlowLayout(aligned, layoutPatch(aligned, expanded));
    settle(aligned, sizes);
    for (const src of [aligned, base]) {
      const packed = packDirectionalLayouts(src, sizes, targetAxis);
      if (packed) candidates.push({ from: src, result: { positions: packed.positions, routes: new Map() }, resetPorts: true });
    }
  }

  for (const { from, result, resetPorts } of candidates) {
    const shifts = locked.map(n => {
      const p = result.positions.get(n.id);
      return p ? { x: n.position.x - p.x, y: n.position.y - p.y } : { x: 0, y: 0 };
    });
    if (shifts.some(d => Math.abs(d.x - shifts[0].x) > 0.5 || Math.abs(d.y - shifts[0].y) > 0.5)) continue;
    const shift = shifts[0] ?? { x: 0, y: 0 };
    const copy = copyGeometry(from);
    for (const n of copy.nodes) {
      const p = result.positions.get(n.id);
      if (p && !locked.some(l => l.id === n.id)) n.position = { x: Math.round(p.x + shift.x), y: Math.round(p.y + shift.y) };
    }
    for (const e of copy.edges) {
      if (e.data?.kind === "transfer") continue;
      if (resetPorts) {
        if (automatic(e.sourceHandle)) delete e.sourceHandle;
        if (automatic(e.targetHandle)) delete e.targetHandle;
      } else {
        const r = result.routes.get(e.id);
        if (r) {
          if (automatic(e.sourceHandle)) e.sourceHandle = r.sourceHandle;
          if (automatic(e.targetHandle)) e.targetHandle = r.targetHandle;
        }
      }
    }
    settle(copy, sizes);
    const q = score(copy);
    if (safe(q) && !anyWorse(q, quality) && compare(q, quality) < 0) { best = copy; quality = q; }
  }
  return best === graph ? undefined : best === base ? selected : savedGeometryPatch(graph, best);
}

// An explicit arrangement prefers the frames in `aspects`, in order. Fold the
// selected drawing into serpentine bands and/or transpose it, then route every
// candidate, together with spacing variants that widen the gaps toward a
// frame. Conflicts still decide first: no candidate may add obstructions,
// crossings or shared runs. Among equally clean drawings the more preferred
// frame wins; inside it fewer bends, then the nearer ratio; outside every
// frame the nearer ratio, then fewer bends; then the drawing already selected.
function aspectPatch(graph, selected, aspects, sizes, viewport, connected = true) {
  const base = copyGeometry(graph);
  applyFlowLayout(base, selected);
  const locked = base.nodes.filter(n => base.ui_state?.layout_hints?.[n.id] === null);
  const fit = fitIn(viewport);
  const score = scorer(sizes, q => ({ ...fit(q), ...aspectRank(q.width, q.height, aspects) }));
  // Inside a preferred frame a tidier drawing wins before an exact ratio.
  // Outside every frame, getting closer to one matters first.
  const closer = smaller("distance", 0.02);
  const within = (q, b) => q.tier < aspects.length ? q.bends - b.bends || closer(q, b) : closer(q, b) || q.bends - b.bends;
  const compare = compareBy("obstructions", "crossings", "overlaps", larger("fit", 0.005), "tier", within);
  const original = score(graph), layered = score(base);
  // Prefer saved geometry on ties. Never trade a crossing for a shared run,
  // even if the new aspect or a higher-priority conflict improves.
  const safe = q => !anyWorse(q, original) && !anyWorse(q, layered) && (!viewport || q.fit >= original.fit * 0.995);
  let best = graph, quality = original;
  if (safe(layered) && compare(layered, quality) < 0) { best = base; quality = layered; }
  // Every fold (or 2D shelf packing for disconnected sections), the selected
  // drawing itself, and their spacing variants toward frames they miss.
  const folds = connected ? foldLayouts(base, sizes) : packComponentLayouts(base, sizes, aspects);
  const current = { positions: new Map(base.nodes.map(n => [n.id, n.position])), turns: new Map(), keep: true };
  // Route only the candidates whose card box is closest to a preferred frame.
  const limit = connected ? 10 : 16;
  const candidates = [...folds, ...stretchLayouts(base, sizes, [current, ...folds], aspects)].map(c => {
    const { width, height } = boundsOf(base, sizes, c.positions);
    return { ...c, rank: aspectRank(width, height, aspects) };
  }).filter(c => c.rank.tier <= quality.tier)
    .sort((a, b) => a.rank.tier - b.rank.tier || a.rank.distance - b.rank.distance).slice(0, limit);
  for (const { positions, turns, keep } of candidates) {
    // Manually fixed cards stay put: translate the fold onto them, or skip it.
    const shifts = locked.map(n => ({ x: n.position.x - positions.get(n.id).x, y: n.position.y - positions.get(n.id).y }));
    if (shifts.some(d => Math.abs(d.x - shifts[0].x) > 0.5 || Math.abs(d.y - shifts[0].y) > 0.5)) continue;
    const shift = shifts[0] ?? { x: 0, y: 0 };
    const copy = copyGeometry(base);
    for (const n of copy.nodes) {
      const p = positions.get(n.id);
      if (p) n.position = { x: p.x + shift.x, y: p.y + shift.y };
    }
    // Let the ports follow the new geometry, as on a freshly drawn canvas.
    // Pipes turning between nested bands leave and enter on the band's end face.
    for (const e of copy.edges) {
      if (keep || e.data?.kind === "transfer") continue;
      const face = turns.get(e.id);
      if (automatic(e.sourceHandle)) e.sourceHandle = face && face + "-aw-auto-1-1";
      if (automatic(e.targetHandle)) e.targetHandle = face && face + "-aw-auto-1-1";
    }
    settle(copy, sizes);
    const q = score(copy);
    if (safe(q) && !anyWorse(q, quality) && compare(q, quality) < 0) { best = copy; quality = q; }
  }
  return best === graph ? undefined : best === base ? selected : savedGeometryPatch(graph, best);
}

// A side feed entering the middle of a preserved train can cross its return
// rail even when the feed card is clear. Try both faces against the actual
// routing, changing only that source and the slots incident to its connection.
function placeSideFeeds(graph, selected, corridors, writable, scope, sizes) {
  const axes = new Map();
  for (const {row, axis} of corridors.values()) for (const id of row.slice(1, -1)) axes.set(id, axis);
  const water = graph.edges.filter(e => e.data?.kind !== "transfer");
  const upstream = new Set(water.map(e => e.target)), outlets = Map.groupBy(water, e => e.source);
  const feeds = water.filter(e => axes.has(e.target) && writable.has(e.source) && !upstream.has(e.source) && outlets.get(e.source).length === 1);
  if (!feeds.length) return selected;
  let best = copyGeometry(graph);
  applyFlowLayout(best, selected);
  const score = scorer(sizes);
  let quality = score(best), changed = false;
  for (const feed of feeds) {
    if (!quality.obstructions && !quality.crossings && !quality.overlaps) break;
    const base = best, axis = axes.get(feed.target), cross = otherAxis(axis);
    const source = base.nodes.find(n => n.id === feed.source), target = base.nodes.find(n => n.id === feed.target);
    const a = sizes.nodes.get(source.id), b = sizes.nodes.get(target.id);
    const near = source.position[cross] < target.position[cross] ? -1 : 1;
    const faces = axis === "x" ? ["top", "bottom"] : ["left", "right"];
    const incident = new Set(water.filter(e => e.source === target.id || e.target === target.id).map(e => e.id));
    for (const sign of [near, -near]) {
      const from = faces[Number(sign < 0)], to = faces[Number(sign > 0)];
      if ((!automatic(feed.sourceHandle) && faceOf(feed.sourceHandle, "source") !== from) ||
          (!automatic(feed.targetHandle) && faceOf(feed.targetHandle, "target") !== to)) continue;
      const trial = copyGeometry(base), edge = trial.edges.find(e => e.id === feed.id);
      const p = {...target.position};
      p[axis] += Math.round((b[extent(axis)] - a[extent(axis)]) / 2);
      p[cross] += (sign < 0 ? -a[extent(cross)] : b[extent(cross)]) + sign * (cross === "y" ? VERTICAL : HORIZONTAL);
      trial.nodes.find(n => n.id === source.id).position = p;
      if (automatic(edge.sourceHandle)) edge.sourceHandle = from + "-aw-auto-1-1";
      if (automatic(edge.targetHandle)) edge.targetHandle = to + "-aw-auto-1-1";
      applyFlowLayout(trial, layoutPatch(trial, flowLayout(trial, sizes), {nodes: new Set([source.id]), edges: incident}));
      const q = score(trial);
      if (anyWorse(q, quality)) continue;
      if (anyBetter(q, quality) || (best !== base && q.bends < quality.bends)) {
        best = trial; quality = q; changed = true;
      }
    }
  }
  return changed ? savedGeometryPatch(graph, best, scope) : selected;
}

function processPatch(graph, selected, ranking, writable, edited, scope, viewport, sizes) {
  const first = flowLayout(graph, sizes, { authored: writable, edited, ranking, lanes: "lanes" });
  const members = new Set(first.plans.filter(p => p.lanes).flatMap(p => p.rows.flat().map(n => n.id)));
  if (!members.size) return selected;
  const trainScope = {
    nodes: new Set([...writable].filter(id => members.has(id))),
    edges: new Set(graph.edges.filter(e => members.has(e.source) && members.has(e.target) && (!scope || scope.edges.has(e.id))).map(e => e.id)),
  };
  const base = copyGeometry(graph);
  if (selected) applyFlowLayout(base, {
    nodes: selected.nodes.filter(n => !members.has(n.id)), edges: selected.edges.filter(e => !trainScope.edges.has(e.id)),
  });
  const score = scorer(sizes, fitIn(viewport));
  // If the old drawing can be improved safely, prefer a candidate that fits
  // at React Flow's minimum zoom before comparing its remaining crossings.
  const compare = compareBy("obstructions", "overlaps", (q, b) => Number(b.fit >= 0.1) - Number(q.fit >= 0.1),
    "crossings", "bends", (q, b) => q.fit > b.fit * 1.005 ? -1 : 0);
  let best = base, quality = score(base);
  const baseline = quality;
  function consider(patch) {
    if (!patch) return;
    const copy = copyGeometry(best);
    applyFlowLayout(copy, patch);
    settle(copy, sizes, trainScope);
    const q = score(copy);
    if (!anyWorse(q, baseline) && compare(q, quality) < 0) { best = copy; quality = q; }
  }
  if (selected) consider(selected);
  const styles = ["lanes", "stages", ...(viewport ? ["transpose"] : []), "aligned", "standard"];
  let input = graph;
  for (let pass = 0; pass < 6; pass++) {
    // Initial placement hints belong to the authoring batch. Subsequent
    // comparisons start from the accepted geometry, just like a saved drawing.
    const mode = pass ? "arrange" : ranking;
    for (const style of styles) {
      let trial;
      if (style === "aligned" || style === "standard")
        trial = flowLayout(input, undefined, { authored: writable, edited, ranking: style === "standard" ? mode : undefined });
      else trial = !pass && style === "lanes" ? first : flowLayout(input, sizes, { authored: writable, edited, ranking: mode, lanes: style });
      consider(layoutPatch(best, trial, trainScope));
    }
    if (input === best) break;
    input = best;
  }
  if (best === base && ranking === "automatic") return selected;
  return savedGeometryPatch(graph, best, scope);
}

// Preserve the settled main backbone while locally tightening isolated deep side feeds
// (zero in-degree, single outlet into a multi-inlet tank) adjacent to their targets.
function tightenSideFeeds(graph, selected, corridors, writable, scope, sizes) {
  let best = copyGeometry(graph);
  applyFlowLayout(best, selected);
  const water = best.edges.filter(e => e.data?.kind !== "transfer" && e.source !== e.target);
  const incoming = Map.groupBy(water, e => e.target), outgoing = Map.groupBy(water, e => e.source);
  const nodeMap = new Map(best.nodes.map(n => [n.id, n]));
  const boxSize = n => sizes.nodes.get(n.id) ?? nodeSize(n);
  const feeds = best.nodes.filter(n => {
    if (!writable.has(n.id)) return false;
    const ins = incoming.get(n.id), outs = outgoing.get(n.id);
    if (ins?.length || outs?.length !== 1) return false;
    const edge = outs[0];
    if (corridors.has(edge.id)) return false;
    const target = nodeMap.get(edge.target);
    if (!target || (incoming.get(target.id)?.length ?? 0) < 2) return false;
    const fs = boxSize(n), ts = boxSize(target);
    return Math.abs(target.position.x - n.position.x) > (fs.width + ts.width) / 2 + HORIZONTAL + 120 ||
      Math.abs(target.position.y - n.position.y) > (fs.height + ts.height) / 2 + VERTICAL + 120;
  }).sort((a, b) => compareIds(a.id, b.id));
  if (!feeds.length) return selected;
  const score = scorer(sizes);
  const shorter = (q, b) => q.length < b.length - 40 ? -1 : 0;
  const compare = compareBy(conflictOrder, "bends", shorter);
  let bestQuality = score(best), changed = false;
  for (const feed of feeds) {
    const edge = outgoing.get(feed.id)[0];
    const fs = boxSize(feed);
    const incident = new Set(water.filter(e => e.source === edge.target || e.target === edge.target || e.id === edge.id).map(e => e.id));
    let feedBest = best, feedQuality = bestQuality;
    const target = feedBest.nodes.find(n => n.id === edge.target);
    const ts = boxSize(target);
    const others = feedBest.nodes.filter(n => n.id !== feed.id);
    const overlapsAny = pos => {
      const pad = 40;
      return others.some(o => {
        const os = boxSize(o);
        return pos.x < o.position.x + os.width + pad && pos.x + fs.width + pad > o.position.x &&
          pos.y < o.position.y + os.height + pad && pos.y + fs.height + pad > o.position.y;
      });
    };
    const cx = Math.round(target.position.x + (ts.width - fs.width) / 2);
    const cy = Math.round(target.position.y + (ts.height - fs.height) / 2);
    const candidates = [
      { x: Math.round(target.position.x + ts.width + HORIZONTAL), y: cy },
      { x: Math.round(target.position.x - fs.width - HORIZONTAL), y: cy },
      { x: Math.round(target.position.x + ts.width + HORIZONTAL + 80), y: cy },
      { x: Math.round(target.position.x - fs.width - HORIZONTAL - 80), y: cy },
      { x: cx, y: Math.round(target.position.y - fs.height - VERTICAL) },
      { x: cx, y: Math.round(target.position.y + ts.height + VERTICAL) },
      { x: Math.round(target.position.x - fs.width - HORIZONTAL), y: Math.round(target.position.y - fs.height - VERTICAL) },
      { x: Math.round(target.position.x + ts.width + HORIZONTAL), y: Math.round(target.position.y - fs.height - VERTICAL) },
    ];
    for (const pos of candidates) {
      if (overlapsAny(pos)) continue;
      const trial = copyGeometry(best);
      trial.nodes.find(n => n.id === feed.id).position = pos;
      const te = trial.edges.find(e => e.id === edge.id);
      if (automatic(te.sourceHandle)) delete te.sourceHandle;
      if (automatic(te.targetHandle)) delete te.targetHandle;
      settle(trial, sizes, { nodes: new Set([feed.id]), edges: incident });
      const q = score(trial);
      if (!anyWorse(q, bestQuality) && compare(q, feedQuality) < 0) {
        feedBest = trial;
        feedQuality = q;
      }
    }
    if (feedBest !== best) {
      best = feedBest;
      bestQuality = feedQuality;
      changed = true;
    }
  }
  return changed ? savedGeometryPatch(graph, best, scope) : selected;
}

function savedGeometryPatch(graph, next, scope) {
  return layoutPatch(graph, { positions: new Map(next.nodes.map(n => [n.id, n.position])), routes: new Map(next.edges.map(e => [e.id, e])) }, scope);
}
function standardPatch(graph, layout, scope, authored, edited, sizes) {
  const patch = layoutPatch(graph, layout, scope);
  if (!patch || !layout.plans?.length) return patch;
  // Score what reopening a saved patch would actually draw. The same router
  // sees every component, including neighbouring trains and fixed manual ports.
  const evaluate = evaluateGeometry(sizes);
  const { layout: current, quality: baseline } = evaluate(graph);
  const spread = stageSpread(layout.plans, graph, current.positions);
  function improves(candidate) {
    const copy = copyGeometry(graph);
    applyFlowLayout(copy, candidate);
    const { layout: opened, quality } = evaluate(copy);
    // In an equally readable drawing prefer aligning members of each stage.
    const aligns = () => stageSpread(layout.plans, copy, opened.positions) < spread - 0.5 ? -1 : 0;
    return compareBy(conflictOrder, "bends", aligns)(quality, baseline) < 0;
  }
  if (improves(patch)) return patch;
  const aligned = layoutPatch(graph, flowLayout(graph, sizes, { authored, edited }), scope);
  if (aligned && improves(aligned)) return aligned;
  // Freeze automatic ports/clearances already on screen without moving a good drawing.
  return layoutPatch(graph, current, scope);
}

function copyGeometry(graph) {
  return { ...graph, nodes: graph.nodes.map(n => ({ ...n })), edges: graph.edges.map(e => ({ ...e })) };
}

// Route a candidate as a reopened canvas draws it; `measure` adds a stage's own fields.
// Stages often meet the same geometry again (the drawing they started from, a
// settled candidate equal to an earlier one). Within one proposal the graphs
// share nodes, edges, data and hints and differ only in positions and handles,
// so the routed quality is cached per size table under exactly those.
const scores = new WeakMap();
function evaluateGeometry(sizes) {
  if (!scores.has(sizes)) scores.set(sizes, new Map());
  const cache = scores.get(sizes);
  return g => {
    const key = JSON.stringify([g.nodes.map(n => [n.position.x, n.position.y]), g.edges.map(e => [e.sourceHandle, e.targetHandle])]);
    if (!cache.has(key)) {
      const layout = flowLayout(g, sizes);
      const { quality, pipes } = evaluateRouting(g, layout, sizes);
      cache.set(key, { quality, layout, pipes });
    }
    return cache.get(key);
  };
}
function scorer(sizes, measure = q => q) {
  const evaluate = evaluateGeometry(sizes);
  return g => measure(evaluate(g).quality, g);
}
const fitIn = viewport => q => ({ ...q, fit: viewport ? Math.min(viewport.width / q.width, viewport.height / q.height) : 1 });

// Save the positions and automatic slots that a reopened canvas uses.
function settle(copy, sizes, scope) {
  for (let i = 0; i < 4; i++) {
    const settled = layoutPatch(copy, flowLayout(copy, sizes), scope);
    if (!settled) break;
    applyFlowLayout(copy, settled);
  }
}

export function proposedSizes(graph, bindings) {
  // The host has the binding even before the card mounts. Include the UDM
  // badge and its bound-model row when reserving destination lanes.
  return { nodes: new Map(graph.nodes.map(n => {
    const size = nodeSize(n);
    if (n.type === "udm") size.height += bindings?.[n.id] ? 60 : 28;
    return [n.id, size];
  })), labels: new Map() };
}

export function unchangedLayoutReason(graph, bindings, framed = false) {
  const fixed = graph.nodes.filter(n => graph.ui_state?.layout_hints?.[n.id] === null).length;
  const water = graph.edges.filter(e => e.data?.kind !== "transfer" && e.source !== e.target);
  if (!water.length) return "保留当前布局。还没有可用于排列工序的水力连线。";
  if (fixed === graph.nodes.length) return "保留当前布局。所有节点的位置均已手动固定，现有端口也无需调整。";
  if (framed) {
    const layout = flowLayout(graph, undefined, { ranking: "arrange" });
    if (layout.corridors.size) return "保留当前布局。双回流池列需要保留两侧通道。可使用智能整理。";
    return "保留当前布局。当前约束下没有更合适的比例方案。";
  }
  const ports = water.reduce((sum, e) => sum + Number(!automatic(e.sourceHandle)) + Number(!automatic(e.targetHandle)), 0);
  const constraints = [fixed && fixed + " 个手动位置", ports && ports + " 个手选端口"].filter(Boolean);
  const quality = scorer(proposedSizes(graph, bindings))(graph);
  const conflicts = [quality.obstructions && "遮挡", quality.crossings && "交叉", quality.overlaps && "共线重叠"].filter(Boolean);
  const reason = conflicts.length ? "试排未找到能继续改善" + conflicts.join("、") + "的方案。" : "现有管线已错开，试排没有进一步改善。";
  return "保留当前布局。" + reason + (constraints.length ? "已保留 " + constraints.join("和") + "。" : "");
}
function viewportPatch(graph, layered, plans, viewport, sizes, scope, writable) {
  const score = scorer(sizes, fitIn(viewport));
  const compare = compareBy(conflictOrder, larger("fit", 0.005), "bends");
  let best = score(graph), selected;
  const layeredPatch = layoutPatch(graph, layered, scope);
  function consider(copy, patch) {
    if (!patch) return;
    const next = score(copy);
    if (compare(next, best) < 0) { best = next; selected = patch; }
  }
  const base = copyGeometry(graph);
  applyFlowLayout(base, layeredPatch);
  consider(base, layeredPatch);
  for (const four of [false, true]) {
    if (four && !plans.some(plan => plan.clusters.length >= 4)) continue;
    const positions = new Map(), routes = new Map();
    for (const plan of plans) {
      const folded = foldDistribution(plan, graph, sizes, writable, four);
      for (const [id, p] of folded.positions) positions.set(id, p);
      for (const [id, r] of folded.routes) routes.set(id, r);
    }
    const copy = copyGeometry(base);
    applyFlowLayout(copy, layoutPatch(base, { positions, routes }, scope));
    const opened = flowLayout(copy, sizes);
    // Freeze final slots, and the intended coordinates rather than a transient
    // rendering displacement. On reopen the renderer measures real border boxes.
    const final = { positions: new Map(copy.nodes.map(n => [n.id, n.position])),
      routes: new Map(copy.edges.map(e => [e.id, routes.has(e.id) ? opened.routes.get(e.id) ?? e : e])) };
    const patch = layoutPatch(graph, final, scope);
    applyFlowLayout(copy, patch);
    consider(copy, patch);
  }
  return selected;
}

function layoutPatch(graph, { positions, routes }, scope) {
  const nodes = [], edges = [];
  for (const n of graph.nodes) {
    if (graph.ui_state?.layout_hints?.[n.id] === null || (scope && !scope.nodes.has(n.id))) continue;
    const p = positions.get(n.id);
    if (p && (p.x !== n.position.x || p.y !== n.position.y)) nodes.push({ id: n.id, ...p });
  }
  for (const e of graph.edges) {
    if (scope && !scope.edges.has(e.id)) continue;
    const r = routes.get(e.id);
    if (r && (r.sourceHandle !== e.sourceHandle || r.targetHandle !== e.targetHandle))
      edges.push({ id: e.id, sourceHandle: r.sourceHandle, targetHandle: r.targetHandle });
  }
  if (nodes.length || edges.length) return { nodes, edges };
}

export function applyFlowLayout(graph, patch) {
  if (!patch) return;
  const nodes = new Map(graph.nodes.map(n => [n.id, n])), edges = new Map(graph.edges.map(e => [e.id, e]));
  for (const { id, x, y } of patch.nodes) nodes.get(id).position = { x, y };
  for (const { id, sourceHandle, targetHandle } of patch.edges) Object.assign(edges.get(id), { sourceHandle, targetHandle });
}

/**
 * Uniform vertical stretch of a drawing whose measured nodes cover the node below them. Result readings (A → B,
 * the difference and two bars) make nodes taller than the model drawing allowed for; stretching every y about the
 * top keeps the drawing's shape. Nodes less than half a node apart share a row, which stretching cannot separate.
 */
export function rowStretch(graph, sizes, gap = 12) {
  const boxes = graph.nodes.flatMap(n => {
    const size = sizes.nodes.get(n.id);
    return size ? [{ x: n.position.x, y: n.position.y, width: size.width, height: size.height }] : [];
  });
  let stretch = 1;
  for (const a of boxes) {
    for (const b of boxes) {
      const dy = b.y - a.y;
      if (dy < a.height / 2 || a.x >= b.x + b.width || b.x >= a.x + a.width) continue;
      stretch = Math.max(stretch, (a.height + gap) / dy);
    }
  }
  return Math.min(stretch, 3);
}
