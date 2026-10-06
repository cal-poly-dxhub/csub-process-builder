// The demo page. Left: the process as JSON, picked from the catalog by process and version, and
// under it, while running, the run's details. Right: two tabs. Diagram draws the process; Run goes
// through it the way staff would. Edit the left and the right follows; click a box or a step and
// its JSON is selected.

import { json } from "@codemirror/lang-json";
import { lintGutter, setDiagnostics, type Diagnostic } from "@codemirror/lint";
import { basicSetup, EditorView } from "codemirror";
import { api, type Status, type Version, type VersionInfo } from "./api.ts";
import { check, type Problem } from "./check.ts";
import { renderDetails } from "./details.ts";
import { answer, back, run, type FileRef, type Line, type Run } from "./engine.ts";
import { canvasMeasure, layout, type Placed } from "./layout.ts";
import { toDiagram } from "./model.ts";
import { read, type Range, type Read } from "./read.ts";
import { render } from "./render.ts";
import { renderRun } from "./runview.ts";
import { sourceProblems, type Doc } from "./sources.ts";
import { TYPE_NAME, type BlockType, type Path } from "./types.ts";

const $ = <T extends Element>(sel: string) => document.querySelector(sel) as T;
const app = $<HTMLElement>("#app");
const svg = $<SVGSVGElement>("#diagram");
const viewport = $<SVGGElement>("#viewport");
const status = $<HTMLElement>("#status");
const where = $<HTMLElement>("#where");
const problemsBox = $<HTMLElement>("#problems");
const details = $<HTMLElement>("#details");
const runBox = $<HTMLElement>("#run");
const processPicker = $<HTMLSelectElement>("#process");
const versionPicker = $<HTMLSelectElement>("#version");
const statusPicker = $<HTMLSelectElement>("#vstatus");
const editedLabel = $<HTMLElement>("#edited");
const measure = canvasMeasure();

// What you typed and which tab you're on are kept in this browser. A run is not.
const store = {
  get(key: string): string | null {
    try { return localStorage.getItem(`blocks-demo:${key}`); } catch { return null; }
  },
  set(key: string, value: string) {
    try { localStorage.setItem(`blocks-demo:${key}`, value); } catch { /* private window: not kept */ }
  },
};

// The process open in the editor: the version it came from, its versions, its documents.
let processId = "";
let loaded: Version | null = null;
let versions: VersionInfo[] = [];
let docs: Doc[] = [];
let setting = false; // true while the page itself puts text in the editor

// Unsaved edits wait in this browser, one per process, until Save or Discard.
const edits = {
  get(id: string): { version: number; text: string } | null {
    try { return JSON.parse(store.get(`edit:${id}`) ?? "null"); } catch { return null; }
  },
  set(id: string, version: number, text: string) {
    store.set(`edit:${id}`, JSON.stringify({ version, text }));
  },
  clear(id: string) {
    try { localStorage.removeItem(`blocks-demo:edit:${id}`); } catch { /* not kept */ }
  },
};

let tab = store.get("tab") === "run" ? "run" : "diagram";
let last: { read: Read; placed: Placed } | null = null;
let fitNext = true;
let notebook: Line[] = [];
let current: Run | null = null;
const uploads = new Map<string, File>(); // the files people chose, by key; kept for this visit only

const view = new EditorView({
  parent: $("#editor"),
  doc: "",
  extensions: [
    basicSetup,
    json(),
    lintGutter(),
    EditorView.lineWrapping, // long text wraps, so jumping to a selection never scrolls sideways
    EditorView.updateListener.of((u) => {
      if (u.docChanged) {
        if (!setting && loaded) {
          const text = u.state.doc.toString();
          if (text === loaded.json) edits.clear(processId);
          else edits.set(processId, loaded.version, text);
        }
        showEdited();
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
    // Broken JSON: nothing new to draw or run. Keep the last of both, faded.
    app.classList.add("stale");
    show(r.syntax.map((s) => ({ message: s.message, level: "error" as const, range: s.range })), "Broken JSON: fix it to redraw");
    return;
  }

  const problems = [...check(r.value), ...sourceProblems(r.value, docs)];
  let placed: Placed;
  try {
    placed = await layout(toDiagram(r.value, problems), measure);
  } catch (err) {
    show(problems.map((p) => ({ ...p, range: r.rangeOf(p.path) })), `Couldn't lay out the diagram: ${(err as Error).message}`);
    return;
  }
  if (mine !== seq) return; // a newer edit is already on its way

  render(viewport, placed);
  app.classList.remove("stale");
  last = { read: r, placed };
  if (fitNext && tab === "diagram") {
    fit();
    fitNext = false;
  }
  const blocks = Array.isArray((r.value as { blocks?: unknown })?.blocks) ? (r.value as { blocks: unknown[] }).blocks.length : 0;
  const errors = problems.filter((p) => p.level === "error").length;
  const warnings = problems.length - errors;
  const summary = [`${blocks} blocks`, errors && `${errors} error${errors > 1 ? "s" : ""}`, warnings && `${warnings} warning${warnings > 1 ? "s" : ""}`];
  show(problems.map((p) => ({ ...p, range: r.rangeOf(p.path) })), summary.filter(Boolean).join(", "), errors > 0);
  refreshRun();
  followCursor();
}

// Replay the notebook against the process as it is now, and redraw everything that shows the run.
function refreshRun() {
  if (!last) return;
  const process = last.read.value;
  current = run(process, notebook);
  renderRun(runBox, current, {
    question: (block, value) => act(answer(notebook, current!, { block, answer: value })),
    fields: (block, values) => act(answer(notebook, current!, { block, answer: values })),
    draft: (block, draft) => act(answer(notebook, current!, { block, draft })),
    fail: (block) => act(answer(notebook, current!, { block, failed: true })),
    restart: () => act([]),
    select: (path) => select(last!.read.rangeOf(path)),
    fileUrl: (name) => {
      const doc = docs.find((d) => d.name === name);
      return doc ? api.docUrl(processId, doc) : undefined;
    },
    upload: (file): FileRef => {
      const key = crypto.randomUUID();
      uploads.set(key, file);
      return { file: file.name, size: file.size, type: file.type, key };
    },
  });
  renderDetails(details, process, current, notebook);
  ($("#back") as HTMLButtonElement).disabled = current.used === 0;
  where.textContent = describe(current);
  highlightPath();
}

function act(next: Line[]) {
  notebook = next;
  refreshRun();
}

function describe(r: Run): string {
  const at = r.at;
  if (at.kind === "stopped") return "Stopped";
  if (at.kind === "end") return "Done";
  const b = (last?.read.value as { blocks?: { type?: string; title?: string }[] })?.blocks?.[at.index];
  const name = b?.type && b.type in TYPE_NAME ? TYPE_NAME[b.type as BlockType] : "";
  return `Waiting at ${name}: ${b?.title ?? at.block}`;
}

// On the diagram, the run so far: the arrows taken, and the box it's at. The rest fades.
function highlightPath() {
  viewport.querySelectorAll(".visited, .current, .taken").forEach((n) => n.classList.remove("visited", "current", "taken"));
  const running = !!current && (tab === "run" || notebook.length > 0);
  svg.classList.toggle("running", running);
  if (!running || !current || !last) return;
  const blocks = (last.read.value as { blocks?: { id?: unknown }[] })?.blocks ?? [];
  const node = (id: string) => (id === "start" ? "start" : `b${blocks.findIndex((b) => b?.id === id)}`);
  viewport.querySelector('.node[data-node="start"]')?.classList.add("visited");
  for (const [from, to] of current.taken) {
    viewport.querySelector(`.node[data-node="${node(to)}"]`)?.classList.add("visited");
    for (const e of last.placed.edges) {
      if (e.from === node(from) && e.to === node(to)) viewport.querySelector(`.edge[data-edge="${e.id}"]`)?.classList.add("taken");
    }
  }
  const at = current.at;
  if ("block" in at && at.block) viewport.querySelector(`.node[data-node="${node(at.block)}"]`)?.classList.add("current");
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

// Clicking a step in the run selects its block's JSON too, unless you clicked something in it.
runBox.addEventListener("click", (e) => {
  const target = e.target as Element;
  if (!last || target.closest("a, button, input, select, textarea, label, form")) return;
  const step = target.closest("[data-block]");
  if (step) select(last.read.blocks[Number(step.getAttribute("data-block"))]);
});

// Pan by dragging, zoom with the wheel or a pinch. Kept across redraws.
const t = { k: 1, x: 0, y: 0 };
const apply = () => viewport.setAttribute("transform", `translate(${t.x} ${t.y}) scale(${t.k})`);

function fit() {
  if (!last) return;
  const { width, height } = last.placed;
  const box = svg.getBoundingClientRect();
  if (!box.width || !box.height) return;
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

// Tabs. The run's details show under the editor only on the Run tab.
function setTab(next: string) {
  tab = next;
  store.set("tab", tab);
  app.classList.toggle("tab-run", tab === "run");
  app.classList.toggle("tab-diagram", tab === "diagram");
  details.hidden = tab !== "run";
  document.querySelectorAll(".tab").forEach((b) => b.classList.toggle("on", b.getAttribute("data-tab") === tab));
  if (tab === "diagram" && fitNext) {
    fit();
    fitNext = false;
  }
  highlightPath();
}
document.querySelectorAll(".tab").forEach((b) => b.addEventListener("click", () => setTab(b.getAttribute("data-tab")!)));

// The catalog: which process and version is open, saving, going back, status.

function setText(text: string) {
  setting = true;
  view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } });
  setting = false;
}

function edited(): boolean {
  return !!loaded && view.state.doc.toString() !== loaded.json;
}

function showEdited() {
  const latest = versions[0]?.version ?? 0;
  const on = edited();
  editedLabel.textContent = on ? `Unsaved changes to v${loaded?.version}` : "";
  ($("#save") as HTMLButtonElement).textContent = `Save as v${latest + 1}`;
  ($("#save") as HTMLButtonElement).disabled = !on && loaded?.version === latest;
  ($("#discard") as HTMLButtonElement).disabled = !on;
}

function fail(e: unknown) {
  status.textContent = (e as Error).message;
  status.classList.add("bad");
}

async function refreshVersions() {
  versions = await api.versions(processId);
  versionPicker.replaceChildren(
    ...versions.map((v) => new Option(`v${v.version} · ${v.status} · ${v.note}`, String(v.version), false, v.version === loaded?.version)),
  );
  statusPicker.value = loaded?.status ?? "draft";
  showEdited();
}

async function refreshProcesses(select = processId) {
  const list = await api.list();
  processPicker.replaceChildren(...list.map((p) => new Option(p.title, p.id, false, p.id === select)));
}

// Open a process at a version (its latest by default). An unsaved edit of that version comes back.
async function open(id: string, version?: number) {
  if (id !== processId) notebook = [];
  processId = id;
  store.set("process", id);
  versions = await api.versions(id);
  loaded = await api.get(id, version ?? versions[0].version);
  docs = await api.docs(id);
  const edit = edits.get(id);
  setText(edit && edit.version === loaded.version ? edit.text : loaded.json);
  fitNext = true;
  await refreshVersions();
  update();
}

processPicker.addEventListener("change", () => open(processPicker.value).catch(fail));

versionPicker.addEventListener("change", () => {
  if (edited() && !confirm(`Discard your unsaved changes to v${loaded?.version}?`)) {
    versionPicker.value = String(loaded?.version);
    return;
  }
  edits.clear(processId);
  open(processId, Number(versionPicker.value)).catch(fail);
});

// Save makes a new version from what's in the editor. Saving an old version unchanged brings it back.
$("#save").addEventListener("click", async () => {
  if (!loaded) return;
  try {
    const latest = versions[0].version;
    const note = edited() ? "Saved from the editor" : `Brought back v${loaded.version}`;
    loaded = await api.save(processId, view.state.doc.toString(), note);
    edits.clear(processId);
    await refreshProcesses();
    await refreshVersions();
    status.textContent = `Saved v${loaded.version} (was v${latest})`;
  } catch (e) {
    fail(e);
  }
});

$("#discard").addEventListener("click", () => {
  if (!loaded) return;
  edits.clear(processId);
  setText(loaded.json);
});

statusPicker.addEventListener("change", async () => {
  if (!loaded) return;
  try {
    await api.setStatus(processId, loaded.version, statusPicker.value as Status);
    loaded = { ...loaded, status: statusPicker.value as Status };
    await refreshVersions();
  } catch (e) {
    fail(e);
  }
});

$("#new").addEventListener("click", async () => {
  const name = prompt("Name of the new process, like \"Travel claim\"");
  if (!name?.trim()) return;
  try {
    const v = await api.create(name);
    await refreshProcesses(v.id);
    await open(v.id);
  } catch (e) {
    fail(e);
  }
});

$("#fit").addEventListener("click", fit);
$("#back").addEventListener("click", () => current && act(back(notebook, current)));
$("#restart").addEventListener("click", () => act([]));
window.addEventListener("resize", () => tab === "diagram" && fit());

setTab(tab);
(async () => {
  try {
    const [where, list] = await Promise.all([api.status(), api.list()]);
    const label = $<HTMLElement>("#catalog-where");
    label.textContent = where.catalog.startsWith("DynamoDB") ? "Catalog: DynamoDB" : "Catalog: local file";
    label.title = `${where.catalog}. AI model: ${where.model}`;
    const first = list.find((p) => p.id === store.get("process")) ?? list[0];
    if (!first) return fail(new Error("The catalog is empty"));
    await refreshProcesses(first.id);
    await open(first.id);
  } catch (e) {
    fail(e);
  }
})();
