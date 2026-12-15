import { scenes } from "./scenes.js";
import { makeDiagram, svg } from "./diagram.js";

const get = id => document.getElementById(id);
const viewport = get("viewport"), diagram = get("diagram");
const zooms = [1, 1.5, 2, 3, 4, 6, 8, 12];
let box, zoom = 1, group = null;
const narrow = matchMedia("(max-width: 640px)");
const workspace = document.querySelector(".workspace");

function syncCamera() {
  if (!box) return;
  const matrix = diagram.getScreenCTM(), r = viewport.getBoundingClientRect();
  if (!matrix?.a) return;
  const pitch = 20 * matrix.a;
  workspace.style.setProperty("--pitch", pitch + "px");
  workspace.style.setProperty("--dot", matrix.a / 2 + "px");
  workspace.style.setProperty("--grid-x", (matrix.e % pitch) + "px");
  workspace.style.setProperty("--grid-y", ((matrix.f + window.scrollY) % pitch) + "px");
  get("overview").hidden = zoom === 1;
  if (!narrow.matches || zoom === 1) return;
  get("mini").setAttribute("viewBox", box.join(" "));
  const [x, y, w, h] = box, left = Math.max(x, (r.left - matrix.e) / matrix.a), top = Math.max(y, (r.top - matrix.f) / matrix.a);
  const right = Math.min(x + w, (r.right - matrix.e) / matrix.a), bottom = Math.min(y + h, (r.bottom - matrix.f) / matrix.a);
  const rect = get("mini-window");
  for (const [key, value] of Object.entries({ x: left, y: top, width: right - left, height: bottom - top })) rect.setAttribute(key, value);
}
viewport.addEventListener("scroll", syncCamera, { passive: true });

function sizeDiagram(region = box) {
  if (!region) return;
  box = region;
  const w = viewport.clientWidth, h = viewport.clientHeight;
  const scale = Math.min(w / box[2], h / box[3]) * zoom;
  diagram.style.width = Math.max(w, Math.round(scale * box[2])) + "px";
  diagram.style.height = Math.max(h, Math.round(scale * box[3])) + "px";
  diagram.toggleAttribute("data-overview", scale < .55);
  syncCamera();
}
function setZoom(next, anchor) {
  const { left, top, width, height } = viewport.getBoundingClientRect();
  const x = anchor ? anchor.clientX - left : width / 2, y = anchor ? anchor.clientY - top : height / 2;
  const rx = (viewport.scrollLeft + x) / (diagram.clientWidth || 1), ry = (viewport.scrollTop + y) / (diagram.clientHeight || 1);
  zoom = next;
  sizeDiagram();
  viewport.scrollLeft = zoom === 1 ? 0 : rx * diagram.clientWidth - x;
  viewport.scrollTop = zoom === 1 ? 0 : ry * diagram.clientHeight - y;
  viewport.classList.toggle("enlarged", zoom > 1);
  get("zoom-in").disabled = zoom === zooms.at(-1);
  get("zoom-out").disabled = zoom === 1;
}
function bump(amount, event) {
  const next = zooms[zooms.indexOf(zoom) + amount];
  if (next) setZoom(next, event);
}
get("zoom-in").onclick = () => bump(1);
get("zoom-out").onclick = () => bump(-1);
get("fit").onclick = get("overview").onclick = () => setZoom(1);
function openCamera(frame) {
  if (!narrow.matches) return;
  const fit = Math.min(viewport.clientWidth / box[2], viewport.clientHeight / box[3]);
  const next = zooms.find(z => z * fit >= .75) ?? zooms.at(-1);
  setZoom(next);
  const inlet = frame.nodes[0], m = diagram.getScreenCTM(), r = viewport.getBoundingClientRect();
  viewport.scrollLeft += m.e + m.a * (inlet.x + inlet.width / 2) - r.left - r.width / 2;
  viewport.scrollTop += m.f + m.a * (inlet.y + inlet.height / 2) - r.top - r.height / 2;
  syncCamera();
}
viewport.addEventListener("dblclick", e => { e.preventDefault(); bump(1, e); });
new ResizeObserver(() => sizeDiagram()).observe(viewport);

let drag, suppressClick = false;
viewport.addEventListener("pointerdown", e => {
  suppressClick = false;
  if (zoom > 1 && e.pointerType === "mouse" && e.button === 0) {
    drag = { id: e.pointerId, x: e.clientX, y: e.clientY, left: viewport.scrollLeft, top: viewport.scrollTop };
  }
});
viewport.addEventListener("pointermove", e => {
  if (!drag || e.pointerId !== drag.id) return;
  const dx = drag.x - e.clientX, dy = drag.y - e.clientY;
  if (!suppressClick && Math.hypot(dx, dy) < 5) return;
  if (!suppressClick) {
    viewport.setPointerCapture(e.pointerId);
    viewport.classList.add("dragging"); suppressClick = true;
  }
  viewport.scrollLeft = drag.left + dx; viewport.scrollTop = drag.top + dy;
});
function release() { drag = null; viewport.classList.remove("dragging"); }
viewport.addEventListener("lostpointercapture", release);
window.addEventListener("pointerup", release);
window.addEventListener("pointercancel", release);
viewport.addEventListener("click", e => {
  if (suppressClick) { e.stopPropagation(); suppressClick = false; }
}, true);

const icons = {
  returns: "M3 13h18M6 10V5h12v5M18 16v4H6v-4M2 11l2 2-2 2",
  collectors: "M2 12h3m14 0h3M5 12V6h14v12H5v-6m3-3 3-3-3-3m8 12-3 3 3 3",
  turns: "M3 5h7v9h10M3 10h3v9h14m-3-7 3 2-3 2",
  warehouse: "M12 5v14m-7-9h14M5 10V6H2m3 4v8H2m17-8V6h3m-3 4v8h3",
  aspect: "M4 4h16v16H4zM8 9h8v3H8v3h8",
  frames: "M3 6h11v12H3zM14 9h7v9h-7",
  multicycle: "M3 12h18M7 9V5h10v4m-2 0 2-2M7 15v4h10v-4m-8 4-2-2",
  sections: "M3 4h8v7H3zM13 4h8v7h-8zM3 13h8v7H3zM13 13h8v7h-8z",
  plant: "M2 9h20M5 6v6m4-6v6m4-6v6M17 5h4v8h-4zM4 16h7v4H4zm7 2h6",
};
function syncLegend() {
  for (const b of get("legend").children) b.setAttribute("aria-pressed", String(group === b.dataset.group));
}
const drawing = makeDiagram(diagram, sizeDiagram, () => { group = null; syncLegend(); });
const cache = new Map();
let scene, frames, index = 0, playing = false, timer;

function player() {
  get("previous").disabled = index === 0;
  get("next").disabled = index === frames.length - 1;
  get("play-label").textContent = playing ? "暂停" : index === frames.length - 1 ? "重播" : "播放";
  get("play").toggleAttribute("data-playing", playing);
}
function stop() {
  clearTimeout(timer); playing = false;
  if (frames) player();
}
function show(next, animate) {
  index = next;
  const frame = frames[index];
  get("step-count").textContent = (index + 1) + " / " + frames.length;
  get("step-title").textContent = frame.title;
  get("step-note").textContent = frame.note;
  get("diagram-title").textContent = scene.name + " · " + frame.title;
  get("diagram-desc").textContent = frame.note;
  get("model-count").textContent = frame.nodes.length + " 节点 · " + frame.edges.length + " 连线";
  for (const k of ["crossings", "overlaps", "obstructions", "bends"]) get(k).textContent = frame.quality[k];
  const { width, height } = frame.quality;
  get("ratio").textContent = height > 0 ? (width / height).toFixed(2) : "—";
  [...get("timeline").children].forEach((b, i) => {
    if (i === index) b.setAttribute("aria-current", "step"); else b.removeAttribute("aria-current");
    b.classList.toggle("done", i < index);
  });
  const present = new Set(frame.edges.map(e => e.group));
  if (group && !present.has(group)) { group = null; drawing.setFilter(null); }
  for (const b of get("legend").children) b.disabled = !present.has(b.dataset.group);
  syncLegend(); drawing.render(frame, scene.unit, animate); player();
}
function manual(next) { stop(); show(next, true); }
function selectScene(selected) {
  stop();
  scene = selected;
  if (!cache.has(scene.id)) cache.set(scene.id, scene.build());
  frames = cache.get(scene.id);
  for (const b of get("scenes").children) b.setAttribute("aria-pressed", String(b.dataset.scene === scene.id));
  get("scene-name").textContent = scene.name;
  group = null; drawing.setFilter(null);
  get("legend").replaceChildren(...Object.entries(scene.groups).map(([key, text]) => {
    const b = document.createElement("button");
    b.type = "button"; b.textContent = text; b.dataset.group = key;
    b.title = "高亮" + text;
    b.onclick = () => { group = group === key ? null : key; drawing.setFilter(group); syncLegend(); };
    return b;
  }));
  get("timeline").replaceChildren(...frames.map((f, i) => {
    const b = document.createElement("button");
    b.type = "button"; b.setAttribute("aria-label", "步骤 " + (i + 1) + "，" + f.title);
    b.title = f.title; b.onclick = () => manual(i); return b;
  }));
  setZoom(1); show(0, false); openCamera(frames[0]);
}
get("previous").onclick = () => manual(index - 1);
get("next").onclick = () => manual(index + 1);
get("play").onclick = () => {
  if (playing) { stop(); return; }
  if (index === frames.length - 1) show(0, true);
  playing = true; player();
  function advance() {
    show(index + 1, true);
    if (index === frames.length - 1) stop(); else timer = setTimeout(advance, 3500);
  }
  timer = setTimeout(advance, 3500);
};

const sceneToggle = get("scene-toggle"), scenePanel = get("scene-panel");
function sceneMenu(open) {
  scenePanel.hidden = !open; sceneToggle.setAttribute("aria-expanded", String(open));
  if (open) scenePanel.querySelector('[aria-pressed="true"]')?.focus();
}
sceneToggle.onclick = () => sceneMenu(scenePanel.hidden);
scenePanel.addEventListener("keydown", e => {
  const options = [...get("scenes").children], i = options.indexOf(document.activeElement);
  if (i < 0 || !["ArrowUp", "ArrowDown", "Home", "End"].includes(e.key)) return;
  e.preventDefault();
  const next = e.key === "Home" ? 0 : e.key === "End" ? options.length - 1 : (i + (e.key === "ArrowUp" ? -1 : 1) + options.length) % options.length;
  options[next].focus();
});
document.addEventListener("pointerdown", e => {
  if (!scenePanel.hidden && !scenePanel.contains(e.target) && !sceneToggle.contains(e.target)) sceneMenu(false);
});
document.addEventListener("focusin", e => {
  if (!scenePanel.hidden && !scenePanel.contains(e.target) && !sceneToggle.contains(e.target)) sceneMenu(false);
});
document.addEventListener("keydown", e => {
  if (e.key === "Escape" && !scenePanel.hidden) { sceneMenu(false); sceneToggle.focus(); }
  else if (e.key === "Escape" && viewport.contains(e.target)) {
    group = null; drawing.setFilter(null); syncLegend();
  }
});
function stats(open) { get("stats").hidden = !open; get("count-toggle").setAttribute("aria-expanded", String(open)); }
stats(!narrow.matches);
get("count-toggle").onclick = () => stats(get("stats").hidden);

function fromHash() { return scenes.find(s => s.id === location.hash.slice(1)) ?? scenes[0]; }
window.addEventListener("hashchange", () => selectScene(fromHash()));
document.addEventListener("visibilitychange", () => { if (document.hidden) stop(); });
try {
  for (const s of scenes) {
    const b = document.createElement("button"), icon = svg("svg", { viewBox: "0 0 24 24", "aria-hidden": "true", class: "scene-icon" });
    icon.append(svg("path", { d: icons[s.id] }));
    b.type = "button"; b.dataset.scene = s.id; b.append(icon, s.name);
    b.onclick = () => {
      sceneMenu(false); sceneToggle.focus();
      if (scene.id !== s.id) location.hash = s.id;
    };
    get("scenes").append(b);
  }
  selectScene(fromHash());
} catch (e) {
  get("error").hidden = false;
  get("error").textContent = "演示加载失败。请在支持原生 JavaScript 模块和 Map.groupBy 的浏览器中，通过 HTTP 或 HTTPS 打开。";
  console.error(e);
}
