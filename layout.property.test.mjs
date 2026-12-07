import assert from "node:assert/strict";
import test from "node:test";
import { arrangeFlowGraph, drawFlowGraph, nodeSize, routingQuality } from "./index.js";
import { randomGraph } from "./support/random-graph.mjs";

// Properties every arrangement must keep, checked on seeded random graphs.
const SEEDS = Array.from({ length: 60 }, (_, i) => i + 1);
const viewport = { width: 1200, height: 800 };
const graphOf = seed => randomGraph(seed, { size: seed % 4 ? 14 : 40 });
const arranged = new Map(SEEDS.map(seed => [seed, arrangeFlowGraph(graphOf(seed), { viewport })]));

function cards(result) {
  return result.graph.nodes.map(n => {
    const size = nodeSize(n), ports = result.layout.portsByNode.get(n.id), p = result.layout.positions.get(n.id) ?? n.position;
    return { id: n.id, left: p.x, top: p.y, right: p.x + Math.max(size.width, ports?.width ?? 0), bottom: p.y + Math.max(size.height, ports?.height ?? 0) };
  });
}

test("整理不改动输入，两次结果完全一致，重开画布画出同样的线", () => {
  for (const seed of SEEDS) {
    const graph = graphOf(seed), before = structuredClone(graph);
    const again = arrangeFlowGraph(graph, { viewport });
    assert.deepEqual(graph, before, "seed " + seed);
    assert.deepEqual([again.graph, [...again.hydraulic]], [arranged.get(seed).graph, [...arranged.get(seed).hydraulic]], "seed " + seed);
    assert.deepEqual([...drawFlowGraph(again.graph).hydraulic], [...again.hydraulic], "seed " + seed);
  }
});

test("卡片互不重叠，手动固定的卡片留在原位", () => {
  for (const seed of SEEDS) {
    const boxes = cards(arranged.get(seed));
    for (const [i, a] of boxes.entries()) for (const b of boxes.slice(0, i))
      assert.ok(!(a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom), `seed ${seed}: ${a.id}/${b.id}`);
    const graph = graphOf(seed);
    for (const [id, hint] of Object.entries(graph.ui_state.layout_hints)) if (hint === null)
      assert.deepEqual(arranged.get(seed).graph.nodes.find(n => n.id === id).position, graph.nodes.find(n => n.id === id).position);
  }
});

test("每根水力线严格正交，两端落在所连卡片对应一侧的边上", () => {
  for (const seed of SEEDS) {
    const result = arranged.get(seed), boxes = new Map(cards(result).map(b => [b.id, b]));
    for (const edge of result.graph.edges) {
      const { points, from, to } = result.hydraulic.get(edge.id);
      const where = `seed ${seed}: ${edge.id}`;
      for (let i = 1; i < points.length; i++)
        assert.ok(points[i].x === points[i - 1].x || points[i].y === points[i - 1].y, where);
      assert.deepEqual([points[0], points.at(-1)].map(p => [p.x, p.y]), [[from.x, from.y], [to.x, to.y]], where);
      for (const [end, p] of [["source", from], ["target", to]]) {
        const b = boxes.get(edge[end]);
        assert.ok(p.x >= b.left - 1e-6 && p.x <= b.right + 1e-6 && p.y >= b.top - 1e-6 && p.y <= b.bottom + 1e-6, where + " " + end);
        // The arrow tip of a straight run may move half a pixel along its face.
        const face = { left: p.x - b.left, right: p.x - b.right, top: p.y - b.top, bottom: p.y - b.bottom }[p.side];
        assert.ok(Math.abs(face) < 1e-6, where + " " + end + " " + p.side);
      }
    }
  }
});

test("宽高比偏好从不增加遮挡、交叉或共线重叠", () => {
  for (const seed of SEEDS) {
    const plain = arrangeFlowGraph(graphOf(seed), { viewport, aspects: [] });
    const q = routingQuality(arranged.get(seed).graph, arranged.get(seed).layout);
    const p = routingQuality(plain.graph, plain.layout);
    const order = q.obstructions - p.obstructions || q.crossings - p.crossings || q.overlaps - p.overlaps;
    assert.ok(order <= 0, `seed ${seed}: ${[q.obstructions, q.crossings, q.overlaps]} vs ${[p.obstructions, p.crossings, p.overlaps]}`);
  }
});
