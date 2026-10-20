// The Run tab: the process as the person goes through it, as a conversation. What's happened so
// far stays on screen; the step it's waiting at is at the bottom.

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
  fileUrl(name: string): string | undefined; // where to download one of the process's documents
  samples?: () => Promise<Record<string, Sample>>; // demo answers: forms get a small Autofill button
}

export function renderRun(root: HTMLElement, r: Run, on: Handlers): void {
  root.replaceChildren(el("div", { class: "conversation" }, r.steps.map((s) => step(s, on)), current(r.at, on)));
  root.querySelector(".now")?.scrollIntoView({ block: "end" });
}

function kind(text: string, cls = "") {
  return el("p", { class: `kind ${cls}` }, text);
}

function step(s: Step, on: Handlers): HTMLElement {
  const tag = { "data-block": s.index };
  switch (s.kind) {
    case "question":
      return el("div", { class: "turn", ...tag }, el("p", { class: "said" }, s.text), el("p", { class: "you" }, s.label));
    case "fields":
      return el(
        "div",
        { class: "turn", ...tag },
        el("p", { class: "said" }, s.text),
        el("div", { class: "you" }, el("dl", {}, s.answer.map((a) => [el("dt", {}, a.label), el("dd", {}, shown(a.value))]))),
      );
    case "info":
      return el("div", { class: "card show", ...tag }, kind("Info"), el("p", {}, s.text));
    case "card":
      return el(
        "div",
        { class: "card show", ...tag },
        kind("Card"),
        el("h3", {}, s.text),
        el(
          "ol",
          { class: "chain" },
          s.rows.flatMap((row, i) => [
            el("li", { class: i < s.yours ? "" : "theirs" }, el("strong", {}, row.who), ` ${row.what}`),
            i === s.yours - 1 && s.yours < s.rows.length ? el("li", { class: "split" }, "Your part ends here. The rest is handled for you.") : null,
          ]),
        ),
      );
    case "file":
      return el(
        "div",
        { class: "card show", ...tag },
        kind("File"),
        el("p", {}, s.text),
        on.fileUrl(s.file) ? el("a", { class: "button", href: on.fileUrl(s.file), download: s.file }, `Download ${s.file}`) : el("p", { class: "err" }, `The process has no document named "${s.file}"`),
      );
    case "link":
      return el("div", { class: "card show", ...tag }, kind("Link"), el("p", {}, s.text), el("a", { class: "button", href: s.url, target: "_blank", rel: "noopener" }, "Open"), el("p", { class: "url" }, s.url));
    case "fill": {
      const slot = el("span", { class: "muted" }, "Filling in the form...");
      const url = on.fileUrl(s.file);
      (url ? fillPdf(url, s.values) : Promise.reject(new Error(`the process has no document named "${s.file}"`))).then(
        (url) => slot.replaceChildren(el("a", { class: "button", href: url, download: `filled-${s.file}` }, "Download the filled form")),
        (e: Error) => slot.replaceChildren(el("span", { class: "err" }, `Couldn't fill the form: ${e.message}`)),
      );
      return el(
        "div",
        { class: "card fill", ...tag },
        kind("Fill form"),
        el("p", {}, s.text),
        el("dl", {}, s.values.map((v) => [el("dt", {}, v.field), el("dd", {}, v.value || "(blank)")])),
        slot,
      );
    }
    case "ai":
      return el(
        "div",
        { class: "card ai", ...tag },
        kind(`AI step: ${s.title}`),
        given(s.inputs),
        s.failed
          ? el("p", { class: "err" }, "It failed, so the next step starts empty.")
          : el("div", {}, el("p", { class: "muted" }, "It returned:"), el("dl", {}, Object.entries(s.draft ?? {}).map(([k, v]) => [el("dt", {}, k), el("dd", {}, shown(v))]))),
      );
  }
}

function given(inputs: Values) {
  const names = Object.keys(inputs);
  return names.length
    ? el("div", {}, el("p", { class: "muted" }, "It was given:"), el("dl", {}, names.map((k) => [el("dt", {}, k), el("dd", {}, shown(inputs[k]))])))
    : el("p", { class: "muted" }, "It was given no answers.");
}

function current(at: At, on: Handlers): HTMLElement {
  switch (at.kind) {
    case "question":
      return el(
        "section",
        { class: "now", "data-block": at.index },
        el("h2", {}, at.text),
        at.help ? el("p", { class: "muted" }, at.help) : null,
        el(
          "div",
          { class: "answers" },
          at.options.map((o) =>
            el(
              "button",
              { type: "button", class: ["answer", o.value === at.draft && "drafted", o.value === at.previous && "previous"].filter(Boolean).join(" "), onclick: () => on.question(at.block, o.value) },
              o.label,
              o.value === at.draft ? el("span", { class: "tag" }, "AI suggests") : null,
            ),
          ),
        ),
      );
    case "fields":
      return fieldsForm(at, on);
    case "ai":
      return aiForm(at, on);
    case "end":
      return el("section", { class: "now end", "data-block": at.index }, el("h2", {}, "Done"), el("button", { type: "button", class: "primary", onclick: on.restart }, "Start over"));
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

function fieldsForm(at: Extract<At, { kind: "fields" }>, on: Handlers): HTMLElement {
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
  return el("section", { class: "now", "data-block": at.index }, el("h2", {}, at.text), at.help ? el("p", { class: "muted" }, at.help) : null, form);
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
