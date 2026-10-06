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
  log: { kind: "note" | "edit" | "refused" | "error" | "done"; text: string }[];
  summary: string;
  usage?: Usage;
  cost?: number;
}

export interface AiHandlers {
  upload(files: File[]): void;
  remove(name: string): void;
  run(request: string): void;
  stop(): void;
  docUrl(doc: Doc): string;
}

export const DEFAULT_REQUEST = "Draft this process from its documents.";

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
  if (s.log.length || s.running) parts.push(
      el(
          "section",
          { class: "ai-part" },
          el("h3", {}, s.running ? "Working..." : "What it did"),
          el("ol", { class: "ai-log" }, s.log.map((l) => el("li", { class: l.kind }, l.text))),
          s.summary ? el("pre", { class: "ai-summary" }, s.summary) : null,
          s.usage
            ? el(
                "p",
                { class: "muted small" },
                `${s.usage.input + s.usage.cacheWrite + s.usage.cacheRead} tokens in (${s.usage.cacheRead} from cache), ${s.usage.output} out. About $${(s.cost ?? 0).toFixed(2)} at list prices.`,
              )
            : null,
        ),
  );
  root.replaceChildren(...parts);
}
