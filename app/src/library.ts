// The Processes screen, the page's home: every published process, with a search, as a list (one
// row each) or a grid; each person's pick is kept in their browser. Pick one and go through its
// published version a step at a time, in the same Run view the Build screen tests with, minus the
// demo Autofill button: that's for builders.

import { api, type Process } from "./api.ts";
import { aiSteps } from "./aistep.ts";
import { answer, back, run, type FileRef, type Line, type Run } from "./engine.ts";
import { renderRun } from "./runview.ts";
import type { Doc } from "./sources.ts";
import { el } from "./ui.ts";

interface Open {
  process: Process;
  json: string;
  value: unknown;
  docs: Doc[];
  notebook: Line[];
  current: Run;
}

export function mountLibrary(root: HTMLElement): { show(): Promise<void>; home(): void } {
  let all: Process[] = [];
  let query = "";
  let open: Open | null = null;
  const uploads = new Map<string, File>(); // files people chose, for this visit only

  const search = el("input", { type: "search", class: "lib-search", placeholder: "Search processes", "aria-label": "Search processes" });
  const items = el("div", { class: "lib-items" });
  const views = (["list", "grid"] as const).map((v) =>
    el("button", { type: "button", "data-view": v, title: v === "list" ? "List" : "Grid", onclick: () => setView(v) }, icon(v), el("span", {}, v === "list" ? "List" : "Grid")),
  );
  const listView = el(
    "div",
    { class: "lib" },
    el("h1", {}, "Processes"),
    el("p", { class: "lib-lead" }, "Pick what you need to get done."),
    el("div", { class: "lib-find" }, search, el("div", { class: "lib-views", role: "group", "aria-label": "Show as" }, views)),
    items,
  );
  search.addEventListener("input", () => {
    query = search.value;
    drawItems();
  });

  function setView(v: View) {
    items.classList.toggle("grid", v === "grid");
    for (const b of views) b.setAttribute("aria-pressed", String(b.dataset.view === v));
    try {
      localStorage.setItem(VIEW_KEY, v);
    } catch {
      /* private window: not kept */
    }
  }
  setView(savedView());

  function matches(p: Process): boolean {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    const text = `${p.published?.title ?? p.title} ${p.published?.description ?? ""}`.toLowerCase();
    return words.every((w) => text.includes(w));
  }

  function drawItems() {
    const shown = all.filter(matches);
    if (!all.length) return items.replaceChildren(el("p", { class: "lib-empty" }, "Nothing is published yet. Builders publish a process from the Build screen."));
    if (!shown.length) return items.replaceChildren(el("p", { class: "lib-empty" }, `Nothing matches "${query.trim()}".`));
    items.replaceChildren(
      ...shown.map((p) =>
        el(
          "button",
          { type: "button", class: "lib-item", "data-id": p.id, onclick: () => start(p).catch(fail) },
          el("span", { class: "lib-title" }, p.published!.title),
          el("span", { class: "lib-desc" }, p.published!.description),
          el("span", { class: "lib-when" }, `Updated ${new Date(p.published!.at).toLocaleDateString(undefined, { month: "short", day: "numeric" })}`),
        ),
      ),
    );
  }

  function fail(e: unknown) {
    items.replaceChildren(el("p", { class: "lib-empty err" }, (e as Error).message));
  }

  async function start(p: Process) {
    const version = p.published!.version;
    const [v, opened] = await Promise.all([api.get(p.id, version), api.open(p.id)]);
    const value: unknown = JSON.parse(v.json);
    open = { process: p, json: v.json, value, docs: opened.docs, notebook: [], current: run(value, []) };
    drawRun();
  }

  const runBox = el("div", { class: "run lib-conversation" });
  function act(next: Line[]) {
    if (!open) return;
    open.notebook = next;
    open.current = run(open.value, next);
    drawRun();
  }

  function drawRun() {
    if (!open) return;
    const o = open;
    renderRun(runBox, o.current, {
      question: (block, value) => act(answer(o.notebook, o.current, { block, answer: value })),
      fields: (block, values) => act(answer(o.notebook, o.current, { block, answer: values })),
      restart: () => act([]),
      rewind: (line) => act(o.notebook.slice(0, line)),
      back: () => act(back(o.notebook, o.current)),
      select: () => {},
      doc: (name) => {
        const doc = o.docs.find((d) => d.name === name);
        return doc ? { key: `${o.process.id}/${doc.name}/${doc.sha256}`, bytes: () => api.docBytes(o.process.id, doc) } : undefined;
      },
      upload: (file): FileRef => {
        const key = crypto.randomUUID();
        uploads.set(key, file);
        return { file: file.name, size: file.size, type: file.type, key };
      },
    });
    if (root.querySelector(".lib-run") !== runView) root.replaceChildren(runView);
    title.textContent = o.process.published!.title;
    crumb.textContent = o.process.published!.title;
    restart.hidden = o.current.used === 0;
    stepAi(o.current.at);
  }

  // AI steps call the model on the published version, which the server reads itself (aistep.ts).
  const stepAi = aiSteps({
    processId: () => open?.process.id ?? "",
    page: () => undefined,
    uploads,
    current: () => open?.current.at,
    record: (block, outcome) => open && act(answer(open.notebook, open.current, { block, ...outcome })),
  });

  // A process being gone through: where it sits (Processes / its name), its name, then the steps.
  const title = el("h1", { class: "lib-heading" });
  const crumb = el("span", { class: "lib-crumb-here" });
  const restart = el("button", { type: "button", class: "lib-restart", onclick: () => act([]) }, "Start over");
  const runView = el(
    "div",
    { class: "lib-run", "data-scroll": "" },
    el(
      "div",
      { class: "lib-page" },
      el(
        "nav",
        { class: "lib-crumbs", "aria-label": "Where you are" },
        el("button", { type: "button", class: "lib-crumb", onclick: () => close() }, "Processes"),
        el("span", { class: "lib-crumb-sep", "aria-hidden": "true" }, "/"),
        crumb,
        restart,
      ),
      title,
      runBox,
    ),
  );

  function close() {
    open = null;
    root.replaceChildren(listView);
    drawItems();
    search.focus();
  }

  // Fetched each time the screen opens, so a process published a moment ago is there.
  async function show() {
    if (!open) root.replaceChildren(listView);
    try {
      all = await api.published();
      drawItems();
    } catch (e) {
      fail(e);
    }
  }

  return {
    show,
    // This screen is the page's home: going home leaves a process being gone through, so the next
    // show() is the list.
    home() {
      open = null;
    },
  };
}

// List or grid, as this browser last had it. The list is quicker to scan, so it comes first.
type View = "list" | "grid";
const VIEW_KEY = "blocks-demo:processes-view";
function savedView(): View {
  try {
    return localStorage.getItem(VIEW_KEY) === "grid" ? "grid" : "list";
  } catch {
    return "list";
  }
}

const ICONS: Record<View, string> = {
  list: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/></svg>',
  grid: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/><rect x="14" y="14" width="7" height="7"/></svg>',
};
function icon(name: View): HTMLElement {
  const span = el("span", { class: "icon", "aria-hidden": "true" });
  span.innerHTML = ICONS[name];
  return span;
}
