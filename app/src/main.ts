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
import { aiSteps } from "./aistep.ts";
import { acceptDrops, clock, historyOf, newTurn, renderAi, splitSummary, DEFAULT_REQUEST, type AiState, type Turn } from "./aiview.ts";
import { api, saveAs, useAuth, type Process, type Version, type VersionInfo } from "./api.ts";
import { authFor, loadConfig, type Auth } from "./auth.ts";
import { check, type Problem } from "./check.ts";
import { samplesGetter } from "./demo.ts";
import { renderDetails } from "./details.ts";
import { answer, back, run, type FileRef, type Line, type Run } from "./engine.ts";
import { blockIndex, problemList, problemsFor, renderInspector, type Target } from "./inspector.ts";
import { canvasMeasure, layout, type Placed } from "./layout.ts";
import { mountLibrary } from "./library.ts";
import { mountPeople } from "./people.ts";
import { mountGate } from "./gate.ts";
import { toDiagram } from "./model.ts";
import { read, type Range, type Read } from "./read.ts";
import { render } from "./render.ts";
import { renderRun } from "./runview.ts";
import { sourceProblems, type Doc } from "./sources.ts";
import { TYPE_NAME, type BlockType, type Path } from "./types.ts";
import { el } from "./ui.ts";

const $ = <T extends Element>(sel: string) => document.querySelector(sel) as T;
const app = $<HTMLElement>("#app");
const svg = $<SVGSVGElement>("#diagram");
const viewport = $<SVGGElement>("#viewport");
const status = $<HTMLElement>("#status");
const where = $<HTMLElement>("#where");
const problemsBox = $<HTMLElement>("#problems");
const details = $<HTMLElement>("#details");
const runBox = $<HTMLElement>("#run");
const processButton = $<HTMLButtonElement>("#process-button");
const processFind = $<HTMLInputElement>("#process-find");
const processList = $<HTMLElement>("#process-list");
const historyList = $<HTMLElement>("#history-list");
const historyCount = $<HTMLElement>("#history-count");
const historyButton = $<HTMLButtonElement>("#history-button");
const stateLabel = $<HTMLElement>("#state");
const notice = $<HTMLElement>("#notice");
const inspector = $<HTMLElement>("#inspector");
const measure = canvasMeasure();
const jsonMode = new URLSearchParams(location.search).has("json");
document.body.classList.toggle("json-mode", jsonMode);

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

// Edits not saved yet wait in this browser, one per process, so a reload or a closed tab doesn't
// lose them: they're saved the next time the process opens (flush).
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
// "9 checks" arrows opened on the diagram to list their checks over it (render.ts), while this
// process is open.
const openChecks = new Set<string>();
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
        showState();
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

  render(viewport, placed, openChecks);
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
    restart: () => act([]),
    rewind: (line) => act(notebook.slice(0, line)),
    select: (path) => select(last!.read.rangeOf(path)),
    doc: (name) => {
      const doc = docs.find((d) => d.name === name);
      return doc ? { key: `${processId}/${doc.name}/${doc.sha256}`, bytes: () => api.docBytes(processId, doc) } : undefined;
    },
    upload: (file): FileRef => {
      const key = crypto.randomUUID();
      uploads.set(key, file);
      return { file: file.name, size: file.size, type: file.type, key };
    },
    samples: demoSamples(),
  });
  stepAi(current.at);
  renderDetails(details, process, current, notebook);
  ($("#back") as HTMLButtonElement).disabled = current.used === 0;
  where.textContent = describe(current); // shown with ?json only
  highlightPath();
}

// AI steps call the model on the page being tried, unsaved edits and all (aistep.ts).
const stepAi = aiSteps({
  processId: () => processId,
  page: () => view.state.doc.toString(),
  uploads,
  current: () => current?.at,
  record: (block, outcome) => current && act(answer(notebook, current, { block, ...outcome })),
});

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

// Done with the boxes (Close, Esc, a click on empty space): what was changed is saved.
function doneEditing() {
  closeInspector();
  void flush();
}

function drawInspector() {
  if (!inspected || !last) return;
  const shown = renderInspector(inspector, last.read.value, inspected, last.problems, { change: changeText, close: doneEditing }, app.classList.contains("locked"));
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
  if (e.key !== "Escape") return;
  if (openMenus()) return closeMenus();
  if (inspected) return doneEditing();
  if (closeChecks()) return;
  if (expanded) setExpanded(false);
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
    // A "9 checks" arrow lists its checks over the diagram, or folds them back; one of them opens
    // like an arrow.
    const one = target.closest(".check");
    if (e.checks && !one) {
      if (!openChecks.delete(e.id)) openChecks.add(e.id);
      redraw();
      return;
    }
    const path = one ? (JSON.parse(one.getAttribute("data-path")!) as Path) : e.path;
    const b = path[0] === "blocks" ? blocks[Number(path[1])] : undefined;
    if (typeof b?.id === "string") inspect({ kind: "block", id: b.id }, [...path, "label"]);
    if (jsonMode) select(last.read.rangeOf(path));
    return;
  }
  if (inspected) doneEditing();
  closeChecks();
}

// Draw the laid-out diagram again as it is, for a list of checks opened or folded: the list sits
// over the diagram, so nothing moves.
function redraw() {
  if (!last) return;
  render(viewport, last.placed, openChecks);
  highlightPath();
  followCursor();
}

function closeChecks(): boolean {
  if (!openChecks.size) return false;
  openChecks.clear();
  redraw();
  return true;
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
const zoomLevel = $<HTMLElement>("#zoom-level");
const apply = () => {
  viewport.setAttribute("transform", `translate(${t.x} ${t.y}) scale(${t.k})`);
  zoomLevel.textContent = `${Math.round(t.k * 100)}%`;
};

// The zoom buttons: in or out by a step, around the middle of the panel.
function zoomBy(step: number) {
  const box = svg.getBoundingClientRect();
  const px = box.width / 2;
  const py = box.height / 2;
  const k = Math.min(4, Math.max(0.15, t.k * step));
  t.x = px - ((px - t.x) * k) / t.k;
  t.y = py - ((py - t.y) * k) / t.k;
  t.k = k;
  apply();
}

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

// The diagram on its own, over most of the window with the page dimmed around it, for room to drag
// around a big process. The same button, Esc or a click on the dimmed edge puts it back where it
// was. Boxes still open their editor in it.
const stage = $<HTMLElement>(".stage");
const expandButton = $<HTMLButtonElement>("#expand");
const backdrop = el("div", { class: "stage-backdrop", hidden: "" });
document.body.append(backdrop);
let expanded = false;
let small = { ...t }; // the view to go back to
function setExpanded(on: boolean) {
  if (on === expanded) return;
  expanded = on;
  stage.classList.toggle("expanded", on);
  backdrop.hidden = !on;
  expandButton.setAttribute("aria-pressed", String(on));
  expandButton.title = on ? "Put the diagram back" : "Open the diagram large";
  expandButton.setAttribute("aria-label", expandButton.title);
  if (on) {
    small = { ...t };
    fit();
  } else {
    Object.assign(t, small);
    apply();
  }
}
expandButton.addEventListener("click", () => setExpanded(!expanded));
backdrop.addEventListener("click", () => setExpanded(false));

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

// The Process Assistant: this process's documents and the conversation, kept in the page only.
// Reloading, another process or New conversation starts a new one.

let left = jsonMode && store.get("left") !== "ai" ? "json" : "ai"; // ?json opens on the JSON
const aiBox = $<HTMLElement>("#ai");
const freshAi = (): AiState => ({ title: "", docs: [], draft: "", turns: [] });
let ai: AiState = freshAi();
const turn = (): Turn | undefined => ai.turns[ai.turns.length - 1];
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
    upload: addDocs,
    remove: async (name) => {
      await api.removeDoc(processId, name).catch(fail);
      docs = await api.docs(processId);
      drawAi();
      update();
    },
    run: (request) => runAi(request),
    edit: (draft) => (ai.draft = draft),
    reset: () => {
      if (turn()?.running) return;
      ai = freshAi();
      drawAi();
    },
    stop: () => aiStop?.abort(),
    download: (d) => api.docBytes(processId, d).then((bytes) => saveAs(d.name, bytes, d.type)).catch(fail),
  });
}

// Documents, from Add or dropped on the assistant's side: PDFs, text and markdown, the kinds the
// server keeps. Anything else is named and left out.
async function addDocs(files: File[]) {
  const kept = files.filter((f) => /\.(pdf|txt|md)$/i.test(f.name));
  const left = files.filter((f) => !kept.includes(f)).map((f) => f.name);
  try {
    for (const f of kept) await api.upload(processId, f);
    if (left.length) fail(new Error(`Only PDF, text and markdown files. Not added: ${left.join(", ")}`));
  } catch (e) {
    fail(e);
  }
  docs = await api.docs(processId);
  drawAi();
  update();
}
acceptDrops(aiBox, () => !!loaded && !turn()?.running, addDocs);

// A file dropped anywhere else would make the browser open it in place of the page, and the unsaved
// work with it. A form's own file field still takes one.
for (const type of ["dragover", "drop"] as const) {
  window.addEventListener(type, (e) => {
    if (!e.dataTransfer?.types.includes("Files") || e.defaultPrevented || (e.target as Element).closest?.("input[type=file]")) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "none";
  });
}

// While the AI works, nothing else can change the page.
function lock(on: boolean) {
  view.dispatch({ effects: editable.reconfigure(EditorView.editable.of(!on)) });
  app.classList.toggle("locked", on);
  processButton.disabled = on;
  historyButton.disabled = on;
  closeMenus();
  showState();
  drawInspector();
}

async function runAi(request: string) {
  if (!loaded || turn()?.running) return;
  if (edited() || inFlight) await flush(); // the person's own edits are a version of their own
  const id = processId;
  // What was said before goes with the request, so a follow-up ("make that shorter", an answer to
  // one of its questions) makes sense to it.
  const history = historyOf(ai.turns);
  const t = newTurn(request.trim() || DEFAULT_REQUEST);
  ai.turns.push(t);
  ai.draft = "";
  aiStop = new AbortController();
  lock(true);
  drawAi();
  // The clock while it works; only the time changes, so only the time is redrawn.
  const tick = setInterval(() => {
    const shown = aiBox.querySelectorAll(".ai-elapsed");
    const last = shown[shown.length - 1];
    if (last) last.textContent = clock(Date.now() - t.startedAt!);
  }, 1000);
  let saved: number | undefined;
  try {
    const res = await api.aiStream(id, { json: view.state.doc.toString(), request: t.request, history }, aiStop.signal);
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
    t.trouble = stopped ? "Stopped. What it changed so far is saved." : (e as Error).message;
  }
  clearInterval(tick);
  t.seconds ??= (Date.now() - t.startedAt!) / 1000;
  t.running = false;
  aiStop = null;
  lock(false);
  if (saved !== undefined && processId === id) {
    await open(id, saved);
    await refreshProcesses();
  }
  // Stopped, or it failed partway: what it changed is kept like any other edit.
  else await flush(`AI: ${t.request.length > 70 ? `${t.request.slice(0, 70)}...` : t.request} (stopped early)`);
  drawAi();
}

type AiEvent =
  | { type: "start"; docs: number; model: string }
  | { type: "note"; text: string }
  | { type: "edit"; tool: string; json: string; problems: string[]; errors: number }
  | { type: "refused"; tool: string; reason: string }
  | { type: "usage"; usage: Turn["usage"]; cost: number }
  | { type: "done"; changed: boolean; summary: string; stoppedEarly?: string; version?: number }
  | { type: "error"; message: string };

// One event from the AI. Returns the version it saved, if this is the end.
function onAiEvent(e: AiEvent): number | undefined {
  const t = turn()!;
  const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
  if (e.type === "start") t.log.push({ kind: "note", text: `${e.model[0].toUpperCase()}${e.model.slice(1)} is reading ${plural(e.docs, "document")}, the page and its problems...` });
  if (e.type === "note") t.log.push({ kind: "note", text: e.text });
  if (e.type === "edit") {
    setText(e.json);
    const warnings = e.problems.length - e.errors;
    const what = e.tool === "write_json" ? "Wrote the page" : "Changed part of the page";
    const left = e.errors || warnings ? [e.errors && plural(e.errors, "error"), warnings && plural(warnings, "warning")].filter(Boolean).join(", ") : "no problems";
    t.log.push({ kind: "edit", text: `${what}: ${left}` });
    t.problems = { errors: e.errors, warnings };
  }
  if (e.type === "refused") t.log.push({ kind: "refused", text: `An edit didn't apply: ${e.reason}` });
  if (e.type === "usage") {
    t.usage = e.usage;
    t.cost = e.cost;
  }
  if (e.type === "error") t.trouble = e.message;
  if (e.type === "done") {
    const { remark } = splitSummary(e.summary);
    if (remark) t.log.push({ kind: "note", text: remark });
    t.summary = e.summary;
    t.seconds = (Date.now() - t.startedAt!) / 1000;
    if (e.stoppedEarly) t.trouble = `Stopped early: ${e.stoppedEarly}`;
    t.result = e.version ? `Saved as v${e.version}` : "No changes to save";
    drawAi();
    return e.version;
  }
  drawAi();
  return undefined;
}

// The catalog: which process and version is open, saving, going back. Nobody saves: an edit is
// saved when the person is done with it (flush), and Publish is the one thing they decide.

function setText(text: string) {
  setting = true;
  view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } });
  setting = false;
}

function edited(): boolean {
  return !!loaded && view.state.doc.toString() !== loaded.json;
}

// Save what's on the page as a new version, if it changed and the JSON reads. Each call waits for
// the one before, so two quick ones make one version. Broken JSON (?json) isn't saved; it waits in
// this browser until it's fixed.
let saving = Promise.resolve();
let inFlight = false;
function flush(note = "Saved from the editor"): Promise<void> {
  saving = saving.then(async () => {
    const id = processId;
    const text = view.state.doc.toString();
    if (!loaded || loaded.id !== id || text === loaded.json || app.classList.contains("locked") || read(text).syntax.length) return;
    inFlight = true;
    showState();
    try {
      loaded = await api.save(id, text, note);
      // Typing that went on while it saved stays waiting, now against the new version.
      if (edited()) edits.set(id, loaded.version, view.state.doc.toString());
      else edits.clear(id);
      clearNotice();
      await Promise.all([refreshProcesses(), refreshVersions()]);
    } catch (e) {
      fail(e);
    } finally {
      inFlight = false;
      showState();
    }
  });
  return saving;
}

// The Build header: where the open version stands (and what staff see), then Publish, always in the
// same place. It opens the choices about it: publish the version that's open (an older one too, to
// go back to it) and unpublish. An older version open adds Restore beside it; the latest is at the
// top of the version history.
const restoreButton = $<HTMLButtonElement>("#restore");
const publishButton = $<HTMLButtonElement>("#publish-button");
const publishNow = $<HTMLButtonElement>("#publish");
const unpublishNow = $<HTMLButtonElement>("#unpublish");

function showState() {
  const latest = versions[0]?.version ?? 0;
  const live = proc?.published;
  const n = loaded?.version ?? 0;
  const locked = app.classList.contains("locked");
  const busy = locked || inFlight;
  // While the assistant works, the line keeps saying which version it started from; its edits
  // show on the diagram, and the buttons wait until it's done.
  const changed = !locked && edited();
  const older = n !== latest && !changed;
  let text: string;
  let tone: string;
  if (inFlight) [text, tone] = ["Saving...", "info"];
  else if (changed) [text, tone] = [`Editing version ${n}`, "info"];
  else if (older) [text, tone] = [`Viewing version ${n} of ${latest}${live?.version === n ? ", published" : ""}`, "info"];
  else if (live?.version === n) [text, tone] = [`Version ${n}, published`, "ok"];
  else [text, tone] = [`Version ${n}, not published`, "unpublished"];
  const sub = live && live.version !== n && !changed && !inFlight ? `, staff see version ${live.version}` : "";
  stateLabel.className = `state ${tone}`;
  stateLabel.replaceChildren(text, ...(sub ? [el("span", { class: "state-sub" }, sub)] : []));
  restoreButton.hidden = busy || !older;
  restoreButton.textContent = `Restore v${n}`;
  restoreButton.title = `Saves v${n} again as the newest version, v${latest + 1}`;
  // Blue while there's something to publish; plain once staff see what's open.
  const toPublish = changed || live?.version !== n;
  publishButton.disabled = busy;
  publishButton.classList.toggle("primary", toPublish);
  // Edits are saved before they're published, as the next version.
  publishNow.hidden = !toPublish;
  publishNow.textContent = older ? `Publish this version (v${n})` : `Publish current version (v${changed ? latest + 1 : n})`;
  unpublishNow.hidden = !live;
  unpublishNow.textContent = `Unpublish v${live?.version}`;
  processTitle.textContent = loaded?.title ?? proc?.title ?? "";
  processButton.dataset.id = processId;
}
const processTitle = $<HTMLElement>("#process-title");

function fail(e: unknown) {
  notice.textContent = (e as Error).message;
}
const clearNotice = () => (notice.textContent = "");

// Small popovers under a button: the process menu, Version history, the diagram's Key. One open at
// a time.
const menus: { button: HTMLButtonElement; menu: HTMLElement }[] = [];
const openMenus = () => menus.some((m) => !m.menu.hidden);
function closeMenus() {
  for (const m of menus) {
    m.menu.hidden = true;
    m.button.setAttribute("aria-expanded", "false");
  }
}
function popover(button: HTMLButtonElement, menu: HTMLElement, opened?: () => void) {
  menus.push({ button, menu });
  button.addEventListener("click", (e) => {
    e.stopPropagation();
    const opening = menu.hidden;
    closeMenus();
    if (!opening) return;
    menu.hidden = false;
    button.setAttribute("aria-expanded", "true");
    opened?.();
  });
}
document.addEventListener("click", (e) => {
  if (!(e.target as Element).closest(".menu")) closeMenus();
});
popover(historyButton, $("#history-menu"), () => historyList.querySelector<HTMLElement>(".on")?.scrollIntoView({ block: "nearest" }));
popover($("#key-button"), $("#key-menu"));
popover(publishButton, $("#publish-menu"));

// The process menu, under its name: this process's actions (Rename, Delete), then switching to
// another or starting one. Rename opens in the menu, with a way back at the top.
const processMenu = $<HTMLElement>("#process-menu");
function menuView(name: string) {
  processMenu.querySelectorAll<HTMLElement>(".menu-view").forEach((v) => (v.hidden = v.dataset.view !== name));
}
popover(processButton, processMenu, () => {
  menuView("main");
  processFind.value = "";
  showProcesses();
  processFind.focus();
});
processMenu.querySelectorAll(".menu-back").forEach((b) => b.addEventListener("click", () => menuView("main")));

// Rename: the name everywhere, the Processes screen included (server/api.ts). Edits are saved
// first, so the renamed version has them.
const renameInput = $<HTMLInputElement>("#rename-input");
const renameNote = $<HTMLElement>("#rename-note");
$("#rename-open").addEventListener("click", () => {
  menuView("rename");
  renameInput.value = loaded?.title ?? "";
  renameNote.textContent = "If it's published, staff see the new name straight away.";
  renameInput.select();
});
$("#rename-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const title = renameInput.value.trim();
  if (!loaded || !title) return;
  await flush();
  if (edited()) return void (renameNote.textContent = "The JSON is broken. Fix it first.");
  try {
    // The server renames the newest version, whichever one is open, and what staff see.
    const saved = await api.rename(processId, title);
    closeMenus();
    clearNotice();
    await refreshProcesses();
    await open(processId, saved.version);
  } catch (err) {
    renameNote.textContent = (err as Error).message;
  }
});
// Unpublish: off the Processes screen until it's published again. Every version stays.
unpublishNow.addEventListener("click", async () => {
  closeMenus();
  if (!proc?.published) return;
  if (!confirm(`Take "${proc.published.title}" off the Processes screen? Staff won't see it until you publish it again.`)) return;
  try {
    proc = await api.unpublish(processId);
    clearNotice();
    showVersions();
    await refreshProcesses();
  } catch (err) {
    fail(err);
  }
});
$("#delete-process").addEventListener("click", async () => {
  if (!loaded) return;
  const title = proc?.title ?? loaded.title;
  const what = `${versions.length} version${versions.length === 1 ? "" : "s"}${docs.length ? ` and ${docs.length} document${docs.length === 1 ? "" : "s"}` : ""}`;
  if (!confirm(`Delete "${title}"? Its ${what} go too${proc?.published ? ", and staff will no longer see it" : ""}. This can't be undone.`)) return;
  try {
    const gone = processId;
    await api.deleteProcess(gone);
    edits.clear(gone);
    closeMenus();
    clearNotice();
    await refreshProcesses();
    // The list can lag a moment behind a delete.
    processes = processes.filter((p) => p.id !== gone);
    showProcesses();
    if (processes[0]) await open(processes[0].id);
    else fail(new Error("There are no processes left. Start one from the process menu."));
  } catch (err) {
    fail(err);
  }
});
processFind.addEventListener("input", showProcesses);

// 2026-10-19T16:20Z -> "just now", "5 min ago", "3 h ago", "Oct 6"
function ago(iso: string): string {
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

async function refreshVersions() {
  ({ versions, process: proc } = await api.open(processId));
  showVersions();
}

function showVersions() {
  const live = proc?.published?.version;
  historyCount.textContent = `${versions.length} version${versions.length === 1 ? "" : "s"}`;
  historyList.replaceChildren(
    ...versions.map((v) =>
      el(
        "li",
        {},
        el(
          "button",
          {
            type: "button",
            class: `menu-item${v.version === loaded?.version ? " on" : ""}`,
            "data-version": v.version,
            "data-label": `v${v.version}${v.version === live ? " · published" : ""} · ${v.note}`,
            onclick: () => pickVersion(v.version),
          },
          el("span", { class: "menu-title" }, el("strong", {}, `v${v.version}`), ` ${v.note}`, v.version === live ? el("span", { class: "badge" }, "Published") : null),
          el("span", { class: "menu-meta" }, `${v.savedBy}, ${ago(v.savedAt)}`),
        ),
      ),
    ),
  );
  showState();
}

async function pickVersion(n: number) {
  closeMenus();
  if (n === loaded?.version) return;
  if (!(await leave())) return;
  open(processId, n).catch(fail);
}

// Before another process or version opens: edits are saved. Broken JSON can't be, so it asks.
async function leave(): Promise<boolean> {
  await flush();
  if (!edited()) return true;
  if (!confirm("The JSON is broken, so it can't be saved. Leave it anyway?")) return false;
  edits.clear(processId);
  return true;
}

let processes: Process[] = [];
async function refreshProcesses(made?: { id: string; title: string }) {
  processes = await api.list();
  // The list can lag a moment behind a process just made; it's added here so it can be picked.
  if (made && !processes.some((p) => p.id === made.id)) processes.push({ ...made } as Process);
  showProcesses();
}

function showProcesses() {
  const words = processFind.value.toLowerCase().split(/\s+/).filter(Boolean);
  const shown = processes.filter((p) => words.every((w) => p.title.toLowerCase().includes(w)));
  processList.replaceChildren(
    ...shown.map((p) =>
      el(
        "li",
        {},
        el(
          "button",
          {
            type: "button",
            class: `menu-item${p.id === processId ? " on" : ""}`,
            "data-id": p.id,
            onclick: async () => {
              closeMenus();
              if (p.id !== processId && (await leave())) open(p.id).catch(fail);
            },
          },
          el("span", { class: "menu-title" }, p.title),
          el("span", { class: "menu-meta" }, p.published ? `Version ${p.published.version}, published` : "Not published"),
        ),
      ),
    ),
    ...(shown.length ? [] : [el("li", { class: "menu-empty" }, "No process by that name")]),
  );
}

// Open a process at a version (its latest by default). An edit of that version that wasn't saved
// (the tab closed first) comes back, and is saved.
async function open(id: string, version?: number) {
  if (id !== processId) {
    notebook = [];
    ai = freshAi();
    closeInspector();
    openChecks.clear();
  }
  processId = id;
  store.set("process", id);
  ({ versions, process: proc, docs } = await api.open(id));
  loaded = await api.get(id, version ?? versions[0].version);
  const edit = edits.get(id);
  setText(edit && edit.version === loaded.version ? edit.text : loaded.json);
  fitNext = true;
  clearNotice();
  showVersions();
  showProcesses();
  drawAi();
  update();
  warmSamples();
  if (edited()) await flush();
}

// Restore saves an older version, unchanged, as the newest.
restoreButton.addEventListener("click", async () => {
  if (!loaded) return;
  try {
    loaded = await api.save(processId, loaded.json, `Brought back v${loaded.version}`);
    clearNotice();
    await refreshProcesses();
    await refreshVersions();
  } catch (e) {
    fail(e);
  }
});

// Publish: the open version, edits saved first, is the one the Processes screen lists and runs.
publishNow.addEventListener("click", async () => {
  closeMenus();
  await flush();
  if (!loaded) return;
  if (edited()) return fail(new Error("The JSON is broken. Fix it, then publish."));
  try {
    proc = await api.publish(processId, loaded.version);
    clearNotice();
    showVersions();
    await refreshProcesses();
  } catch (e) {
    fail(e);
  }
});

$("#new").addEventListener("click", async () => {
  closeMenus();
  if (!(await leave())) return;
  const name = prompt("Name of the new process, like \"Travel claim\"");
  if (!name?.trim()) return;
  try {
    const v = await api.create(name);
    await refreshProcesses(v);
    await open(v.id);
  } catch (e) {
    fail(e);
  }
});

$("#zoom-in").addEventListener("click", () => zoomBy(1.25));
$("#zoom-out").addEventListener("click", () => zoomBy(0.8));
$("#back").addEventListener("click", () => current && act(back(notebook, current)));
$("#restart").addEventListener("click", () => act([]));
window.addEventListener("resize", () => tab === "diagram" && fit());

// The screens: Processes for everyone, and the page's home; Build and Settings (People) for
// builders (library.ts, people.ts). The title goes home from anywhere.
const libraryBox = $<HTMLElement>("#library");
const library = mountLibrary(libraryBox);
const settingsBox = $<HTMLElement>("#settings-screen");
const settings = mountPeople(settingsBox, () => goHome());
const settingsButton = $<HTMLButtonElement>("#settings");
let builder = true;
let screen = store.get("screen") ?? "processes";
function setScreen(next: string) {
  if (screen === "build" && next !== "build") {
    setExpanded(false);
    void flush(); // leaving Build is being done with it
  }
  screen = builder || next === "processes" ? next : "processes";
  store.set("screen", screen);
  app.hidden = screen !== "build";
  libraryBox.hidden = screen !== "processes";
  settingsBox.hidden = screen !== "settings";
  document.querySelectorAll(".screen-tab").forEach((b) => b.classList.toggle("on", b.getAttribute("data-screen") === screen));
  settingsButton.classList.toggle("on", screen === "settings");
  if (screen === "processes") library.show();
  else if (screen === "settings") settings.show();
  else if (tab === "diagram") fit();
}
document.querySelectorAll(".screen-tab").forEach((b) => b.addEventListener("click", () => setScreen(b.getAttribute("data-screen")!)));
settingsButton.addEventListener("click", () => setScreen("settings"));
function goHome() {
  if (document.body.classList.contains("gated")) return; // nothing to go to before signing in
  library.home();
  setScreen("processes");
}
$("#home").addEventListener("click", goHome);

// Who's signed in, top right: the initials, with Sign out behind them.
function showWho(name: string, auth: Auth) {
  const who = $<HTMLButtonElement>("#who");
  who.textContent = name.split(/[\s@._-]+/).filter(Boolean).map((w) => w[0]?.toUpperCase() ?? "").join("").slice(0, 2) || "?";
  who.title = name;
  $<HTMLElement>("#who-name").textContent = name;
  const out = $<HTMLButtonElement>("#sign-out");
  out.hidden = !auth.on;
  out.addEventListener("click", () => {
    auth.signOut();
    location.reload();
  });
  popover(who, $("#who-menu"));
}

setTab(tab);
setLeft(left);
(async () => {
  try {
    // Sign in first, where there's a sign-in (config.json, written at deploy; none locally).
    const auth = authFor(await loadConfig());
    useAuth(auth);
    const gate = $<HTMLElement>("#gate");
    if (auth.on && !(await auth.me())) {
      document.body.classList.add("gated");
      gate.hidden = false;
      await mountGate(gate, auth);
      gate.hidden = true;
      document.body.classList.remove("gated");
    }
    const where = await api.status();
    builder = where.builder;
    document.body.classList.toggle("staff", !builder);
    showWho(where.user, auth);
    const label = $<HTMLElement>("#catalog-where");
    label.textContent = where.catalog.startsWith("DynamoDB") ? "Catalog: DynamoDB" : "Catalog: local file";
    label.title = `${where.catalog}. AI model: ${where.model}`;
    setScreen(screen);
    if (!builder) return;
    const list = await api.list();
    const first = list.find((p) => p.id === store.get("process")) ?? list[0];
    if (!first) return fail(new Error("The catalog is empty"));
    processes = list;
    await open(first.id);
  } catch (e) {
    fail(e);
  }
})();
