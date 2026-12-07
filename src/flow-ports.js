// Break ties between IDs by UTF-16 code units. Unlike localeCompare this does
// not depend on the runtime's locale, so a host and a browser order alike.
export const compareIds = (a, b) => a < b ? -1 : a > b ? 1 : 0;

export const autoPort = /^(top|bottom|left|right)-aw-auto-(\d+)-(\d+)$/;
export const automatic = id => !id || autoPort.test(id);
export const faceOf = (id, end) => /^(left|right|top|bottom)(?:-|$)/.exec(id ?? "")?.[1] ??
  (end === "source" ? "right" : "left");

export function autoPortOffset(id) {
  const match = autoPort.exec(id ?? "");
  if (!match) return null;
  const slot = Number(match[2]), count = Number(match[3]);
  return Number.isSafeInteger(count) && slot >= 1 && slot <= count ? 100 * slot / (count + 1) : null;
}

// Host previews have no DOM. The canvas replaces these initial dimensions with
// measured border boxes, including the current font, wrapped names and result labels.
function textWidth(value, font) {
  return Array.from(String(value)).reduce((w, ch) => w + (ch.codePointAt(0) > 255 ? font : font * 0.64), 0);
}
export function nodeSize(n) {
  const name = textWidth(n.data.label ?? n.id, 14);
  return { width: Math.max(120, Math.min(180, Math.ceil(name)) + 36),
    height: 56 + 20 * Math.max(0, Math.ceil(name / 180) - 1) };
}
export function labelSize(e) {
  const flow = e.data?.flow_rate;
  return { width: Math.ceil(textWidth(flow == null || flow === "" ? "未设流量" : flow + " m³/h", 12)) + 18, height: 23 };
}
// CSS positions a handle inside the card's one-pixel border. Use the same
// containing box for manual slots, the automatic slots and the final SVG path.
export function portInset(length, percent) { return 1 + (length - 2) * percent / 100; }

// Match ProcessNode's connected-handle order, including legacy IDs and shared
// manual handles. Both the alignment pass and the router use these exact slots.
export function connectedPorts(edges, routes, portsByNode) {
  const faces = new Map(), ends = new Map();
  for (const edge of edges) {
    const pair = {};
    for (const end of ["source", "target"]) {
      const id = routes.get(edge.id)?.[end + "Handle"] ?? edge[end + "Handle"] ?? null;
      const side = faceOf(id, end), key = JSON.stringify([edge[end], side]);
      if (!faces.has(key)) faces.set(key, { count: 0, source: new Map(), target: new Map() });
      const face = faces.get(key), slots = face[end];
      if (!slots.has(id)) slots.set(id, slots.size + 1);
      face.count++;
      pair[end] = { id, side, face, slots };
    }
    ends.set(edge, pair);
  }
  return (edge, end) => {
    const { id, side, face, slots } = ends.get(edge)[end];
    return { id, side, movable: automatic(id) && face.count === 1,
      percent: portsByNode.get(edge[end])?.offsets.get(end + ":" + id) ?? autoPortOffset(id) ??
        100 * slots.get(id) / (slots.size + 1) };
  };
}
