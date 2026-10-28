// The engine: runs a process from its notebook.
//
// The notebook is the record of the run: one line per answer, in order. The engine replays it
// from the start every time, so going back is dropping the last line, and an edit to the process
// is just a replay against the new JSON. Answers now is the notebook boiled down to one value per
// name; formulas, {{text}}, forms and AI inputs all read from it (plus the facts).
//
// The run waits only at an Ask, or at an AI step for its result. Show blocks run on their own.
// It does what it can with a broken process and stops, saying why, where it can't go on.

import type { Environment } from "@marcbachmann/cel-js";
import { environment, factValues, fill, holds } from "./formula.ts";
import type { Path } from "./types.ts";

// An uploaded file. The file itself stays in the page; the run keeps its name and a key to it.
export interface FileRef {
  file: string;
  size: number;
  type: string;
  key: string;
}
export type Value = string | number | FileRef;
export type Values = Record<string, Value>;

export type Line =
  | { block: string; answer: string | Values } // a question's value, or a fields block's values
  | { block: string; draft: Values } // what the AI step returned, still to be confirmed
  | { block: string; failed: true }; // the AI step failed

export interface Option {
  label: string;
  value: string;
}
export interface FieldSpec {
  name: string;
  label: string;
  type: string;
  help?: string;
  required: boolean;
  options?: Option[];
}

interface At0 {
  block: string;
  index: number; // place in the blocks list
  title: string; // its short title, or its id
}

// What's happened so far: one entry per block passed, in order.
export type Step = At0 &
  (
    | { kind: "question"; text: string; answer: string; label: string; line: number }
    | { kind: "fields"; text: string; answer: { label: string; value: Value }[]; line: number }
    | { kind: "info"; text: string }
    | { kind: "card"; text: string; rows: { who: string; what: string }[]; yours: number }
    | { kind: "file"; text: string; file: string }
    | { kind: "link"; text: string; url: string }
    | { kind: "fill"; text: string; file: string; values: { field: string; value: string }[] }
    | { kind: "ai"; title: string; instructions: string; inputs: Values; draft?: Values; failed?: boolean; line: number }
  );

// Where the run is now.
export type At =
  | (At0 & { kind: "question"; text: string; help?: string; options: Option[]; draft?: string; previous?: string })
  | (At0 & {
      kind: "fields";
      text: string;
      help?: string;
      fields: FieldSpec[];
      prefill: Values;
      drafted: string[]; // names the AI filled in, for the person to check
      errors: Record<string, string>;
    })
  | (At0 & { kind: "ai"; title: string; instructions: string; inputs: Values; target: At0 & { fields?: FieldSpec[]; options?: Option[] } })
  | (At0 & { kind: "end" })
  | { kind: "stopped"; message: string; path: Path; block?: string; index?: number };

export interface Run {
  steps: Step[];
  at: At;
  answers: Values; // Answers now
  drafts: Values; // AI results not yet confirmed. No formula can read these
  facts: Record<string, unknown>;
  used: number; // notebook lines the replay got through; the rest no longer fit
  taken: [string, string][]; // the arrows followed, as block ids ("start" for the title)
}

type Obj = Record<string, unknown>;
const isObj = (x: unknown): x is Obj => typeof x === "object" && x !== null && !Array.isArray(x);
const list = (x: unknown): unknown[] => (Array.isArray(x) ? x : []);
const str = (x: unknown): string | undefined => (typeof x === "string" ? x : undefined);

const MAX_WITHOUT_ASKING = 500;

export function optionsOf(b: Obj): Option[] {
  return list(b.options).filter(isObj).map((o) => ({ label: str(o.label) ?? "", value: str(o.value) ?? "" }));
}

export function fieldsOf(b: Obj): FieldSpec[] {
  return list(b.fields)
    .filter(isObj)
    .map((f) => ({
      name: str(f.name) ?? "",
      label: str(f.label) ?? str(f.name) ?? "",
      type: str(f.type) ?? "text",
      help: str(f.help),
      required: f.required !== false,
      options: f.type === "choice" ? optionsOf(f) : undefined,
    }));
}

const isFile = (v: unknown): v is FileRef => isObj(v) && typeof v.file === "string";

// A blank optional field of these types is '', so a formula can test it: candidate_name == ''.
// A blank number or file has no value at all, and a formula that reads it stops the run.
export const BLANK_IS_EMPTY = ["text", "longtext", "date", "choice"];

// Check what the person typed against the fields. Takes form input (text) or saved values.
export function readFields(fields: FieldSpec[], input: Record<string, unknown>): { values: Values; errors: Record<string, string> } {
  const values: Values = {};
  const errors: Record<string, string> = {};
  for (const f of fields) {
    const raw = input[f.name];
    const empty = raw === undefined || raw === null || (typeof raw === "string" && raw.trim() === "");
    if (empty) {
      if (f.required) errors[f.name] = f.type === "file" ? "Choose a file" : "Required";
      else if (BLANK_IS_EMPTY.includes(f.type)) values[f.name] = "";
      continue;
    }
    if (f.type === "number") {
      const n = typeof raw === "number" ? raw : Number(String(raw).trim());
      if (!Number.isFinite(n)) errors[f.name] = "Enter a number";
      else values[f.name] = n;
    } else if (f.type === "date") {
      const d = String(raw).trim();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) errors[f.name] = "Use a date like 2026-09-01";
      else values[f.name] = d;
    } else if (f.type === "choice") {
      const v = String(raw);
      if (!f.options?.some((o) => o.value === v)) errors[f.name] = "Pick one of the options";
      else values[f.name] = v;
    } else if (f.type === "file") {
      if (!isFile(raw)) errors[f.name] = "Choose a file";
      else values[f.name] = raw;
    } else {
      values[f.name] = String(raw).trim();
    }
  }
  return { values, errors };
}

export function run(process: unknown, notebook: Line[]): Run {
  const steps: Step[] = [];
  const answers: Values = {};
  const drafts: Values = {};
  const taken: [string, string][] = [];
  const facts = factValues(process);
  const result = (at: At, used: number): Run => ({ steps, at, answers: { ...answers }, drafts: { ...drafts }, facts, used, taken });
  const stop = (message: string, path: Path, used: number, block?: string, index?: number) =>
    result({ kind: "stopped", message, path, block, index }, used);

  if (!isObj(process)) return stop("This isn't a process", [], 0);
  const blocks = list(process.blocks);
  const where = new Map<string, number>();
  blocks.forEach((b, i) => {
    const id = isObj(b) ? str(b.id) : undefined;
    if (id !== undefined && !where.has(id)) where.set(id, i);
  });

  let env: Environment | undefined;
  try {
    env = environment(process);
  } catch {
    env = undefined;
  }
  const values = () => ({ ...facts, ...answers });

  // Leave a block by its arrows: the first whose condition holds; the last is the otherwise.
  const follow = (b: Obj, i: number): { to: string; via: Path } | { error: string; via: Path } => {
    const arrows = list(b.arrows);
    for (const [j, a] of arrows.entries()) {
      const via: Path = ["blocks", i, "arrows", j];
      if (!isObj(a) || str(a.to) === undefined) return { error: "This arrow doesn't say where it goes", via };
      const when = str(a.when);
      if (when === undefined) return { to: a.to as string, via: [...via, "to"] };
      if (!env) return { error: "The formulas can't be read", via: [...via, "when"] };
      try {
        if (holds(env, when, values())) return { to: a.to as string, via: [...via, "to"] };
      } catch (e) {
        return { error: `This arrow's formula failed: ${(e as Error).message}`, via: [...via, "when"] };
      }
    }
    return { error: "No arrow applies, and there's no otherwise", via: ["blocks", i, "arrows"] };
  };

  let id = str(process.start);
  if (id === undefined) return stop('The process has no "start"', ["start"], 0);
  let via: Path = ["start"];
  let from = "start";
  let line = 0;
  let sinceAnswer = 0;

  for (;;) {
    if (++sinceAnswer > MAX_WITHOUT_ASKING) return stop("This process goes round in a loop without asking anything", via, line);
    const i = where.get(id);
    if (i === undefined) return stop(`Goes to "${id}", which isn't a block`, via, line);
    taken.push([from, id]);
    from = id;
    const b = blocks[i] as Obj;
    const here = { block: id, index: i, title: str(b.title) ?? id };
    const next = notebook[line];
    const mine = next !== undefined && next.block === id ? next : undefined;
    const leave = (): Run | undefined => {
      const out = follow(b, i);
      if ("error" in out) return stop(out.error, out.via, line, id, i);
      id = out.to;
      via = out.via;
      return undefined;
    };

    switch (b.type) {
      case "question": {
        const options = optionsOf(b);
        const picked = mine && "answer" in mine && typeof mine.answer === "string" ? options.find((o) => o.value === mine.answer) : undefined;
        if (!picked) {
          return result(
            { ...here, kind: "question", text: fill(str(b.text) ?? "", values(), env), help: helpOf(b, values(), env), options, draft: str(drafts[id]), previous: str(answers[id]) },
            line,
          );
        }
        steps.push({ ...here, kind: "question", text: fill(str(b.text) ?? "", values(), env), answer: picked.value, label: picked.label, line });
        answers[id] = picked.value;
        delete drafts[id];
        line++;
        sinceAnswer = 0;
        const option = list(b.options).find((o) => isObj(o) && o.value === picked.value) as Obj;
        const to = str(option.to);
        if (to === undefined) return stop("This option doesn't say where it goes", ["blocks", i, "options"], line, id, i);
        via = ["blocks", i, "options", list(b.options).indexOf(option), "to"];
        id = to;
        continue;
      }

      case "fields": {
        const fields = fieldsOf(b);
        const given = mine && "answer" in mine && isObj(mine.answer) ? (mine.answer as Values) : undefined;
        const read = given ? readFields(fields, given) : undefined;
        if (!read || Object.keys(read.errors).length) {
          // Waiting: AI drafts first, then what they answered last time round.
          const prefill: Values = {};
          const drafted: string[] = [];
          for (const f of fields) {
            const v = given?.[f.name] ?? drafts[f.name] ?? answers[f.name];
            if (v !== undefined) prefill[f.name] = v;
            if (given?.[f.name] === undefined && drafts[f.name] !== undefined) drafted.push(f.name);
          }
          return result(
            { ...here, kind: "fields", text: fill(str(b.text) ?? "", values(), env), help: helpOf(b, values(), env), fields, prefill, drafted, errors: read?.errors ?? {} },
            line,
          );
        }
        steps.push({
          ...here,
          kind: "fields",
          text: fill(str(b.text) ?? "", values(), env),
          answer: fields.filter((f) => f.name in read.values && read.values[f.name] !== "").map((f) => ({ label: f.label, value: read.values[f.name] })),
          line,
        });
        for (const f of fields) {
          delete answers[f.name];
          delete drafts[f.name];
        }
        Object.assign(answers, read.values);
        line++;
        sinceAnswer = 0;
        if (!list(b.arrows).length) return stop("A fields block needs an arrow", ["blocks", i, "arrows"], line, id, i);
        const out = leave();
        if (out) return out;
        continue;
      }

      case "ai_step": {
        const inputs: Values = {};
        for (const n of list(b.inputs)) if (typeof n === "string" && answers[n] !== undefined) inputs[n] = answers[n];
        const arrow = list(b.arrows)[0];
        const to = isObj(arrow) ? str(arrow.to) : undefined;
        const t = to !== undefined ? where.get(to) : undefined;
        const target = t !== undefined ? (blocks[t] as Obj) : undefined;
        if (!target || (target.type !== "question" && target.type !== "fields")) {
          return stop("An AI step's arrow must point at a question or fields block", ["blocks", i, "arrows", 0, "to"], line, id, i);
        }
        const title = str(b.title) ?? id;
        const instructions = str(b.instructions) ?? "";
        if (!mine || !("draft" in mine || "failed" in mine)) {
          return result(
            {
              ...here,
              kind: "ai",
              title,
              instructions,
              inputs,
              target: { block: to!, index: t!, title: str(target.title) ?? to!, fields: target.type === "fields" ? fieldsOf(target) : undefined, options: target.type === "question" ? optionsOf(target) : undefined },
            },
            line,
          );
        }
        if ("draft" in mine) {
          // Only names the next Ask actually has; nothing else gets in.
          const names = target.type === "fields" ? fieldsOf(target).map((f) => f.name) : [to!];
          for (const [k, v] of Object.entries(mine.draft)) if (names.includes(k)) drafts[k] = v;
          steps.push({ ...here, kind: "ai", title, instructions, inputs, draft: mine.draft, line });
        } else {
          steps.push({ ...here, kind: "ai", title, instructions, inputs, failed: true, line });
        }
        line++;
        sinceAnswer = 0;
        id = to!;
        via = ["blocks", i, "arrows", 0, "to"];
        continue;
      }

      case "info":
      case "card":
      case "file":
      case "link":
      case "fill_form": {
        const v = values();
        const text = fill(str(b.text) ?? "", v, env);
        if (b.type === "info") steps.push({ ...here, kind: "info", text });
        if (b.type === "card") {
          const rows = list(b.rows).filter(isObj).map((r) => ({ who: fill(str(r.who) ?? "", v, env), what: fill(str(r.what) ?? "", v, env) }));
          steps.push({ ...here, kind: "card", text, rows, yours: typeof b.yours === "number" ? b.yours : rows.length });
        }
        if (b.type === "file") steps.push({ ...here, kind: "file", text, file: str(b.file) ?? "" });
        if (b.type === "link") steps.push({ ...here, kind: "link", text, url: str(b.url) ?? "" });
        if (b.type === "fill_form") {
          const map = list(b.map).filter(isObj).map((m) => ({ field: str(m.field) ?? "", value: fill(str(m.value) ?? "", v, env) }));
          steps.push({ ...here, kind: "fill", text, file: str(b.file) ?? "", values: map });
        }
        if (!list(b.arrows).length) return result({ ...here, kind: "end" }, line);
        const out = leave();
        if (out) return out;
        continue;
      }

      default:
        return stop(`Unknown block type "${String(b.type)}"`, ["blocks", i, "type"], line, id, i);
    }
  }
}

function helpOf(b: Obj, values: Record<string, unknown>, env: Environment | undefined): string | undefined {
  return typeof b.help === "string" ? fill(b.help, values, env) : undefined;
}

// The notebook after the person answers where the run is waiting. Lines the replay couldn't use
// are dropped: a new answer means a new path.
export function answer(notebook: Line[], r: Run, line: Line): Line[] {
  return [...notebook.slice(0, r.used), line];
}

// The notebook after Back: the last line the run used comes off.
// Back undoes the person's last answer. AI steps' results since then go with it: left in, the
// step after would just come back.
export function back(notebook: Line[], r: Run): Line[] {
  let n = r.used;
  while (n > 0 && !("answer" in notebook[n - 1])) n--;
  return notebook.slice(0, Math.max(0, n - 1));
}
