// The AI tab, left: the process's documents, what to ask, and what the AI did. Its edits land in
// the editor as they happen, so the diagram and Run on the right follow along.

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

export interface AiHandlers {
  upload(files: File[]): void;
  remove(name: string): void;
  run(request: string): void;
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

export function renderAi(root: HTMLElement, s: AiState, on: AiHandlers): void {
  const request = el("textarea", { id: "ai-request", rows: 3, disabled: s.running }, s.request);
  const picker = el("input", {
    type: "file",
    multiple: true,
    accept: ".pdf,.txt,.md",
    disabled: s.running,
    onchange: (e: Event) => {
      const files = [...((e.target as HTMLInputElement).files ?? [])];
      if (files.length) on.upload(files);
    },
  });
  const parts: HTMLElement[] = [
    el(
      "section",
      { class: "ai-part" },
      el("h3", {}, `Documents for ${s.title}`),
      s.docs.length
        ? el(
            "ul",
            { class: "docs" },
            s.docs.map((d) =>
              el(
                "li",
                {},
                el("a", { href: on.docUrl(d), target: "_blank", rel: "noopener" }, d.name),
                el("span", { class: "muted" }, ` ${describe(d)}, ${size(d.size)}`),
                el("button", { type: "button", class: "small", disabled: s.running, title: `Remove ${d.name}`, onclick: () => on.remove(d.name) }, "Remove"),
              ),
            ),
          )
        : el("p", { class: "muted" }, "No documents yet."),
      el("label", { class: "upload" }, "Add documents (PDF, text, markdown) ", picker),
    ),
    el(
      "section",
      { class: "ai-part" },
      el("h3", {}, "What should it do?"),
      request,
      el(
        "div",
        { class: "row" },
        s.running
          ? el("button", { type: "button", onclick: on.stop }, "Stop")
          : el("button", { type: "button", class: "primary", onclick: () => on.run(request.value) }, "Run"),
        el("span", { class: "muted" }, "It sees this process's documents, its JSON and its problems, and edits the JSON. Each run starts fresh."),
      ),
    ),
  ];
  if (s.log.length || s.running || s.result || s.trouble) parts.push(results(s));
  root.replaceChildren(...parts);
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
  const state = !p ? "" : p.errors ? `${plural(p.errors, "error")} left, see the JSON tab` : p.warnings ? plural(p.warnings, "warning") : "no problems";
  const cost = s.cost !== undefined ? `, about $${s.cost.toFixed(2)}` : "";
  return el(
    "section",
    { class: "ai-part ai-results" },
    el("h3", {}, s.running ? "Working" : "What it did"),
    s.running
      ? el("p", { class: "ai-now" }, el("span", { class: "spin" }), el("span", {}, last ? brief(last.text) : "Starting..."), el("span", { class: "ai-elapsed" }, clock(Date.now() - (s.startedAt ?? Date.now()))))
      : s.result
        ? el("p", { class: `ai-outcome ${p?.errors ? "bad" : p?.warnings ? "warn" : "ok"}` }, [s.result, s.seconds !== undefined ? ` in ${clock(s.seconds * 1000)}` : "", state ? `, ${state}` : "", "."].join(""))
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
  );
}
