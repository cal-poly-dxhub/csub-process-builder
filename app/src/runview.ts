// A process as the person goes through it, one step at a time: what's new since their last answer
// (a message, a form to download, who signs), then the next thing to answer. What they've answered
// so far folds away under the step, each with a way back to change it. Build's Run tab and the
// Processes screen both draw it.

import { saveAs } from "./api.ts";
import { madeUpFile, type Sample } from "./demo.ts";
import { readFields, type At, type FieldSpec, type FileRef, type Run, type Step, type Values } from "./engine.ts";
import { fillPdf } from "./files.ts";
import type { Path } from "./types.ts";
import { el, shown } from "./ui.ts";

export interface Handlers {
  question(block: string, value: string): void;
  fields(block: string, values: Values): void;
  draft(block: string, draft: Values): void;
  fail(block: string): void;
  restart(): void;
  select(path: Path): void; // show this place in the JSON
  upload(file: File): FileRef;
  doc(name: string): { key: string; bytes(): Promise<ArrayBuffer> } | undefined; // one of the process's documents, if it has it
  rewind(line: number): void; // back to an earlier answer, to change it
  back?: () => void; // one step back; drawn as a Back link above the step when given
  samples?: () => Promise<Record<string, Sample>>; // demo answers: forms get a small Autofill button
}

// Small line icons, drawn inline.
const ICONS = {
  file: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/></svg>',
  filled: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/><path d="m9 15 2 2 4-4"/></svg>',
  link: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/></svg>',
  back: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m15 18-6-6 6-6"/></svg>',
};
export function icon(name: keyof typeof ICONS): HTMLElement {
  const span = el("span", { class: "icon", "aria-hidden": "true" });
  span.innerHTML = ICONS[name];
  return span;
}

type Ask = Extract<Step, { kind: "question" | "fields" | "ai" }>;
const isAsk = (s: Step): s is Ask => s.kind === "question" || s.kind === "fields" || s.kind === "ai";

export function renderRun(root: HTMLElement, r: Run, on: Handlers): void {
  const lastAsk = r.steps.map(isAsk).lastIndexOf(true);
  const fresh = r.steps.slice(lastAsk + 1); // shown since the last answer
  const asked = r.steps.filter(isAsk);
  const docs = r.at.kind === "end" ? r.steps.slice(0, lastAsk + 1).filter((s) => s.kind === "file" || s.kind === "fill") : [];
  root.replaceChildren(
    el(
      "div",
      { class: "guide conversation" },
      on.back && r.used > 0 ? el("button", { type: "button", class: "g-back", onclick: on.back }, icon("back"), "Back") : null,
      fresh.map((x) => showStep(x, on)),
      current(r.at, on, asked.length + 1, docs),
      answered(asked, on),
    ),
  );
  // A new step starts at the top; redrawing the same one (a typo in a form) stays put.
  const screen = `${r.used}:${r.at.kind}:${"block" in r.at ? r.at.block : ""}`;
  if (root.dataset.screen !== screen) {
    root.dataset.screen = screen;
    (root.closest<HTMLElement>("[data-scroll]") ?? root).scrollTop = 0;
  }
}

// Text as the person reads it: lines starting with "- " make a list, the rest are paragraphs.
function prose(text: string): HTMLElement[] {
  const out: HTMLElement[] = [];
  let items: HTMLElement[] = [];
  const close = () => {
    if (items.length) out.push(el("ul", {}, items));
    items = [];
  };
  for (const line of text.split("\n").map((l) => l.trim())) {
    if (!line) close();
    else if (line.startsWith("- ")) items.push(el("li", {}, line.slice(2)));
    else {
      close();
      out.push(el("p", {}, line));
    }
  }
  close();
  return out;
}

// A button that fetches a document and hands it to the person.
export function downloadButton(name: string, bytes: () => Promise<ArrayBuffer>, cls = "button"): HTMLElement {
  const b = el("button", { type: "button", class: cls }, "Download");
  b.addEventListener("click", async () => {
    b.disabled = true;
    try {
      saveAs(name, await bytes(), name.endsWith(".pdf") ? "application/pdf" : "application/octet-stream");
    } catch (e) {
      b.textContent = (e as Error).message;
    }
    b.disabled = false;
  });
  return b;
}

// A document or link as one row: what it is, then the button for it.
function docRow(kind: keyof typeof ICONS, title: string, sub: string, action: HTMLElement, cls = ""): HTMLElement {
  return el("div", { class: `g-doc ${cls}` }, el("span", { class: "g-doc-icon" }, icon(kind)), el("div", { class: "g-doc-text" }, el("p", { class: "g-doc-title" }, title), el("p", { class: "g-doc-sub" }, sub)), action);
}

function fillRow(s: Extract<Step, { kind: "fill" }>, on: Handlers): HTMLElement {
  const slot = el("span", { class: "g-wait" }, "Filling it in...");
  const doc = on.doc(s.file);
  (doc ? fillPdf(doc.key, doc.bytes, s.values) : Promise.reject(new Error(`the process has no document named "${s.file}"`))).then(
    (blob) => slot.replaceChildren(el("button", { type: "button", class: "button primary", onclick: () => saveAs(`filled-${s.file}`, blob) }, "Download")),
    (e: Error) => slot.replaceChildren(el("span", { class: "err" }, `Couldn't fill the form: ${e.message}`)),
  );
  const filled = s.values.filter((v) => v.value);
  return el(
    "div",
    { class: "shown g-fill", "data-block": s.index },
    docRow("filled", "Your form is ready", `${s.file}, filled in with your answers`, slot, "ready"),
    s.text ? el("div", { class: "g-note" }, prose(s.text)) : null,
    el(
      "details",
      { class: "g-more" },
      el("summary", {}, `What's filled in (${filled.length} of ${s.values.length} fields)`),
      el("dl", {}, s.values.map((v) => [el("dt", {}, v.field), el("dd", {}, v.value || "Left blank")])),
    ),
  );
}

function showStep(s: Step, on: Handlers): HTMLElement | null {
  const tag = { "data-block": s.index };
  switch (s.kind) {
    case "info":
      return el("div", { class: "shown g-info", ...tag }, prose(s.text));
    case "card": {
      const mine = s.rows.slice(0, s.yours);
      const theirs = s.rows.slice(s.yours);
      const rows = (list: typeof s.rows) => list.map((row) => el("li", {}, el("span", { class: "g-who" }, row.who), el("span", { class: "g-what" }, row.what)));
      return el(
        "section",
        { class: "shown g-signers", ...tag },
        el("h3", {}, s.text),
        mine.length ? el("ol", { class: "g-steps" }, rows(mine)) : null,
        mine.length && theirs.length ? el("p", { class: "g-split" }, "Your part ends here. The rest is handled for you.") : null,
        theirs.length ? el("ol", { class: "g-steps theirs", start: mine.length + 1, style: `counter-reset: step ${mine.length}` }, rows(theirs)) : null,
      );
    }
    case "file": {
      const doc = on.doc(s.file);
      return el("div", { class: "shown", ...tag }, docRow("file", s.text || s.file, s.file, doc ? downloadButton(s.file, doc.bytes) : el("span", { class: "err" }, "Missing")));
    }
    case "link": {
      let host = s.url;
      try {
        host = new URL(s.url).host;
      } catch {
        /* shown as written */
      }
      return el("div", { class: "shown", ...tag }, docRow("link", s.text || host, host, el("a", { class: "button", href: s.url, target: "_blank", rel: "noopener" }, "Open")));
    }
    case "fill":
      return fillRow(s, on);
    case "ai":
      return el(
        "details",
        { class: "shown g-ai", ...tag },
        el("summary", {}, `AI step: ${s.title}`),
        given(s.inputs),
        s.failed
          ? el("p", { class: "err" }, "It failed, so the next step starts empty.")
          : el("div", {}, el("p", { class: "muted" }, "It returned:"), el("dl", {}, Object.entries(s.draft ?? {}).map(([k, v]) => [el("dt", {}, k), el("dd", {}, shown(v))]))),
      );
    default:
      return null;
  }
}

function given(inputs: Values) {
  const names = Object.keys(inputs);
  return names.length
    ? el("div", {}, el("p", { class: "muted" }, "It was given:"), el("dl", {}, names.map((k) => [el("dt", {}, k), el("dd", {}, shown(inputs[k]))])))
    : el("p", { class: "muted" }, "It was given no answers.");
}

// What they've answered so far, folded away, each with a way back to change it.
function answered(asked: Ask[], on: Handlers): HTMLElement | null {
  const rows = asked.filter((a): a is Extract<Ask, { kind: "question" | "fields" }> => a.kind !== "ai");
  if (!rows.length) return null;
  return el(
    "details",
    { class: "g-answers" },
    el("summary", {}, `Your answers so far (${rows.length})`),
    el(
      "dl",
      {},
      rows.map((a) => [
        el("dt", {}, a.title),
        el(
          "dd",
          {},
          a.kind === "question" ? el("span", {}, a.label) : el("span", {}, a.answer.map((x) => `${x.label}: ${shown(x.value)}`).join("\n")),
          el("button", { type: "button", class: "g-change", onclick: () => on.rewind(a.line), title: "Go back to this step" }, "Change"),
        ),
      ]),
    ),
  );
}

function current(at: At, on: Handlers, n: number, docs: Step[]): HTMLElement {
  switch (at.kind) {
    case "question":
      return el(
        "section",
        { class: "now g-ask", "data-block": at.index },
        el("p", { class: "g-caption" }, `Step ${n}`),
        el("h2", {}, at.text),
        at.help ? el("p", { class: "g-help" }, at.help) : null,
        el(
          "div",
          { class: "answers g-options" },
          at.options.map((o) =>
            el(
              "button",
              { type: "button", class: ["answer", o.value === at.draft && "drafted", o.value === at.previous && "previous"].filter(Boolean).join(" "), onclick: () => on.question(at.block, o.value) },
              el("span", { class: "g-radio", "aria-hidden": "true" }),
              o.label,
              o.value === at.draft ? el("span", { class: "tag" }, "AI suggests") : null,
            ),
          ),
        ),
      );
    case "fields":
      return fieldsForm(at, on, n);
    case "ai":
      return aiForm(at, on);
    case "end":
      return el(
        "section",
        { class: "now end g-done", "data-block": at.index },
        el("h2", {}, "You're done"),
        docs.length ? el("div", { class: "g-docs" }, el("p", { class: "g-caption" }, "From earlier steps"), docs.map((d) => (d.kind === "fill" ? fillRow(d, on) : showStep(d, on)))) : null,
        el("button", { type: "button", class: "secondary", onclick: on.restart }, "Start over"),
      );
    case "stopped":
      return el(
        "section",
        { class: "now stopped" },
        el("h2", {}, "The run stopped here"),
        el("p", {}, at.message),
        el("button", { type: "button", onclick: () => on.select(at.path) }, "Show me in the JSON"),
      );
  }
}

// One input per field, by type. `prefill` is what's already there; drafted fields are marked.
function input(f: FieldSpec, prefill: Values, on: Handlers, files: Map<string, FileRef>): HTMLElement {
  const id = `f-${f.name}`;
  const value = prefill[f.name];
  switch (f.type) {
    case "longtext":
      return el("textarea", { id, name: f.name, rows: 4 }, value === undefined ? "" : String(value));
    case "date":
      return el("input", { id, name: f.name, type: "date", value: value === undefined ? undefined : String(value) });
    case "choice":
      return el(
        "select",
        { id, name: f.name },
        el("option", { value: "" }, "Pick one"),
        (f.options ?? []).map((o) => el("option", { value: o.value, selected: o.value === value }, o.label)),
      );
    case "file": {
      const kept = typeof value === "object" ? (value as FileRef) : undefined;
      if (kept) files.set(f.name, kept);
      const picker = el("input", {
        id,
        name: f.name,
        type: "file",
        onchange: (e: Event) => {
          const file = (e.target as HTMLInputElement).files?.[0];
          if (file) files.set(f.name, on.upload(file));
        },
      });
      return el("div", { class: "file-input" }, picker, kept ? el("span", { class: "muted" }, `Keeping ${kept.file}`) : null);
    }
    default:
      return el("input", { id, name: f.name, type: "text", inputmode: f.type === "number" ? "decimal" : undefined, value: value === undefined ? undefined : String(value), autocomplete: "off" });
  }
}

// What's in the form now, as the engine wants it: text for typed fields, the file for uploads.
function collect(form: HTMLFormElement, fields: FieldSpec[], files: Map<string, FileRef>): Record<string, unknown> {
  const data = new FormData(form);
  const input: Record<string, unknown> = {};
  for (const f of fields) input[f.name] = f.type === "file" ? files.get(f.name) : data.get(f.name) ?? undefined;
  return input;
}

function fieldsForm(at: Extract<At, { kind: "fields" }>, on: Handlers, n: number): HTMLElement {
  const files = new Map<string, FileRef>();
  let errors = at.errors;
  const form = el("form", { class: "fields", novalidate: true });
  const draw = () => {
    form.replaceChildren(
      ...at.fields.map((f) =>
        el(
          "div",
          { class: errors[f.name] ? "field bad" : "field" },
          el("label", { for: `f-${f.name}` }, f.label, at.drafted.includes(f.name) ? el("span", { class: "tag" }, "Filled in by AI: check it") : null, f.help ? el("span", { class: "hint" }, f.help) : null),
          input(f, at.prefill, on, files),
          errors[f.name] ? el("span", { class: "msg" }, errors[f.name]) : null,
        ),
      ),
      el("div", { class: "row" }, el("button", { type: "submit", class: "primary" }, "Continue"), autofill(form, at.fields, on, files)),
    );
  };
  draw();
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const read = readFields(at.fields, collect(form, at.fields, files));
    if (Object.keys(read.errors).length) {
      // Keep what they typed; show what's wrong.
      Object.assign(at.prefill, collect(form, at.fields, files) as Values);
      errors = read.errors;
      draw();
      return;
    }
    on.fields(at.block, read.values);
  });
  return el("section", { class: "now g-ask", "data-block": at.index }, el("p", { class: "g-caption" }, `Step ${n}`), el("h2", {}, at.text), at.help ? el("p", { class: "g-help" }, at.help) : null, form);
}

// Demo only: puts the sample answers in the form, without sending it, so the audience sees them.
// An upload with no sample gets a made-up PDF.
function autofill(form: HTMLFormElement, fields: FieldSpec[], on: Handlers, files: Map<string, FileRef>): HTMLElement | null {
  const get = on.samples;
  if (!get || !fields.length) return null;
  const button = el("button", { type: "button", class: "demo-fill", title: "For trying it out: fills in made-up answers. Builders only." }, "Autofill (dev mode only)");
  button.addEventListener("click", async () => {
    button.disabled = true;
    button.textContent = "Filling...";
    try {
      const samples = await get();
      for (const f of fields) {
        const sample = samples[f.name];
        const box = form.querySelector<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(`[name="${f.name}"]`);
        if (!box) continue;
        if (box instanceof HTMLInputElement && box.type === "file") {
          const file = typeof sample === "function" ? await sample() : await madeUpFile(f.label);
          const picked = new DataTransfer();
          picked.items.add(file);
          box.files = picked.files;
          files.set(f.name, on.upload(file));
        } else if (typeof sample === "string") box.value = sample;
      }
      button.textContent = "Autofill (dev mode only)";
    } catch (e) {
      button.textContent = "Autofill failed";
      button.title = (e as Error).message;
    }
    button.disabled = false;
  });
  return button;
}

// The demo has no model yet, so you play it: write what it would return for the next Ask.
function aiForm(at: Extract<At, { kind: "ai" }>, on: Handlers): HTMLElement {
  const fields = (at.target.fields ?? []).filter((f) => f.type !== "file").map((f) => ({ ...f, required: false }));
  const files = new Map<string, FileRef>();
  const form = el("form", { class: "fields", novalidate: true });
  const choice: FieldSpec | undefined = at.target.options ? { name: at.target.block, label: "The answer it suggests", type: "choice", required: false, options: at.target.options } : undefined;
  const all = choice ? [choice] : fields;
  form.append(
    ...all.map((f) => el("div", { class: "field" }, el("label", { for: `f-${f.name}` }, f.label), input(f, {}, on, files))),
    el(
      "div",
      { class: "row" },
      el("button", { type: "submit", class: "primary" }, "Use this as its answer"),
      el("button", { type: "button", onclick: () => on.fail(at.block) }, "Fail"),
      autofill(form, all, on, files),
    ),
  );
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const read = readFields(all, collect(form, all, files));
    on.draft(at.block, read.values);
  });
  return el(
    "section",
    { class: "now ai", "data-block": at.index },
    el("p", { class: "kind" }, `AI step: ${at.title}`),
    el("h2", {}, "You're the model"),
    el("p", {}, el("strong", {}, "Instructions: "), at.instructions),
    given(at.inputs),
    el("p", { class: "muted" }, "Write what it would return. It fills the next step for the person to check. Leave a field empty and the person fills it in."),
    form,
  );
}
