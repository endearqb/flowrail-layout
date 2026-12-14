// Fold a layered drawing into a preferred frame. A long train is cut into
// serpentine bands, so each band turn joins two adjacent cards; the main axis
// may also be transposed. Only the candidates are produced here. The caller
// routes and scores every one of them like any other arrangement.
import { compareIds, nodeSize } from "./flow-ports.js";

/** Preferred frames in order: 1:1, 4:3, 3:4, 16:9, 9:16, 21:9, 9:21 (width / height). */
export const DEFAULT_ASPECTS = Object.freeze([1, 4 / 3, 3 / 4, 16 / 9, 9 / 16, 21 / 9, 9 / 21]);

// Half the logarithmic distance between 1:1 and 4:3. The default frames then
// cover 0.49–2.05 without gaps, and every ratio belongs to its nearest frame.
const TOLERANCE = Math.log(4 / 3) / 2;
const BRANCH = 48, TRACK = 28;
const gapAlong = axis => axis === "x" ? 144 : 80;
const otherAxis = axis => axis === "x" ? "y" : "x";
const extent = axis => axis === "x" ? "width" : "height";

const FRAME = /^\s*(\d+(?:\.\d+)?)\s*[:/x×]\s*(\d+(?:\.\d+)?)\s*$/;

/**
 * Read one frame: a positive number (width / height), a string such as
 * "16:9", "4/3" or "21x9", or `{ width, height }`. Throws on anything else.
 */
export function parseAspect(value) {
  let ratio = value;
  if (typeof value === "string") {
    const match = FRAME.exec(value);
    ratio = match ? Number(match[1]) / Number(match[2]) : NaN;
  } else if (value && typeof value === "object") ratio = value.width / value.height;
  if (typeof ratio !== "number" || !Number.isFinite(ratio) || ratio <= 0)
    throw new TypeError("Invalid aspect ratio: " + JSON.stringify(value));
  return ratio;
}
/** Read a list of frames in preference order; `undefined` gives the defaults. */
export function normalizeAspects(aspects = DEFAULT_ASPECTS) {
  if (aspects === false || aspects === null) return [];
  return Array.from(aspects, parseAspect);
}
/** Name a frame "w:h" when small whole numbers give it, else "r:1". */
export function aspectLabel(value) {
  if (typeof value === "string" && FRAME.test(value)) return value.replace(/\s+/g, "").replace(/[/x×]/, ":");
  const ratio = parseAspect(value);
  if (Math.abs(ratio - 21 / 9) < 1e-9) return "21:9";
  if (Math.abs(ratio - 9 / 21) < 1e-9) return "9:21";
  for (let h = 1; h <= 32; h++) {
    const w = Math.round(ratio * h);
    if (w > 0 && Math.abs(w / h - ratio) < 1e-9) return w + ":" + h;
  }
  return Number(ratio.toFixed(3)) + ":1";
}

/**
 * Rank a bounding box against the preferred frames. `tier` is the preference
 * index of the nearest frame, or `aspects.length` if no frame is close enough;
 * `distance` is the logarithmic deviation from that frame.
 */
export function aspectRank(width, height, aspects = DEFAULT_ASPECTS) {
  aspects = normalizeAspects(aspects);
  if (!aspects.length || !(width > 0) || !(height > 0)) return { tier: 0, distance: 0, ratio: width / height };
  const ratio = width / height, r = Math.log(ratio);
  let nearest = 0, distance = Infinity;
  aspects.forEach((a, i) => {
    const d = Math.abs(r - Math.log(a));
    if (d < distance) { nearest = i; distance = d; }
  });
  return { tier: distance <= TOLERANCE + 1e-9 ? nearest : aspects.length, distance, ratio };
}

// Cluster cards whose spans along the main axis overlap into columns.
function columnsOf(nodes, axis, direction) {
  const size = extent(axis);
  const lo = n => direction > 0 ? n[axis] : -(n[axis] + n[size]);
  const sorted = [...nodes].sort((a, b) => lo(a) - lo(b) || compareIds(a.id, b.id));
  const columns = [];
  let end = -Infinity;
  for (const n of sorted) {
    if (!columns.length || lo(n) >= end) { columns.push([]); end = -Infinity; }
    columns.at(-1).push(n);
    end = Math.max(end, lo(n) + n[size]);
  }
  return columns;
}

// Choose k - 1 cuts near equal band lengths. Inside a window around each ideal
// cut prefer the gap crossed by the fewest pipes, so a band turn is a single pipe.
function bandBreaks(lengths, gaps, cuts, k) {
  const starts = [0];
  for (let i = 0; i < lengths.length - 1; i++) starts.push(starts[i] + lengths[i] + gaps[i]);
  const total = starts.at(-1) + lengths.at(-1), target = total / k;
  const breaks = [];
  let previous = -1;
  for (let b = 1; b < k; b++) {
    const ideal = b * target;
    let best = -1, bestCost = Infinity;
    for (let i = previous + 1; i < lengths.length - (k - b); i++) {
      const at = starts[i] + lengths[i];
      const cost = Math.abs(at - ideal) / target + 0.5 * Math.max(0, cuts[i] - 1);
      if (cost < bestCost) { best = i; bestCost = cost; }
    }
    if (best < 0) return null;
    breaks.push(best);
    previous = best;
  }
  return breaks;
}

/**
 * Serpentine fold candidates for a drawn graph. Each candidate gives the
 * top-left position of every card, the main axis, the number of bands and, for
 * nested turns, the face both ends of each turning pipe use (`turns`).
 */
export function foldLayouts(graph, sizes, { maxBands = 8 } = {}) {
  const result = [];
  const nodes = graph.nodes.map(n => {
    const s = sizes.nodes.get(n.id) ?? nodeSize(n);
    return { id: n.id, x: n.position.x, y: n.position.y, width: s.width, height: s.height };
  });
  const byId = new Map(nodes.map(n => [n.id, n]));
  const links = graph.edges.filter(e => e.data?.kind !== "transfer" && e.source !== e.target)
    .map(e => Object.assign([byId.get(e.source), byId.get(e.target)], { edge: e })).filter(([a, b]) => a && b);
  if (nodes.length < 3 || !links.length) return [];

  // The same vote as a process component, over the whole drawing.
  let vote = 0;
  for (const [a, b] of links)
    vote += Math.sign(Math.abs(a.y - b.y) / (a.height + b.height) - Math.abs(a.x - b.x) / (a.width + b.width));
  const axis = vote >= 0 ? "y" : "x", cross = otherAxis(axis);
  const center = (n, ax) => n[ax] + n[extent(ax)] / 2;
  const direction = Math.sign(links.reduce((sum, [a, b]) => sum + Math.sign(center(b, axis) - center(a, axis)), 0)) || 1;
  const columns = columnsOf(nodes, axis, direction);
  if (columns.length < 2) return [];
  const column = new Map(columns.flatMap((members, i) => members.map(n => [n, i])));

  // Pipes crossing the gap after each column, and the widest fan through it.
  const cuts = columns.map(() => 0), fans = columns.map(() => 1);
  const fan = new Map();
  for (const [a, b] of links) {
    const i = column.get(a), j = column.get(b);
    for (let c = Math.min(i, j); c < Math.max(i, j); c++) cuts[c]++;
    if (Math.abs(i - j) === 1) {
      const c = Math.min(i, j);
      for (const key of [a.id + ">" + c, b.id + "<" + c]) {
        fan.set(key, (fan.get(key) ?? 0) + 1);
        fans[c] = Math.max(fans[c], fan.get(key));
      }
    }
  }

  for (const main of [axis, cross]) {
    const side = otherAxis(main), length = extent(main), breadth = extent(side);
    // Keep every lane's alignment. A transposed drawing scales the lane centres
    // uniformly until adjacent cards of the same column clear each other.
    let scale = 1;
    if (main !== axis) {
      let required = 0;
      for (const members of columns) {
        const sorted = [...members].sort((a, b) => center(a, cross) - center(b, cross));
        for (let i = 1; i < sorted.length; i++) {
          const a = sorted[i - 1], b = sorted[i], d = center(b, cross) - center(a, cross);
          if (d >= 1) required = Math.max(required, ((a[breadth] + b[breadth]) / 2 + BRANCH) / d);
        }
      }
      const mean = key => nodes.reduce((s, n) => s + n[key], 0) / nodes.length;
      scale = required || mean(breadth) / mean(extent(cross));
    }
    const lengths = columns.map(members => Math.max(...members.map(n => n[length])));
    const gaps = lengths.slice(1).map((_, i) => Math.max(gapAlong(main), (fans[i] + 1) * TRACK));
    const seen = new Set();
    for (let k = 1; k <= Math.min(maxBands, Math.ceil(columns.length / 2)); k++) {
      if (k === 1 && main === axis) continue; // the arrangement itself is the baseline
      // Two ways to cut: equal column counts, a regular grid; or near equal
      // lengths at the gaps fewest pipes cross. Every band but the last keeps
      // at least two columns, otherwise the fold degenerates into a staircase.
      const per = Math.ceil(columns.length / k);
      const grid = Array.from({ length: k - 1 }, (_, b) => (b + 1) * per - 1).filter(i => i < columns.length - 1);
      for (const breaks of [grid, k > 1 ? bandBreaks(lengths, gaps, cuts, k) : []]) {
        if (!breaks || breaks.length !== k - 1) continue;
        const bounds = [-1, ...breaks, columns.length - 1];
        if (bounds.slice(1, -1).some((at, i) => at - bounds[i] < 2) || seen.has(bounds.join())) continue;
        seen.add(bounds.join());
        // A single pipe turns straight across the band gap. Several pipes turn
        // as nested U shapes from the band's leading face: every other band is
        // rotated half a turn, so the outer lane stays outside around the bend.
        for (const nested of breaks.some(i => cuts[i] > 1) ? [false, true] : [false])
          result.push(fold(main, side, length, breadth, scale, lengths, gaps, breaks, nested, k));
      }
    }
  }
  function fold(main, side, length, breadth, scale, lengths, gaps, breaks, nested, k) {
    // Lay out each band along `main`, then share one frame: forward bands start
    // at its near edge, reversed bands at its far edge, so every turn lines up.
    const bands = [];
    let first = 0;
    for (const last of [...breaks, columns.length - 1]) {
      let offset = 0;
      const along = new Map();
      for (let c = first; c <= last; c++) {
        for (const n of columns[c]) along.set(n, offset + lengths[c] / 2);
        offset += lengths[c] + (c < last ? gaps[c] : 0);
      }
      bands.push({ members: columns.slice(first, last + 1).flat(), along, last });
      first = last + 1;
    }
    const frame = Math.max(...bands.map(b => Math.max(...b.members.map(n => b.along.get(n) + n[length] / 2))));
    const positions = new Map(), band = new Map(), ends = [];
    let top = 0;
    for (const [index, { members, along, last }] of bands.entries()) {
      const forward = index % 2 === 0;
      const lanes = new Map(members.map(n => [n, center(n, cross) * scale]));
      const low = Math.min(...members.map(n => lanes.get(n) - n[breadth] / 2));
      const high = Math.max(...members.map(n => lanes.get(n) + n[breadth] / 2));
      const flip = nested && !forward;
      for (const n of members) {
        band.set(n, index);
        const m = (forward ? along.get(n) : frame - along.get(n)) - n[length] / 2;
        const s = top + (flip ? high - lanes.get(n) : lanes.get(n) - low) - n[breadth] / 2;
        positions.set(n.id, main === "x" ? { x: m, y: s } : { x: s, y: m });
      }
      ends.push(main === "x" ? (forward ? "right" : "left") : (forward ? "bottom" : "top"));
      const turn = last < columns.length - 1 ? cuts[last] : 0;
      top += high - low + gapAlong(side) + TRACK * Math.max(0, turn - 1);
    }
    const turns = new Map();
    if (nested) for (const link of links) {
      const i = band.get(link[0]);
      if (band.get(link[1]) === i + 1) turns.set(link.edge.id, ends[i]);
    }
    // Keep the drawing's top-left corner where it was.
    const minimum = ax => Math.min(...nodes.map(n => n[ax]));
    const dx = minimum("x") - Math.min(...[...positions.values()].map(p => p.x));
    const dy = minimum("y") - Math.min(...[...positions.values()].map(p => p.y));
    for (const [id, p] of positions) positions.set(id, { x: Math.round(p.x + dx), y: Math.round(p.y + dy) });
    return { axis: main, bands: k, nested, positions, turns };
  }
  return result;
}

// Map coordinates along one axis so that only the free space between the
// cards grows by `factor`. Cards whose spans overlap form one rigid block, so
// a column stays a column, a straight pipe stays straight and no gap shrinks.
function stretchAxis(entries, axis, factor) {
  const length = extent(axis);
  const spans = entries.map(([, p, size]) => [p[axis], p[axis] + size[length]]).sort((a, b) => a[0] - b[0]);
  const blocks = [];
  for (const [lo, hi] of spans) {
    if (blocks.length && lo <= blocks.at(-1)[1]) blocks.at(-1)[1] = Math.max(blocks.at(-1)[1], hi);
    else blocks.push([lo, hi]);
  }
  // Free space before each block start, so a card moves by (factor - 1) × that.
  const before = new Map();
  let free = 0;
  for (const [i, [lo]] of blocks.entries()) {
    if (i) free += lo - blocks[i - 1][1];
    before.set(lo, free);
  }
  const startOf = v => { let lo = 0, hi = blocks.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (blocks[mid][0] <= v) lo = mid; else hi = mid - 1; }
    return blocks[lo][0]; };
  return { free, move: v => v + (factor - 1) * before.get(startOf(v)) };
}

/**
 * Spacing variants of the given candidates. Each one widens the free space
 * along a single axis until the card box enters a preferred frame it does not
 * reach yet: halfway between that frame's band edge and the frame itself, so
 * the drawing stays as compact as the frame allows. The gaps grow at most to
 * `maxFactor` times their size; a capped variant still moves closer.
 */
export function stretchLayouts(graph, sizes, candidates, aspects, { maxFactor = 3 } = {}) {
  const frames = normalizeAspects(aspects), result = [];
  const size = id => sizes.nodes.get(id) ?? nodeSize(graph.nodes.find(n => n.id === id));
  for (const candidate of candidates) {
    const { width, height } = boundsOf(graph, sizes, candidate.positions);
    const current = aspectRank(width, height, frames);
    const entries = [...candidate.positions].map(([id, p]) => [id, p, size(id)]);
    const seen = new Set();
    for (const [tier, frame] of frames.entries()) {
      if (tier >= current.tier) break;
      const ratio = width / height, axis = ratio < frame ? "x" : "y";
      const goal = frame * Math.exp((ratio < frame ? -1 : 1) * TOLERANCE / 2);
      const { free } = stretchAxis(entries, axis, 1);
      if (free <= 0) continue;
      const cap = frame > 2 || frame < 0.5 ? Math.min(maxFactor, 2.2) : maxFactor;
      const factor = Math.min(cap, 1 + (axis === "x" ? goal * height - width : width / goal - height) / free);
      if (factor <= 1.001 || seen.has(axis + factor.toFixed(3))) continue;
      seen.add(axis + factor.toFixed(3));
      const stretch = stretchAxis(entries, axis, factor);
      const positions = new Map(entries.map(([id, p]) => [id, { ...p, [axis]: Math.round(stretch.move(p[axis])) }]));
      result.push({ ...candidate, positions, stretch: { axis, factor, frame } });
    }
  }
  return result;
}

/**
 * Pack disconnected hydraulic sections on a 2D shelf layout to approach the
 * requested aspect ratios without moving edges across sections. Each section may
 * keep its orientation, transpose across its main axis, or fold when long.
 */
export function packComponentLayouts(graph, sizes, aspects = DEFAULT_ASPECTS) {
  aspects = normalizeAspects(aspects);
  const nodes = graph.nodes.map(n => {
    const s = sizes.nodes.get(n.id) ?? nodeSize(n);
    return { id: n.id, ref: n, x: n.position.x, y: n.position.y, width: s.width, height: s.height };
  });
  const byId = new Map(nodes.map(n => [n.id, n]));
  const water = graph.edges.filter(e => e.data?.kind !== "transfer" && e.source !== e.target && byId.has(e.source) && byId.has(e.target));
  if (nodes.length < 2 || !water.length) return [];
  const adj = new Map(nodes.map(n => [n.id, []]));
  for (const e of water) {
    adj.get(e.source).push(e.target);
    adj.get(e.target).push(e.source);
  }
  const seen = new Set(), comps = [];
  for (const start of nodes) {
    if (seen.has(start.id)) continue;
    const members = [start], queue = [start.id];
    seen.add(start.id);
    for (let i = 0; i < queue.length; i++) {
      for (const nxt of adj.get(queue[i])) {
        if (seen.has(nxt)) continue;
        seen.add(nxt);
        const box = byId.get(nxt);
        members.push(box);
        queue.push(nxt);
      }
    }
    comps.push(members);
  }
  if (comps.length < 2) return [];

  const COMP_GAP_X = 96, COMP_GAP_Y = 88;
  const minCanvasX = Math.min(...nodes.map(n => n.x)), minCanvasY = Math.min(...nodes.map(n => n.y));
  const normalizeVariant = (members, getPos, turns = new Map()) => {
    let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
    for (const n of members) {
      const p = getPos(n);
      left = Math.min(left, p.x); top = Math.min(top, p.y);
      right = Math.max(right, p.x + n.width); bottom = Math.max(bottom, p.y + n.height);
    }
    return {
      nodes: members.map(n => { const p = getPos(n); return { id: n.id, dx: p.x - left, dy: p.y - top }; }),
      width: right - left,
      height: bottom - top,
      turns,
    };
  };

  const compVariants = comps.map(members => {
    const memberIds = new Set(members.map(n => n.id));
    const subLinks = water.filter(e => memberIds.has(e.source) && memberIds.has(e.target));
    const orig = normalizeVariant(members, n => ({ x: n.x, y: n.y }));
    const variants = [orig];
    if (members.length >= 2 && subLinks.length) {
      let vote = 0;
      for (const e of subLinks) {
        const a = byId.get(e.source), b = byId.get(e.target);
        vote += Math.sign(Math.abs(a.y - b.y) / (a.height + b.height) - Math.abs(a.x - b.x) / (a.width + b.width));
      }
      const axis = vote >= 0 ? "y" : "x", cross = otherAxis(axis);
      const scale = Math.max(1, ...(cross === "y"
        ? members.map(n => n.height ? (n.width + BRANCH) / Math.max(24, n.height) : 1)
        : members.map(n => n.width ? (n.height + BRANCH) / Math.max(24, n.width) : 1)));
      const transposed = normalizeVariant(members, n => {
        const cx = n.x + n.width / 2, cy = n.y + n.height / 2;
        return axis === "y"
          ? { x: Math.round(cy - n.width / 2), y: Math.round(cx * scale - n.height / 2) }
          : { x: Math.round(cy * scale - n.width / 2), y: Math.round(cx - n.height / 2) };
      });
      // Reject transposed variants whose cards overlap.
      const overlaps = members.some((a, i) => members.slice(i + 1).some(b => {
        const pa = transposed.nodes.find(x => x.id === a.id), pb = transposed.nodes.find(x => x.id === b.id);
        return pa.dx < pb.dx + b.width + BRANCH / 2 && pb.dx < pa.dx + a.width + BRANCH / 2 &&
          pa.dy < pb.dy + b.height + BRANCH / 2 && pb.dy < pa.dy + a.height + BRANCH / 2;
      }));
      if (!overlaps) variants.push(transposed);
    }
    if (members.length >= 4 && subLinks.length) {
      const subGraph = { nodes: members.map(n => n.ref), edges: subLinks };
      const subFolds = foldLayouts(subGraph, sizes, { maxBands: 3 });
      if (subFolds.length) {
        subFolds.sort((a, b) => {
          const ba = boundsOf(subGraph, sizes, a.positions), bb = boundsOf(subGraph, sizes, b.positions);
          return Math.abs(Math.log(ba.width / ba.height)) - Math.abs(Math.log(bb.width / bb.height));
        });
        const best = subFolds[0];
        variants.push(normalizeVariant(members, n => best.positions.get(n.id) ?? n, best.turns));
      }
    }
    return variants;
  });

  const combos = [];
  if (compVariants.length <= 4) {
    const total = 1 << compVariants.length;
    for (let mask = 0; mask < total; mask++) {
      combos.push(compVariants.map((vs, idx) => vs[(mask >> idx) & 1] ?? vs[0]));
    }
    if (compVariants.some(vs => vs.length > 2)) {
      combos.push(compVariants.map(vs => vs[2] ?? vs[0]));
    }
  } else {
    combos.push(compVariants.map(vs => vs[0]));
    combos.push(compVariants.map(vs => vs[1] ?? vs[0]));
    if (compVariants.some(vs => vs.length > 2)) combos.push(compVariants.map(vs => vs[2] ?? vs[0]));
  }

  const result = [], seenPacking = new Set();
  for (const chosen of combos) {
    const totalW = chosen.reduce((s, c) => s + c.width, 0);
    const maxW = Math.max(...chosen.map(c => c.width));
    const area = chosen.reduce((s, c) => s + (c.width + COMP_GAP_X) * (c.height + COMP_GAP_Y), 0);
    const shelfWidths = [
      maxW + 1,
      ...aspects.map(a => Math.max(maxW + 1, Math.round(Math.sqrt(area * a)))),
      Math.round(totalW * 0.55),
      Math.round(totalW * 0.72),
      totalW + COMP_GAP_X * chosen.length,
    ];
    for (const maxWidth of shelfWidths) {
      const rows = [[]];
      let rowW = 0;
      for (const comp of chosen) {
        const needed = (rows.at(-1).length ? COMP_GAP_X : 0) + comp.width;
        if (rows.at(-1).length && rowW + needed > maxWidth) {
          rows.push([comp]);
          rowW = comp.width;
        } else {
          rows.at(-1).push(comp);
          rowW += needed;
        }
      }
      const positions = new Map(), turns = new Map();
      let y = minCanvasY;
      for (const row of rows) {
        const rowH = Math.max(...row.map(c => c.height));
        let x = minCanvasX;
        for (const comp of row) {
          const offsetY = Math.round((rowH - comp.height) / 2);
          for (const item of comp.nodes) {
            positions.set(item.id, { x: Math.round(x + item.dx), y: Math.round(y + offsetY + item.dy) });
          }
          for (const [edgeId, face] of comp.turns) turns.set(edgeId, face);
          x += comp.width + COMP_GAP_X;
        }
        y += rowH + COMP_GAP_Y;
      }
      const key = JSON.stringify(nodes.map(n => { const p = positions.get(n.id); return [p.x, p.y]; }));
      if (seenPacking.has(key)) continue;
      seenPacking.add(key);
      result.push({ axis: "x", bands: rows.length, nested: false, positions, turns, keep: false });
    }
  }
  return result;
}

/**
 * Arrange disconnected hydraulic sections along a single row ("x") or column ("y")
 * using each section's current (already axis-aligned) geometry.
 */
export function packDirectionalLayouts(graph, sizes, targetAxis) {
  const nodes = graph.nodes.map(n => {
    const s = sizes.nodes.get(n.id) ?? nodeSize(n);
    return { id: n.id, x: n.position.x, y: n.position.y, width: s.width, height: s.height };
  });
  const byId = new Map(nodes.map(n => [n.id, n]));
  const water = graph.edges.filter(e => e.data?.kind !== "transfer" && e.source !== e.target && byId.has(e.source) && byId.has(e.target));
  if (nodes.length < 2 || !water.length) return null;
  const adj = new Map(nodes.map(n => [n.id, []]));
  for (const e of water) {
    adj.get(e.source).push(e.target);
    adj.get(e.target).push(e.source);
  }
  const seen = new Set(), comps = [];
  for (const start of nodes) {
    if (seen.has(start.id)) continue;
    const members = [start], queue = [start.id];
    seen.add(start.id);
    for (let i = 0; i < queue.length; i++) {
      for (const nxt of adj.get(queue[i])) {
        if (seen.has(nxt)) continue;
        seen.add(nxt);
        const box = byId.get(nxt);
        members.push(box);
        queue.push(nxt);
      }
    }
    let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
    for (const n of members) {
      left = Math.min(left, n.x); top = Math.min(top, n.y);
      right = Math.max(right, n.x + n.width); bottom = Math.max(bottom, n.y + n.height);
    }
    comps.push({
      nodes: members.map(n => ({ id: n.id, dx: n.x - left, dy: n.y - top })),
      width: right - left,
      height: bottom - top,
    });
  }
  if (comps.length < 2) return null;
  const COMP_GAP_X = 96, COMP_GAP_Y = 88;
  const minX = Math.min(...nodes.map(n => n.x)), minY = Math.min(...nodes.map(n => n.y));
  const positions = new Map();
  if (targetAxis === "x") {
    const maxH = Math.max(...comps.map(c => c.height));
    let x = minX;
    for (const comp of comps) {
      const offsetY = Math.round((maxH - comp.height) / 2);
      for (const item of comp.nodes) positions.set(item.id, { x: Math.round(x + item.dx), y: Math.round(minY + offsetY + item.dy) });
      x += comp.width + COMP_GAP_X;
    }
  } else {
    const maxW = Math.max(...comps.map(c => c.width));
    let y = minY;
    for (const comp of comps) {
      const offsetX = Math.round((maxW - comp.width) / 2);
      for (const item of comp.nodes) positions.set(item.id, { x: Math.round(minX + offsetX + item.dx), y: Math.round(y + item.dy) });
      y += comp.height + COMP_GAP_Y;
    }
  }
  return { axis: targetAxis, bands: 1, nested: false, positions, turns: new Map(), keep: false };
}

/** Bounding box of top-left positions with card sizes. */
export function boundsOf(graph, sizes, positions) {
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (const n of graph.nodes) {
    const p = positions.get(n.id) ?? n.position, s = sizes.nodes.get(n.id) ?? nodeSize(n);
    left = Math.min(left, p.x); top = Math.min(top, p.y);
    right = Math.max(right, p.x + s.width); bottom = Math.max(bottom, p.y + s.height);
  }
  return { width: right - left, height: bottom - top };
}
