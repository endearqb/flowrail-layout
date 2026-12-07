// Fold a layered distribution component: optional supply → hub → branches →
// destinations → optional collectors. Work in world pixels, independent of zoom.
import { median } from "./flow-order.js";
import { automatic, nodeSize } from "./flow-ports.js";

const ROW_GAP = 48;
const GROUP_GAP = 60;
const PORT_PITCH = 28;
const LABELED_PORT_PITCH = 31; // a 23 px flow label and 8 px clearance

function distribution(hub, incoming, outgoing) {
  const targets = id => outgoing.get(id) ?? [];
  // Follow one-in/one-out stages up to a fork, a sink, or the last stage
  // before a join. Keep their IDs to expand the run after placing its ends.
  function run(first) {
    const path = new Set();
    let id = first;
    while (incoming.get(id)?.length === 1 && id !== hub && !path.has(id)) {
      path.add(id);
      const next = targets(id);
      if (next.length !== 1) break;
      id = next[0];
    }
    return [...path];
  }
  const members = new Map(), owners = new Map(), feeds = new Map(), runs = new Map();
  for (const first of targets(hub)) {
    const stem = run(first);
    if (!stem.length) continue;
    const last = stem.at(-1);
    const group = targets(last).length > 1 ? last : first;
    const paths = targets(group).map(run);
    if (!paths.length || paths.some(p => !p.length || targets(p.at(-1)).length > 1 || targets(p.at(-1))[0] === hub)) continue;
    if (group !== first) runs.set(group, stem.slice(0, -1));
    const children = paths.map(p => p.at(-1));
    members.set(group, children);
    for (const [index, leaf] of children.entries()) {
      owners.set(leaf, group);
      if (paths[index].length > 1) runs.set(leaf, paths[index].slice(0, -1));
      for (const end of targets(leaf)) {
        if (!feeds.has(end)) feeds.set(end, []);
        feeds.get(end).push(leaf);
      }
    }
  }
  const groups = [...members.keys()];
  if (groups.length < 2 || !groups.some(id => members.get(id).length >= 3)) return;
  const sources = incoming.get(hub) ?? [];
  const supply = sources.length === 1 && !incoming.has(sources[0]) && targets(sources[0]).length === 1 ? sources[0] : undefined;
  // Regions which deliver to the same collector must stay in the same quadrant,
  // including transitive links through a region with more than one collector.
  const neighbors = new Map(groups.map(id => [id, new Set()]));
  for (const children of feeds.values()) {
    const first = owners.get(children[0]);
    for (const child of children) {
      const group = owners.get(child);
      neighbors.get(first).add(group);
      neighbors.get(group).add(first);
    }
  }
  const clusters = [], seen = new Set();
  for (const group of groups) {
    if (seen.has(group)) continue;
    const cluster = new Set([group]);
    for (const id of cluster) for (const peer of neighbors.get(id)) cluster.add(peer);
    for (const id of cluster) seen.add(id);
    clusters.push(groups.filter(id => cluster.has(id)));
  }
  // A join with other external pipes is a boundary of this fan. Its feeder
  // groups still belong together, but its position belongs to the larger graph.
  const collectors = new Map([...feeds].filter(([id, leaves]) => !outgoing.has(id) && incoming.get(id).length === leaves.length));
  return { supply, hub, members, feeds: collectors, clusters, runs };
}

export function distributionPlans(graph, scope) {
  const incoming = new Map(), outgoing = new Map(), touched = new Set();
  for (const {id, source, target, data} of graph.edges) {
    if (data?.kind === "transfer" || source === target) continue;
    if (!outgoing.has(source)) outgoing.set(source, []);
    if (!incoming.has(target)) incoming.set(target, []);
    outgoing.get(source).push(target);
    incoming.get(target).push(source);
    if (!scope || scope.edges.has(id)) touched.add(source);
  }
  const plans = [];
  for (const hub of touched) {
    if (outgoing.get(hub).length < 2) continue;
    const plan = distribution(hub, incoming, outgoing);
    if (plan) plans.push(plan);
  }
  return plans;
}

function quadrants(clusters, members, height) {
  const bins = Array.from({ length: 4 }, () => ({ load: 0, list: [] }));
  const weighted = clusters.map(list => ({ list, load: list.reduce((sum, id) =>
    sum + members.get(id).reduce((h, child) => h + height(child) + ROW_GAP, 0), 0) }));
  for (const cluster of weighted.sort((a, b) => b.load - a.load)) {
    const bin = bins.reduce((a, b) => a.load <= b.load ? a : b);
    bin.list.push(...cluster.list);
    bin.load += cluster.load;
  }
  return bins.map(b => b.list);
}

// Candidate anchors keep the component near its existing hub. Pinned cards and
// older nodes outside the writable set retain their exact saved top-left corner.
export function foldDistribution(plan, graph, sizes, writable, four) {
  const { supply, hub, members, feeds, clusters, runs } = plan;
  const nodes = new Map(graph.nodes.map(n => [n.id, n]));
  const size = id => sizes.nodes.get(id) ?? nodeSize(nodes.get(id));
  const height = id => size(id).height;
  const shops = [...members.values()].flat();
  const shopPitch = Math.ceil(Math.max(...shops.map(height))) + ROW_GAP;
  const positions = new Map(), centers = new Map(), routes = new Map();
  const place = (id, x, y, h = height(id)) => {
    centers.set(id, { x, y });
    positions.set(id, { x: Math.round(x - size(id).width / 2), y: Math.round(y - h / 2) });
  };
  const wings = four && clusters.length >= 4 ? quadrants(clusters, members, height) : [clusters.flat()];
  const radial = wings.length === 4;
  // Reserve a turning corridor for a bank of branches and its flow labels.
  const largestFan = Math.max(members.size, ...[...members.values(), ...feeds.values()].map(children => children.length));
  function runWidth(from, to) {
    const ids = runs.get(to);
    if (!ids) return 0;
    return (size(from).width + size(to).width) / 2 + ids.reduce((sum, id) => sum + size(id).width, 0) + 144 * (ids.length + 1);
  }
  function placeRun(from, to, side, distance) {
    const ids = runs.get(to);
    if (!ids) return;
    let used = size(from).width / 2;
    const space = (distance - used - size(to).width / 2 - ids.reduce((sum, id) => sum + size(id).width, 0)) / (ids.length + 1);
    for (const id of ids) {
      const width = size(id).width;
      place(id, centers.get(from).x + side * (used + space + width / 2), centers.get(to).y);
      used += space + width;
    }
  }
  const first = Math.max(440, 144 + PORT_PITCH * largestFan, ...[...members.keys()].map(id => runWidth(hub, id)));
  const columnGap = Math.max(550, first, Math.max(...shops.map(id => size(id).width)) + 2 * 144);
  const bankGaps = new Map(), pitches = new Map();
  for (const [id, children] of members) {
    bankGaps.set(id, Math.max(columnGap, ...children.map(child => runWidth(id, child))));
    let pitch = shopPitch;
    for (const [i, child] of children.entries()) {
      const a = runs.get(child), b = runs.get(children[i-1]);
      if (a && b) pitch = Math.max(pitch, Math.max(...a.map(height)) + Math.max(...b.map(height)) + 2 * ROW_GAP);
    }
    pitches.set(id, pitch);
  }
  place(hub, 0, 0, Math.max(height(hub), (members.size + 1) * LABELED_PORT_PITCH));
  if (supply) place(supply, radial ? 0 : -400, radial ? -Math.max(320, (members.size + 1) * 16 + 160) : 0);
  for (const [i, wing] of wings.entries()) {
    const side = radial && i % 2 === 0 ? -1 : 1;
    const span = id => {
      const children = members.get(id);
      return (Math.ceil(children.length / 2) - 1 + (children.length > 1 ? 0.5 : 0)) * pitches.get(id) +
        Math.max(...children.map(height));
    };
    const total = wing.reduce((sum, id) => sum + span(id) + GROUP_GAP, -GROUP_GAP);
    let y = radial ? (i < 2 ? -total - GROUP_GAP / 2 : GROUP_GAP / 2) : -total / 2;
    for (const id of wing) {
      const children = members.get(id);
      for (const [j, child] of children.entries()) {
        const column = j % 2, row = Math.floor(j / 2) + 0.5 * column;
        place(child, side * (first + bankGaps.get(id) + column * columnGap), y + row * pitches.get(id) + height(child) / 2);
      }
      place(id, side * first, median(children.map(child => centers.get(child).y)),
        Math.max(height(id), (children.length + 1) * LABELED_PORT_PITCH));
      placeRun(hub, id, side, first);
      for (const child of children) placeRun(id, child, side, bankGaps.get(id));
      y += span(id) + GROUP_GAP;
    }
  }
  for (const [id, children] of feeds) {
    const side = Math.sign(centers.get(children[0]).x);
    const farthest = Math.max(first + 2 * columnGap, ...children.map(child => Math.abs(centers.get(child).x)));
    place(id, side * (farthest + columnGap + 30), median(children.map(child => centers.get(child).y)),
      Math.max(height(id), (children.length + 1) * PORT_PITCH));
  }
  const pins = [...positions.keys()].filter(id => !writable.has(id));
  const references = pins.length ? pins : [hub];
  const offset = axis => median(references.map(id => nodes.get(id).position[axis] - positions.get(id)[axis]));
  const dx = offset("x"), dy = offset("y");
  for (const [id, p] of positions) {
    positions.set(id, writable.has(id) ? { x: p.x + dx, y: p.y + dy } : nodes.get(id).position);
  }
  for (const edge of graph.edges) {
    if (edge.data?.kind === "transfer" || !positions.has(edge.source) || !positions.has(edge.target)) continue;
    const axis = radial && edge.source === supply ? "y" : "x";
    const forward = positions.get(edge.source)[axis] <= positions.get(edge.target)[axis];
    const sides = axis === "x" ? ["left", "right"] : ["top", "bottom"];
    const handle = (end, index) => automatic(edge[end]) ? sides[index] + "-aw-auto-1-1" : edge[end];
    routes.set(edge.id, { sourceHandle: handle("sourceHandle", Number(forward)), targetHandle: handle("targetHandle", Number(!forward)) });
  }
  return { positions, routes };
}
