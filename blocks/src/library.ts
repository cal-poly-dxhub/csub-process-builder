// The Processes screen: every published process, with a search. Pick one and go through its
// published version a step at a time, in the same Run view the Build screen tests with.

import { api, type Process } from "./api.ts";
import { samplesGetter } from "./demo.ts";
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

export function mountLibrary(root: HTMLElement): { show(): Promise<void> } {
  let all: Process[] = [];
  let query = "";
  let open: Open | null = null;
  const uploads = new Map<string, File>(); // files people chose, for this visit only

  const search = el("input", { type: "search", class: "lib-search", placeholder: "Search processes", "aria-label": "Search processes" });
  const items = el("div", { class: "lib-items" });
  const listView = el(
    "div",
    { class: "lib" },
    el("h1", {}, "Processes"),
    el("p", { class: "lib-lead" }, "Pick what you need to get done. Each one takes you through it a step at a time: what to fill in, who signs, what happens next."),
    search,
    items,
  );
  search.addEventListener("input", () => {
    query = search.value;
    drawItems();
  });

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
          p.published!.description ? el("span", { class: "lib-desc" }, p.published!.description) : null,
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
      draft: (block, draft) => act(answer(o.notebook, o.current, { block, draft })),
      fail: (block) => act(answer(o.notebook, o.current, { block, failed: true })),
      restart: () => act([]),
      select: () => {},
      fileUrl: (name) => {
        const doc = o.docs.find((d) => d.name === name);
        return doc ? api.docUrl(o.process.id, doc) : undefined;
      },
      upload: (file): FileRef => {
        const key = crypto.randomUUID();
        uploads.set(key, file);
        return { file: file.name, size: file.size, type: file.type, key };
      },
      samples: samplesGetter(o.process.id, o.json),
    });
    if (root.querySelector(".lib-run") !== runView) root.replaceChildren(runView);
    title.textContent = o.process.published!.title;
    backButton.disabled = o.current.used === 0;
  }

  const title = el("h2", {});
  const backButton = el("button", { type: "button", onclick: () => open && act(back(open.notebook, open.current)) }, "Back");
  const runView = el(
    "div",
    { class: "lib-run" },
    el(
      "header",
      { class: "bar lib-bar" },
      el("button", { type: "button", class: "link", onclick: () => close() }, "All processes"),
      title,
      el("div", { class: "actions" }, backButton, el("button", { type: "button", onclick: () => act([]) }, "Start over")),
    ),
    runBox,
  );

  function close() {
    open = null;
    root.replaceChildren(listView);
    drawItems();
    search.focus();
  }

  return {
    // Fetched each time the screen opens, so a process published a moment ago is there.
    async show() {
      if (!open) root.replaceChildren(listView);
      try {
        all = await api.published();
        drawItems();
      } catch (e) {
        fail(e);
      }
    },
  };
}
