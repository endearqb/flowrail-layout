import assert from "node:assert/strict";
import test from "node:test";
import { arrangeFoldedFlowGraph, evaluateRouting, foldGraph, orderNets } from "./index.js";
import { foldLayout } from "./src/flow-fold.js";
import { evaluateRoutes } from "./src/flow-channels.js";
import { bsm2Adm1 } from "./support/bsm2-adm1.mjs";
import { randomGraph } from "./support/random-graph.mjs";

const node = (id, type = "tank") => ({ id, type, position: { x: 0, y: 0 }, data: { label: id } });
const pipe = (id, source, target, flow_rate) => ({ id, source, target, data: { flow_rate } });
const clean = q => ({ obstructions: q.obstructions, overlaps: q.overlaps, crossings: q.crossings });

// 五段 A²O：内回流 + 外回流，两条回流在同一条水线上
function aao() {
  const ids = ["in", "ana", "anox", "oxic", "clar", "out"];
  return {
    nodes: ids.map(id => node(id, id === "in" ? "input" : id === "out" ? "output" : "tank")),
    edges: [
      ...ids.slice(1).map((id, i) => pipe(ids[i] + "-" + id, ids[i], id, 100)),
      pipe("nr", "oxic", "anox", 300), pipe("ras", "clar", "ana", 80),
    ],
  };
}

// UCT：三条回流两两嵌套
function uct() {
  const g = aao();
  g.edges.push(pipe("arec", "anox", "ana", 120));
  g.edges = g.edges.map(e => e.id === "ras" ? { ...e, target: "anox" } : e);
  return g;
}

test("BSM2 + ADM1：分层沉淀折成列，ADM1 计算节点折成簇，成对浓缩系数识别为分离器", () => {
  const { graph } = bsm2Adm1();
  const fold = foldGraph(graph);
  const groups = [...fold.groups.values()];
  const column = groups.find(g => g.kind === "column");
  const cluster = groups.find(g => g.kind === "cluster");
  assert.deepEqual(column.members, Array.from({ length: 10 }, (_, i) => "L" + (i + 1)));
  assert.deepEqual([...cluster.members].sort(), ["AD_A", "AD_F", "AD_G", "AD_H", "AD_I", "AD_M", "AD_Out", "AD_X"]);
  assert.deepEqual([...fold.separators.keys()].sort(), ["S:DW_UF", "S:TH_UF"]);
  assert.ok(!fold.separators.has("S:primary_UF"), "初沉池本身就是分离单元，不再拆出分离器");
});

test("BSM2 折叠视图与展开视图都没有遮挡、共线重叠和交叉，主水线管段水平", () => {
  const { graph, bindings } = bsm2Adm1();
  for (const expanded of [false, true]) {
    const r = arrangeFoldedFlowGraph(graph, { bindings, expanded });
    assert.deepEqual(clean(r.quality), { obstructions: 0, overlaps: 0, crossings: 0 }, `expanded=${expanded}`);
    assert.deepEqual(r.mainline, ["raw", "PC", "R1", "R2", "R3", "R4", "R5", "G:takacs", "effluent"]);
    for (const e of r.graph.edges.filter(e => e.role === "main")) {
      const { points } = r.hydraulic.get(e.id);
      assert.equal(points.length, 2, `${e.id} 应为一段直线`);
      assert.equal(points[0].y, points[1].y);
    }
    for (const n of r.graph.nodes) assert.ok(Number.isFinite(n.position.x) && Number.isFinite(n.position.y));
    for (const [id, { points }] of r.hydraulic)
      for (let i = 1; i < points.length; i++)
        assert.ok(points[i].x === points[i - 1].x || points[i].y === points[i - 1].y, `${id} 有斜段`);
  }
});

test("折叠整理不改动输入，两次结果一致", () => {
  const { graph, bindings } = bsm2Adm1();
  const before = structuredClone(graph);
  const a = arrangeFoldedFlowGraph(graph, { bindings });
  const b = arrangeFoldedFlowGraph(graph, { bindings });
  assert.deepEqual(graph, before);
  assert.deepEqual(a.graph, b.graph);
  assert.deepEqual([...a.hydraulic], [...b.hydraulic]);
});

test("管廊路由的评估与 evaluateRouting 一致，且展开视图优于通用路由", () => {
  const { graph, bindings } = bsm2Adm1();
  const plugin = foldLayout(graph, { bindings, expanded: true, router: "plugin" });
  const points = new Map([...plugin.routed].map(([id, r]) => [id, r.points]));
  const boxes = new Map(plugin.graph.nodes.map(n => {
    const p = plugin.layout.positions.get(n.id), s = plugin.sizes.nodes.get(n.id);
    return [n.id, { x: p.x, y: p.y, w: s.width, h: s.height }];
  }));
  const ours = evaluateRoutes(points, plugin.graph.edges, boxes).quality;
  const theirs = evaluateRouting(plugin.graph, plugin.layout, plugin.sizes).quality;
  assert.deepEqual(clean(ours), clean(theirs));
  assert.equal(ours.bends, theirs.bends);

  const channel = arrangeFoldedFlowGraph(graph, { bindings, expanded: true });
  assert.ok(channel.quality.crossings < theirs.crossings || channel.quality.bends < theirs.bends);
});

test("A²O 与 UCT 没有可折叠结构，嵌套回流排进管廊后零交叉", () => {
  for (const graph of [aao(), uct()]) {
    const r = arrangeFoldedFlowGraph(graph);
    assert.equal(r.groups.length, 0);
    assert.equal(r.separators.length, 0);
    assert.deepEqual(clean(r.quality), { obstructions: 0, overlaps: 0, crossings: 0 });
  }
});

test("orderNets：嵌套的管线短的靠近水线，交叉数按两两相对次序精确求最小", () => {
  // 一条管线 = 水平段区间 [lo, hi] + 近侧（水线一侧）引脚 near + 远侧引脚 far
  const net = (lo, hi, near, far = []) => ({ lo, hi, near, far });
  // 外层两端都接水线，内层也是：内层靠近才不会被外层的竖线切断
  assert.deepEqual(orderNets([net(0, 10, [0, 10]), net(2, 4, [2, 4])]), { order: [1, 0], crossings: 0 });
  // 两条交错的管线无论怎么排都要交叉一次
  assert.equal(orderNets([net(0, 6, [0, 6]), net(3, 9, [3, 9])]).crossings, 1);
  // 引脚在远侧时反过来：长的应靠近
  assert.deepEqual(orderNets([net(0, 10, [], [0, 10]), net(2, 4, [], [2, 4])]).order, [0, 1]);
  assert.deepEqual(orderNets([]), { order: [], crossings: 0 });
});

test("随机工艺图：坐标有限、卡片不重叠、管线正交且不穿卡片", () => {
  for (let seed = 1; seed <= 60; seed++) {
    const graph = randomGraph(seed, { size: seed % 4 ? 14 : 40 });
    for (const expanded of [false, true]) {
      const r = arrangeFoldedFlowGraph(graph, { expanded });
      const rects = r.graph.nodes.map(n => {
        assert.ok(Number.isFinite(n.position.x) && Number.isFinite(n.position.y), `seed ${seed}`);
        const s = r.sizes.nodes.get(n.id);
        return { id: n.id, x: n.position.x, y: n.position.y, w: s.width, h: s.height };
      });
      for (let i = 0; i < rects.length; i++) for (let j = i + 1; j < rects.length; j++) {
        const a = rects[i], b = rects[j];
        const apart = a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y;
        assert.ok(apart, `seed ${seed}: ${a.id} 与 ${b.id} 重叠`);
      }
      for (const [id, { points }] of r.hydraulic)
        for (let i = 1; i < points.length; i++)
          assert.ok(points[i].x === points[i - 1].x || points[i].y === points[i - 1].y, `seed ${seed}: ${id} 有斜段`);
      assert.equal(r.quality.obstructions, 0, `seed ${seed}`);
      assert.equal(r.quality.overlaps, 0, `seed ${seed}`);
    }
  }
});
