import assert from "node:assert/strict";
import test from "node:test";
import { scenes } from "./scenes.js";

const steps = id => scenes.find(s => s.id === id).build();
const positions = frame => new Map(frame.nodes.map(n => [n.id, [n.x, n.y]]));
const connection = (frame, id) => frame.edges.find(e => e.id === id);
const sides = edge => [edge.from.side, edge.to.side];

test("五池主链保持对齐，两条回流分走上、下通道", () => {
  const [original, inner, both] = steps("returns");
  assert.deepEqual(positions(original), positions(both));
  assert.deepEqual([original, inner, both].map(f => f.quality.crossings), [2, 1, 0]);
  const first = connection(both, "R5-R1"), second = connection(both, "L10-R1");
  assert.deepEqual(sides(first), ["top", "top"]);
  assert.deepEqual(sides(second), ["left", "bottom"]);
  assert.ok(first.points.some(p => p.y < first.to.y));
  assert.ok(second.points.some(p => p.y > second.to.y));
});

test("两条处理链对齐，独立内回流与共用泵房的返送支路同时保留", () => {
  const [initial, ordered, inner, shared, final] = steps("collectors");
  assert.ok(initial.quality.crossings > ordered.quality.crossings);
  for (const t of ["A", "B"]) {
    const pos = positions(ordered);
    assert.equal(pos.get(t + "1")[1], pos.get(t + "2")[1]);
    assert.equal(pos.get(t + "2")[1], pos.get(t + "3")[1]);
    assert.ok(connection(inner, t + "2-" + t + "1"));
    assert.deepEqual(positions(final).get(t + "1"), positions(initial).get(t + "1"));
    assert.ok(connection(final, t + "3-pump") && connection(final, "pump-" + t + "1"));
  }
  assert.deepEqual(shared.edges.map(e => e.id).sort(), final.edges.map(e => e.id).sort());
  assert.equal(final.edges.length, 14);
  assert.ok(final.quality.crossings < shared.quality.crossings && final.quality.bends < shared.quality.bends);
  assert.equal(final.quality.obstructions, 0);
});

test("两侧各四根管，三处固定设备改变实际路线并保持八根管的端点", () => {
  const [, base, first, final] = steps("turns");
  const route = (f, id) => connection(f, id).points;
  assert.deepEqual([base, first, final].map(f => f.nodes.filter(n => n.detail === "固定设备").length), [0, 1, 3]);
  assert.notDeepEqual(route(base, "split-F4"), route(first, "split-F4"));
  assert.notDeepEqual(route(first, "split-F1"), route(final, "split-F1"));
  assert.notDeepEqual(route(first, "F1-clearwell"), route(final, "F1-clearwell"));
  for (const e of base.edges) {
    const after = connection(final, e.id);
    assert.deepEqual([after.from, after.to], [e.from, e.to]);
    for (let i = 1; i < after.points.length; i++) {
      const a = after.points[i - 1], b = after.points[i];
      assert.ok(a.x === b.x || a.y === b.y);
    }
  }
  const { crossings, overlaps, obstructions } = final.quality;
  assert.deepEqual([crossings, overlaps, obstructions], [0, 0, 0]);
  assert.ok(final.quality.bends > base.quality.bends);
});

test("同一配送拓扑随宽窄视口分布到四区或同侧双列", () => {
  const [original, wide, narrow] = steps("warehouse");
  assert.equal(original.nodes.length, 29);
  assert.deepEqual(wide.model.edges.map(e => e.id), narrow.model.edges.map(e => e.id));
  const signs = new Set(), hub = positions(wide).get("hub");
  for (const region of ["A", "B", "C", "D"]) {
    const [x, y] = positions(wide).get(region);
    signs.add([Math.sign(x - hub[0]), Math.sign(y - hub[1])].join(","));
    assert.ok(positions(narrow).get(region)[0] > positions(narrow).get("hub")[0]);
    const shops = Array.from({ length: 6 }, (_, i) => region + (i + 1));
    for (const f of [wide, narrow]) assert.equal(new Set(shops.map(id => positions(f).get(id)[0])).size, 2);
  }
  assert.equal(signs.size, 4);
  assert.equal(wide.quality.crossings + narrow.quality.crossings, 0);
});

test("方形画框场景：串联链与双线都折入优先画框且无冲突", () => {
  const [, flat, square, wide, nested, chosen] = steps("aspect");
  const ratio = f => f.quality.width / f.quality.height;
  assert.ok(ratio(flat) > 10 && ratio(wide) > 5);
  for (const f of [square, nested]) {
    assert.ok(ratio(f) >= 0.75 && ratio(f) <= 1.5, f.title + " " + ratio(f));
    assert.deepEqual([f.quality.crossings, f.quality.overlaps, f.quality.obstructions], [0, 0, 0]);
  }
  assert.ok(ratio(chosen) >= 16 / 9 / 1.155 && ratio(chosen) <= 16 / 9 * 1.155, "16:9 得到 " + ratio(chosen));
  assert.equal(chosen.quality.crossings, 0);
  assert.ok(Math.abs(Math.log(ratio(square))) < Math.log(4 / 3) / 2, "1:1 得到 " + ratio(square));
  const main = connection(square, "S4-S5");
  assert.equal(main.points.length, 2);
});

test("多画框备选场景：一次生成六套画框比例，全部命中且无冲突", () => {
  const frames = steps("frames");
  const targets = [1, 4 / 3, 3 / 4, 16 / 9, 9 / 16, 21 / 9];
  assert.equal(frames.length, targets.length);
  frames.forEach((f, i) => {
    const r = f.quality.width / f.quality.height;
    assert.ok(r >= targets[i] / 1.155 && r <= targets[i] * 1.155, f.title + " 得到 " + r);
    assert.deepEqual([f.quality.crossings, f.quality.overlaps, f.quality.obstructions], [0, 0, 0]);
  });
});
