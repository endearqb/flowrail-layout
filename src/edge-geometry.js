// Geometry for canvas edges: hydraulic edges are translucent bands whose width follows the flow,
// transfer edges are thin solid lines routed between node sides and kept clear of the bands.
export const BAND_MIN = 2.5;
export const BAND_MAX = 14;
/** Minimum projected overlap for two nodes to count as stacked or side by side. */
const ALIGN = 24;
/** Straight run React Flow keeps at each port of a smooth-step edge. */
const STUB = 20;
/** Width of a hydraulic band, linear in its share of the largest flow in the model. */
export function bandWidth(flow, maxFlow) {
    if (flow == null || !(maxFlow > 0))
        return BAND_MIN;
    return BAND_MIN + (BAND_MAX - BAND_MIN) * Math.min(1, Math.max(0, flow / maxFlow));
}
/** Half-height of the solid arrow that ends a band. */
export const bandArrowHalf = (width) => Math.max(6, width * 0.85);
export const bandArrowLength = (width) => Math.max(10, width * 1.15);
/** Distance between a transfer line and a band it runs beside: clear of the band, its label and its arrow. */
export const parallelGap = (width) => Math.max(14, width / 2 + 5, bandArrowHalf(width) + 3);
export function rectOf(position, width, height) {
    return {
        x1: position.x,
        y1: position.y,
        x2: position.x + width,
        y2: position.y + height,
        cx: position.x + width / 2,
        cy: position.y + height / 2,
    };
}
const facing = (lane, a, b) => lane.a.side === a && lane.b.side === b;
/** Pick a coordinate inside [lo, hi] that keeps `gap` away from every band coordinate. */
function clearOf(mid, lo, hi, bands, gap) {
    if (!bands.length || bands.every((v) => Math.abs(mid - v) >= gap))
        return mid;
    const before = Math.min(...bands) - gap, after = Math.max(...bands) + gap;
    if (before >= lo + 4)
        return before;
    if (after <= hi - 4)
        return after;
    return mid;
}
/**
 * Route a transfer edge from node A to node B.
 * - Stacked or side-by-side nodes get one straight axis-aligned line across the gap.
 * - Otherwise an orthogonal step leaves through the side facing the wider gap.
 * A hydraulic band between the same two nodes on the same sides pushes the line aside so the
 * two never coincide.
 */
export function transferRoute(A, B, lanes = []) {
    const ox = [Math.max(A.x1, B.x1), Math.min(A.x2, B.x2)], oy = [Math.max(A.y1, B.y1), Math.min(A.y2, B.y2)];
    const stacked = ox[1] - ox[0] >= ALIGN, sideBySide = oy[1] - oy[0] >= ALIGN;
    const down = B.cy > A.cy, right = B.cx > A.cx;
    if (stacked && sideBySide)
        return { kind: "line", from: { x: A.cx, y: A.cy }, to: { x: B.cx, y: B.cy }, label: "right" };
    if (stacked) {
        const [sa, sb] = down ? ["bottom", "top"] : ["top", "bottom"];
        const hit = lanes.filter((l) => facing(l, sa, sb));
        const gap = Math.max(0, ...hit.map((l) => parallelGap(l.width)));
        const x = clearOf((ox[0] + ox[1]) / 2, ox[0], ox[1], hit.flatMap((l) => [l.a.x, l.b.x]), gap);
        return { kind: "line", from: { x, y: down ? A.y2 : A.y1 }, to: { x, y: down ? B.y1 : B.y2 }, label: "right" };
    }
    if (sideBySide) {
        const [sa, sb] = right ? ["right", "left"] : ["left", "right"];
        const hit = lanes.filter((l) => facing(l, sa, sb));
        const gap = Math.max(0, ...hit.map((l) => parallelGap(l.width)));
        const y = clearOf((oy[0] + oy[1]) / 2, oy[0], oy[1], hit.flatMap((l) => [l.a.y, l.b.y]), gap);
        return { kind: "line", from: { x: right ? A.x2 : A.x1, y }, to: { x: right ? B.x1 : B.x2, y }, label: "above" };
    }
    // Leave through the axis with the wider gap, so nearly touching nodes never loop back.
    const gx = Math.max(B.x1 - A.x2, A.x1 - B.x2), gy = Math.max(B.y1 - A.y2, A.y1 - B.y2);
    const vertical = gy >= gx;
    const [sa, sb] = vertical ? (down ? ["bottom", "top"] : ["top", "bottom"]) : right ? ["right", "left"] : ["left", "right"];
    const port = (R, side) => side === "top" ? { side, x: R.cx, y: R.y1 }
        : side === "bottom" ? { side, x: R.cx, y: R.y2 }
            : side === "left" ? { side, x: R.x1, y: R.cy }
                : { side, x: R.x2, y: R.cy };
    const from = port(A, sa), to = port(B, sb);
    const hit = lanes.filter((l) => facing(l, sa, sb));
    if (!hit.length) {
        // Bands between the same nodes that leave through other sides still run their middle
        // segment across the gap midline; move this line's middle segment off it.
        const others = lanes.filter((l) => !facing(l, sa, sb));
        if (!others.length)
            return { kind: "step", from, to };
        const gap = Math.max(...others.map((l) => parallelGap(l.width)));
        if (vertical) {
            const [top, bottom] = down ? [A, B] : [B, A], mid = (top.y2 + bottom.y1) / 2;
            const centerY = clearOf(mid, top.y2 + STUB, bottom.y1 - STUB, others.map((l) => (l.a.y + l.b.y) / 2), gap);
            return centerY === mid ? { kind: "step", from, to } : { kind: "step", from, to, centerY };
        }
        const [left, rightNode] = right ? [A, B] : [B, A], mid = (left.x2 + rightNode.x1) / 2;
        const centerX = clearOf(mid, left.x2 + STUB, rightNode.x1 - STUB, others.map((l) => (l.a.x + l.b.x) / 2), gap);
        return centerX === mid ? { kind: "step", from, to } : { kind: "step", from, to, centerX };
    }
    // Run parallel to the band: shift both ends across it and move the middle segment the same
    // distance outward, so the corners stay parallel too.
    const gap = Math.max(...hit.map((l) => parallelGap(l.width)));
    if (vertical) {
        const ax = Math.min(...hit.map((l) => l.a.x)), bx = Math.min(...hit.map((l) => l.b.x));
        let dir = -1;
        if (ax - gap < A.x1 + 4 || bx - gap < B.x1 + 4)
            dir = 1;
        const ref = dir < 0 ? [ax, bx] : [Math.max(...hit.map((l) => l.a.x)), Math.max(...hit.map((l) => l.b.x))];
        const [top, bottom] = down ? [A, B] : [B, A];
        const outward = (bottom.cx > top.cx ? 1 : -1) * -dir;
        return {
            kind: "step",
            from: { ...from, x: ref[0] + dir * gap },
            to: { ...to, x: ref[1] + dir * gap },
            centerY: (from.y + to.y) / 2 + outward * gap,
        };
    }
    const ay = Math.min(...hit.map((l) => l.a.y)), by = Math.min(...hit.map((l) => l.b.y));
    let dir = -1;
    if (ay - gap < A.y1 + 4 || by - gap < B.y1 + 4)
        dir = 1;
    const ref = dir < 0 ? [ay, by] : [Math.max(...hit.map((l) => l.a.y)), Math.max(...hit.map((l) => l.b.y))];
    const [left, rightNode] = right ? [A, B] : [B, A];
    const outward = (rightNode.cy > left.cy ? 1 : -1) * -dir;
    return {
        kind: "step",
        from: { ...from, y: ref[0] + dir * gap },
        to: { ...to, y: ref[1] + dir * gap },
        centerX: (from.x + to.x) / 2 + outward * gap,
    };
}
const DIR = { left: { x: -1, y: 0 }, right: { x: 1, y: 0 }, top: { x: 0, y: -1 }, bottom: { x: 0, y: 1 } };
/** Move an edge end back from a port by `length` so an arrow head can fill the space. */
export function backOff(port, length) {
    const d = DIR[port.side];
    return { x: port.x + d.x * length, y: port.y + d.y * length };
}
/** A solid triangular head whose tip is at `tip`, pointing along the unit vector `u`. */
export function arrowHead(tip, u, length, half) {
    const bx = tip.x - u.x * length, by = tip.y - u.y * length;
    return `M${bx - u.y * half},${by + u.x * half} L${tip.x},${tip.y} L${bx + u.y * half},${by - u.x * half} Z`;
}
/** Unit vector pointing into a port, i.e. the direction an arrow ending there points. */
export const into = (side) => ({ x: -DIR[side].x, y: -DIR[side].y });
/** Attach the planned route to the live handles (including their overhang).
 * During a drag React Flow owns transient positions until the model catches up. */
export function hydraulicStroke(drawing, source, target, arrow, corner) {
    if (!drawing)
        return null;
    const cross = (side) => side === "left" || side === "right" ? "y" : "x";
    if (drawing.points.length === 2 && Math.abs(source[cross(source.side)] - target[cross(source.side)]) > 0.5)
        return null;
    for (const [planned, actual] of [[drawing.from, source], [drawing.to, target]]) {
        const horizontal = actual.side === "left" || actual.side === "right";
        if (actual.side !== planned.side || Math.abs(actual.x - planned.x) > (horizontal ? 14 : 2) ||
            Math.abs(actual.y - planned.y) > (horizontal ? 2 : 14))
            return null;
    }
    const points = drawing.points.map(p => ({ x: p.x, y: p.y })), last = points.length - 1;
    points[0] = source;
    points[last] = backOff(target, arrow);
    if (last > 1) {
        points[1][cross(source.side)] = source[cross(source.side)];
        points[last - 1][cross(target.side)] = target[cross(target.side)];
    }
    let d = `M${source.x},${source.y}`;
    for (let i = 1; i < last; i++) {
        const a = points[i - 1], b = points[i], c = points[i + 1];
        const ab = Math.hypot(a.x - b.x, a.y - b.y), bc = Math.hypot(c.x - b.x, c.y - b.y);
        if (!ab || !bc)
            continue;
        const r = Math.min(corner, ab / 2, bc / 2);
        d += ` L${b.x + (a.x - b.x) * r / ab},${b.y + (a.y - b.y) * r / ab} Q${b.x},${b.y} ${b.x + (c.x - b.x) * r / bc},${b.y + (c.y - b.y) * r / bc}`;
    }
    return d + ` L${points[last].x},${points[last].y}`;
}
/** Bend on the assigned approach rail. The label sits on the unobstructed
 * source-side straight, or midway between the ports for an aligned series. */
export function hydraulicRail(source, target, approach, corner) {
    if (!Number.isFinite(approach))
        return null;
    const horizontal = source.side === "left" || source.side === "right";
    const u = DIR[source.side], v = DIR[target.side];
    if (u.x !== -v.x || u.y !== -v.y || (target.x - source.x) * u.x + (target.y - source.y) * u.y <= 0)
        return null;
    const straight = Math.abs(horizontal ? source.y - target.y : source.x - target.x) <= 0.5;
    const bend = backOff(target, approach || 40);
    return {
        centerX: horizontal && !straight ? bend.x : (source.x + target.x) / 2,
        centerY: !horizontal && !straight ? bend.y : (source.y + target.y) / 2,
        label: straight ? { x: (source.x + target.x) / 2, y: (source.y + target.y) / 2 } :
            horizontal ? { x: (source.x + bend.x - u.x * corner) / 2, y: source.y } :
                { x: source.x, y: (source.y + bend.y - u.y * corner) / 2 },
    };
}
