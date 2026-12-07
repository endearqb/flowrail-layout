import assert from "node:assert/strict";
import test from "node:test";
import { arrangeFlowAlternatives, arrangeFlowGraph, aspectLabel, aspectRank, DEFAULT_ASPECTS, drawFlowGraph, flowLayout, normalizeAspects, parseAspect, routingQuality } from "./index.js";
import { stretchLayouts } from "./src/flow-aspect.js";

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

const chain = (n, extra = []) => ({
  nodes: Array.from({ length: n }, (_, i) => node("N" + i, i * 300, 0)),
  edges: [...Array.from({ length: n - 1 }, (_, i) => pipe("N" + i + "-" + (i + 1), "N" + i, "N" + (i + 1))), ...extra],
});
const ratio = q => q.width / q.height;

test("宽高比按 1:1、4:3、3:4、16:9、9:16 的顺序分档，超出范围的排在最后", () => {
  assert.deepEqual([[1, 1], [4, 3], [3, 4], [16, 9], [9, 16], [10, 1], [1, 10]].map(([w, h]) => aspectRank(w, h).tier),
    [0, 1, 2, 3, 4, 5, 5]);
  assert.equal(aspectRank(1.1, 1).tier, 0);
  assert.equal(aspectRank(10, 1, []).tier, 0);
  assert.deepEqual(DEFAULT_ASPECTS, [1, 4 / 3, 3 / 4, 16 / 9, 9 / 16]);
});

test("长串联链整理时蛇形折行进入优先画框，aspects: [] 保持单行", () => {
  for (const n of [8, 12, 16]) {
    const graph = chain(n);
    const flat = arrangeFlowGraph(graph, { aspects: [] });
    assert.ok(ratio(routingQuality(flat.graph, flat.layout)) > 10);
    const folded = arrangeFlowGraph(graph);
    const q = routingQuality(folded.graph, folded.layout);
    assert.ok(aspectRank(q.width, q.height).tier <= 2, n + " 节点比例 " + ratio(q));
    assert.deepEqual([q.obstructions, q.crossings, q.overlaps], [0, 0, 0]);
    // A reopened canvas draws exactly what the arrangement saved.
    assert.deepEqual(drawFlowGraph(folded.graph).hydraulic, folded.hydraulic);
  }
});

test("反向段里主管保持直线，内回流仍按回流绕行", () => {
  const graph = chain(11, [pipe("back", "N5", "N4", undefined, undefined, 200)]);
  const { graph: arranged, layout } = arrangeFlowGraph(graph);
  const q = routingQuality(arranged, layout);
  assert.ok(aspectRank(q.width, q.height).tier <= 1);
  assert.equal(q.crossings, 0);
  assert.ok(layout.recycles.has("back"));
  assert.ok(!layout.recycles.has("N4-5"));
});

test("两条并行线以嵌套 U 形弯折返，不增加交叉", () => {
  const nodes = [node("in", 0, 100), node("out", 2400, 100)], edges = [];
  for (const [r, y] of [["A", 0], ["B", 200]]) for (let i = 0; i < 8; i++) {
    nodes.push(node(r + i, 300 + i * 260, y));
    edges.push(pipe(r + i + "-in", i ? r + (i - 1) : "in", r + i));
    if (i === 7) edges.push(pipe(r + "-out", r + i, "out"));
  }
  const { graph: arranged, layout } = arrangeFlowGraph({ nodes, edges });
  const q = routingQuality(arranged, layout);
  assert.ok(aspectRank(q.width, q.height).tier <= 1, "比例 " + ratio(q));
  assert.deepEqual([q.obstructions, q.crossings, q.overlaps], [0, 0, 0]);
  const uTurns = arranged.edges.filter(e => e.sourceHandle?.split("-")[0] === e.targetHandle?.split("-")[0]);
  assert.ok(uTurns.length >= 2 && uTurns.length % 2 === 0); // two lanes turn together at every fold
});

test("折行整体平移到手动固定的节点上，多个固定节点相对位置改变时不折行", () => {
  const one = { ...chain(12), ui_state: { layout_hints: { N3: null } } };
  const arranged = arrangeFlowGraph(one).graph;
  assert.deepEqual(arranged.nodes[3].position, { x: 900, y: 0 });
  const q = routingQuality(arranged, drawFlowGraph(arranged).layout);
  assert.ok(aspectRank(q.width, q.height).tier <= 2);
  const two = { ...chain(12), ui_state: { layout_hints: { N0: null, N11: null } } };
  const kept = arrangeFlowGraph(two).graph;
  assert.ok(ratio(routingQuality(kept, drawFlowGraph(kept).layout)) > 10);
});

test("同长水力线按 ID 的码元顺序布线，与运行环境的区域设置无关", () => {
  const graph = {
    nodes: [node("p", 0, 0), node("q", 400, 0), node("r", 0, 300), node("s", 400, 300), node("t", 0, 600), node("u", 400, 600)],
    edges: [pipe("a9", "t", "u", "right-source", "left-target"), pipe("a", "p", "q", "right-source", "left-target"),
      pipe("B", "r", "s", "right-source", "left-target"), pipe("a10", "t", "u", "right-x", "left-x")],
  };
  // localeCompare would give a, a10, a9, B (or a, a9, a10, B with numeric collation).
  assert.deepEqual([...drawFlowGraph(graph).hydraulic.keys()], ["B", "a", "a10", "a9"]);
});

test("同侧端口按对端中心排序：左上角靠上但中心靠下的高卡片取下方槽位", () => {
  const graph = {
    nodes: [node("S", 0, 172), node("tall", 400, 0), node("small", 700, 100)],
    edges: [pipe("to-tall", "S", "tall"), pipe("to-small", "S", "small")],
  };
  const sizes = { nodes: new Map([["S", { width: 120, height: 112 }], ["tall", { width: 120, height: 400 }], ["small", { width: 120, height: 56 }]]), labels: new Map() };
  const { layout, hydraulic } = drawFlowGraph(graph, { sizes });
  assert.deepEqual(["to-small", "to-tall"].map(id => layout.routes.get(id).sourceHandle), ["right-aw-auto-1-2", "right-aw-auto-2-2"]);
  assert.ok(hydraulic.get("to-small").from.y < hydraulic.get("to-tall").from.y);
  assert.equal(routingQuality(graph, layout, sizes).crossings, 0);
});

test("flowLayout 的选项对象与旧的位置参数写法结果一致", () => {
  const graph = chain(6, [pipe("back", "N4", "N1")]);
  const authored = new Set(graph.nodes.map(n => n.id));
  const strip = l => JSON.stringify([[...l.positions], [...l.routes], [...l.recycles]]);
  assert.equal(strip(flowLayout(graph, undefined, { authored, ranking: "arrange" })),
    strip(flowLayout(graph, undefined, authored, undefined, "arrange")));
  assert.equal(strip(flowLayout(graph)), strip(flowLayout(graph, undefined, {})));
});

test("宽高比可写成数字、\"16:9\"、\"4/3\"、\"21x9\" 或 { width, height }，非法值报错", () => {
  assert.deepEqual(["16:9", "4/3", "21x9", { width: 3, height: 4 }, 2].map(parseAspect), [16 / 9, 4 / 3, 21 / 9, 3 / 4, 2]);
  for (const bad of ["16-9", 0, -1, "a:b", NaN, {}]) assert.throws(() => parseAspect(bad), TypeError);
  assert.deepEqual([4 / 3, "21x9", 9 / 16, 1].map(aspectLabel), ["4:3", "21:9", "9:16", "1:1"]);
  assert.deepEqual(normalizeAspects(), [...DEFAULT_ASPECTS]);
  assert.equal(aspectRank(16, 9, ["16:9"]).tier, 0);
});

test("用户指定单个画框时整理朝它折行", () => {
  const nodes = [node("in", 0, 100), node("out", 2400, 100)], edges = [];
  for (const [r, y] of [["A", 0], ["B", 200]]) for (let i = 0; i < 6; i++) {
    nodes.push(node(r + i, 300 + i * 340, y));
    edges.push(pipe(r + i + "-in", i ? r + (i - 1) : "in", r + i));
    if (i === 5) edges.push(pipe(r + "-out", r + i, "out"));
  }
  for (const frame of ["16:9", "3:4"]) {
    const { graph, layout } = arrangeFlowGraph({ nodes, edges }, { aspects: [frame] });
    const q = routingQuality(graph, layout);
    assert.equal(aspectRank(q.width, q.height, [frame]).tier, 0, frame + " 得到 " + ratio(q));
    assert.equal(q.crossings, 0);
  }
});

test("备选方案按请求顺序每个画框一项，与单独按该画框整理的结果一致", () => {
  const graph = chain(11, [pipe("back", "N5", "N4", undefined, undefined, 200)]);
  const frames = ["1:1", "4:3", "3:4", "16:9", "9:16"];
  const alternatives = arrangeFlowAlternatives(graph, { aspects: frames });
  assert.deepEqual(alternatives.map(a => a.label), frames);
  for (const [i, a] of alternatives.entries()) {
    const single = arrangeFlowGraph(graph, { aspects: [frames[i]] });
    assert.deepEqual(a.graph, single.graph, frames[i]);
    assert.deepEqual([...a.hydraulic], [...single.hydraulic]);
    assert.equal(a.matched, aspectRank(a.quality.width, a.quality.height, [frames[i]]).tier === 0);
    assert.ok(a.sameAs < i);
    if (a.sameAs >= 0) assert.deepEqual(a.graph, alternatives[a.sameAs].graph);
  }
  assert.ok(alternatives.some(a => a.matched));
  // Entries that are not marked as duplicates are all different drawings.
  const firsts = alternatives.filter(a => a.sameAs < 0).map(a => JSON.stringify(a.patch ?? null));
  assert.equal(new Set(firsts).size, firsts.length);
});

test("拉开间距只放大卡片之间的空白：同列仍对齐，顺序与卡片尺寸不变，间距不缩小", () => {
  const graph = chain(6);
  graph.nodes[2].position.y = 300; // a second row, so the drawing has free space on both axes
  const sizes = { nodes: new Map(graph.nodes.map(n => [n.id, { width: 120, height: 56 }])), labels: new Map() };
  const positions = new Map(graph.nodes.map(n => [n.id, n.position]));
  const variants = stretchLayouts(graph, sizes, [{ positions, turns: new Map() }], ["1:1", "3:4"]);
  assert.ok(variants.length >= 1);
  for (const { positions: next, stretch } of variants) {
    const axis = stretch.axis, other = axis === "x" ? "y" : "x";
    assert.ok(stretch.factor > 1 && stretch.factor <= 3);
    const before = [...positions.values()], after = graph.nodes.map(n => next.get(n.id));
    for (const [i, p] of before.entries()) {
      assert.equal(after[i][other], p[other]);
      for (const [j, q] of before.entries()) {
        const d0 = q[axis] - p[axis], d1 = after[j][axis] - after[i][axis];
        if (d0 === 0) assert.equal(d1, 0);                 // a column stays a column
        if (d0 > 0) assert.ok(d1 >= d0);                   // order kept, gaps never shrink
      }
    }
  }
});

test("拉开间距让各画框都能命中，且命中时选折点少的整齐方案", () => {
  const nodes = [node("in", 0, 100), node("out", 2400, 100)], edges = [];
  for (const [r, y] of [["A", 0], ["B", 200]]) for (let i = 0; i < 6; i++) {
    nodes.push(node(r + i, 300 + i * 340, y));
    edges.push(pipe(r + i + "-in", i ? r + (i - 1) : "in", r + i));
    if (i === 5) edges.push(pipe(r + "-out", r + i, "out"));
  }
  const frames = ["1:1", "4:3", "3:4", "16:9", "21:9"];
  const alternatives = arrangeFlowAlternatives({ nodes, edges }, { aspects: frames });
  assert.deepEqual(alternatives.map(a => a.matched), frames.map(() => true));
  for (const a of alternatives) assert.deepEqual([a.quality.crossings, a.quality.overlaps, a.quality.obstructions], [0, 0, 0], a.label);
  // 3:4 and 21:9 stretch the 1:1 and 16:9 folds instead of a busier fold.
  const bends = Object.fromEntries(alternatives.map(a => [a.label, a.quality.bends]));
  assert.ok(bends["3:4"] <= bends["1:1"] && bends["21:9"] <= bends["16:9"]);
  // With the default frames an 11-stage train, whose best fold is 1.40, now reaches 1:1.
  const square = arrangeFlowGraph(chain(11)), q = routingQuality(square.graph, square.layout);
  assert.equal(aspectRank(q.width, q.height, ["1:1"]).tier, 0, "比例 " + ratio(q));
});
