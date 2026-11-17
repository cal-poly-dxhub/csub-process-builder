// Step 6: draw the placed boxes and arrows as SVG. Shapes match docs/platform.drawio; colors are in style.css.

import { LINE, type Placed, type PlacedEdge, type PlacedNode } from "./layout.ts";

const NS = "http://www.w3.org/2000/svg";

function el<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number> = {}): SVGElementTagNameMap[K] {
  const node = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
  return node;
}

function shape(n: PlacedNode): SVGElement {
  const { x, y, width: w, height: h } = n;
  if (n.kind === "question") {
    const i = 18;
    const points = [[x + i, y], [x + w - i, y], [x + w, y + h / 2], [x + w - i, y + h], [x + i, y + h], [x, y + h / 2]];
    return el("polygon", { points: points.map((p) => p.join(",")).join(" ") });
  }
  if (n.kind === "start") return el("ellipse", { cx: x + w / 2, cy: y + h / 2, rx: w / 2, ry: h / 2 });
  return el("rect", { x, y, width: w, height: h, rx: 6 });
}

function lines(texts: string[], x: number, y: number, lineHeight: number, cls: string): SVGTextElement {
  const t = el("text", { x, y, class: cls });
  texts.forEach((line, i) => {
    const span = el("tspan", { x, dy: i === 0 ? 0 : lineHeight });
    span.textContent = line;
    t.append(span);
  });
  return t;
}

function drawNode(n: PlacedNode): SVGGElement {
  const cls = ["node", n.kind, n.end && "end", n.faded && "faded", n.error && "error"].filter(Boolean).join(" ");
  const g = el("g", { class: cls, "data-node": n.id });
  if (n.block !== undefined) g.setAttribute("data-block", String(n.block));
  g.append(shape(n));
  // First baseline so the block of lines sits in the middle of the box.
  const top = n.y + n.height / 2 - ((n.lines.length - 1) * LINE.box) / 2 + 4.5;
  g.append(lines(n.lines, n.x + n.width / 2, top, LINE.box, "box-text"));
  return g;
}

// A right-angled path with slightly rounded corners.
function route(points: { x: number; y: number }[]): string {
  if (points.length < 2) return "";
  const r = 6;
  let d = `M ${points[0].x} ${points[0].y}`;
  for (let i = 1; i < points.length - 1; i++) {
    const [a, b, c] = [points[i - 1], points[i], points[i + 1]];
    const inLen = Math.hypot(b.x - a.x, b.y - a.y);
    const outLen = Math.hypot(c.x - b.x, c.y - b.y);
    const k = Math.min(r, inLen / 2, outLen / 2);
    const p1 = { x: b.x - ((b.x - a.x) / inLen) * k, y: b.y - ((b.y - a.y) / inLen) * k };
    const p2 = { x: b.x + ((c.x - b.x) / outLen) * k, y: b.y + ((c.y - b.y) / outLen) * k };
    d += ` L ${p1.x} ${p1.y} Q ${b.x} ${b.y} ${p2.x} ${p2.y}`;
  }
  const last = points[points.length - 1];
  return `${d} L ${last.x} ${last.y}`;
}

function drawEdge(e: PlacedEdge): SVGGElement {
  const g = el("g", { class: ["edge", e.error && "error", e.checks && "checks"].filter(Boolean).join(" "), "data-edge": e.id });
  g.append(el("path", { d: route(e.points), "marker-end": `url(#${e.error ? "head-error" : "head"})` }));
  if (e.box && e.checks) {
    // A "9 checks" arrow: its label, with a chevron that says it opens.
    const { x, y, width, height } = e.box;
    g.append(el("rect", { x, y, width, height, rx: 3, class: "label-bg" }));
    const baseline = y + 4 + 11;
    g.append(lines(e.labelLines, x + 4, baseline, LINE.label, "label-text start"));
    g.append(chevron(x + width - 9, baseline - 4, "down"));
  } else if (e.box) {
    const { x, y, width, height } = e.box;
    g.append(el("rect", { x, y, width, height, rx: 3, class: "label-bg" }));
    const cx = x + width / 2;
    let baseline = y + 4 + 11;
    if (e.labelLines.length) {
      g.append(lines(e.labelLines, cx, baseline, LINE.label, "label-text"));
      baseline += e.labelLines.length * LINE.label;
    }
    if (e.formulaLines.length) g.append(lines(e.formulaLines, cx, baseline - 1, LINE.formula, "formula-text"));
  }
  return g;
}

function defs(): SVGDefsElement {
  const d = el("defs");
  for (const [id, cls] of [["head", "head"], ["head-error", "head error"]]) {
    const m = el("marker", { id, viewBox: "0 0 10 10", refX: 9, refY: 5, markerWidth: 7, markerHeight: 7, orient: "auto-start-reverse" });
    m.append(el("path", { d: "M 0 0 L 10 5 L 0 10 z", class: cls }));
    d.append(m);
  }
  return d;
}

function chevron(cx: number, cy: number, way: "down" | "up"): SVGPathElement {
  const tip = way === "down" ? 2 : -1.5;
  return el("path", { class: "chevron", d: `M ${cx - 3.5} ${cy - tip + 0.5} L ${cx} ${cy + tip} L ${cx + 3.5} ${cy - tip + 0.5}` });
}

// An open "9 checks" arrow's list, over everything else, unfolding from where its label is: the
// label in the same place, then each check's label and formula. A click on one opens it to edit.
function drawChecks(e: PlacedEdge): SVGGElement {
  const g = el("g", { class: ["edge checks open popout", e.error && "error"].filter(Boolean).join(" "), "data-edge": e.id });
  const pad = 8;
  const [x, y] = [e.box!.x + 4 - pad, e.box!.y + 4 - pad]; // so the label doesn't move
  const { width, height } = e.listSize!;
  g.append(el("rect", { x, y, width, height, rx: 6, class: "popout-bg" }));
  const left = x + pad;
  let baseline = y + pad + 11;
  g.append(lines(e.labelLines, left, baseline, LINE.label, "label-text start"));
  g.append(chevron(x + width - pad - 5, baseline - 4, "up"));
  baseline += e.labelLines.length * LINE.label;
  for (const c of e.checkLines!) {
    baseline += 6;
    const one = el("g", { class: ["check", c.error && "error"].filter(Boolean).join(" "), "data-path": JSON.stringify(c.path) });
    one.append(lines(c.labelLines, left, baseline, LINE.label, "label-text start"));
    baseline += c.labelLines.length * LINE.label;
    one.append(lines(c.formulaLines, left, baseline - 1, LINE.formula, "formula-text start"));
    baseline += c.formulaLines.length * LINE.formula;
    g.append(one);
  }
  return g;
}

// Draws into `root` (a <g> inside the page's <svg>), replacing what was there. `open` names the
// "9 checks" arrows whose lists show, on a layer above the boxes.
export function render(root: SVGGElement, placed: Placed, open: ReadonlySet<string> = new Set()): void {
  root.replaceChildren(defs());
  const edges = el("g", { class: "edges" });
  const nodes = el("g", { class: "nodes" });
  placed.edges.forEach((e) => edges.append(drawEdge(e)));
  placed.nodes.forEach((n) => nodes.append(drawNode(n)));
  root.append(edges, nodes, el("g", { class: "popouts" }));
  renderChecks(root, placed, open);
}

// Only the lists of checks, for one opened or folded. The boxes and arrows stay the same elements:
// drawn again after a zoom, their text would settle a little differently in some browsers.
export function renderChecks(root: SVGGElement, placed: Placed, open: ReadonlySet<string>): void {
  const layer = root.querySelector(".popouts");
  layer?.replaceChildren(...placed.edges.filter((e) => e.box && e.checkLines && open.has(e.id)).map(drawChecks));
}

