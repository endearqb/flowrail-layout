// IWA BSM2 plant drawn the way a coupled ASM1 + ADM1 simulation needs it:
// a 10-layer Takács clarifier, ADM1 split into computational nodes joined by
// transfer edges and 1e-18 m³/h ordering flows, and thickener / dewatering
// splits stored only as concentration factors on paired pipes.
const node = (id, type, label, x, y, volume = 1) => ({ id, type, position: { x, y }, data: { label, volume } });
const pipe = (id, source, target, flow_rate, factor) => ({
  id, source, target,
  data: factor ? { flow_rate, concentration_transform: { X_I: { a: factor }, X_S: { a: factor } } } : { flow_rate },
});
const transfer = (id, source, target, group) => ({ id, source, target, data: { kind: "transfer", group, parameters: {} } });

export function bsm2Adm1() {
  const nodes = [
    node("raw", "input", "原水", 664, 520), node("PC", "tank", "初沉池 900 m³", 232, 656, 900),
    node("carbon", "input", "外碳源", 665, 415),
    ...[1, 2, 3, 4, 5].map(i => node("R" + i, "udm", `R${i} ${i < 3 ? "缺氧" : "好氧"}`, 355 + 245 * i, 670, i < 3 ? 1500 : 3000)),
    ...Array.from({ length: 10 }, (_, i) => node("L" + (i + 1), "tank", `二沉 L${i + 1}`, 1870, 70 + 150 * i, 600)),
    node("effluent", "output", "总出水", 2160, 70), node("cake", "output", "脱水泥饼", 340, 1730),
    node("AD_F", "tank", "进泥混合 · ASM→ADM", 664, 1150, 0.075), node("AD_Out", "tank", "消化液 · ADM→ASM", -232, 1410, 0.075),
    node("AD_H", "udm", "ADM1 解体与水解", 1059, 1150, 3400), node("AD_A", "udm", "ADM1 产酸", 1354, 1150, 3400),
    node("AD_M", "udm", "ADM1 产乙酸与产甲烷", 1618, 1150, 3400), node("AD_I", "udm", "ADM1 电荷与酸碱", 730, 1420, 3400),
    node("AD_G", "udm", "ADM1 气相", 1230, 1420, 300), node("AD_X", "tank", "ADM1 跨节点记账 · 非物理", 1354, 1680, 3400),
  ];
  const edges = [
    pipe("influent", "raw", "PC", 860.35), pipe("primary_eff", "PC", "R1", 872.45, 0.523), pipe("primary_UF", "PC", "AD_F", 6.15, 68.68),
    pipe("EC", "carbon", "R1", 0.0833),
    ...[1, 2, 3, 4].map(i => pipe("bio_" + i, "R" + i, "R" + (i + 1), 4313.87)),
    pipe("internal", "R5", "R1", 2581), pipe("clarifier_feed", "R5", "L5", 1732.87),
    ...[5, 4, 3, 2].map(i => pipe("up_" + i, "L" + i, "L" + (i - 1), 860.03)), pipe("discharge", "L1", "effluent", 860.03),
    ...[5, 6, 7, 8, 9].map(i => pipe("down_" + i, "L" + i, "L" + (i + 1), 872.83)),
    pipe("RAS", "L10", "R1", 860.33), pipe("TH_UF", "L10", "AD_F", 1.286, 9.526), pipe("TH_OF", "L10", "PC", 11.21, 0.0223),
    pipe("AD_feed", "AD_F", "AD_Out", 7.436), pipe("DW_UF", "AD_Out", "cake", 0.399, 18.25), pipe("DW_OF", "AD_Out", "PC", 7.037, 0.0211),
    ...[["AD_F", "AD_H"], ["AD_H", "AD_A"], ["AD_A", "AD_M"], ["AD_M", "AD_I"], ["AD_I", "AD_G"], ["AD_G", "AD_X"], ["AD_X", "AD_Out"]]
      .map(([a, b], i) => pipe("AD_zero" + i, a, b, 1e-18)),
    ...Array.from({ length: 9 }, (_, i) => transfer("settle_" + (i + 1), "L" + (i + 1), "L" + (i + 2), "takacs")),
    ...[["AD_H", "loading"], ["AD_A", "solubles"], ["AD_I", "charge"], ["AD_H", "lysis"], ["AD_A", "hydrolysis"], ["AD_M", "acid"],
      ["AD_I", "CN1"], ["AD_A", "signalA"], ["AD_M", "signalM"], ["AD_Out", "convert0"]]
      .map(([target, group]) => transfer("AD_" + group, "AD_X", target, "AD_" + group)),
    transfer("AD_fuel", "AD_M", "AD_G", "AD_fuel"), transfer("AD_gcarbon", "AD_I", "AD_G", "AD_gcarbon"),
  ];
  const bindings = Object.fromEntries(nodes.filter(n => n.type === "udm").map(n => [n.id, { model_id: n.id }]));
  return { graph: { nodes, edges }, bindings };
}
