// The Process Assistant, the left side of Build: a conversation, with what to ask and the
// process's documents below. It's the AI that drafts and edits the process (server/agent.ts). Its edits land in the page as they happen, so the diagram and Run on the right follow.

import { fillable, type Doc } from "./sources.ts";
import { el } from "./ui.ts";

export interface Usage {
  input: number;
  cacheWrite: number;
  cacheRead: number;
  output: number;
}

export interface AiState {
  title: string;
  docs: Doc[];
  request: string; // what was sent
  draft: string; // what's in the box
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

export interface AiHandlers {
  upload(files: File[]): void;
  remove(name: string): void;
  run(request: string): void;
  edit(draft: string): void; // the box's text, kept across redraws
  stop(): void;
  docUrl(doc: Doc): string;
}

// The request box starts with this; the server uses it too when the box is left empty.
export const DEFAULT_REQUEST = "Draft this process from its documents. Keep it to a maximum of 15 blocks; concise and helpful.";

const size = (n: number) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

function describe(d: Doc): string {
  if (d.type !== "application/pdf") return "text";
  const n = fillable(d).length;
  return n ? `PDF, ${n} fillable fields` : "PDF";
}

// Small line icons, drawn inline.
const ICONS = {
  send: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 19V5M5 12l7-7 7 7"/></svg>',
  stop: '<svg viewBox="0 0 24 24" width="14" height="14"><rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor"/></svg>',
  attach: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48"/></svg>',
  file: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/></svg>',
  // Lucide's "workflow" (ISC license): two steps and the arrow between them.
  mark: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="8" height="8" x="3" y="3" rx="2"/><path d="M7 11v4a2 2 0 0 0 2 2h4"/><rect width="8" height="8" x="13" y="13" rx="2"/></svg>',
  x: '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M18 6L6 18M6 6l12 12"/></svg>',
};
function icon(name: keyof typeof ICONS): HTMLElement {
  const span = el("span", { class: "icon", "aria-hidden": "true" });
  span.innerHTML = ICONS[name];
  return span;
}

// Ready-made requests, before the first one. They fill the box; nothing runs until you send.
const SUGGESTIONS = [
  { label: "Draft it from the documents", text: DEFAULT_REQUEST },
  { label: "Make the help text plainer", text: "Make the help text shorter and plainer, without losing anything a person needs to fill it in." },
  { label: "Fix the problems", text: "Fix the problems the checker lists, changing as little as you can." },
];

// The left side of Build: the Process Assistant. The conversation above, what to ask and the
// process's documents below. Each request starts fresh, so the conversation is the latest one.
export function renderAi(root: HTMLElement, s: AiState, on: AiHandlers): void {
  const asked = s.running || s.log.length > 0 || !!s.result || !!s.trouble;
  const request = el("textarea", { id: "ai-request", rows: 2, placeholder: "Ask for a change to this process", disabled: s.running, "aria-label": "Ask the Process Assistant" }, s.draft);
  const send = s.running
    ? el("button", { type: "button", class: "ai-send stop", title: "Stop", "aria-label": "Stop", onclick: on.stop }, icon("stop"))
    : el("button", { type: "button", class: "ai-send", title: "Send", "aria-label": "Send", disabled: !s.draft.trim(), onclick: () => on.run(request.value) }, icon("send"));
  request.addEventListener("input", () => {
    on.edit(request.value);
    if (!s.running) (send as HTMLButtonElement).disabled = !request.value.trim();
  });
  request.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing && !s.running && request.value.trim()) {
      e.preventDefault();
      on.run(request.value);
    }
  });
  const picker = el("input", {
    type: "file",
    multiple: true,
    accept: ".pdf,.txt,.md",
    disabled: s.running,
    hidden: true,
    onchange: (e: Event) => {
      const files = [...((e.target as HTMLInputElement).files ?? [])];
      if (files.length) on.upload(files);
    },
  });

  const thread = el("div", { class: "ai-thread" });
  if (!asked) {
    thread.append(
      el(
        "div",
        { class: "ai-welcome" },
        el("span", { class: "ai-avatar" }, icon("mark")),
        el("h2", {}, "Process Assistant"),
        el("p", {}, `I can draft ${s.title || "this process"} from its documents, change any part of it, and check every path as I go. When I'm done, I save a new version.`),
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
  } else {
    thread.append(el("div", { class: "ai-msg you-said" }, el("p", {}, s.request)), results(s));
  }

  const composer = el(
    "div",
    { class: "ai-composer" },
    el(
      "div",
      { class: "ai-docs" },
      el("span", { class: "ai-docs-label" }, s.docs.length ? "Documents" : "No documents yet"),
      el(
        "ul",
        { class: "docs" },
        s.docs.map((d) =>
          el(
            "li",
            { class: "doc-chip", title: `${d.name}: ${describe(d)}, ${size(d.size)}` },
            icon("file"),
            el("a", { href: on.docUrl(d), target: "_blank", rel: "noopener" }, d.name),
            el("span", { class: "doc-meta" }, ` ${describe(d)}, ${size(d.size)}`),
            el("button", { type: "button", class: "doc-remove", disabled: s.running, title: `Remove ${d.name}`, "aria-label": `Remove ${d.name}`, onclick: () => on.remove(d.name) }, icon("x")),
          ),
        ),
      ),
    ),
    el(
      "div",
      { class: "ai-box" },
      request,
      el(
        "div",
        { class: "ai-box-row" },
        el("label", { class: "ai-attach", title: "Add documents: PDF, text or markdown" }, icon("attach"), "Add documents", picker),
        el("span", { class: "ai-hint" }, s.running ? "Working. Stop keeps its edits so far." : "Enter to send, Shift+Enter for a new line"),
        send,
      ),
    ),
  );
  root.replaceChildren(thread, composer);
  thread.scrollTop = thread.scrollHeight;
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
function results(s: AiState): HTMLElement {
  const { summary, questions } = splitSummary(s.summary);
  const fold = (key: keyof AiState["open"], label: string, ...kids: (HTMLElement | null)[]) => {
    const d = el("details", { class: "ai-more", open: s.open[key] }, el("summary", {}, label), ...kids);
    d.addEventListener("toggle", () => (s.open[key] = d.open));
    return d;
  };
  const last = s.log[s.log.length - 1];
  const p = s.problems;
  const state = !p ? "" : p.errors ? `${plural(p.errors, "error")} left, in red on the diagram` : p.warnings ? plural(p.warnings, "warning") : "no problems";
  const cost = s.cost !== undefined ? `, about $${s.cost.toFixed(2)}` : "";
  return el(
    "div",
    { class: "ai-msg ai-said" },
    el("span", { class: "ai-avatar", title: "Process Assistant" }, icon("mark")),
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
            `${s.running ? "Steps so far" : "How it got there"}: ${plural(s.log.length, "step")}${cost}`,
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
