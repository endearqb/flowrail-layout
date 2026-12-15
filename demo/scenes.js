import { arrangeFlowAlternatives, arrangeFlowGraph, arrangeFoldedFlowGraph, DEFAULT_ASPECTS, drawFlowGraph, labelSize, nodeSize, routingQuality } from "../index.js";
import { bsm2Adm1 } from "../support/bsm2-adm1.mjs";

const emptySizes = () => ({ nodes: new Map(), labels: new Map() });
const kinds = { input: "进水", output: "出水", asm1: "生化池", tank: "构筑物" };

function node(id, label, x, y, type = "tank", detail = kinds[type]) {
  return { id, type, position: { x, y }, data: { label, detail } };
}
function pipe(source, target, flow, group = "main", from, to) {
  return { id: source + "-" + target, source, target, sourceHandle: from, targetHandle: to,
    data: { flow_rate: flow, group } };
}
const auto = side => side + "-aw-auto-1-1";

function buildFrame(drawing, fallbackGraph, title, note, { sizes = emptySizes(), focus = [] } = {}) {
  const model = drawing.graph ?? fallbackGraph;
  const nodes = model.nodes.map(n => {
    const size = sizes.nodes.get(n.id) ?? nodeSize(n);
    const space = drawing.layout.portsByNode.get(n.id);
    return { id: n.id, label: n.data.label, kind: n.type, detail: n.data.detail,
      ...(drawing.layout.positions.get(n.id) ?? n.position),
      width: Math.max(size.width, space?.width ?? 0), height: Math.max(size.height, space?.height ?? 0) };
  });
  const byId = new Map(model.edges.map(e => [e.id, e]));
  const edges = Array.from(drawing.hydraulic, ([id, route]) => {
    const e = byId.get(id);
    return { id, source: e.source, target: e.target, group: e.data.group,
      flow: e.data.flow_rate, labelSize: sizes.labels.get(id) ?? labelSize(e), ...route };
  });
  return { title, note, nodes, edges, quality: drawing.quality ?? routingQuality(model, drawing.layout, sizes), focus, model };
}

// Each step is a complete model state. The public API computes its cards, routes,
// label positions and counts. Only the transition between two drawings is animated.
// The original scenes demonstrate the viewport rules alone: `aspects: []`.
function frame(graph, title, note, { viewport, sizes = emptySizes(), focus = [], aspects = [], direction = null } = {}) {
  const drawing = viewport ? arrangeFlowGraph(graph, { viewport, sizes, aspects, direction }) : drawFlowGraph(graph, { sizes });
  return buildFrame(drawing, graph, title, note, { sizes, focus });
}

function fiveTanks() {
  const nodes = [node("feed", "原水", 0, -166, "input")];
  for (let i = 1; i <= 5; i++) nodes.push(node("R" + i, "R" + i, (i - 1) * 250, 0, "asm1"));
  nodes.push(node("clarifier", "二沉池", 1250, 0, "tank", "沉淀分离"), node("L10", "L10", 1250, 152, "tank", "污泥分流"),
    node("waste", "排泥", 1250, 312, "output"));
  const link = (a, b, flow, s, t, group) => pipe(a, b, flow, group, auto(s), auto(t));
  const edges = [link("feed", "R1", 60, "bottom", "top")];
  for (let i = 1; i < 5; i++) edges.push(link("R" + i, "R" + (i + 1), 110, "right", "left"));
  edges.push(link("R5", "clarifier", 80, "right", "left"), link("clarifier", "L10", 22, "bottom", "top"),
    link("L10", "waste", 2, "bottom", "top"), link("R5", "R1", 30, "left", "left", "inner"),
    link("L10", "R1", 20, "right", "right", "sludge"));
  const graph = { nodes, edges, ui_state: { layout_hints: { feed: null, R1: null } } };
  const original = frame(graph, "沿主水线读图", "原水依次流经 R1 至 R5。混合液和污泥都要从下游返回 R1，原有接线在池列间交叉。");
  const final = frame(graph, "污泥从池列下方返回", "L10 从左侧引出污泥，接入 R1 的底部。五座池仍在一行，排泥口继续向下。", {
    viewport: { width: 1320, height: 740 }, focus: ["L10-R1"],
  });
  const inner = structuredClone(graph);
  const saved = final.model.edges.find(e => e.id === "R5-R1");
  const revised = inner.edges.find(e => e.id === saved.id);
  revised.sourceHandle = saved.sourceHandle;
  revised.targetHandle = saved.targetHandle;
  return [original, frame(inner, "混合液移到上方回流", "先采用 R5 内回流的新端口。混合液从上方回到 R1，与原水分用两个顶部入口。",
    { focus: ["R5-R1"] }), final];
}

function multipleReturns() {
  const nodes = [node("inlet", "配水井", 0, 126, "input"), node("effluent", "出水渠", 1060, 126, "output")];
  const forward = [], inner = [], sludge = [];
  for (const [i, train] of ["A", "B"].entries()) {
    const anoxic = train + "1", aerobic = train + "2", settler = train + "3";
    nodes.push(node(anoxic, train + " 缺氧池", 260, i * 270, "asm1"),
      node(aerobic, train + " 好氧池", 520, (1 - i) * 270, "asm1"),
      node(settler, train + " 二沉池", 800, i * 270, "tank", "沉淀分离"));
    forward.push(pipe("inlet", anoxic, 50), pipe(anoxic, aerobic, 100),
      pipe(aerobic, settler, 65), pipe(settler, "effluent", 50));
    inner.push(pipe(aerobic, anoxic, 35, "inner"));
    sludge.push(pipe(settler, "pump", 15, "sludge"), pipe("pump", anoxic, 15, "sludge"));
  }
  const viewport = { width: 1400, height: 760 };
  const input = { nodes, edges: forward, ui_state: { layout_hints: { A1: null, B1: null } } };
  const ordered = frame(input, "按去向对齐两组池", "固定两个缺氧池，调整好氧池的上下顺序，使 A、B 两条水线各自串起缺氧池、好氧池和二沉池，再汇入出水渠。", { viewport });
  const twoLoops = { ...ordered.model, edges: [...ordered.model.edges, ...inner] };
  const innerStep = frame(twoLoops, "分别接回两路混合液", "A、B 好氧池各向同组缺氧池回流。两个闭环共享进出水设施，各自保留独立的回流端口。",
    { focus: inner.map(e => e.id) });
  const full = { ...twoLoops, nodes: [...twoLoops.nodes, node("pump", "回流泵房", 540, 370, "tank", "污泥汇流与分配")],
    edges: [...twoLoops.edges, ...sludge] };
  return [frame(input, "两条并行水线交错接入", "配水井供给 A、B 两组池。初始摆位中两座好氧池上下交错，沿线可见两次换向。"), ordered,
    innerStep, frame(full, "两股污泥先汇流再分配", "两座二沉池共用一座回流泵房，再由两根返送管分别接回 A、B 缺氧池。点选「污泥回流」追踪这四根管道。",
      { focus: sludge.map(e => e.id) }),
    frame(full, "四条回流路径一起整理", "保留两座缺氧池的锚点，重新比较主链、端口与外侧通道。仍有交叉的位置用断口标出，管道在这里各自通过。",
      { viewport, focus: sludge.map(e => e.id) })];
}

function adjacentPipes() {
  const source = node("split", "滤前配水井", 0, 0, "input", "四路配水");
  const works = ["一", "二", "三", "四"].map((s, i) => node("F" + (i + 1), s + "号滤池", 640, 160 + i * 108, "tank", "并联过滤"));
  const sink = node("clearwell", "清水池", 1110, 290, "output", "四路集水");
  const sizes = emptySizes();
  sizes.nodes.set(source.id, { width: 128, height: 140 });
  sizes.nodes.set(sink.id, { width: 128, height: 140 });
  const feed = works.map((n, i) => pipe(source.id, n.id, 40 - i * 5, "feed", "right-F" + (i + 1), "left-in"));
  const drain = works.map((n, i) => pipe(n.id, sink.id, 40 - i * 5, "drain", "right-out", "left-F" + (i + 1)));
  const full = { nodes: [source, ...works, sink], edges: [...feed, ...drain] };
  const equipment = [node("wash", "反洗泵房", 146, 460, "tank", "固定设备"),
    node("blower", "鼓风机房", 382, 150, "tank", "固定设备"),
    node("store", "加药间", 945, 285, "tank", "固定设备")];
  const blocked = n => ({ ...full, nodes: [...full.nodes, ...equipment.slice(0, n)] });
  return [frame({ nodes: [source, ...works.slice(0, 2)], edges: feed.slice(0, 2) },
    "从同侧两个端口起步", "两条管线从配水井右侧出发，分别转入一号、二号滤池的左侧入口。", { sizes }),
  frame(full, "四路分流，再从同侧汇入", "补齐四条滤池支路和清水池。左侧比较相邻管道的转弯顺序，右侧为汇流管分配接近距离。", { sizes }),
  frame(blocked(1), "配水侧让开反洗泵房", "将反洗泵房放入原有配水通道，比较同一组固定端口在障碍出现前后的折点。", { sizes, focus: feed.map(e => e.id) }),
  frame(blocked(3), "在三处设备之间选通道", "再加入鼓风机房与加药间。两侧管道分别试排可用通道，八根管道仍连接原来的滤池和端口。", { sizes, focus: ["split-F1", "F1-clearwell", "F2-clearwell"] })];
}

function warehouse() {
  const nodes = [node("hub", "中心仓", 260, 500, "input", "配送中心")], edges = [];
  for (const [i, id] of ["A", "B", "C", "D"].entries()) {
    nodes.push(node(id, id + " 区仓", 570, i * 320, "tank", "区域仓"));
    edges.push(pipe("hub", id, 60, "regional"));
    for (let j = 1; j <= 6; j++) {
      const shop = id + j;
      nodes.push(node(shop, shop + " 店", 930, i * 320 + (j - 1) * 70, "output", "门店"));
      edges.push(pipe(id, shop, 10, "delivery"));
    }
  }
  const graph = { nodes, edges };
  const wide = frame(graph, "宽画布试排中心四区", "用 1600 × 450 的视口整理。四个区域仓分布到中心仓两侧，每组门店分为两列。",
    { viewport: { width: 1600, height: 450 } });
  return [frame(graph, "从单列门店开始", "中心仓向四个区域仓供货，每仓连接六家门店。初始坐标把全部门店放在同一列。"),
    wide, frame(wide.model, "窄画布重新整理", "用 439 × 600 的视口再次整理。四个仓组向同一侧展开，第二列门店错开半行。",
      { viewport: { width: 439, height: 600 } })];
}

function twoTrainsGraph() {
  const trains = { nodes: [node("in", "配水井", 0, 100, "input"), node("out", "出水渠", 2400, 100, "output")], edges: [] };
  for (const [r, t] of [["A", 0], ["B", 1]]) {
    ["缺氧池", "好氧池", "二沉池", "滤池", "消毒池", "清水池"].forEach((label, i) => {
      trains.nodes.push(node(r + i, r + " " + label, 300 + i * 340, t * 200, "asm1"));
      trains.edges.push(pipe(i ? r + (i - 1) : "in", r + i, 50));
    });
    trains.edges.push(pipe(r + 5, "out", 50));
  }
  return trains;
}

function squareFrame() {
  const stages = ["格栅", "沉砂池", "初沉池", "厌氧池", "缺氧池", "好氧池", "二沉池", "混凝池", "滤池", "消毒池", "出水"];
  const nodes = stages.map((label, i) => node("S" + i, label, i * 260, 0, i ? i === stages.length - 1 ? "output" : "tank" : "input"));
  const edges = stages.slice(1).map((_, i) => pipe("S" + i, "S" + (i + 1), 100));
  edges.push(pipe("S5", "S4", 200, "inner"));
  const line = { nodes, edges };
  const viewport = { width: 1200, height: 800 };
  const trains = twoTrainsGraph();
  return [frame(line, "十一级串联工艺", "原水依次流经十一座构筑物，好氧池向缺氧池内回流。按原有坐标绘制为一条长带。"),
    frame(line, "不限画框：沿主轴展开", "关闭宽高比偏好（aspects: []）整理。卡片排成细长的单列（高宽比约 12:1），虽比横向更省视口缩放，仍未折行进入优先画框。", { viewport }),
    frame(line, "1:1 优先：蛇形折行", "默认偏好依次为 1:1、4:3、3:4、16:9、9:16、21:9、9:21。主链折成往返的几段，转弯处只经过一根管；折出的 1.40 还差一档，于是拉开段间距进入 1:1。内回流不增加交叉。",
      { viewport, aspects: DEFAULT_ASPECTS, focus: ["S5-S4"] }),
    frame(trains, "两条并行处理线", "两组六级处理线并联。不限画框时整理为细长的两行。", { viewport }),
    frame(trains, "多车道折行：嵌套 U 形弯", "两条线同时折返。下一段整体旋转半周，外侧车道在弯道上仍走外侧，两组转弯管互不交叉。",
      { viewport, aspects: DEFAULT_ASPECTS }),
    frame(trains, "用户指定 16:9", "改用 aspects: [\"16:9\"] 整理。同一组处理线换成更宽的折法，比例落在 16:9 档内，仍无交叉。",
      { viewport, aspects: ["16:9"] })];
}

function frameAlternatives() {
  const trains = twoTrainsGraph();
  const requested = ["1:1", "4:3", "3:4", "16:9", "9:16", "21:9", "9:21"];
  const descriptions = {
    "1:1": "arrangeFlowAlternatives 只运行一次分层与排序，再按各画框分别折叠与拉伸间距。方形画框折成三段，保留嵌套 U 形弯且无交叉。",
    "4:3": "复用同样整齐的三段折法，适度拉开水平间距，将整图比例落入 4:3 画框，直管仍保持平直。",
    "3:4": "同样复用整齐的三段折法，改为拉开段间纵距进入竖向 3:4，避免引入更多折点。",
    "16:9": "换用更宽的折返方案，适合宽屏演示与汇报版面，全部管道仍无交叉。",
    "9:16": "面向移动端或竖版报告，将两条处理线折叠为纵向往返布局，落入 9:16 档内。",
    "21:9": "沿用 16:9 的整齐折法并拉开水平留白，使整体进入超宽 21:9 画框，同列卡片依然对齐。",
    "9:21": "复用竖向往返折法并拉开纵距，使整体进入超窄 9:21 画框且无交叉。",
  };
  const viewport = { width: 1200, height: 800 };
  return [
    ...arrangeFlowAlternatives(trains, { viewport, aspects: requested }).map(alt =>
      buildFrame(alt, trains, "画框备选：" + alt.label,
        "实际宽高比 " + alt.ratio.toFixed(2) + "（" + (alt.matched ? "命中档位" : "最接近") + "）。" + descriptions[alt.label])),
    buildFrame(arrangeFlowGraph(trains, { viewport, direction: "x" }), trains, "方向展开：横向",
      "指定 direction: \"x\" 沿横向自然展开，不刻意拉伸空白以凑齐固定比例，两条并行线仅 2 个折点且无交叉。"),
    buildFrame(arrangeFlowGraph(trains, { viewport, direction: "y" }), trains, "方向展开：纵向",
      "指定 direction: \"y\" 沿纵向自然展开，并行线转为自上而下的对称双列，无交叉、无重叠。"),
  ];
}

function nestedRecycles() {
  const viewport = { width: 1200, height: 800 };
  const a2o = {
    nodes: [
      node("in", "原水进水", 0, 0, "input"),
      node("ana", "厌氧池", 260, 0, "asm1"),
      node("aer", "好氧池", 520, 0, "asm1"),
      node("ano", "缺氧池", 780, 0, "asm1"),
      node("sed", "二沉池", 1040, 0, "tank", "沉淀分离"),
      node("out", "出水口", 1300, 0, "output"),
    ],
    edges: [
      pipe("in", "ana", 100),
      pipe("ana", "ano", 200),
      pipe("ano", "aer", 500),
      pipe("aer", "sed", 200),
      pipe("sed", "out", 100),
      pipe("aer", "ano", 300, "inner"),
      pipe("sed", "ana", 100, "outer"),
    ],
  };
  const aaoMbr = {
    nodes: [
      node("in", "原水进水", 0, 0, "input"),
      node("pre", "预缺氧池", 260, 0, "asm1"),
      node("ana", "厌氧池", 520, 0, "asm1"),
      node("ano", "缺氧池", 780, 0, "asm1"),
      node("aer", "好氧池", 1040, 0, "asm1"),
      node("mbr", "MBR 膜池", 1300, 0, "tank", "膜分离"),
      node("out", "产水出口", 1560, 0, "output"),
      node("was", "剩余排泥", 1300, 220, "output"),
    ],
    edges: [
      pipe("in", "pre", 100),
      pipe("pre", "ana", 200),
      pipe("ana", "ano", 250),
      pipe("ano", "aer", 550),
      pipe("aer", "mbr", 550),
      pipe("mbr", "out", 95),
      pipe("mbr", "was", 5, "outer"),
      pipe("ana", "pre", 100, "inner"),
      pipe("ano", "ana", 50, "inner"),
      pipe("mbr", "aer", 300, "inner"),
      pipe("mbr", "pre", 150, "outer"),
    ],
  };
  return [
    frame(a2o, "A2O 高倍率内回流（初始乱序）", "缺氧池与好氧池位置倒置，300% 内回流与外回流在主链上形成多处交叉。", {
      focus: ["aer-ano", "sed-ana"],
    }),
    frame(a2o, "主干识别与回流分侧", "基于 Tarjan 强连通分量与进出水主干得分还原单调工艺顺序，区间图 2 着色将内回流与污泥回流分置主链两侧，交叉清零。", {
      viewport, focus: ["aer-ano", "sed-ana"],
    }),
    frame(aaoMbr, "AAO+MBR 四重回流（初始）", "预缺氧、厌氧、缺氧、好氧与 MBR 膜池之间存在四条相互重叠的回流管线。", {
      focus: ["ana-pre", "ano-ana", "mbr-aer", "mbr-pre"],
    }),
    frame(aaoMbr, "四重嵌套回流零交叉整理", "四条重叠回流按区间图 2 着色分置两侧，同侧拱弧端口按嵌套次序排布，总管线大幅缩短且无交叉、无遮挡。", {
      viewport, focus: ["ana-pre", "ano-ana", "mbr-aer", "mbr-pre"],
    }),
  ];
}

function sectionsAndDosing() {
  const dosing = {
    nodes: [
      node("in1", "高浓进水", 40, 40, "input"),
      node("in2", "低浓进水", 520, 40, "input"),
      node("scr1", "格栅 A", 280, 140),
      node("scr2", "格栅 B", 40, 140),
      node("primary", "初沉池", 180, 280),
      node("anoxic", "缺氧池", 360, 420, "asm1"),
      node("aerobic", "好氧池", 160, 560, "asm1"),
      node("clarifier", "二沉池", 360, 700, "tank", "沉淀分离"),
      node("filter", "深度滤池", 160, 840),
      node("out", "消毒排口", 260, 980, "output"),
      node("carbon", "碳源投加", 620, 40, "input"),
      node("naocl", "次氯酸钠投加", 780, 40, "input"),
      node("uf", "超滤膜池", 540, 280),
    ],
    edges: [
      pipe("in1", "scr1", 120),
      pipe("in2", "scr2", 80),
      pipe("scr1", "primary", 120),
      pipe("scr2", "primary", 80),
      pipe("primary", "anoxic", 150),
      pipe("primary", "filter", 50, "bypass"),
      pipe("anoxic", "aerobic", 160),
      pipe("aerobic", "clarifier", 160),
      pipe("clarifier", "filter", 140),
      pipe("clarifier", "uf", 20, "bypass"),
      pipe("uf", "out", 20, "bypass"),
      pipe("filter", "out", 190),
      pipe("carbon", "anoxic", 10, "dosing"),
      pipe("naocl", "out", 5, "dosing"),
    ],
  };
  const sectionSpecs = [
    ["预处理", "预处理", ["格栅", "沉砂", "调节", "提升"], "tank"],
    ["生化", "生化池", ["厌氧", "缺氧", "好氧", "二沉"], "asm1"],
    ["深度", "深度处理", ["混凝", "沉淀", "滤池", "消毒"], "tank"],
    ["回用", "膜回用", ["超滤", "反渗透", "产水", "回用"], "tank"],
  ];
  const mn = [], me = [];
  sectionSpecs.forEach(([prefix, detail, labels, midType], s) => {
    labels.forEach((label, k) => {
      const id = `s${s}_${k}`;
      const type = k === 0 ? "input" : k === labels.length - 1 ? "output" : midType;
      mn.push(node(id, label, s * 1100 + k * 240, 40, type, type === "tank" ? detail : kinds[type]));
      if (k > 0) me.push(pipe(`s${s}_${k - 1}`, id, 50));
    });
  });
  const multiSection = { nodes: mn, edges: me };
  const viewport = { width: 1200, height: 800 };
  return [
    frame(dosing, "远端侧向投加（初始）", "碳源投加与次氯酸钠投加位于画布顶部远端，与下游目标池之间拉出长折线并产生交叉。", {
      focus: ["carbon-anoxic", "naocl-out"],
    }),
    frame(dosing, "侧向投加就近收拢", "保持主干对齐的同时，孤立远端投加口局部收拢到目标池旁，消除交叉并将折点从 32 降至 7。", {
      viewport: { width: 1080, height: 620 }, focus: ["carbon-anoxic", "naocl-out"],
    }),
    frame(multiSection, "四个独立工段（初始横排）", "四条无直接水力连通的独立工段沿横向一字排开，画幅极宽。"),
    frame(multiSection, "多工段 4:3 二维架装", "packComponentLayouts 将独立工段在二维货架上组合排布，精准落入 4:3 画框且零折点、零交叉。", {
      viewport, aspects: ["4:3"],
    }),
    frame(multiSection, "多工段 1:1 方形架装", "切换目标画框为 1:1，四个工段自动重排为接近方形的紧凑网格。", {
      viewport, aspects: ["1:1"],
    }),
    frame(multiSection, "多工段纵向展开", "指定 direction: \"y\" 后，各工段沿纵向单列依次展开，无需额外折行。", {
      viewport, direction: "y",
    }),
  ];
}

// BSM2 + ADM1：计算模型把二沉池拆成 10 层、把消化池拆成 8 个计算节点，
// 浓缩和脱水只存成成对管线上的浓度系数。折叠视图先还原工艺单元再排布。
const foldKinds = { input: "进水", output: "出水", udm: "生化池", tank: "构筑物" };
const foldGroups = { main: "main", recycle: "recycle", side: "side", return: "return", sludge: "sludge", separator: "sludge", internal: "internal" };
function foldDetail(n) {
  if (n.type === "group") return n.data.kind === "column" ? "折叠列 · " + n.data.members.length + " 层" : "折叠簇 · " + n.data.members.length + " 个节点";
  if (n.type === "separator") return n.data.detail.split(" · ")[0];
  return foldKinds[n.type] ?? "构筑物";
}
function withDetails(graph) {
  return { ...graph, nodes: graph.nodes.map(n => ({ ...n, data: { ...n.data, detail: foldDetail(n) } })) };
}
function withGroups(graph, roles) {
  return { ...graph, edges: graph.edges.map(e => ({ ...e, data: { ...e.data, group: roles.get(e.id) ?? "internal" } })) };
}
function foldFrame(result, title, note, focus = []) {
  const graph = withDetails(withGroups(result.graph, new Map(result.graph.edges.map(e => [e.id, foldGroups[e.role]]))));
  const sizes = { nodes: result.sizes.nodes, labels: new Map() };
  return buildFrame({ graph, layout: result.layout, hydraulic: result.hydraulic, quality: result.quality }, graph, title, note, { sizes, focus });
}
function plantFold() {
  const { graph, bindings } = bsm2Adm1();
  const folded = arrangeFoldedFlowGraph(graph, { bindings });
  const expanded = arrangeFoldedFlowGraph(graph, { bindings, expanded: true });
  const roles = new Map(expanded.graph.edges.map(e => [e.id, foldGroups[e.role]]));
  const raw = withDetails(withGroups(graph, roles));
  const recycles = folded.graph.edges.filter(e => e.role === "recycle").map(e => e.id);
  return [
    frame(raw, "计算模型原图", "二沉池拆成 10 层，消化池拆成 8 个计算节点，节点之间还有 1e-18 m³/h 的排序管线。按画布原位置绘制。"),
    frame(raw, "按通用规则整理", "不折叠，直接分层整理全部 28 个节点。计算节点之间的排序管线也参与排布。", {
      viewport: { width: 1600, height: 900 },
    }),
    foldFrame(folded, "折叠成工艺单元", "10 层沉淀折成一列，ADM1 的计算节点折成一块，成对的浓缩系数补成两台固液分离。主水线拉直，内回流和污泥回流分走上下管廊，泥线排在下方。", recycles),
    foldFrame(expanded, "原位展开计算节点", "每个折叠组保持原位，展开成员。排序管线和传质线不参与布线，主水线与管廊次序不变。"),
  ];
}

export const scenes = [
  { id: "returns", name: "五池双回流", build: fiveTanks, unit: "m³/h",
    groups: { main: "主水线与排泥", inner: "混合液内回流", sludge: "污泥回流" } },
  { id: "collectors", name: "多支路回流", build: multipleReturns, unit: "m³/h",
    groups: { main: "主水线", inner: "混合液内回流", sludge: "污泥回流" } },
  { id: "turns", name: "相邻管线避让", build: adjacentPipes, unit: "m³/h", groups: { feed: "配水管", drain: "集水管" } },
  { id: "warehouse", name: "仓储宽窄布局", build: warehouse, unit: "件/h", groups: { regional: "中心仓配送", delivery: "区域仓配送" } },
  { id: "aspect", name: "方形画框优先", build: squareFrame, unit: "m³/h", groups: { main: "主水线", inner: "混合液内回流" } },
  { id: "frames", name: "多画框备选", build: frameAlternatives, unit: "m³/h", groups: { main: "主水线" } },
  { id: "multicycle", name: "多级嵌套回流", build: nestedRecycles, unit: "m³/h",
    groups: { main: "主水线", inner: "内回流", outer: "外回流与排泥" } },
  { id: "sections", name: "多工段与侧投加", build: sectionsAndDosing, unit: "m³/h",
    groups: { main: "主水线", dosing: "侧向投加", bypass: "旁路与超滤" } },
  { id: "plant", name: "全厂折叠视图", build: plantFold, unit: "m³/h",
    groups: { main: "主水线", recycle: "内回流与污泥回流", side: "侧向投加", sludge: "泥线", return: "上清液回流", internal: "计算节点连接" } },
];
