import { arrowHead, bandArrowHalf, bandArrowLength, bandWidth, hydraulicStroke, into } from "../index.js";

const ns = "http://www.w3.org/2000/svg";
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
const mix = (a, b, t) => a + (b - a) * t;

export function svg(tag, attrs = {}) {
  const el = document.createElementNS(ns, tag);
  for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, value);
  return el;
}

function bounds(nodes, edges) {
  const points = edges.flatMap(edge => edge.points);
  for (const n of nodes) points.push({ x: n.x, y: n.y }, { x: n.x + n.width, y: n.y + n.height });
  const xs = points.map(p => p.x), ys = points.map(p => p.y);
  const x = Math.min(...xs) - 30, y = Math.min(...ys) - 26;
  return [x, y, Math.max(...xs) - x + 30, Math.max(...ys) - y + 33];
}

// Sample both polylines at the union of their bends. Only the transition is
// interpolated; the settled drawing uses the router's original points and gaps.
function arc(points) {
  const stops = [0];
  for (let i = 1; i < points.length; i++) {
    stops.push(stops[i - 1] + Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y));
  }
  const length = stops.at(-1) || 1;
  return { points, stops: stops.map(d => d / length) };
}
function sample({ points, stops }, at) {
  const i = stops.findIndex(t => t >= at);
  if (i < 0) return points.at(-1);
  if (i === 0) return points[0];
  const t = (at - stops[i - 1]) / (stops[i] - stops[i - 1] || 1);
  return { x: mix(points[i - 1].x, points[i].x, t), y: mix(points[i - 1].y, points[i].y, t) };
}
function pathTransition(before, after) {
  const a = arc(before), b = arc(after);
  const stops = [...new Set([...a.stops, ...b.stops])].sort((x, y) => x - y);
  const pairs = stops.map(t => [sample(a, t), sample(b, t)]);
  return t => t === 1 ? after : pairs.map(([p, q]) => ({ x: mix(p.x, q.x, t), y: mix(p.y, q.y, t) }));
}

function card(n, ports, select) {
  const group = svg("g", { class: "card", "data-node": n.id, "data-kind": n.kind, role: "button", tabindex: 0,
    "aria-label": n.label + "，" + n.detail + "，高亮相连管线", "aria-pressed": "false" });
  const title = svg("title");
  title.textContent = n.label + " · " + n.detail;
  const box = svg("rect", { class: "card-box", rx: 8 });
  const stripe = svg("rect", { class: "card-stripe", x: 6, y: 8, width: 3, rx: 1.5 });
  const name = svg("text", { class: "card-name", "text-anchor": "middle" });
  const detail = svg("text", { class: "card-meta", "text-anchor": "middle" });
  name.textContent = n.label; detail.textContent = n.detail;
  group.append(title, box, stripe, name, detail);
  const sockets = ports.map(p => {
    const dot = svg("circle", { class: "socket", r: 4 });
    group.append(dot);
    return { dot, x: (p.x - n.x) / n.width, y: (p.y - n.y) / n.height };
  });
  group.addEventListener("click", () => select(n.id));
  group.addEventListener("keydown", e => {
    if (e.key === "Enter" || e.key === " ") { e.preventDefault(); select(n.id); }
  });
  return { group, paint({ x, y, width, height }) {
    group.setAttribute("transform", "translate(" + x + " " + y + ")");
    box.setAttribute("width", width); box.setAttribute("height", height);
    stripe.setAttribute("height", height - 16);
    name.setAttribute("x", width / 2 + 3); name.setAttribute("y", height / 2 - 2);
    detail.setAttribute("x", width / 2 + 3); detail.setAttribute("y", height / 2 + 15);
    for (const s of sockets) { s.dot.setAttribute("cx", s.x * width); s.dot.setAttribute("cy", s.y * height); }
  } };
}

function flowLabel(edge, unit) {
  const label = svg("g", { class: "flow-label" });
  const { width, height } = edge.labelSize;
  label.append(svg("rect", { class: "edge-label", x: -width / 2, y: -height / 2, width, height, rx: 4 }));
  const text = svg("text", { class: "rate", "text-anchor": "middle", y: 4 });
  const suffix = svg("tspan", { class: "rate-unit" });
  suffix.textContent = " " + unit;
  text.append(String(edge.flow), suffix);
  label.append(text);
  return label;
}

function pipeShape(e, max, unit, names, maskId, region) {
  const group = svg("g", { class: "water", "data-edge": e.id, "data-group": e.group });
  const title = svg("title");
  title.textContent = names.get(e.source) + " → " + names.get(e.target) + "，" + e.flow + " " + unit;
  const width = bandWidth(e.flow, max), length = bandArrowLength(width), half = bandArrowHalf(width);
  const band = svg("path", { class: "band", "stroke-width": width });
  const arrow = svg("path", { class: "arrow" });
  const label = flowLabel(e, unit);
  group.append(title, band, arrow, label);
  if (e.gaps.length) {
    const [x, y, w, h] = region;
    const mask = svg("mask", { id: maskId, maskUnits: "userSpaceOnUse", x, y, width: w, height: h });
    mask.append(svg("rect", { x, y, width: w, height: h, fill: "white" }));
    for (const g of e.gaps) mask.append(svg("circle", { cx: g.x, cy: g.y, r: 12, fill: "black" }));
    const defs = svg("defs");
    defs.append(mask); group.prepend(defs);
  }
  const d = hydraulicStroke(e, e.from, e.to, length, Math.max(5, width));
  const tip = arrowHead(e.to, into(e.to.side), length, half);
  return { group, paint(points, position, settled) {
    if (settled) {
      band.setAttribute("d", d); arrow.setAttribute("d", tip);
      if (e.gaps.length) band.setAttribute("mask", "url(#" + maskId + ")");
    } else {
      // Keep the head attached while the route's number or orientation of bends changes.
      const end = points.at(-1);
      const prior = points.findLast(p => Math.hypot(p.x - end.x, p.y - end.y) > .01) ?? end;
      const distance = Math.hypot(end.x - prior.x, end.y - prior.y) || 1;
      const u = { x: (end.x - prior.x) / distance, y: (end.y - prior.y) / distance };
      const size = Math.min(length, distance);
      const clipped = [...points.slice(0, -1), { x: end.x - u.x * size, y: end.y - u.y * size }];
      band.setAttribute("d", "M" + clipped.map(p => p.x + "," + p.y).join(" L"));
      arrow.setAttribute("d", arrowHead(end, u, size, half));
    }
    label.setAttribute("transform", "translate(" + position.x + " " + position.y + ")");
  } };
}

export function makeDiagram(root, onViewChange, onNodeSelect) {
  const drawing = root.querySelector("#drawing");
  let previous, animation = 0, lines = [], boxes = [], stepFocus = new Set(), filter = null, selected = null;
  function highlight() {
    for (const { e, shape } of lines) {
      const active = selected ? e.source === selected || e.target === selected : filter ? filter === e.group : stepFocus.has(e.id);
      shape.group.toggleAttribute("data-active", active);
      shape.group.toggleAttribute("data-muted", Boolean(selected || filter) && !active);
    }
    for (const { n, shape } of boxes) shape.group.setAttribute("aria-pressed", String(selected === n.id));
  }
  function select(id) { selected = id === selected ? null : id; filter = null; onNodeSelect(); highlight(); }
  function render(frame, unit, animate) {
    cancelAnimationFrame(animation);
    const before = animate ? previous : undefined;
    const target = bounds(frame.nodes, frame.edges), startBox = before?.box ?? target;
    const state = { nodes: new Map(), edges: new Map(), box: target };
    const pipes = svg("g"), cards = svg("g");
    drawing.replaceChildren(pipes, cards);
    const names = new Map(frame.nodes.map(n => [n.id, n.label]));
    const ports = new Map(frame.nodes.map(n => [n.id, []]));
    const max = Math.max(0, ...frame.edges.map(e => e.flow));
    lines = frame.edges.map((e, i) => {
      ports.get(e.source).push(e.from); ports.get(e.target).push(e.to);
      const shape = pipeShape(e, max, unit, names, "gap-" + i, target);
      pipes.append(shape.group);
      const old = before?.edges.get(e.id);
      return { e, shape, old, pointsAt: pathTransition(old?.points ?? e.points, e.points) };
    });
    boxes = frame.nodes.map(n => {
      const shape = card(n, ports.get(n.id), select);
      cards.append(shape.group);
      return { n, shape, old: before?.nodes.get(n.id) };
    });
    if (!before || !names.has(selected)) selected = null;
    stepFocus = new Set(frame.focus);
    highlight();
    function paint(t) {
      state.box = target.map((v, i) => mix(startBox[i], v, t));
      root.setAttribute("viewBox", state.box.join(" "));
      onViewChange(state.box);
      for (const { e, shape, old, pointsAt } of lines) {
        const points = pointsAt(t);
        const label = { x: mix(old?.label.x ?? e.label.x, e.label.x, t), y: mix(old?.label.y ?? e.label.y, e.label.y, t) };
        state.edges.set(e.id, { points, label });
        shape.paint(points, label, t === 1);
        if (!old) shape.group.style.setProperty("--enter", t);
      }
      for (const { n, shape, old } of boxes) {
        const p = {};
        for (const k of ["x", "y", "width", "height"]) p[k] = mix(old?.[k] ?? n[k], n[k], t);
        state.nodes.set(n.id, p);
        shape.paint(p);
        if (!old) shape.group.style.opacity = t;
      }
      previous = state;
    }
    if (!before || reducedMotion.matches) { paint(1); return; }
    const start = performance.now();
    function tick(now) {
      const t = Math.min(1, Math.max(0, (now - start) / 620));
      paint(t * t * (3 - 2 * t));
      if (t < 1) animation = requestAnimationFrame(tick);
    }
    tick(start);
  }
  return { render, setFilter(group) { filter = group; selected = null; highlight(); } };
}
