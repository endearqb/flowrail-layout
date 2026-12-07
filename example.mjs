import { arrangeFlowGraph } from "./index.js";

const graph = {
  nodes: [
    { id: "south", type: "input", position: { x: 0, y: 240 }, data: { label: "南线进水" } },
    { id: "north", type: "input", position: { x: 0, y: 0 }, data: { label: "北线进水" } },
    { id: "mix", type: "tank", position: { x: 320, y: 120 }, data: { label: "混合池" } },
    { id: "out", type: "output", position: { x: 660, y: 120 }, data: { label: "出水" } },
  ],
  edges: [
    { id: "south-mix", source: "south", target: "mix", data: { flow_rate: 5 } },
    { id: "north-mix", source: "north", target: "mix", data: { flow_rate: 15 } },
    { id: "mix-out", source: "mix", target: "out", data: { flow_rate: 20 } },
    { id: "interface", source: "out", target: "mix", data: { kind: "transfer" } },
  ],
};

const { graph: arranged, layout, hydraulic, transfer } = arrangeFlowGraph(graph);
console.log(JSON.stringify({
  nodes: arranged.nodes.map(n => ({ id: n.id, position: layout.positions.get(n.id) ?? n.position })),
  hydraulic: Array.from(hydraulic, ([id, drawing]) => ({ id, ...layout.routes.get(id), ...drawing })),
  transfer: Array.from(transfer, ([id, route]) => ({ id, ...route })),
}, null, 2));
