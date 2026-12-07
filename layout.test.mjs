import assert from "node:assert/strict";
import test from "node:test";
import { arrangeFlowGraph, drawFlowGraph } from "./index.js";

const node = (id, x, y) => ({ id, type: "tank", position: { x, y }, data: { label: id } });
const pipe = (id, source, target, from, to, flow_rate = 10) => ({
  id, source, target, sourceHandle: from, targetHandle: to, data: { flow_rate },
});

test("同长水力线按 ID 布线，长正向线先于回流，模型数组沿用输入顺序", () => {
  const graph = {
    nodes: [node("a", 0, 0), node("b", 400, 0), node("c", 800, 0), node("d", 0, 600), node("e", 1400, 600)],
    edges: [
      pipe("return", "c", "a", "top-source", "top-target"),
      pipe("bc", "b", "c", "right-source", "left-target"),
      pipe("long", "d", "e", "right-source", "left-target"),
      pipe("ab", "a", "b", "right-source", "left-target"),
    ],
  };
  const before = structuredClone(graph);
  const { layout, hydraulic } = drawFlowGraph(graph);
  assert.ok(layout.recycles.has("return"));
  assert.deepEqual([...hydraulic.keys()], ["ab", "bc", "long", "return"]);
  assert.deepEqual(graph, before);
});

test("整理在副本上产生补丁，保留手动锚点、手选端口和工程数据", () => {
  const graph = {
    nodes: [node("feed", 120, 90), node("north", 200, 15), node("south", 200, 115)],
    edges: [
      pipe("north-feed", "feed", "north", "right-chosen", undefined),
      pipe("south-feed", "feed", "south", undefined, undefined),
    ],
    ui_state: { layout_hints: { feed: null } },
  };
  const before = structuredClone(graph);
  const { graph: arranged, patch, hydraulic } = arrangeFlowGraph(graph, { viewport: { width: 640, height: 480 } });
  assert.deepEqual(graph, before);
  assert.ok(patch);
  assert.deepEqual(arranged.nodes[0].position, before.nodes[0].position);
  assert.equal(arranged.edges[0].sourceHandle, "right-chosen");
  assert.deepEqual(arranged.edges.map(({ id, source, target, data }) => [id, source, target, data]),
    before.edges.map(({ id, source, target, data }) => [id, source, target, data]));
  assert.deepEqual(drawFlowGraph(arranged).hydraulic, hydraulic);
});

test("传质线按测量边框及同对水力带避让，反向水力带的两个端口随之对调", () => {
  const graph = {
    nodes: [node("A", 0, 0), node("B", 400, 0), node("C", 0, 400), node("D", 400, 400)],
    edges: [
      { id: "forward", source: "A", target: "B", data: { kind: "transfer" } },
      pipe("water", "B", "A", "left-source", "right-target"),
      { id: "reverse", source: "B", target: "A", data: { kind: "transfer" } },
      pipe("other", "C", "D", "right-source", "left-target", 100),
    ],
  };
  const sizes = { nodes: new Map(graph.nodes.map(n => [n.id, { width: 180, height: 80 }])), labels: new Map() };
  const { layout, hydraulic, transfer } = drawFlowGraph(graph, { sizes });
  assert.equal(layout.positions.size, 0);
  assert.deepEqual([...hydraulic.keys()].sort(), ["other", "water"]);
  const forward = transfer.get("forward"), reverse = transfer.get("reverse");
  assert.deepEqual(forward, { kind: "line", from: { x: 180, y: 26 }, to: { x: 400, y: 26 }, label: "above" });
  assert.deepEqual([reverse.from, reverse.to], [forward.to, forward.from]);
  const result = drawFlowGraph(graph, { sizes, flowOf: e => e.id === "water" ? 100 : 10 });
  assert.equal(result.transfer.get("forward").from.y, 25.1);
});
