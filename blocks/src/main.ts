// The demo page: JSON on the left, the diagram on the right. Edit the left and the right redraws;
// click a box on the right and its JSON is selected on the left.

import { json } from "@codemirror/lang-json";
import { lintGutter, setDiagnostics, type Diagnostic } from "@codemirror/lint";
import { basicSetup, EditorView } from "codemirror";
import hospitality from "../examples/hospitality.json?raw";
import studentHire from "../examples/student-hire.json?raw";
import { check, type Problem } from "./check";
import { canvasMeasure, layout, type Placed } from "./layout";
import { toDiagram } from "./model";
import { read, type Range, type Read } from "./read";
import { render } from "./render";
import type { Path } from "./types";

const EXAMPLES: Record<string, { name: string; text: string }> = {
  "student-hire": { name: "Hire a student assistant", text: studentHire },
  hospitality: { name: "Food for a department event", text: hospitality },
};

const $ = <T extends Element>(sel: string) => document.querySelector(sel) as T;
const svg = $<SVGSVGElement>("#diagram");
const viewport = $<SVGGElement>("#viewport");
const status = $<HTMLElement>("#status");
const problemsBox = $<HTMLElement>("#problems");
const picker = $<HTMLSelectElement>("#example");
const measure = canvasMeasure();

// What you typed is kept per example, in this browser only.
const store = {
  get(key: string): string | null {
    try { return localStorage.getItem(`blocks-demo:${key}`); } catch { return null; }
  },
  set(key: string, value: string) {
    try { localStorage.setItem(`blocks-demo:${key}`, value); } catch { /* private window: not kept */ }
  },
};

let example = store.get("example") ?? "student-hire";
if (!EXAMPLES[example]) example = "student-hire";
for (const [key, ex] of Object.entries(EXAMPLES)) picker.append(new Option(ex.name, key, false, key === example));

let last: { read: Read; placed: Placed } | null = null;
let fitNext = true;

const view = new EditorView({
  parent: $("#editor"),
  doc: store.get(`text:${example}`) ?? EXAMPLES[example].text,
  extensions: [
    basicSetup,
    json(),
    lintGutter(),
    EditorView.updateListener.of((u) => {
      if (u.docChanged) {
        store.set(`text:${example}`, u.state.doc.toString());
        schedule();
      }
      if (u.selectionSet) followCursor();
    }),
  ],
});

// Redraw after a short pause in typing.
let timer = 0;
function schedule() {
  clearTimeout(timer);
  timer = window.setTimeout(update, 300);
}

let seq = 0;
async function update() {
  const mine = ++seq;
  const text = view.state.doc.toString();
  const r = read(text);

  if (r.syntax.length) {
    // Broken JSON: nothing new to draw. Keep the last diagram, faded.
    svg.classList.add("stale");
    show(r.syntax.map((s) => ({ message: s.message, level: "error" as const, range: s.range })), "Broken JSON: fix it to redraw");
    return;
  }

  const problems = check(r.value);
  const located = problems.map((p) => ({ ...p, range: r.rangeOf(p.path) }));
  let placed: Placed;
  try {
    placed = await layout(toDiagram(r.value, problems), measure);
  } catch (err) {
    show(located, `Couldn't lay out the diagram: ${(err as Error).message}`);
    return;
  }
  if (mine !== seq) return; // a newer edit is already on its way

  render(viewport, placed);
  svg.classList.remove("stale");
  last = { read: r, placed };
  if (fitNext) {
    fit();
    fitNext = false;
  }
  const blocks = Array.isArray((r.value as { blocks?: unknown })?.blocks) ? (r.value as { blocks: unknown[] }).blocks.length : 0;
  const errors = problems.filter((p) => p.level === "error").length;
  const warnings = problems.length - errors;
  const summary = [`${blocks} blocks`, errors && `${errors} error${errors > 1 ? "s" : ""}`, warnings && `${warnings} warning${warnings > 1 ? "s" : ""}`];
  show(located, summary.filter(Boolean).join(", "), errors > 0);
  followCursor();
}

// Problems: underlined in the editor and listed under it. Click one to go there.
function show(list: { message: string; level: Problem["level"]; range: Range }[], summary: string, bad = list.some((p) => p.level === "error")) {
  const diagnostics: Diagnostic[] = list.map((p) => ({ from: p.range.from, to: p.range.to, severity: p.level, message: p.message }));
  view.dispatch(setDiagnostics(view.state, diagnostics));
  status.textContent = summary;
  status.classList.toggle("bad", bad);
  problemsBox.replaceChildren(
    ...list.map((p) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = p.level;
      b.textContent = p.message;
      b.addEventListener("click", () => select(p.range));
      return b;
    }),
  );
}

function select(range: Range) {
  view.dispatch({
    selection: { anchor: range.from, head: range.to },
    effects: EditorView.scrollIntoView(range.from, { y: "center" }),
  });
  view.focus();
}

// The box for the block the cursor is in gets a blue outline.
function followCursor() {
  if (!last) return;
  const head = view.state.selection.main.head;
  const i = last.read.blocks.findIndex((r) => r.from <= head && head <= r.to);
  viewport.querySelectorAll(".node.active").forEach((n) => n.classList.remove("active"));
  if (i >= 0) viewport.querySelector(`.node[data-block="${i}"]`)?.classList.add("active");
}

// Click a box or an arrow to select its JSON.
function clicked(target: Element) {
  if (!last) return;
  const node = target.closest(".node");
  if (node) {
    const block = node.getAttribute("data-block");
    if (block !== null) return select(last.read.blocks[Number(block)]);
    const id = node.getAttribute("data-node");
    // The title oval selects "start"; a missing box selects the first arrow pointing at it.
    const edge = id === "start" ? undefined : last.placed.edges.find((e) => e.to === id);
    const path: Path | undefined = id === "start" ? ["start"] : edge?.path;
    if (path) return select(last.read.rangeOf(path));
  }
  const edge = target.closest(".edge");
  if (edge) {
    const e = last.placed.edges.find((x) => x.id === edge.getAttribute("data-edge"));
    if (e) select(last.read.rangeOf(e.path));
  }
}

// Pan by dragging, zoom with the wheel or a pinch. Kept across redraws.
const t = { k: 1, x: 0, y: 0 };
const apply = () => viewport.setAttribute("transform", `translate(${t.x} ${t.y}) scale(${t.k})`);

function fit() {
  if (!last) return;
  const { width, height } = last.placed;
  const box = svg.getBoundingClientRect();
  t.k = Math.min(1.2, (box.width - 24) / width, (box.height - 24) / height);
  t.x = (box.width - width * t.k) / 2;
  t.y = Math.max(12, (box.height - height * t.k) / 2);
  apply();
}

svg.addEventListener(
  "wheel",
  (e) => {
    e.preventDefault();
    const box = svg.getBoundingClientRect();
    const px = e.clientX - box.left;
    const py = e.clientY - box.top;
    const k = Math.min(4, Math.max(0.15, t.k * Math.exp(-e.deltaY * 0.0015)));
    t.x = px - ((px - t.x) * k) / t.k;
    t.y = py - ((py - t.y) * k) / t.k;
    t.k = k;
    apply();
  },
  { passive: false },
);

let drag: { x: number; y: number; moved: boolean } | null = null;
svg.addEventListener("pointerdown", (e) => {
  drag = { x: e.clientX, y: e.clientY, moved: false };
  svg.setPointerCapture(e.pointerId);
});
svg.addEventListener("pointermove", (e) => {
  if (!drag) return;
  const dx = e.clientX - drag.x;
  const dy = e.clientY - drag.y;
  if (!drag.moved && Math.hypot(dx, dy) < 4) return;
  drag.moved = true;
  svg.classList.add("panning");
  t.x += dx;
  t.y += dy;
  drag.x = e.clientX;
  drag.y = e.clientY;
  apply();
});
svg.addEventListener("pointerup", (e) => {
  const wasClick = drag && !drag.moved;
  drag = null;
  svg.classList.remove("panning");
  if (wasClick) {
    const target = document.elementFromPoint(e.clientX, e.clientY);
    if (target) clicked(target);
  }
});

function load(key: string, text: string) {
  example = key;
  store.set("example", key);
  fitNext = true;
  view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } });
}

picker.addEventListener("change", () => load(picker.value, store.get(`text:${picker.value}`) ?? EXAMPLES[picker.value].text));
$("#reset").addEventListener("click", () => load(example, EXAMPLES[example].text));
$("#fit").addEventListener("click", fit);
window.addEventListener("resize", fit);

update();
