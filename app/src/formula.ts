// Formulas: the `when` on an arrow, written in CEL (cel.dev). The checker and the engine both
// build their formula environment here, so a formula that passes the checker is one the engine
// can run.
//
// Every answer and fact is declared with its type, so a misspelled name or a text-vs-number
// mistake is caught before anything runs. Whole numbers and decimals mix like a spreadsheet:
// CEL keeps them apart, so `total / 7` would otherwise fail. Numbers round and format like a
// spreadsheet too: round, floor, ceil, fixed and money.

import { Environment } from "@marcbachmann/cel-js";
import type { Path } from "./types.ts";

type Obj = Record<string, unknown>;
const isObj = (x: unknown): x is Obj => typeof x === "object" && x !== null && !Array.isArray(x);
const list = (x: unknown): unknown[] => (Array.isArray(x) ? x : []);
const str = (x: unknown): string | undefined => (typeof x === "string" ? x : undefined);

// A name formulas can use, where it's set, and what it holds.
export interface Name {
  name: string;
  kind: "answer" | "fact";
  type: string; // a CEL type: string, double, dyn, map<string, double>, ...
  path: Path;
  options?: string[]; // the values a pick-one answer can take
}

// An unknown field type is "dyn" (anything), so a misspelled type is reported once, not again in every formula.
const FIELD_TYPE: Record<string, string> = { text: "string", longtext: "string", date: "string", choice: "string", number: "double", file: "dyn" };

// Every answer a process can collect: a question's id, or a field's name. First one wins.
export function answersOf(process: unknown): Map<string, Name> {
  const names = new Map<string, Name>();
  if (!isObj(process)) return names;
  list(process.blocks).forEach((b, i) => {
    if (!isObj(b)) return;
    if (b.type === "question" && str(b.id) && !names.has(b.id as string)) {
      const options = list(b.options).map((o) => (isObj(o) ? str(o.value) : undefined)).filter((v): v is string => v !== undefined);
      names.set(b.id as string, { name: b.id as string, kind: "answer", type: "string", path: ["blocks", i, "id"], options });
    }
    if (b.type === "fields") {
      list(b.fields).forEach((f, j) => {
        const name = isObj(f) ? str(f.name) : undefined;
        if (name === undefined || names.has(name)) return;
        const options = f && (f as Obj).type === "choice"
          ? list((f as Obj).options).map((o) => (isObj(o) ? str(o.value) : undefined)).filter((v): v is string => v !== undefined)
          : undefined;
        names.set(name, { name, kind: "answer", type: FIELD_TYPE[str((f as Obj).type) ?? ""] ?? "dyn", path: ["blocks", i, "fields", j, "name"], options });
      });
    }
  });
  return names;
}

const valueType = (values: unknown[]) =>
  values.every((v) => typeof v === "number") ? "double" : values.every((v) => typeof v === "string") ? "string" : "dyn";

// Every fact: a constant, or a table looked up by answers.
export function factsOf(process: unknown): Map<string, Name> {
  const names = new Map<string, Name>();
  if (!isObj(process)) return names;
  list(process.facts).forEach((f, i) => {
    const name = isObj(f) ? str(f.name) : undefined;
    if (name === undefined || names.has(name)) return;
    const fact = f as Obj;
    if (Array.isArray(fact.keys)) {
      const inner = valueType(list(fact.rows).map((r) => (isObj(r) ? r.value : undefined)));
      const type = fact.keys.reduce<string>((t) => `map<string, ${t}>`, inner);
      names.set(name, { name, kind: "fact", type, path: ["facts", i, "name"] });
    } else {
      names.set(name, { name, kind: "fact", type: valueType([fact.value]), path: ["facts", i, "name"] });
    }
  });
  return names;
}

// The values of the facts, as formulas see them: tables become nested maps.
export function factValues(process: unknown): Record<string, unknown> {
  const values: Record<string, unknown> = {};
  if (!isObj(process)) return values;
  for (const f of list(process.facts)) {
    if (!isObj(f) || !str(f.name)) continue;
    if (!Array.isArray(f.keys)) {
      values[f.name as string] = f.value;
      continue;
    }
    const table = new Map<string, unknown>();
    for (const r of list(f.rows)) {
      if (!isObj(r) || !Array.isArray(r.match)) continue;
      let level = table;
      r.match.forEach((key, k) => {
        if (k === (r.match as unknown[]).length - 1) level.set(String(key), r.value);
        else {
          if (!(level.get(String(key)) instanceof Map)) level.set(String(key), new Map());
          level = level.get(String(key)) as Map<string, unknown>;
        }
      });
    }
    values[f.name as string] = table;
  }
  return values;
}

// The formula environment for a process: its answers and facts, typed.
export function environment(process: unknown): Environment {
  const env = new Environment();
  const math = (op: string, a: number, b: number) => (op === "+" ? a + b : op === "-" ? a - b : op === "*" ? a * b : a / b);
  for (const op of ["+", "-", "*", "/"]) {
    env.registerOperator(`double ${op} int`, (a: number, b: bigint) => math(op, a, Number(b)));
    env.registerOperator(`int ${op} double`, (a: bigint, b: number) => math(op, Number(a), b));
  }
  // round(x), round(x, 2), floor(x), ceil(x) give a number; fixed(87.5, 2) is "87.50" and
  // money(1234.5) is "$1,234.50", text for a form.
  for (const t of ["double", "int"]) {
    env.registerFunction(`round(${t}): double`, (x: number | bigint) => roundTo(Number(x), 0));
    env.registerFunction(`round(${t}, int): double`, (x: number | bigint, places: bigint) => roundTo(Number(x), Number(places)));
    env.registerFunction(`floor(${t}): double`, (x: number | bigint) => Math.floor(clean(Number(x))));
    env.registerFunction(`ceil(${t}): double`, (x: number | bigint) => Math.ceil(clean(Number(x))));
    env.registerFunction(`fixed(${t}, int): string`, (x: number | bigint, places: bigint) => roundTo(Number(x), Number(places)).toFixed(Number(places)));
    env.registerFunction(`money(${t}): string`, (x: number | bigint) => money(Number(x)));
  }
  // A name is declared once; if a fact clashes with an answer, the checker reports it and the answer wins here.
  const declared = new Set<string>();
  for (const n of [...answersOf(process).values(), ...factsOf(process).values()]) {
    if (declared.has(n.name)) continue;
    declared.add(n.name);
    env.registerVariable(n.name, n.type);
  }
  return env;
}

// Decimal arithmetic leaves noise past the 15th digit: 3 * 1.15 is 3.4499999999999997. Cut there,
// it's 3.45 again, so 3.45 rounds up and 3.0000000000000004 doesn't ceil to 4.
const clean = (x: number) => Number(x.toPrecision(15));

// Half away from zero, like a spreadsheet: round(2.5) is 3, round(-2.5) is -3.
function roundTo(x: number, places: number): number {
  const shift = 10 ** places;
  return (Math.sign(x) * Math.round(clean(Math.abs(x) * shift))) / shift;
}

function money(x: number): string {
  const cents = roundTo(x, 2);
  return `${cents < 0 ? "-" : ""}$${Math.abs(cents).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

// Why a formula can't run, or undefined if it can. A condition must come out true or false.
export function problemWith(env: Environment, formula: string): string | undefined {
  let result;
  try {
    result = env.check(formula);
  } catch (e) {
    return firstLine(e);
  }
  if (!result.valid) return firstLine(result.error);
  if (result.type !== "bool" && result.type !== "dyn") return `A condition comes out true or false, not ${result.type}`;
  return undefined;
}

// Run a condition. Throws a plain-words error, like a missing answer or a missing table row.
export function holds(env: Environment, formula: string, values: Record<string, unknown>): boolean {
  let result: unknown;
  try {
    result = env.evaluate(formula, values);
  } catch (e) {
    const message = firstLine(e);
    const unknown = /Unknown variable: (\w+)/.exec(message);
    if (unknown) throw new Error(`"${unknown[1]}" hasn't been answered on this path`);
    throw new Error(message);
  }
  if (typeof result !== "boolean") throw new Error(`The condition came out ${String(result)}, not true or false`);
  return result;
}

function firstLine(e: unknown): string {
  const message = e instanceof Error ? e.message : String((e as { message?: unknown })?.message ?? e);
  return message.split("\n")[0];
}

// "{{total}}" in text becomes the answer or fact; "{{due[period]}}", any formula an arrow could
// use, becomes what it works out to. A file shows its name; something not answered yet, nothing.
export const TEMPLATE = /\{\{\s*([^{}]+?)\s*\}\}/g;
export const PLAIN_NAME = /^\w+$/;

export function fill(text: string, values: Record<string, unknown>, env?: Environment): string {
  return text.replace(TEMPLATE, (whole, inside: string) => {
    if (PLAIN_NAME.test(inside)) return show(values[inside]);
    if (!env) return whole;
    try {
      return show(env.evaluate(inside, values));
    } catch {
      return "";
    }
  });
}

// Why a formula in text can't be shown, or undefined if it can. Unlike a condition, it can come
// out as anything.
export function valueProblem(env: Environment, formula: string): string | undefined {
  let result;
  try {
    result = env.check(formula);
  } catch (e) {
    return firstLine(e);
  }
  return result.valid ? undefined : firstLine(result.error);
}

export function show(value: unknown): string {
  if (value === undefined || value === null || value instanceof Map) return "";
  if (isObj(value) && typeof value.file === "string") return value.file;
  // A whole number shows as is, every digit (it may be an ID); a decimal without its noise.
  if (typeof value === "number" && !Number.isInteger(value)) return String(clean(value));
  return String(value);
}
