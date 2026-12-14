import assert from "node:assert/strict";
import test from "node:test";
import {
  applyFlowLayout, arrangeFlowAlternatives, arrangeFlowGraph, aspectLabel, aspectRank,
  DEFAULT_ASPECTS, drawFlowGraph, evaluateRouting, flowLayout, normalizeAspects,
  nodeSize, parseAspect, proposalFlowChoices, proposalFlowLayout, proposedSizes,
  routeHydraulicEdges, routingQuality, rowStretch,
} from "./index.js";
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

test("宽高比按 1:1、4:3、3:4、16:9、9:16、21:9、9:21 的顺序分档，超出范围的排在最后", () => {
  assert.deepEqual([[1, 1], [4, 3], [3, 4], [16, 9], [9, 16], [21, 9], [9, 21], [10, 1], [1, 10]].map(([w, h]) => aspectRank(w, h).tier),
    [0, 1, 2, 3, 4, 5, 6, 7, 7]);
  assert.equal(aspectRank(1.1, 1).tier, 0);
  assert.equal(aspectRank(10, 1, []).tier, 0);
  assert.deepEqual(DEFAULT_ASPECTS, [1, 4 / 3, 3 / 4, 16 / 9, 9 / 16, 21 / 9, 9 / 21]);
  assert.equal(aspectLabel(21 / 9), "21:9");
  assert.equal(aspectLabel(9 / 21), "9:21");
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

test("高内回流 A2O、三回流 UCT、四回流 AAO+MBR 与纯闭环整理均无交叉且保持幂等", () => {
  const arrange = [{ kind: "arrange_layout", id: "graph" }], view = { width: 1200, height: 800 };
  const n = (id, x, y, type = "tank") => ({ id, type, position: { x, y }, data: { label: id } });
  const e = (id, source, target, flow_rate) => ({ id, source, target, data: { flow_rate } });
  function settleAndVerify(g) {
    const p1 = proposalFlowLayout(g, arrange, [], view, undefined, { aspects: [] });
    assert.ok(p1?.nodes.length);
    applyFlowLayout(g, p1);
    assert.equal(proposalFlowLayout(g, arrange, [], view, undefined, { aspects: [] }), undefined);
    const l = flowLayout(g);
    const q = routingQuality(g, l);
    assert.deepEqual([q.obstructions, q.overlaps, q.crossings], [0, 0, 0]);
    return { l, q };
  }

  // R1: A2O 300% internal recycle with swapped ano/aer initial order recovers monotonic backbone & split recycles
  const a2o = {
    nodes: [n("in", 0, 0, "input"), n("ana", 260, 0), n("aer", 520, 0), n("ano", 780, 0), n("sed", 1040, 0), n("out", 1300, 0, "output")],
    edges: [e("e1", "in", "ana", 100), e("e2", "ana", "ano", 200), e("e3", "ano", "aer", 500), e("e4", "aer", "sed", 200),
      e("e5", "sed", "out", 100), e("ir", "aer", "ano", 300), e("ras", "sed", "ana", 100)],
  };
  const { l: a2oL } = settleAndVerify(a2o);
  const yOf = id => a2o.nodes.find(x => x.id === id).position.y;
  assert.ok(yOf("in") < yOf("ana") && yOf("ana") < yOf("ano") && yOf("ano") < yOf("aer") && yOf("aer") < yOf("sed") && yOf("sed") < yOf("out"));
  assert.notEqual(a2oL.recycles.get("ir"), a2oL.recycles.get("ras"));

  // R2: UCT triple recycle splits across opposite faces with zero crossings
  const uct = {
    nodes: [n("in", 0, 0, "input"), n("ana", 260, 0), n("ano1", 520, 0), n("ano2", 780, 0), n("aer", 1040, 0), n("sed", 1300, 0), n("out", 1560, 0, "output")],
    edges: [e("e1", "in", "ana", 100), e("e2", "ana", "ano1", 200), e("e3", "ano1", "ano2", 300), e("e4", "ano2", "aer", 500),
      e("e5", "aer", "sed", 200), e("e6", "sed", "out", 100), e("r1", "ano1", "ana", 100), e("r2", "aer", "ano2", 200), e("ras", "sed", "ano1", 100)],
  };
  const { l: uctL } = settleAndVerify(uct);
  assert.notEqual(uctL.recycles.get("r1"), uctL.recycles.get("ras"));

  // R2 + R3: AAO+MBR 4-recycle nested loops achieve zero crossings via 2-coloring and same-face nested port ordering
  const aaoMbr = {
    nodes: [n("in", 0, 0, "input"), n("pre", 260, 0), n("ana", 520, 0), n("ano", 780, 0), n("aer", 1040, 0), n("mbr", 1300, 0),
      n("out", 1560, 0, "output"), n("was", 1300, 220, "output")],
    edges: [e("f1", "in", "pre", 100), e("f2", "pre", "ana", 200), e("f3", "ana", "ano", 250), e("f4", "ano", "aer", 550),
      e("f5", "aer", "mbr", 550), e("f6", "mbr", "out", 95), e("w1", "mbr", "was", 5),
      e("r_ana_pre", "ana", "pre", 100), e("r_ano_ana", "ano", "ana", 50), e("r_mbr_aer", "mbr", "aer", 300), e("r_mbr_pre", "mbr", "pre", 150)],
  };
  const { l: mbrL } = settleAndVerify(aaoMbr);
  assert.notEqual(mbrL.recycles.get("r_mbr_aer"), mbrL.recycles.get("r_mbr_pre"));

  // Pure single cycle without joins or flow rates
  const pureCycle = {
    nodes: [n("a", 400, 200), n("b", 0, 200), n("c", 200, 0), n("d", 200, 400)],
    edges: [pipe("ab", "a", "b"), pipe("bc", "b", "c"), pipe("cd", "c", "d"), pipe("da", "d", "a")],
  };
  settleAndVerify(pureCycle);

  // UDM bound heights in standardPatch
  const udmGraph = {
    nodes: [n("in", 0, 0, "input"), { id: "u1", type: "udm", position: { x: 260, y: 0 }, data: { label: "u1" } },
      { id: "u2", type: "udm", position: { x: 260, y: 120 }, data: { label: "u2" } }, n("out", 520, 60, "output")],
    edges: [e("eu1", "in", "u1", 10), e("eu2", "in", "u2", 10), e("eo1", "u1", "out", 10), e("eo2", "u2", "out", 10)],
  };
  const bindings = { u1: { model_id: "m1" }, u2: { model_id: "m2" } };
  const pu = proposalFlowLayout(udmGraph, arrange, [], view, bindings, { aspects: [] });
  if (pu) applyFlowLayout(udmGraph, pu);
  const sz = proposedSizes(udmGraph, bindings);
  const qUdm = routingQuality(udmGraph, flowLayout(udmGraph, sz), sz);
  assert.deepEqual([qUdm.obstructions, qUdm.overlaps, qUdm.crossings], [0, 0, 0]);
  assert.equal(proposalFlowLayout(udmGraph, arrange, [], view, bindings, { aspects: [] }), undefined);
});

test("孤立远端侧向投加口就近收拢到目标池旁，同时保持主干对齐", () => {
  const arrange = [{ kind: "arrange_layout", id: "graph" }], view = { width: 1080, height: 620 };
  const n = (id, type, label, x, y) => ({ id, type, position: { x, y }, data: { label, volume: 20 } });
  const e = (id, source, target, flow_rate) => ({ id, source, target, data: { flow_rate } });
  const g = {
    nodes: [
      n("in1", "input", "高浓进水", 40, 40), n("in2", "input", "低浓进水", 520, 40),
      n("scr1", "tank", "格栅 A", 280, 140), n("scr2", "tank", "格栅 B", 40, 140),
      n("primary", "tank", "初沉池", 180, 280), n("anoxic", "tank", "缺氧池", 360, 420),
      n("aerobic", "tank", "好氧池", 160, 560), n("clarifier", "tank", "二沉池", 360, 700),
      n("filter", "tank", "深度滤池", 160, 840), n("out", "output", "消毒排口", 260, 980),
      n("carbon", "input", "碳源投加", 620, 40), n("naocl", "input", "次氯酸钠投加", 780, 40),
      n("uf", "tank", "超滤膜池", 540, 280),
    ],
    edges: [
      e("e1", "in1", "scr1", 120), e("e2", "in2", "scr2", 80), e("e3", "scr1", "primary", 120), e("e4", "scr2", "primary", 80),
      e("e5", "primary", "anoxic", 150), e("bypass", "primary", "filter", 50), e("e6", "anoxic", "aerobic", 160),
      e("e7", "aerobic", "clarifier", 160), e("e8", "clarifier", "filter", 140), e("e9", "clarifier", "uf", 20),
      e("e10", "uf", "out", 20), e("e11", "filter", "out", 190), e("dose_c", "carbon", "anoxic", 10), e("dose_cl", "naocl", "out", 5),
    ],
  };
  const patch = proposalFlowLayout(g, arrange, [], view, undefined, { aspects: [] });
  assert.ok(patch?.nodes.length);
  applyFlowLayout(g, patch);
  const q = routingQuality(g, flowLayout(g));
  assert.deepEqual([q.obstructions, q.overlaps, q.crossings], [0, 0, 0]);
  assert.ok(q.bends <= 7);
  const pos = id => g.nodes.find(x => x.id === id).position;
  assert.equal(pos("anoxic").x, pos("aerobic").x);
  assert.ok(Math.hypot(pos("carbon").x - pos("anoxic").x, pos("carbon").y - pos("anoxic").y) < 350);
  assert.ok(Math.hypot(pos("naocl").x - pos("out").x, pos("naocl").y - pos("out").y) < 350);
  assert.equal(proposalFlowLayout(g, arrange, [], view, undefined, { aspects: [] }), undefined);
});

test("多工段断开图按二维架装匹配画框，保留单锚点且冲突双锚点不动", () => {
  const arrange = [{ kind: "arrange_layout", id: "graph" }], wide = { width: 1320, height: 620 };
  const multi = chain(12);
  multi.edges.splice(6, 1);
  multi.ui_state = { layout_hints: { N2: null } };
  const packed = proposalFlowLayout(multi, arrange, [], wide, undefined, { aspects: ["1:1"] });
  assert.ok(packed?.nodes.length && !packed.nodes.some(n => n.id === "N2"));
  const copy = structuredClone(multi);
  applyFlowLayout(copy, packed);
  assert.equal(proposalFlowLayout(copy, arrange, [], wide, undefined, { aspects: ["1:1"] }), undefined);

  // Two conflicting anchors cannot fold cleanly
  const anchored = chain(12);
  anchored.ui_state = { layout_hints: { N1: null, N8: null } };
  assert.equal(proposalFlowLayout(anchored, arrange, [], wide, undefined, { aspects: ["1:1"] }), undefined);

  // 4 independent 4-stage sections pack into 4:3 and 1:1
  const nodes = [], edges = [];
  for (let s = 0; s < 4; s++) {
    for (let k = 0; k < 4; k++) {
      nodes.push({ id: `s${s}_${k}`, type: k === 0 ? "input" : k === 3 ? "output" : "tank",
        position: { x: s * 1200 + k * 260, y: 40 }, data: { label: `s${s}_${k}` } });
      if (k > 0) edges.push(pipe(`e${s}_${k}`, `s${s}_${k - 1}`, `s${s}_${k}`, undefined, undefined, 50));
    }
  }
  const plant = { nodes, edges };
  const r43 = arrangeFlowGraph(plant, { viewport: wide, aspects: ["4:3"] });
  const q43 = routingQuality(r43.graph, r43.layout);
  assert.equal(aspectRank(q43.width, q43.height, ["4:3"]).tier, 0);
  assert.deepEqual([q43.obstructions, q43.overlaps, q43.crossings], [0, 0, 0]);
  assert.equal(proposalFlowLayout(r43.graph, arrange, [], wide, undefined, { aspects: ["4:3"] }), undefined);
  const r11 = arrangeFlowGraph(plant, { viewport: wide, aspects: ["1:1"] });
  const q11 = routingQuality(r11.graph, r11.layout);
  assert.deepEqual([q11.obstructions, q11.overlaps, q11.crossings], [0, 0, 0]);
});

test("横向与纵向展开及 proposalFlowChoices 与单独调用保持一致", () => {
  const arrange = [{ kind: "arrange_layout", id: "graph" }], wide = { width: 1320, height: 620 };
  const g = chain(11);
  // Already flat horizontal: horizontal returns undefined, vertical unfolds vertically
  assert.equal(proposalFlowLayout(g, arrange, [], wide, undefined, { direction: "x" }), undefined);
  const toV = arrangeFlowGraph(g, { viewport: wide, direction: "y" });
  const qV = routingQuality(toV.graph, toV.layout);
  assert.ok(qV.height > qV.width * 2);
  assert.equal(proposalFlowLayout(toV.graph, arrange, [], wide, undefined, { direction: "y" }), undefined);

  // Folded 1:1 graph unfolds horizontally cleanly
  const folded = arrangeFlowGraph(g, { viewport: wide, aspects: ["1:1"] }).graph;
  const toH = arrangeFlowGraph(folded, { viewport: wide, direction: "x" });
  const qH = routingQuality(toH.graph, toH.layout);
  assert.ok(qH.width > qH.height * 3);
  assert.equal(proposalFlowLayout(toH.graph, arrange, [], wide, undefined, { direction: "x" }), undefined);

  // Disconnected sections expand vertically while keeping manual anchor
  const multi = chain(12);
  multi.edges.splice(6, 1);
  multi.ui_state = { layout_hints: { N2: null } };
  const pv = proposalFlowLayout(multi, arrange, [], wide, undefined, { direction: "y" });
  assert.ok(pv?.nodes.length && !pv.nodes.some(n => n.id === "N2"));

  // proposalFlowChoices returns viewport, horizontal, vertical, and all DEFAULT_ASPECTS matching individual calls
  const sample = chain(11, [pipe("back", "N5", "N4", undefined, undefined, 200)]);
  const choices = proposalFlowChoices(sample, wide);
  assert.ok(choices.original);
  assert.deepEqual(choices.options.map(o => o.frame),
    ["viewport", "horizontal", "vertical", ...DEFAULT_ASPECTS.map(aspectLabel)]);
  for (const opt of choices.options) {
    const singleOpts = opt.frame === "viewport" ? { aspects: [wide], fit: true }
      : opt.frame === "horizontal" ? { direction: "x" }
        : opt.frame === "vertical" ? { direction: "y" }
          : { aspects: [opt.aspect] };
    const singlePatch = proposalFlowLayout(sample, arrange, [], wide, undefined, singleOpts);
    assert.deepEqual(opt.patch, singlePatch, opt.frame);
  }
});

test("扫描线 evaluateRouting 与逐段几何参照计数一致并统计总线长", () => {
  const nodes = [node("in", 0, 100), node("out", 2400, 100)], edges = [];
  for (const [r, y] of [["A", 0], ["B", 200]]) for (let i = 0; i < 6; i++) {
    nodes.push(node(r + i, 300 + i * 340, y));
    edges.push(pipe(r + i + "-in", i ? r + (i - 1) : "in", r + i));
    if (i === 5) edges.push(pipe(r + "-out", r + i, "out"));
  }
  const g = { nodes, edges };
  const sizes = { nodes: new Map(), labels: new Map() };
  for (const layout of [flowLayout(g), flowLayout(g, sizes, { authored: new Set(g.nodes.map(n => n.id)), ranking: "arrange" })]) {
    const { quality: q } = evaluateRouting(g, layout, sizes);
    const draw = routeHydraulicEdges(g, layout, sizes);
    const boxes = g.nodes.map(n => {
      const s = nodeSize(n), ports = layout.portsByNode.get(n.id), p = layout.positions.get(n.id) ?? n.position;
      return { id: n.id, left: p.x, top: p.y, right: p.x + Math.max(s.width, ports?.width ?? 0), bottom: p.y + Math.max(s.height, ports?.height ?? 0) };
    });
    const segs = [];
    for (const [id, d] of draw) {
      const e = g.edges.find(x => x.id === id);
      for (let i = 1; i < d.points.length; i++) {
        const a = d.points[i - 1], b = d.points[i];
        const h = Math.abs(a.y - b.y) <= 0.5 && Math.abs(a.x - b.x) >= Math.abs(a.y - b.y);
        segs.push({ owner: id, source: e.source, target: e.target, h, line: h ? a.y : a.x,
          lo: h ? Math.min(a.x, b.x) : Math.min(a.y, b.y), hi: h ? Math.max(a.x, b.x) : Math.max(a.y, b.y) });
      }
    }
    let obstructions = 0, overlaps = 0, length = 0, crossings = 0, bends = 0;
    for (const [i, s] of segs.entries()) {
      length += s.hi - s.lo;
      for (const r of boxes) {
        if (r.id === s.source || r.id === s.target) continue;
        const hit = s.h ? s.line > r.top && s.line < r.bottom && s.lo < r.right && s.hi > r.left
          : s.line > r.left && s.line < r.right && s.lo < r.bottom && s.hi > r.top;
        if (hit) obstructions++;
      }
      for (let j = 0; j < i; j++) {
        const t = segs[j];
        if (s.owner !== t.owner && s.h === t.h && Math.abs(s.line - t.line) < 0.5 &&
            Math.min(s.hi, t.hi) - Math.max(s.lo, t.lo) > 1) overlaps++;
      }
    }
    for (const [i, a] of boxes.entries()) for (let j = 0; j < i; j++) {
      const b = boxes[j];
      if (a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top) obstructions++;
    }
    for (const d of draw.values()) {
      crossings += d.gaps.length;
      bends += d.points.length - 2;
    }
    assert.deepEqual({ obstructions: q.obstructions, overlaps: q.overlaps, crossings: q.crossings, bends: q.bends },
      { obstructions, overlaps, crossings, bends });
    assert.ok(Math.abs(q.length - length) < 1e-6 && q.length > 0);
  }
});

test("rowStretch 按增高后的卡片统一计算纵向拉伸倍率并封顶 3 倍", () => {
  const layers = Array.from({ length: 10 }, (_, i) => ({ id: "L" + (i + 1), position: { x: 300, y: 100 + 57 * i } }));
  const sz = h => ({ nodes: new Map(layers.map(n => [n.id, { width: 110, height: h }])) });
  assert.equal(rowStretch({ nodes: layers }, sz(40)), 1);
  const k = rowStretch({ nodes: layers }, sz(64));
  for (let i = 1; i < layers.length; i++) assert.ok((layers[i].position.y - layers[i - 1].position.y) * k >= 64 + 12 - 1e-9);
  const capped = { nodes: [{ id: "a", position: { x: 0, y: 0 } }, { id: "b", position: { x: 0, y: 30 } }] };
  assert.equal(rowStretch(capped, { nodes: new Map([["a", { width: 120, height: 60 }], ["b", { width: 120, height: 60 }]]) }, 40), 3);
  const sameRow = { nodes: [{ id: "a", position: { x: 0, y: 0 } }, { id: "b", position: { x: 200, y: 10 } }, { id: "c", position: { x: 50, y: 8 } }] };
  assert.equal(rowStretch(sameRow, { nodes: new Map(["a", "b", "c"].map(id => [id, { width: 110, height: 64 }])) }), 1);
});
