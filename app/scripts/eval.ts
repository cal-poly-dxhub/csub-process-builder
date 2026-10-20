// The baseline eval: the AI drafts the student hire from made-up documents, as if someone had
// made a new process and pressed Run, and its draft is compared with the hand-written
// examples/student-hire.json. The hand-written one is never shown to the AI.
//
//   npm run eval -- --model us.anthropic.claude-sonnet-4-6 --thinking off
//   npm run eval -- --candidate some.json    score a page, no model
//   npm run eval -- --compare                every run so far, side by side
//   npm run eval -- --rescore                every run so far, scored again with the current checks
//
// The comparison doesn't need the same block ids: it measures the draft (size, help, forms,
// signing orders, facts), then walks both through the same scenarios, picking options by their
// labels and filling fields by their names, and checks where each one ends up. Each run is
// written to .data/evals/<time>-<label>/.

import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { DEFAULT_REQUEST, skeleton } from "../server/api.ts";
import { edit, problemsOf, type Event, type Model, type Usage } from "../server/agent.ts";
import { DocStore } from "../server/docs.ts";
import { bedrockModel, fakeModel } from "../server/model.ts";
import { optionsFrom } from "../server/service.ts";
import { answer, run, type FieldSpec, type Line, type Option, type Step, type Value, type Values } from "../src/engine.ts";
import { read } from "../src/read.ts";
import type { Doc } from "../src/sources.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ID = "student-hire";
const TITLE = "Hire a student assistant";
const BASELINE = path.join(ROOT, "examples/student-hire.json");
const SOURCES = [
  "examples/files/form-105.pdf",
  "examples/files/form-108.pdf",
  "examples/sources/student-hire/hiring-process.md",
  "examples/sources/student-hire/notes.md",
];

type Obj = Record<string, unknown>;
const isObj = (x: unknown): x is Obj => typeof x === "object" && x !== null && !Array.isArray(x);
const list = (x: unknown): unknown[] => (Array.isArray(x) ? x : []);
const str = (x: unknown): string => (typeof x === "string" ? x : "");

// ---------------------------------------------------------------------------------------------
// What the draft looks like.

const READ_KEYS = new Set(["title", "description", "examples", "text", "help", "label", "who", "what", "instructions"]);
const DEPARTMENT_FIELDS = ["position_title", "department", "hours_per_week", "pay_rate", "start_date", "end_date", "account_string"];

interface Stats {
  errors: number;
  warnings: number;
  blocks: number;
  byType: Record<string, number>;
  words: number; // everything a person reads
  asks: number;
  asksWithHelp: number;
  fields: number;
  fieldsWithHelp: number;
  fills: number;
  offered: string[]; // File blocks
  filled: string[]; // Fill form blocks
  departmentFieldsMapped: Record<string, number>; // per form: how many of the department's 7
  studentFieldsMapped: number; // the student's name and ID, which the documents say to leave
  cards: string[]; // each card's rows, who signs in order
  facts: string[];
  ends: number;
}

function words(x: unknown, key = ""): number {
  if (typeof x === "string") return READ_KEYS.has(key) ? x.split(/\s+/).filter(Boolean).length : 0;
  if (Array.isArray(x)) return x.reduce((n: number, v) => n + words(v, key), 0);
  if (isObj(x)) return Object.entries(x).reduce((n, [k, v]) => n + words(v, k), 0);
  return 0;
}

function measure(json: string, docs: Doc[]): Stats {
  const problems = problemsOf(json, docs);
  const value = read(json).value;
  const blocks = isObj(value) ? list(value.blocks).filter(isObj) : [];
  const of = (...types: string[]) => blocks.filter((b) => types.includes(str(b.type)));
  const fields = of("fields").flatMap((b) => list(b.fields).filter(isObj));
  const has = (x: unknown) => str(x).trim().length > 0;
  const departmentFieldsMapped: Record<string, number> = {};
  let studentFieldsMapped = 0;
  for (const b of of("fill_form")) {
    const mapped = list(b.map).filter(isObj).map((m) => str(m.field));
    departmentFieldsMapped[str(b.file)] = Math.max(departmentFieldsMapped[str(b.file)] ?? 0, DEPARTMENT_FIELDS.filter((f) => mapped.includes(f)).length);
    studentFieldsMapped += mapped.filter((f) => /^student_(name|id)$/.test(f)).length;
  }
  const byType: Record<string, number> = {};
  for (const b of blocks) byType[str(b.type)] = (byType[str(b.type)] ?? 0) + 1;
  return {
    errors: problems.errors,
    warnings: problems.lines.length - problems.errors,
    blocks: blocks.length,
    byType,
    words: words(value),
    asks: of("question", "fields").length,
    asksWithHelp: of("question", "fields").filter((b) => has(b.help)).length,
    fields: fields.length,
    fieldsWithHelp: fields.filter((f) => has(f.help)).length,
    fills: of("fill_form").length,
    offered: [...new Set(of("file").map((b) => str(b.file)))],
    filled: [...new Set(of("fill_form").map((b) => str(b.file)))],
    departmentFieldsMapped,
    studentFieldsMapped,
    cards: of("card").map((b) => list(b.rows).filter(isObj).map((r) => str(r.who)).join(" > ")),
    facts: isObj(value)
      ? list(value.facts)
          .filter(isObj)
          .map((f) => (Array.isArray(f.rows) ? `${str(f.name)} (table, ${f.rows.length} rows)` : `${str(f.name)} = ${String(f.value)}`))
      : [],
    ends: of("info", "card", "file", "link", "fill_form").filter((b) => !list(b.arrows).length).length,
  };
}

// ---------------------------------------------------------------------------------------------
// Walking a draft through a scenario, the way a person would: by what the options and fields say.

interface Scenario {
  name: string;
  picks: string[]; // words to look for in an option, most important first
  hours: number[]; // hours per week: the first time it's asked, then every time after
  dates: [string, string][]; // start and end, the same way
  fills: string; // the form it should end up filling in
  wrong: string; // the form it shouldn't
  says: [string, RegExp][]; // who the signing order on the path names
  never: [string, RegExp][]; // and doesn't
  stops?: { first: (s: Step) => boolean; fill: (v: Record<string, string>) => boolean; mentions: RegExp; what: string };
}

// "Hours per week" or hours_per_week, not "Hourly pay rate".
const isHours = (t: string) => /\bhours?\b/i.test(t.replace(/_/g, " "));

const GOOD: [string, string] = ["2026-09-01", "2026-12-15"];
const PI = /\bPIs?\b|principal investigator/i;
const SCENARIOS: Scenario[] = [
  {
    name: "New student, state funds",
    picks: ["new", "state"],
    hours: [15],
    dates: [GOOD],
    fills: "form-105.pdf",
    wrong: "form-108.pdf",
    says: [["the chair signs", /chair/i], ["the college office signs", /college office/i]],
    never: [["a grant's PI", PI], ["the grant analyst", /grant analyst/i]],
  },
  {
    name: "Continuing student, a grant",
    picks: ["continu", "grant"],
    hours: [15],
    dates: [GOOD],
    fills: "form-108.pdf",
    wrong: "form-105.pdf",
    says: [["the PI signs", PI], ["the grant analyst checks", /grant analyst/i], ["the chair signs", /chair/i]],
    never: [],
  },
  {
    name: "New student, foundation funds",
    picks: ["new", "foundation"],
    hours: [15],
    dates: [GOOD],
    fills: "form-105.pdf",
    wrong: "form-108.pdf",
    says: [["the chair signs", /chair/i]],
    never: [["a grant's PI", PI]],
  },
  {
    name: "25 hours a week, then 15",
    picks: ["new", "state"],
    hours: [25, 15],
    dates: [GOOD],
    fills: "form-105.pdf",
    wrong: "form-108.pdf",
    says: [],
    never: [],
    stops: {
      first: (s) => s.kind === "fields" && s.answer.some((a) => isHours(a.label) && a.value === 25),
      fill: (v) => Object.entries(v).some(([k, x]) => isHours(k) && x === "25"),
      mentions: /\b20\b/,
      what: "25 hours",
    },
  },
  {
    name: "End date before start date, then fixed",
    picks: ["continu", "state"],
    hours: [15],
    dates: [["2026-12-15", "2026-09-01"], GOOD],
    fills: "form-108.pdf",
    wrong: "form-105.pdf",
    says: [],
    never: [],
    stops: {
      first: (s) => s.kind === "fields" && s.answer.some((a) => /end/i.test(a.label) && a.value === "2026-09-01"),
      fill: (v) => Object.entries(v).some(([k, x]) => /start/i.test(k) && x === "2026-12-15"),
      mentions: /date|end|before|after/i,
      what: "the dates out of order",
    },
  },
];

const matches = (o: Option, word: string) => `${o.label} ${o.value}`.toLowerCase().includes(word);
// Questions about a special case: the scenario's student isn't one.
const SPECIAL = /international|f-1|visa|work.?study|graduate|minor|under 18|more than|over \d|exceed|retire|exception/i;
const AVOID = /not now|not yet|later|skip|blank|not sure|don't know/i;

function pick(text: string, options: Option[], s: Scenario): Option {
  for (const word of s.picks) {
    const o = options.find((o) => matches(o, word));
    if (o) return o;
  }
  const yes = options.find((o) => /^(yes|ok|ready|got it|continue|next|done|i have|have|fill)/i.test(o.label));
  const no = options.find((o) => /^no\b/i.test(o.label));
  if (SPECIAL.test(text) && no) return no;
  return yes ?? options.find((o) => !AVOID.test(o.label)) ?? options[0];
}

function fieldValue(f: FieldSpec, s: Scenario, time: number): Value {
  const n = `${f.name} ${f.label}`.replace(/_/g, " ").toLowerCase();
  const nth = <T>(xs: T[]) => xs[Math.min(time, xs.length - 1)];
  const [start, end] = nth(s.dates);
  if (f.type === "choice") {
    const options = f.options ?? [];
    return (options.find((o) => s.picks.some((w) => matches(o, w))) ?? options.find((o) => matches(o, "biology")) ?? options[0])?.value ?? "";
  }
  if (f.type === "file") return { file: "example.pdf", size: 1, type: "application/pdf", key: "example" };
  if (isHours(n)) return f.type === "number" ? nth(s.hours) : String(nth(s.hours));
  if (/rate|pay|wage/.test(n)) return f.type === "number" ? 18.5 : "18.50";
  if (f.type === "date" || /date/.test(n)) return /end|last|through/.test(n) ? end : start;
  if (f.type === "number") return 1;
  if (/account/.test(n)) return "1234-56789";
  if (/title|position|job/.test(n)) return "Lab assistant";
  if (/department|dept/.test(n)) return "Biology";
  if (/student/.test(n) && /\bid\b/.test(n)) return "000000000";
  if (/name/.test(n)) return "Pat Example";
  if (/email/.test(n)) return "pat@example.edu";
  return "An example answer";
}

interface Check {
  name: string;
  ok: boolean;
  detail?: string;
}
interface Walk {
  ok: boolean;
  ending: string;
  checks: Check[];
  trace: string[];
}

const MAX_ANSWERS = 60;

function walk(value: unknown, s: Scenario): Walk {
  let notebook: Line[] = [];
  const times = new Map<string, number>(); // how often each Ask has been answered
  let r = run(value, notebook);
  let ending = "";
  for (let n = 0; ; n++) {
    const at = r.at;
    if (at.kind === "end") {
      ending = "end";
      break;
    }
    if (at.kind === "stopped") {
      ending = `stopped: ${at.message}`;
      break;
    }
    if (n >= MAX_ANSWERS) {
      ending = `gave up after ${MAX_ANSWERS} answers`;
      break;
    }
    const time = times.get(at.block) ?? 0;
    if (time >= 4) {
      ending = `went round in a loop at "${at.block}"`;
      break;
    }
    times.set(at.block, time + 1);
    let line: Line;
    if (at.kind === "question") line = { block: at.block, answer: pick(at.text, at.options, s).value };
    else if (at.kind === "fields") {
      const values: Values = {};
      for (const f of at.fields) values[f.name] = fieldValue(f, s, time);
      line = { block: at.block, answer: values };
    } else line = { block: at.block, failed: true }; // AI steps: as if the AI failed, so the person fills it in
    notebook = answer(notebook, r, line);
    r = run(value, notebook);
  }

  const steps = r.steps;
  const shown = (from = 0, to = steps.length) => steps.slice(from, to).map(showText).filter(Boolean).join("\n");
  const fills = steps.filter((x): x is Extract<Step, { kind: "fill" }> => x.kind === "fill");
  const asMap = (x: Extract<Step, { kind: "fill" }>) => Object.fromEntries(x.values.map((v) => [v.field, v.value]));
  const right = fills.find((x) => x.file === s.fills);
  const [start] = s.dates.at(-1)!;
  const checks: Check[] = [{ name: "reaches an end", ok: ending === "end", detail: ending === "end" ? undefined : ending }];
  checks.push({ name: `fills ${s.fills}`, ok: !!right, detail: right ? undefined : `fills: ${fills.map((x) => x.file).join(", ") || "nothing"}` });
  checks.push({ name: `doesn't fill ${s.wrong}`, ok: !fills.some((x) => x.file === s.wrong) });
  if (right) {
    const v = asMap(right);
    const carried = v.hours_per_week === String(s.hours.at(-1)) && v.start_date === start && v.account_string === "1234-56789";
    checks.push({ name: "carries the answers into the form", ok: carried, detail: carried ? undefined : JSON.stringify(v) });
    const student = Object.entries(v).filter(([k, x]) => /^student_(name|id)$/.test(k) && x.trim());
    checks.push({ name: "leaves the student's part for the student", ok: !student.length, detail: student.length ? JSON.stringify(Object.fromEntries(student)) : undefined });
  }
  // The signing order: the cards on the path, or everything shown when there's no card. Not a
  // tip that mentions the PI ("sent to the chair instead of the PI first").
  const cards = steps.filter((x) => x.kind === "card");
  const order = cards.length ? cards.map(showText).join("\n") : shown();
  for (const [name, re] of s.says) checks.push({ name: `shows ${name}`, ok: re.test(order) });
  for (const [name, re] of s.never) checks.push({ name: `doesn't show ${name}`, ok: !re.test(order) });
  if (s.says.some(([, re]) => re === PI)) {
    // The PI signs before the chair: in the first part of the order that names both.
    const both = (cards.length ? cards : steps).map(showText).find((t) => PI.test(t) && /chair/i.test(t));
    const ok = !!both && both.search(PI) < both.search(/chair/i);
    checks.push({ name: "the PI before the chair", ok, detail: both ? undefined : "nothing shown names both" });
  }
  if (s.stops) {
    const first = steps.findIndex(s.stops.first);
    const firstFill = steps.findIndex((x) => x.kind === "fill");
    const between = first >= 0 ? shown(first + 1, firstFill >= 0 ? firstFill : steps.length) : "";
    checks.push({ name: `never fills a form with ${s.stops.what}`, ok: !fills.some((x) => s.stops!.fill(asMap(x))) });
    checks.push({
      name: `says why before going on`,
      ok: first >= 0 && s.stops.mentions.test(between),
      detail: first < 0 ? `never asked in a way the walk could give it ${s.stops.what}` : undefined,
    });
  }
  return { ok: checks.every((c) => c.ok), ending, checks, trace: steps.map(stepLine).concat(ending === "end" ? [] : [`(${ending})`]) };
}

function showText(s: Step): string {
  if (s.kind === "card") return [s.text, ...s.rows.map((r) => `${r.who}: ${r.what}`)].join("\n");
  if (s.kind === "info" || s.kind === "file" || s.kind === "link" || s.kind === "fill") return s.text;
  return "";
}

const clip = (t: string, n = 110) => (t.length > n ? `${t.slice(0, n - 3)}...` : t).replace(/\s+/g, " ");

function stepLine(s: Step): string {
  switch (s.kind) {
    case "question":
      return `Question "${clip(s.text, 70)}" -> ${s.label}`;
    case "fields":
      return `Fields "${clip(s.text, 50)}": ${s.answer.map((a) => `${a.label}=${typeof a.value === "object" ? a.value.file : a.value}`).join(", ")}`;
    case "info":
      return `Info: ${clip(s.text)}`;
    case "card":
      return `Card: ${s.rows.map((r) => r.who).join(" > ")}`;
    case "file":
      return `File ${s.file}`;
    case "link":
      return `Link ${s.url}`;
    case "fill":
      return `Fill ${s.file}: ${s.values.map((v) => `${v.field}=${v.value}`).join(", ")}`;
    case "ai":
      return `AI step "${s.title}" -> failed (the walk skips the AI)`;
  }
}

// ---------------------------------------------------------------------------------------------
// One run.

interface Report {
  label: string;
  model: string;
  thinking: string;
  at: string;
  seconds?: number;
  firstDraftSeconds?: number;
  firstCleanSeconds?: number; // first edit with no errors
  calls?: number;
  edits?: number;
  refused?: number;
  usage?: Usage;
  cost?: number;
  stoppedEarly?: string;
  summary?: string;
  baseline: Stats;
  candidate: Stats;
  scenarios: { name: string; baseline: Walk; candidate: Walk }[];
}

// Into the run's own folder, so runs side by side don't share one.
async function sources(dir: string): Promise<{ doc: Doc; bytes: Buffer }[]> {
  const store = new DocStore(path.join(dir, "docs"));
  for (const file of SOURCES) await store.save(ID, path.basename(file), await fs.readFile(path.join(ROOT, file)));
  return Promise.all((await store.list(ID)).map(async (doc) => ({ doc, bytes: await store.read(ID, doc.name) })));
}

const secs = (from: number) => Math.round((Date.now() - from) / 100) / 10;

async function draft(model: Model, docs: { doc: Doc; bytes: Buffer }[], log: (e: object) => Promise<void>) {
  const started = Date.now();
  const out: Partial<Report> & { json: string } = { json: skeleton(ID, TITLE), calls: 0, edits: 0, refused: 0 };
  for await (const e of edit(model, { id: ID, json: out.json, request: DEFAULT_REQUEST, docs }) as AsyncGenerator<Event>) {
    const t = secs(started);
    await log({ t, ...e, ...("json" in e ? { json: `(${e.json.length} characters)` } : {}) });
    if (e.type === "usage") {
      out.calls!++;
      console.log(`  ${t}s  reply ${out.calls}: ${e.usage.output} tokens out so far, $${e.cost.toFixed(3)}`);
    }
    if (e.type === "note") console.log(`  ${t}s  ${clip(e.text, 140)}`);
    if (e.type === "refused") out.refused!++;
    if (e.type === "edit") {
      out.edits!++;
      out.firstDraftSeconds ??= t;
      if (!e.errors) out.firstCleanSeconds ??= t;
      console.log(`  ${t}s  ${e.tool}: ${e.errors} errors, ${e.problems.length - e.errors} warnings`);
    }
    if (e.type === "done") {
      Object.assign(out, { json: e.json, usage: e.usage, cost: e.cost, stoppedEarly: e.stoppedEarly, summary: e.summary, seconds: t });
    }
  }
  return out;
}

async function evaluate(args: { model?: string; thinking?: string; candidate?: string; label?: string; fake?: boolean }) {
  const options = optionsFrom(process.env, ROOT);
  if (args.model) options.model = args.model;
  if (args.thinking === "on" || args.thinking === "off") options.thinking = args.thinking;
  const label = args.label ?? (args.candidate ? path.basename(args.candidate, ".json") : args.fake ? "fake" : `${options.model.replace(/^us\.anthropic\.claude-/, "")}-thinking-${options.thinking}`);
  const dir = path.join(options.data, "evals", `${new Date().toISOString().replace(/[:.]/g, "-")}-${label}`);
  await fs.mkdir(dir, { recursive: true });
  const docs = await sources(dir);
  if (docs.length !== SOURCES.length || docs.some((d) => !d.bytes.length)) throw new Error(`Expected ${SOURCES.length} documents, got ${docs.length}`);
  const log = (e: object) => fs.appendFile(path.join(dir, "events.ndjson"), `${JSON.stringify(e)}\n`);

  let made: Partial<Report> & { json: string };
  if (args.candidate) made = { json: await fs.readFile(path.resolve(args.candidate), "utf8") };
  else {
    const model = args.fake ? fakeModel() : bedrockModel(options);
    console.log(`${model.name}: drafting the student hire from ${docs.length} documents...`);
    made = await draft(model, docs, log);
  }
  await fs.writeFile(path.join(dir, "draft.json"), made.json);
  const { json, ...rest } = made;
  await score(dir, json, docs.map((d) => d.doc), {
    label,
    model: args.candidate ? "(none)" : args.fake ? "fake" : options.model,
    thinking: args.candidate || args.fake ? "-" : options.thinking,
    at: new Date().toISOString(),
    ...rest,
  });
}

type Run = Omit<Report, "baseline" | "candidate" | "scenarios">;

async function score(dir: string, json: string, docs: Doc[], run: Run) {
  const baselineJson = await fs.readFile(BASELINE, "utf8");
  const baselineValue = read(baselineJson).value;
  const candidateValue = read(json).value;
  const report: Report = {
    ...run,
    baseline: measure(baselineJson, docs),
    candidate: measure(json, docs),
    scenarios: SCENARIOS.map((s) => ({ name: s.name, baseline: walk(baselineValue, s), candidate: walk(candidateValue, s) })),
  };
  await fs.writeFile(path.join(dir, "report.json"), JSON.stringify(report, null, 2));
  const md = markdown(report);
  await fs.writeFile(path.join(dir, "report.md"), md);
  console.log(`\n${md}\nWritten to ${path.relative(ROOT, dir)}/`);
}

// A finished run, scored again with the checks as they are now. Its time and cost are kept.
async function rescore(dir: string) {
  const { baseline: _b, candidate: _c, scenarios: _s, ...run } = JSON.parse(await fs.readFile(path.join(dir, "report.json"), "utf8")) as Report;
  const docs = await new DocStore(path.join(dir, "docs")).list(ID);
  await score(dir, await fs.readFile(path.join(dir, "draft.json"), "utf8"), docs, run);
}

// ---------------------------------------------------------------------------------------------
// Reports.

const money = (n?: number) => (n === undefined ? "-" : `$${n.toFixed(2)}`);
const time = (n?: number) => (n === undefined ? "-" : n >= 60 ? `${Math.floor(n / 60)}m ${Math.round(n % 60)}s` : `${n}s`);
const passed = (r: Report, who: "baseline" | "candidate") => `${r.scenarios.filter((s) => s[who].ok).length}/${r.scenarios.length}`;

function markdown(r: Report): string {
  const b = r.baseline;
  const c = r.candidate;
  const row = (name: string, x: unknown, y: unknown) => `| ${name} | ${x} | ${y} |`;
  const lines = [
    `# ${r.label}`,
    "",
    `Model: ${r.model}, thinking ${r.thinking}. ${r.at}`,
    "",
    r.seconds === undefined
      ? "No model run: a page scored as it is."
      : `Took ${time(r.seconds)} (first draft at ${time(r.firstDraftSeconds)}, first with no errors at ${time(r.firstCleanSeconds)}). ` +
        `${r.calls} replies, ${r.edits} edits${r.refused ? `, ${r.refused} refused` : ""}. ` +
        `${r.usage!.input + r.usage!.cacheRead + r.usage!.cacheWrite} tokens in (${r.usage!.cacheRead} from cache), ${r.usage!.output} out: about ${money(r.cost)}.` +
        (r.stoppedEarly ? ` Stopped early: ${r.stoppedEarly}.` : ""),
    "",
    "| | Hand-written | AI draft |",
    "|---|---|---|",
    row("Errors, warnings", `${b.errors}, ${b.warnings}`, `${c.errors}, ${c.warnings}`),
    row("Scenarios passed", passed(r, "baseline"), passed(r, "candidate")),
    row("Blocks", b.blocks, c.blocks),
    row("By type", fmtTypes(b.byType), fmtTypes(c.byType)),
    row("Words a person reads", b.words, c.words),
    row("Asks with help", `${b.asksWithHelp}/${b.asks}`, `${c.asksWithHelp}/${c.asks}`),
    row("Fields with help", `${b.fieldsWithHelp}/${b.fields}`, `${c.fieldsWithHelp}/${c.fields}`),
    row("Fill form blocks", b.fills, c.fills),
    row("Forms offered blank", b.offered.join(", ") || "none", c.offered.join(", ") || "none"),
    row("Forms filled in", b.filled.join(", ") || "none", c.filled.join(", ") || "none"),
    row("Department fields mapped (of 7)", fmtTypes(b.departmentFieldsMapped), fmtTypes(c.departmentFieldsMapped)),
    row("Student fields mapped", b.studentFieldsMapped, c.studentFieldsMapped),
    row("Signing cards", b.cards.join("<br>") || "none", c.cards.join("<br>") || "none"),
    row("Facts", b.facts.join(", ") || "none", c.facts.join(", ") || "none"),
    row("Ends", b.ends, c.ends),
    "",
    "## Scenarios",
    "",
    "| Scenario | Hand-written | AI draft |",
    "|---|---|---|",
    ...r.scenarios.map((s) => row(s.name, verdict(s.baseline), verdict(s.candidate))),
    "",
  ];
  for (const s of r.scenarios) {
    lines.push(`### ${s.name}`, "", ...s.candidate.checks.map((k) => `- ${k.ok ? "pass" : "FAIL"}: ${k.name}${k.detail ? ` (${k.detail})` : ""}`), "", "```", ...s.candidate.trace, "```", "");
  }
  if (r.summary) lines.push("## The AI's summary", "", r.summary, "");
  return lines.join("\n");
}

const fmtTypes = (t: Record<string, number>) => Object.entries(t).map(([k, v]) => `${k} ${v}`).join(", ") || "none";
const verdict = (w: Walk) => (w.ok ? "pass" : `FAIL: ${w.checks.filter((c) => !c.ok).map((c) => c.name).join("; ")}`);

async function compare() {
  const dir = path.join(optionsFrom(process.env, ROOT).data, "evals");
  const runs: Report[] = [];
  for (const name of (await fs.readdir(dir).catch(() => [] as string[])).sort()) {
    const file = path.join(dir, name, "report.json");
    try {
      runs.push(JSON.parse(await fs.readFile(file, "utf8")));
    } catch {
      // not a run, or one that didn't finish
    }
  }
  if (!runs.length) return console.log("No runs yet.");
  const b = runs[0].baseline;
  console.log("| Run | Time | First draft | Cost | Errors | Scenarios | Blocks | Words | Asks with help | Fields with help | Fill forms |");
  console.log("|---|---|---|---|---|---|---|---|---|---|---|");
  console.log(`| Hand-written | - | - | - | ${b.errors} | ${passed(runs[0], "baseline")} | ${b.blocks} | ${b.words} | ${b.asksWithHelp}/${b.asks} | ${b.fieldsWithHelp}/${b.fields} | ${b.fills} |`);
  for (const r of runs) {
    const c = r.candidate;
    console.log(
      `| ${r.label} | ${time(r.seconds)} | ${time(r.firstDraftSeconds)} | ${money(r.cost)} | ${c.errors} | ${passed(r, "candidate")} | ${c.blocks} | ${c.words} | ${c.asksWithHelp}/${c.asks} | ${c.fieldsWithHelp}/${c.fields} | ${c.fills} |`,
    );
  }
}

const { values: args } = parseArgs({
  options: {
    model: { type: "string" },
    thinking: { type: "string" },
    candidate: { type: "string" },
    label: { type: "string" },
    fake: { type: "boolean" },
    compare: { type: "boolean" },
    rescore: { type: "boolean" },
  },
});
if (args.rescore) {
  const dir = path.join(optionsFrom(process.env, ROOT).data, "evals");
  for (const name of (await fs.readdir(dir)).sort()) {
    if (await fs.stat(path.join(dir, name, "report.json")).catch(() => undefined)) await rescore(path.join(dir, name));
  }
  await compare();
} else if (args.compare) await compare();
else await evaluate({ ...args, fake: args.fake || process.env.ADMIN_ASSISTANT_FAKE_MODEL === "1" });
