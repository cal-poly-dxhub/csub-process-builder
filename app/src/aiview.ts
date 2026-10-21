// The Process Assistant, the left side of Build: a conversation, with what to ask and the
// process's documents below. It's the AI that drafts and edits the process (server/agent.ts); its
// edits land in the page as they happen, so the diagram and Run on the right follow. The
// conversation lives in the page only: reloading, switching process or New conversation ends it.

import { fillable, type Doc } from "./sources.ts";
import { el } from "./ui.ts";

export interface Usage {
  input: number;
  cacheWrite: number;
  cacheRead: number;
  output: number;
}

// One request and what came of it.
export interface Turn {
  request: string;
  running: boolean;
  log: { kind: "note" | "edit" | "refused" | "error"; text: string }[]; // every step, folded away
  summary: string;
  startedAt?: number;
  seconds?: number; // how long it took, once it's over
  problems?: { errors: number; warnings: number }; // the page's, after its last edit
  result?: string; // "Saved as v4", "No changes to save"
  trouble?: string; // why it stopped short, if it did
  usage?: Usage;
  cost?: number;
  open: { questions: boolean; steps: boolean }; // which folds are open
}

export interface AiState {
  title: string;
  docs: Doc[];
  draft: string; // what's in the box
  turns: Turn[]; // this conversation, oldest first
}

export const newTurn = (request: string): Turn => ({ request, running: true, log: [], summary: "", startedAt: Date.now(), open: { questions: false, steps: false } });

// The conversation so far, for the next request: each request and the reply it got. The
// assistant's steps and edits stay out; the page it gets is always the current one.
export const MAX_HISTORY = 10;
export function historyOf(turns: Turn[]): { request: string; reply: string }[] {
  return turns
    .filter((t) => !t.running)
    .slice(-MAX_HISTORY)
    .map((t) => ({ request: t.request, reply: t.summary.trim() || [t.result, t.trouble].filter(Boolean).join(". ") || "(no reply)" }));
}

export interface AiHandlers {
  upload(files: File[]): void;
  remove(name: string): void;
  run(request: string): void;
  reset(): void; // New conversation
  edit(draft: string): void; // the box's text, kept across redraws
  stop(): void;
  download(doc: Doc): void;
}

// The first way to start (SUGGESTIONS); the server uses it too when a request comes in empty.
export const DEFAULT_REQUEST = "Draft this process from its documents. Keep it to a maximum of 20 blocks; concise and helpful.";

const size = (n: number) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

function describe(d: Doc): string {
  if (d.type !== "application/pdf") return "text";
  const n = fillable(d).length;
  return n ? `PDF, ${n} fields` : "PDF";
}

// Small line icons, drawn inline.
const ICONS = {
  send: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 19V5M5 12l7-7 7 7"/></svg>',
  stop: '<svg viewBox="0 0 24 24" width="14" height="14"><rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor"/></svg>',
  file: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/></svg>',
  pencil: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>',
  plus: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>',
  x: '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M18 6L6 18M6 6l12 12"/></svg>',
};
function icon(name: keyof typeof ICONS): HTMLElement {
  const span = el("span", { class: "icon", "aria-hidden": "true" });
  span.innerHTML = ICONS[name];
  return span;
}

// The ways to start, under the empty box before the first request. Each fills the box, to send as is
// or change first; nothing runs until you send. The first is the request the server falls back on.
const SUGGESTIONS = [
  { label: "Draft it from the documents", text: DEFAULT_REQUEST },
  { label: "Make the help text plainer", text: "Make the help text shorter and plainer, without losing anything a person needs to fill it in." },
  { label: "Fix the problems", text: "Fix the problems the checker lists, changing as little as you can." },
];

// The left side of Build: the Process Assistant, laid out like Claude. Before the first request, a
// title with the box to ask in under it and a few ways to start; after, the conversation with the
// box under it. The process's documents sit in their own card just under the box, with room for
// full names. The conversation is this visit's: New conversation starts it over.
export function renderAi(root: HTMLElement, s: AiState, on: AiHandlers): void {
  const asked = s.turns.length > 0;
  const running = s.turns.at(-1)?.running ?? false;
  const request = el("textarea", { id: "ai-request", rows: 1, placeholder: asked ? "Ask a follow-up" : "Ask for a change to this process", disabled: running, "aria-label": "Ask the Process Assistant" }, s.draft);
  const send = running
    ? el("button", { type: "button", class: "ai-send stop", title: "Stop. Its edits so far stay.", "aria-label": "Stop", onclick: on.stop }, icon("stop"))
    : el("button", { type: "button", class: "ai-send", title: "Send (Enter)", "aria-label": "Send", disabled: !s.draft.trim(), onclick: () => on.run(request.value) }, icon("send"));
  request.addEventListener("input", () => {
    on.edit(request.value);
    if (!running) (send as HTMLButtonElement).disabled = !request.value.trim();
  });
  request.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing && !running && request.value.trim()) {
      e.preventDefault();
      on.run(request.value);
    }
  });
  const picker = el("input", {
    type: "file",
    multiple: true,
    accept: ".pdf,.txt,.md",
    disabled: running,
    hidden: true,
    onchange: (e: Event) => {
      const files = [...((e.target as HTMLInputElement).files ?? [])];
      if (files.length) on.upload(files);
    },
  });

  const documents = el(
    "section",
    { class: "ai-docs" },
    el(
      "div",
      { class: "ai-docs-head" },
      el("h3", {}, "Documents", s.docs.length ? el("span", { class: "count" }, ` ${s.docs.length}`) : null),
      el("label", { class: "ai-add", title: "Add documents: PDF, text or markdown" }, icon("plus"), "Add", picker),
    ),
    s.docs.length
      ? el(
          "ul",
          { class: "docs" },
          s.docs.map((d) =>
            el(
              "li",
              { class: "doc-row" },
              icon("file"),
              el("button", { type: "button", class: "doc-name", title: `Download ${d.name}`, onclick: () => on.download(d) }, d.name),
              el("span", { class: "doc-meta" }, ` ${describe(d)}, ${size(d.size)}`),
              el("button", { type: "button", class: "doc-remove", disabled: running, title: `Remove ${d.name}`, "aria-label": `Remove ${d.name}`, onclick: () => on.remove(d.name) }, icon("x")),
            ),
          ),
        )
      : el("p", { class: "ai-docs-empty" }, "Drop the forms and documents this process comes from here, or click Add: PDF, text or markdown."),
  );
  const fresh = asked
    ? el("button", { type: "button", class: "ai-new", disabled: running, title: "Start over: the assistant forgets this conversation", onclick: on.reset }, icon("pencil"), "New conversation")
    : null;
  const box = el("div", { class: "ai-box" }, request, el("div", { class: "ai-box-row" }, fresh, send));

  if (!asked) {
    root.replaceChildren(
      el(
        "div",
        { class: "ai-home ai-welcome" },
        el("h2", {}, "Process Assistant"),
        el("p", {}, "I can help synthesize information into helpful, repeatable processes."),
        box,
        documents,
        el(
          "div",
          { class: "ai-suggestions" },
          SUGGESTIONS.map((x) =>
            el("button", {
              type: "button",
              class: "ai-suggestion",
              onclick: () => {
                request.value = x.text;
                request.dispatchEvent(new Event("input"));
                request.focus();
              },
            }, x.label),
          ),
        ),
      ),
    );
    return;
  }
  const thread = el(
    "div",
    { class: "ai-thread" },
    s.turns.map((t) => [el("div", { class: "you-said" }, el("p", {}, t.request)), results(t)]),
  );
  root.replaceChildren(thread, el("div", { class: "ai-composer" }, box, documents));
  thread.scrollTop = thread.scrollHeight;
}

// Files dropped anywhere on the assistant's side go to the process's documents, the way Claude
// takes files dropped on a conversation. Set up once on the panel; accept() says whether it's
// taking them right now (not while the assistant works).
export function acceptDrops(root: HTMLElement, accept: () => boolean, add: (files: File[]) => void): void {
  let depth = 0; // dragenter and dragleave fire for every element the drag crosses
  const carriesFiles = (e: DragEvent) => !!e.dataTransfer?.types.includes("Files");
  const done = () => {
    depth = 0;
    root.classList.remove("dropping");
  };
  root.addEventListener("dragenter", (e) => {
    if (!carriesFiles(e) || !accept()) return;
    depth++;
    root.classList.add("dropping");
  });
  root.addEventListener("dragover", (e) => {
    if (!carriesFiles(e) || !accept()) return;
    e.preventDefault();
    e.dataTransfer!.dropEffect = "copy";
  });
  root.addEventListener("dragleave", (e) => {
    if (carriesFiles(e) && --depth <= 0) done();
  });
  root.addEventListener("drop", (e) => {
    if (!carriesFiles(e)) return;
    done();
    if (!accept()) return;
    e.preventDefault();
    add([...e.dataTransfer!.files]);
  });
}

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

// 42s, 1m 26s
export function clock(ms: number): string {
  const t = Math.max(0, Math.round(ms / 1000));
  return t < 60 ? `${t}s` : `${Math.floor(t / 60)}m ${t % 60}s`;
}

// A note in one line: its first sentence, without markdown.
export function brief(text: string, max = 120): string {
  const first = text.replace(/\*\*|__|`/g, "").replace(/^#+\s*/gm, "").trim().split("\n")[0].trim();
  const sentence = /^(.+?[.!?])(\s|$)/.exec(first)?.[1] ?? first;
  return sentence.length > max ? `${sentence.slice(0, max - 1).trimEnd()}...` : sentence;
}

// The AI ends with "Summary: ... Open questions: - ...". Anything it says before that is its own
// remark, not the summary.
export function splitSummary(raw: string): { remark: string; summary: string; questions: string[] } {
  const text = raw.replace(/\*\*|__/g, "").replace(/^\s*-{3,}\s*$/gm, ""); // "**Summary:**", "---"
  const at = text.search(/(^|\n)\s*Summary:/i);
  const remark = at > 0 ? text.slice(0, at).trim() : "";
  const rest = (at >= 0 ? text.slice(at) : text).replace(/^\s*Summary:\s*/i, "");
  const [summary, list = ""] = rest.split(/\n\s*Open questions:\s*/i);
  const questions: string[] = [];
  for (const line of list.split("\n").map((l) => l.trim()).filter(Boolean)) {
    if (line.startsWith("- ")) questions.push(line.slice(2).trim());
    else if (questions.length) questions[questions.length - 1] += ` ${line}`;
    else questions.push(line);
  }
  return { remark, summary: summary.trim(), questions: questions.filter((q) => !/^none\.?$/i.test(q)) };
}

// What it's doing, or what it did: one line, the summary, and the rest folded away.
function results(s: Turn): HTMLElement {
  const { summary, questions } = splitSummary(s.summary);
  const fold = (key: keyof Turn["open"], label: string, ...kids: (HTMLElement | null)[]) => {
    const d = el("details", { class: "ai-more", open: s.open[key] }, el("summary", {}, label), ...kids);
    d.addEventListener("toggle", () => (s.open[key] = d.open));
    return d;
  };
  const last = s.log[s.log.length - 1];
  const p = s.problems;
  const state = !p ? "" : p.errors ? `${plural(p.errors, "error")} left, in red on the diagram` : p.warnings ? plural(p.warnings, "warning") : "no problems";
  return el(
    "div",
    { class: "ai-reply" },
    el(
      "div",
      { class: "ai-results" },
      s.running
        ? el("p", { class: "ai-now" }, el("span", { class: "spin" }), el("span", {}, last ? brief(last.text) : "Starting..."), el("span", { class: "ai-elapsed" }, clock(Date.now() - (s.startedAt ?? Date.now()))))
        : s.result
          ? el("p", { class: `ai-outcome ${p?.errors ? "bad" : p?.warnings ? "warn" : "ok"}` }, el("span", { class: "dot" }), [s.result, s.seconds !== undefined ? ` in ${clock(s.seconds * 1000)}` : "", state ? `, ${state}` : "", "."].join(""))
          : null,
      s.trouble ? el("p", { class: "ai-trouble" }, s.trouble) : null,
      !s.running && summary ? el("p", { class: "ai-summary" }, summary) : null,
      !s.running && questions.length
        ? fold("questions", plural(questions.length, "open question"), el("ul", { class: "ai-questions" }, questions.map((q) => el("li", {}, q))))
        : null,
      s.log.length
        ? fold(
            "steps",
            // The price is inside, under the steps; the line itself stays about the work.
            `${s.running ? "Steps so far" : "How it got there"}: ${plural(s.log.length, "step")}`,
            el("ol", { class: "ai-log" }, s.log.map((l) => el("li", { class: l.kind }, l.kind === "note" ? l.text.replace(/\*\*|__/g, "") : l.text))),
            s.usage
              ? el(
                  "p",
                  { class: "muted small" },
                  `${s.usage.input + s.usage.cacheWrite + s.usage.cacheRead} tokens in (${s.usage.cacheRead} from cache), ${s.usage.output} out. About $${(s.cost ?? 0).toFixed(2)} at list prices.`,
                )
              : null,
          )
        : null,
    ),
  );
}
