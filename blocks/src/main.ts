// The page. Two screens. Build: the AI on the left, for the process picked by name and version;
// on the right, Diagram draws the process (click a box to edit its text) and Run goes through it the
// way staff would. Processes: the published processes, to pick one and go through it.
//
// The process's JSON is the page's one copy of it, kept in an editor that shows only with ?json in
// the address, for developers: there, clicking a box selects its JSON too, and the run's details
// show under it.

import { json } from "@codemirror/lang-json";
import { lintGutter, setDiagnostics, type Diagnostic } from "@codemirror/lint";
import { Compartment } from "@codemirror/state";
import { basicSetup, EditorView } from "codemirror";
import { modify } from "jsonc-parser";
import { clock, renderAi, splitSummary, DEFAULT_REQUEST, type AiState } from "./aiview.ts";
import { api, type Process, type Version, type VersionInfo } from "./api.ts";
import { check, type Problem } from "./check.ts";
import { samplesGetter } from "./demo.ts";
import { renderDetails } from "./details.ts";
import { answer, back, run, type FileRef, type Line, type Run } from "./engine.ts";
import { blockIndex, problemList, problemsFor, renderInspector, type Target } from "./inspector.ts";
import { canvasMeasure, layout, type Placed } from "./layout.ts";
import { mountLibrary } from "./library.ts";
import { toDiagram } from "./model.ts";
import { read, type Range, type Read } from "./read.ts";
import { render } from "./render.ts";
import { renderRun } from "./runview.ts";
import { sourceProblems, type Doc } from "./sources.ts";
import { TYPE_NAME, type BlockType } from "./types.ts";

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
const editedLabel = $<HTMLElement>("#edited");
const inspector = $<HTMLElement>("#inspector");
const measure = canvasMeasure();
const jsonMode = new URLSearchParams(location.search).has("json");
app.classList.toggle("json-mode", jsonMode);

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
let proc: Process | null = null; // the open process's list entry: newest and published version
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
let last: { read: Read; placed: Placed; problems: Problem[] } | null = null;
let fitNext = true;
let notebook: Line[] = [];
let current: Run | null = null;
const uploads = new Map<string, File>(); // the files people chose, by key; kept for this visit only

const editable = new Compartment(); // off while the AI is editing
const view = new EditorView({
  parent: $("#editor"),
  doc: "",
  extensions: [
    basicSetup,
    json(),
    lintGutter(),
    editable.of(EditorView.editable.of(true)),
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
  last = { read: r, placed, problems };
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
  if (inspected) (text === inspectedText ? refreshInspectorProblems() : drawInspector());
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
    samples: demoSamples(),
  });
  renderDetails(details, process, current, notebook);
  ($("#back") as HTMLButtonElement).disabled = current.used === 0;
  where.textContent = describe(current);
  highlightPath();
}

// Demo only: answers for the Run tab's Autofill button (demo.ts).
const demoSamples = () => samplesGetter(processId, view.state.doc.toString());

// Start making them when Run opens, so the first click in a demo doesn't wait.
function warmSamples() {
  if (tab === "run") demoSamples()?.().catch(() => {});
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

// The box being edited gets a blue outline; with ?json and nothing being edited, the box the
// cursor is in.
function followCursor() {
  if (!last) return;
  viewport.querySelectorAll(".node.active").forEach((n) => n.classList.remove("active"));
  if (inspected) {
    const node = inspected.kind === "process" ? '.node[data-node="start"]' : `.node[data-block="${blockIndex(last.read.value, inspected.id)}"]`;
    viewport.querySelector(node)?.classList.add("active");
    return;
  }
  if (!jsonMode) return;
  const head = view.state.selection.main.head;
  const i = last.read.blocks.findIndex((r) => r.from <= head && head <= r.to);
  if (i >= 0) viewport.querySelector(`.node[data-block="${i}"]`)?.classList.add("active");
}

// The block editor (inspector.ts), over the diagram's right edge. Its changes go into the JSON as
// small edits, so the rest of the text stays as it was.
let inspected: Target | null = null;
let inspectedText = ""; // the text the editor's last change made, so typing doesn't redraw it

function inspect(target: Target, focus?: (string | number)[]) {
  inspected = target;
  drawInspector();
  followCursor();
  const box = focus && inspector.querySelector<HTMLElement>(`[data-path='${JSON.stringify(focus)}']`);
  (box ?? inspector.querySelector<HTMLElement>("input, textarea"))?.focus();
  box?.scrollIntoView({ block: "center" });
}

function closeInspector() {
  inspected = null;
  inspector.hidden = true;
  inspector.replaceChildren();
  followCursor();
}

function drawInspector() {
  if (!inspected || !last) return;
  const shown = renderInspector(inspector, last.read.value, inspected, last.problems, { change: changeText, close: closeInspector }, app.classList.contains("locked"));
  if (!shown) return closeInspector();
  inspector.hidden = false;
  inspectedText = view.state.doc.toString();
}

function refreshInspectorProblems() {
  if (!inspected || !last) return;
  const index = inspected.kind === "block" ? blockIndex(last.read.value, inspected.id) : -1;
  inspector.querySelector(".insp-problems")?.replaceWith(problemList(problemsFor(last.problems, inspected, index)));
}

function changeText(path: (string | number)[], value: string | undefined) {
  const text = view.state.doc.toString();
  const changes = modify(text, path, value, { formattingOptions: { insertSpaces: true, tabSize: 2, eol: "\n" } });
  if (!changes.length) return;
  view.dispatch({ changes: changes.map((c) => ({ from: c.offset, to: c.offset + c.length, insert: c.content })) });
  inspectedText = view.state.doc.toString();
}

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && inspected) closeInspector();
});

// Click a box to edit its text, the title oval for the process's, an arrow for its label. With
// ?json, its JSON is selected too. Clicking empty space closes the editor.
function clicked(target: Element) {
  if (!last) return;
  const blocks = (last.read.value as { blocks?: { id?: unknown }[] })?.blocks ?? [];
  const node = target.closest(".node");
  if (node) {
    const block = node.getAttribute("data-block");
    const id = node.getAttribute("data-node");
    if (block !== null) {
      const b = blocks[Number(block)];
      if (typeof b?.id === "string") inspect({ kind: "block", id: b.id });
      if (jsonMode) select(last.read.blocks[Number(block)]);
      return;
    }
    if (id === "start") {
      inspect({ kind: "process" });
      if (jsonMode) select(last.read.rangeOf(["start"]));
      return;
    }
    // A missing box: with ?json, the first arrow pointing at it.
    const edge = last.placed.edges.find((e) => e.to === id);
    if (edge && jsonMode) select(last.read.rangeOf(edge.path));
    return;
  }
  const edge = target.closest(".edge");
  if (edge) {
    const e = last.placed.edges.find((x) => x.id === edge.getAttribute("data-edge"));
    if (!e) return;
    const b = e.path[0] === "blocks" ? blocks[Number(e.path[1])] : undefined;
    if (typeof b?.id === "string") inspect({ kind: "block", id: b.id }, [...e.path, "label"]);
    if (jsonMode) select(last.read.rangeOf(e.path));
    return;
  }
  if (inspected) closeInspector();
}

// Clicking a step in the run selects its block's JSON too, unless you clicked something in it.
runBox.addEventListener("click", (e) => {
  const target = e.target as Element;
  if (!last || !jsonMode || target.closest("a, button, input, select, textarea, label, form")) return;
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
  document.querySelectorAll(".tab[data-tab]").forEach((b) => b.classList.toggle("on", b.getAttribute("data-tab") === tab));
  if (tab === "diagram" && fitNext) {
    fit();
    fitNext = false;
  }
  highlightPath();
  warmSamples();
}
document.querySelectorAll(".tab[data-tab]").forEach((b) => b.addEventListener("click", () => setTab(b.getAttribute("data-tab")!)));

// The AI tab: this process's documents, a request, and what the AI did. Reset on a new process.

let left = jsonMode && store.get("left") !== "ai" ? "json" : "ai"; // ?json opens on the JSON
const aiBox = $<HTMLElement>("#ai");
const freshAi = (): AiState => ({ title: "", docs: [], request: "", draft: DEFAULT_REQUEST, running: false, log: [], summary: "", open: { questions: false, steps: false } });
let ai: AiState = freshAi();
let aiStop: AbortController | null = null;

function setLeft(next: string) {
  left = next;
  store.set("left", left);
  app.classList.toggle("left-ai", left === "ai");
  app.classList.toggle("left-json", left === "json");
  document.querySelectorAll(".left-tab").forEach((b) => b.classList.toggle("on", b.getAttribute("data-left") === left));
  drawAi();
}
document.querySelectorAll(".left-tab").forEach((b) => b.addEventListener("click", () => setLeft(b.getAttribute("data-left")!)));

function drawAi() {
  renderAi(aiBox, { ...ai, title: loaded?.title ?? "", docs }, {
    upload: async (files) => {
      try {
        for (const f of files) await api.upload(processId, f);
      } catch (e) {
        ai.log.push({ kind: "error", text: (e as Error).message });
      }
      docs = await api.docs(processId);
      drawAi();
      update();
    },
    remove: async (name) => {
      await api.removeDoc(processId, name).catch(fail);
      docs = await api.docs(processId);
      drawAi();
      update();
    },
    run: (request) => runAi(request),
    edit: (draft) => (ai.draft = draft),
    stop: () => aiStop?.abort(),
    docUrl: (d) => api.docUrl(processId, d),
  });
}

// While the AI works, nothing else can change the page.
function lock(on: boolean) {
  view.dispatch({ effects: editable.reconfigure(EditorView.editable.of(!on)) });
  app.classList.toggle("locked", on);
  for (const sel of ["#process", "#version", "#new", "#save", "#discard", "#publish"]) ($(sel) as HTMLButtonElement).disabled = on;
  if (!on) showEdited();
  drawInspector();
}

async function runAi(request: string) {
  if (!loaded || ai.running) return;
  const id = processId;
  ai = { ...freshAi(), request: request.trim() || DEFAULT_REQUEST, draft: "", running: true, startedAt: Date.now() };
  aiStop = new AbortController();
  lock(true);
  drawAi();
  // The clock while it works; only the time changes, so only the time is redrawn.
  const tick = setInterval(() => {
    const t = aiBox.querySelector(".ai-elapsed");
    if (t) t.textContent = clock(Date.now() - ai.startedAt!);
  }, 1000);
  let saved: number | undefined;
  try {
    const res = await fetch(`/api/processes/${encodeURIComponent(id)}/ai`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ json: view.state.doc.toString(), request: ai.request }),
      signal: aiStop.signal,
    });
    if (!res.ok || !res.body) throw new Error((await res.json().catch(() => ({}))).error ?? `${res.status}`);
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffered = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffered += decoder.decode(value, { stream: true });
      const lines = buffered.split("\n");
      buffered = lines.pop() ?? "";
      for (const line of lines) if (line.trim()) saved = onAiEvent(JSON.parse(line)) ?? saved;
    }
  } catch (e) {
    const stopped = (e as Error).name === "AbortError";
    ai.trouble = stopped ? "Stopped. The editor keeps its edits so far; Save to keep them." : (e as Error).message;
  }
  clearInterval(tick);
  ai.seconds ??= (Date.now() - ai.startedAt!) / 1000;
  ai.running = false;
  aiStop = null;
  lock(false);
  if (saved !== undefined && processId === id) await open(id, saved);
  else if (edited() && loaded) edits.set(processId, loaded.version, view.state.doc.toString());
  drawAi();
}

type AiEvent =
  | { type: "start"; docs: number; model: string }
  | { type: "note"; text: string }
  | { type: "edit"; tool: string; json: string; problems: string[]; errors: number }
  | { type: "refused"; tool: string; reason: string }
  | { type: "usage"; usage: AiState["usage"]; cost: number }
  | { type: "done"; changed: boolean; summary: string; stoppedEarly?: string; version?: number }
  | { type: "error"; message: string };

// One event from the AI. Returns the version it saved, if this is the end.
function onAiEvent(e: AiEvent): number | undefined {
  const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
  if (e.type === "start") ai.log.push({ kind: "note", text: `${e.model[0].toUpperCase()}${e.model.slice(1)} is reading ${plural(e.docs, "document")}, the page and its problems...` });
  if (e.type === "note") ai.log.push({ kind: "note", text: e.text });
  if (e.type === "edit") {
    setText(e.json);
    const warnings = e.problems.length - e.errors;
    const what = e.tool === "write_json" ? "Wrote the page" : "Changed part of the page";
    const left = e.errors || warnings ? [e.errors && plural(e.errors, "error"), warnings && plural(warnings, "warning")].filter(Boolean).join(", ") : "no problems";
    ai.log.push({ kind: "edit", text: `${what}: ${left}` });
    ai.problems = { errors: e.errors, warnings };
  }
  if (e.type === "refused") ai.log.push({ kind: "refused", text: `An edit didn't apply: ${e.reason}` });
  if (e.type === "usage") {
    ai.usage = e.usage;
    ai.cost = e.cost;
  }
  if (e.type === "error") ai.trouble = e.message;
  if (e.type === "done") {
    const { remark } = splitSummary(e.summary);
    if (remark) ai.log.push({ kind: "note", text: remark });
    ai.summary = e.summary;
    ai.seconds = (Date.now() - ai.startedAt!) / 1000;
    if (e.stoppedEarly) ai.trouble = `Stopped early: ${e.stoppedEarly}`;
    ai.result = e.version ? `Saved as v${e.version}` : "No changes to save";
    drawAi();
    return e.version;
  }
  drawAi();
  return undefined;
}

// The catalog: which process and version is open, saving, going back.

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
  // Publish is for a saved version, so not while there are unsaved changes.
  const publish = $<HTMLButtonElement>("#publish");
  const live = proc?.published?.version;
  publish.textContent = loaded && live === loaded.version ? `v${live} is published` : `Publish v${loaded?.version ?? ""}`;
  publish.disabled = on || !loaded || live === loaded.version;
  publish.title = live ? `The Processes screen runs v${live}. Publishing replaces it.` : "Nothing is published yet. Publishing puts it on the Processes screen.";
}

function fail(e: unknown) {
  status.textContent = (e as Error).message;
  status.classList.add("bad");
}

async function refreshVersions() {
  ({ versions, process: proc } = await api.open(processId));
  showVersions();
}

function showVersions() {
  const live = proc?.published?.version;
  versionPicker.replaceChildren(
    ...versions.map((v) => new Option(`v${v.version}${v.version === live ? " · published" : ""} · ${v.note}`, String(v.version), false, v.version === loaded?.version)),
  );
  showEdited();
}

async function refreshProcesses(select = processId, made?: { id: string; title: string }) {
  const list = await api.list();
  // The list can lag a moment behind a process just made; it's added here so it can be picked.
  if (made && !list.some((p) => p.id === made.id)) list.push({ ...made } as Process);
  processPicker.replaceChildren(...list.map((p) => new Option(p.title, p.id, false, p.id === select)));
}

// Open a process at a version (its latest by default). An unsaved edit of that version comes back.
async function open(id: string, version?: number) {
  if (id !== processId) {
    notebook = [];
    ai = freshAi();
    closeInspector();
  }
  processId = id;
  store.set("process", id);
  ({ versions, process: proc, docs } = await api.open(id));
  loaded = await api.get(id, version ?? versions[0].version);
  const edit = edits.get(id);
  setText(edit && edit.version === loaded.version ? edit.text : loaded.json);
  fitNext = true;
  showVersions();
  drawAi();
  update();
  warmSamples();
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

// Publish: this version is the one the Processes tab lists and runs.
$("#publish").addEventListener("click", async () => {
  if (!loaded || edited()) return;
  try {
    proc = await api.publish(processId, loaded.version);
    showVersions();
    status.textContent = `Published v${loaded.version}`;
  } catch (e) {
    fail(e);
  }
});

$("#discard").addEventListener("click", () => {
  if (!loaded) return;
  edits.clear(processId);
  setText(loaded.json);
});

$("#new").addEventListener("click", async () => {
  const name = prompt("Name of the new process, like \"Travel claim\"");
  if (!name?.trim()) return;
  try {
    const v = await api.create(name);
    await refreshProcesses(v.id, v);
    await open(v.id);
  } catch (e) {
    fail(e);
  }
});

$("#fit").addEventListener("click", fit);
$("#back").addEventListener("click", () => current && act(back(notebook, current)));
$("#restart").addEventListener("click", () => act([]));
window.addEventListener("resize", () => tab === "diagram" && fit());

// The two screens: Build, and Processes (library.ts).
const libraryBox = $<HTMLElement>("#library");
const library = mountLibrary(libraryBox);
let screen = store.get("screen") === "processes" ? "processes" : "build";
function setScreen(next: string) {
  screen = next;
  store.set("screen", screen);
  app.hidden = screen !== "build";
  libraryBox.hidden = screen !== "processes";
  document.querySelectorAll(".screen-tab").forEach((b) => b.classList.toggle("on", b.getAttribute("data-screen") === screen));
  if (screen === "processes") library.show();
  else if (tab === "diagram") fit();
}
document.querySelectorAll(".screen-tab").forEach((b) => b.addEventListener("click", () => setScreen(b.getAttribute("data-screen")!)));

setScreen(screen);
setTab(tab);
setLeft(left);
(async () => {
  try {
    const [where, list] = await Promise.all([api.status(), api.list()]);
    const label = $<HTMLElement>("#catalog-where");
    label.textContent = where.catalog.startsWith("DynamoDB") ? "Catalog: DynamoDB" : "Catalog: local file";
    label.title = `${where.catalog}. AI model: ${where.model}`;
    $<HTMLElement>("#who").textContent = where.user;
    const first = list.find((p) => p.id === store.get("process")) ?? list[0];
    if (!first) return fail(new Error("The catalog is empty"));
    await refreshProcesses(first.id);
    await open(first.id);
  } catch (e) {
    fail(e);
  }
})();
