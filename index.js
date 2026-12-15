import { applyFlowLayout, flowLayout, nodeSize, proposalFlowAlternatives, proposalFlowChoices, proposalFlowLayout, proposedSizes, rowStretch, unchangedLayoutReason } from "./src/flow-layout.js";
import { evaluateRouting, routeHydraulicEdges, routingQuality } from "./src/flow-routing.js";
import { aspectLabel, aspectRank, DEFAULT_ASPECTS, normalizeAspects, packComponentLayouts, packDirectionalLayouts, parseAspect } from "./src/flow-aspect.js";
import { bandWidth, rectOf, transferRoute } from "./src/edge-geometry.js";

export { applyFlowLayout, flowLayout, proposalFlowAlternatives, proposalFlowChoices, proposalFlowLayout, proposedSizes, rowStretch, unchangedLayoutReason } from "./src/flow-layout.js";
export { autoPortOffset, connectedPorts, labelSize, nodeSize, portInset } from "./src/flow-ports.js";
export { evaluateRouting, routeHydraulicEdges, routingQuality } from "./src/flow-routing.js";
export * from "./src/edge-geometry.js";
export { aspectLabel, aspectRank, DEFAULT_ASPECTS, normalizeAspects, packComponentLayouts, packDirectionalLayouts, parseAspect } from "./src/flow-aspect.js";

import { foldLayout } from "./src/flow-fold.js";
export { foldGraph } from "./src/flow-fold.js";
export { orderNets } from "./src/flow-channels.js";

const nodePair = edge => JSON.stringify([edge.source, edge.target].sort());

function configuredFlow(edge) {
  const value = edge.data?.flow_rate;
  const flow = value == null || value === "" ? NaN : Number(value);
  return Number.isFinite(flow) ? flow : null;
}

// Supply the transfer geometry with model-space rectangles and hydraulic ports.
// The canvas uses the same geometry with measured handle bounds after mounting.
function routeTransfers(graph, sizes, layout, hydraulic, flowOf) {
  const transfers = graph.edges.filter(edge => edge.data?.kind === "transfer");
  const result = new Map();
  if (!transfers.length) return result;

  const rects = new Map(graph.nodes.map(node => {
    const position = layout.positions.get(node.id) ?? node.position;
    const size = sizes.nodes.get(node.id) ?? nodeSize(node);
    const ports = layout.portsByNode.get(node.id);
    return [node.id, rectOf(position, Math.max(size.width, ports?.width ?? 0), Math.max(size.height, ports?.height ?? 0))];
  }));
  const water = graph.edges.filter(edge => hydraulic.has(edge.id));
  const rates = new Map(water.map(edge => [edge.id, flowOf(edge)]));
  const maximum = Math.max(0, ...Array.from(rates.values(), rate => rate ?? 0));
  const pairs = Map.groupBy(water, nodePair);
  for (const edge of transfers) {
    const source = rects.get(edge.source), target = rects.get(edge.target);
    if (!source || !target) continue;
    const lanes = (pairs.get(nodePair(edge)) ?? []).map(pipe => {
      const { from, to } = hydraulic.get(pipe.id);
      const forward = pipe.source === edge.source;
      return { a: forward ? from : to, b: forward ? to : from, width: bandWidth(rates.get(pipe.id), maximum) };
    });
    result.set(edge.id, transferRoute(source, target, lanes));
  }
  return result;
}

/** Draw an existing editor graph. All dimensions are unzoomed border-box pixels. */
export function drawFlowGraph(graph, { sizes = { nodes: new Map(), labels: new Map() }, flowOf = configuredFlow } = {}) {
  const layout = flowLayout(graph, sizes);
  const hydraulic = routeHydraulicEdges(graph, layout, sizes);
  const transfer = routeTransfers(graph, sizes, layout, hydraulic, flowOf);
  return { layout, hydraulic, transfer };
}

/**
 * Run the host's explicit arrangement on a copy, then draw it as a reopened canvas.
 * `aspects` lists the preferred frames in order: numbers (width / height) or
 * strings such as "16:9"; pass `[]` to keep the drawing's own proportions.
 */
export function arrangeFlowGraph(graph, { viewport, bindings, sizes, flowOf, aspects = DEFAULT_ASPECTS, fit = false, direction = null } = {}) {
  const copy = structuredClone(graph);
  const patch = proposalFlowLayout(copy, [{ kind: "arrange_layout", id: "graph" }], [], viewport, bindings, { aspects, fit, direction });
  applyFlowLayout(copy, patch);
  return { graph: copy, patch, ...drawFlowGraph(copy, { sizes, flowOf }) };
}

/**
 * Arrange once per frame so the user can pick one. Returns one entry per
 * requested frame, in the order given:
 * - `aspect` (the ratio), `label` ("16:9"), `ratio` (the drawing's actual width / height);
 * - `matched`: the drawing falls within that frame's band (about ±15 %);
 * - `sameAs`: index of an earlier entry with an identical drawing, or -1;
 * - `graph`, `patch`, `layout`, `hydraulic`, `transfer` as from arrangeFlowGraph;
 * - `quality`: routingQuality of the drawing (crossings, overlaps, obstructions, bends, width, height).
 */
export function arrangeFlowAlternatives(graph, { viewport, bindings, sizes, flowOf, aspects = DEFAULT_ASPECTS } = {}) {
  const source = structuredClone(graph);
  const labels = Array.from(aspects, aspectLabel);
  const seen = new Map();
  return proposalFlowAlternatives(source, viewport, bindings, aspects).map(({ aspect, patch }, i) => {
    const copy = structuredClone(graph);
    applyFlowLayout(copy, patch);
    const drawing = drawFlowGraph(copy, { sizes, flowOf });
    const quality = routingQuality(copy, drawing.layout, sizes);
    const key = JSON.stringify(patch ?? null);
    const sameAs = seen.get(key) ?? -1;
    if (sameAs < 0) seen.set(key, i);
    return { aspect, label: labels[i], ratio: quality.width / quality.height,
      matched: aspectRank(quality.width, quality.height, [aspect]).tier === 0, sameAs,
      graph: copy, patch, ...drawing, quality };
  });
}

// Role of each pipe in the folded view, for colouring and legends.
function pipeRole(edge, macro) {
  if (edge.role === "internal" || edge.role === "separator") return edge.role;
  if (macro.forward.has(edge.id)) return "main";
  if (macro.channel.some(e => e.id === edge.id)) return "recycle";
  return null;
}

/**
 * Folded process view. Computational detail is collapsed before layout:
 * - a transfer group chained through three or more tanks that also exchange water becomes one column;
 * - nodes joined only by transfer edges or micro flows (≤ 1e-9 of the reference flow) become one cluster;
 * - a paired thickening / clarifying split (`concentration_transform` a > 1 and a < 1 on one source
 *   that also does something else) becomes a separator node.
 * The units are laid out as one straight water line, a sludge deck beneath it and two pipe
 * corridors whose pipes are ordered globally (see `orderNets`). With `expanded`, each group keeps
 * its place and shows its members; micro flows and transfers are returned as `overlay` only.
 *
 * Returns `graph` (the drawn nodes and pipes with positions: groups have type "group",
 * separators type "separator"), `layout`, `sizes`, `hydraulic` (id → from, to, points, gaps, label),
 * `quality`, `groups`, `separators`, `mainline`, `frames` (expanded group outlines) and `overlay`.
 */
export function arrangeFoldedFlowGraph(graph, { bindings, sizes, expanded = false, router = "channel" } = {}) {
  const r = foldLayout(graph, { bindings, sizes, expanded, router });
  const { fold, macro } = r;
  const macroOf = new Map(fold.macroEdges.map(e => [e.id, e]));
  const roleOf = edge => {
    const own = pipeRole(edge, macro);
    if (own) return own;
    const m = macroOf.get(edge.id);
    if (macro.sideInputs.includes(m.source)) return "side";
    if (macro.deckSet.has(m.source) && macro.idx.has(m.target)) return "return";
    return "sludge";
  };
  const view = {
    nodes: r.graph.nodes.map(({ meta, ...n }) => ({ ...n, data: { ...n.data,
      ...(meta?.kind ? { kind: meta.kind, members: [...meta.members] } : {}),
      ...(meta?.sub ? { detail: meta.sub } : {}) } })),
    edges: r.graph.edges.map(e => ({ id: e.id, source: e.source, target: e.target, data: e.data,
      sourceHandle: r.layout.routes.get(e.id)?.sourceHandle, targetHandle: r.layout.routes.get(e.id)?.targetHandle, role: roleOf(e) })),
  };
  const frames = Array.from(r.groupsInner, ([id, inner]) => {
    const p = r.pos.get(id), g = fold.groups.get(id);
    return { id, kind: g.kind, label: g.label, x: p.x, y: p.y, width: inner.width, height: inner.height, members: [...g.members] };
  });
  return {
    graph: view, layout: r.layout, sizes: r.sizes, hydraulic: r.routed, quality: r.quality,
    groups: Array.from(fold.groups.values(), g => ({ id: g.id, kind: g.kind, label: g.label, members: [...g.members], volume: g.volume })),
    separators: Array.from(fold.separators.values(), s => ({ id: s.id, underflow: s.hi, overflow: s.lo, detail: s.sub })),
    mainline: [...macro.main], frames, overlay: r.view.overlay,
  };
}
