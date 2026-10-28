// A process's source files: the documents kept with it. Checks that every File and Fill form names
// a document the process has, that every field in a Fill form's map is in that PDF, and that what
// goes in a checkbox, radio button or dropdown is something it can take. Pure, so the page and the
// server (the AI's error list) report exactly the same problems.

import type { Problem } from "./check.ts";
import { answersOf, environment, problemWith } from "./formula.ts";
import type { Path } from "./types.ts";

export type FieldType = "text" | "checkbox" | "radio" | "dropdown" | "signature" | "other";

export interface PdfField {
  name: string;
  type: FieldType;
  options?: string[]; // a radio group's or dropdown's choices, exactly as the PDF stores them
}

export interface Doc {
  name: string;
  size: number;
  type: string;
  sha256: string;
  fields: PdfField[] | null; // a PDF's form fields; null when it has none
}

// What a checkbox takes: ticked, or not.
const CHECKED = ["yes", "true", "on", "x", "checked"];
const UNCHECKED = ["no", "false", "off", ""];
export function checkboxValue(value: string): boolean | undefined {
  const v = value.trim().toLowerCase();
  return CHECKED.includes(v) ? true : UNCHECKED.includes(v) ? false : undefined;
}

// Can this field take this value? An empty value leaves a radio button or dropdown unpicked.
function takes(field: PdfField, value: string): boolean {
  if (field.type === "checkbox") return checkboxValue(value) !== undefined;
  if (field.type === "radio" || field.type === "dropdown") return value === "" || (field.options ?? []).includes(value);
  return field.type === "text";
}

function choices(field: PdfField): string {
  return field.type === "checkbox" ? "Yes or No" : (field.options ?? []).map((o) => `"${o}"`).join(", ");
}

type Obj = Record<string, unknown>;
const isObj = (x: unknown): x is Obj => typeof x === "object" && x !== null && !Array.isArray(x);
const list = (x: unknown): unknown[] => (Array.isArray(x) ? x : []);

export const fillable = (d: Doc) => (d.fields ?? []).filter((f) => f.type !== "signature" && f.type !== "other");

export function sourceProblems(value: unknown, docs: Doc[]): Problem[] {
  const problems: Problem[] = [];
  if (!isObj(value)) return problems;
  const byName = new Map(docs.map((d) => [d.name, d]));
  const answers = answersOf(value);
  let env: ReturnType<typeof environment> | undefined;
  const error = (message: string, path: Path) => problems.push({ message, path, level: "error" });
  list(value.blocks).forEach((b, i) => {
    if (!isObj(b) || (b.type !== "file" && b.type !== "fill_form") || typeof b.file !== "string") return;
    const doc = byName.get(b.file);
    if (!doc) {
      const have = docs.map((d) => d.name).join(", ") || "none yet";
      return error(`The process has no document named "${b.file}". Its documents: ${have}`, ["blocks", i, "file"]);
    }
    if (b.type !== "fill_form") return;
    if (!fillable(doc).length) return error(`${b.file} has no fillable fields, so it can't be filled in`, ["blocks", i, "file"]);
    list(b.map).forEach((m, j) => {
      if (!isObj(m) || typeof m.field !== "string") return;
      const at: Path = ["blocks", i, "map", j];
      const field = doc.fields!.find((f) => f.name === m.field);
      if (!field) return error(`${b.file} has no field "${m.field}". Its fields: ${fillable(doc).map((f) => f.name).join(", ")}`, [...at, "field"]);
      if (field.type === "signature" || field.type === "other") {
        return error(`"${field.name}" in ${b.file} is a ${field.type === "signature" ? "signature" : "button"} field; leave it out`, [...at, "field"]);
      }
      if (field.type === "text" || typeof m.value !== "string") return;
      // A checkbox, radio button or dropdown takes only its own values: fixed, or from one answer
      // whose every possible value is one of them. A checkbox can also take a condition, ticked
      // when it's true, so one question can tick the right box of several.
      const one = /^\{\{\s*(\w+)\s*\}\}$/.exec(m.value);
      const formula = /^\{\{([^{}]+)\}\}$/.exec(m.value)?.[1];
      if (field.type === "checkbox" && formula !== undefined && !(one && answers.get(one[1])?.options)) {
        const why = problemWith((env ??= environment(value)), formula);
        if (why) error(`"${field.name}" is a checkbox: fill it with Yes or No, or a condition that is true when it's ticked, like {{type == 'new'}}. This one: ${why}`, [...at, "value"]);
      } else if (one) {
        const possible = answers.get(one[1])?.options;
        if (!possible) {
          return error(`"${field.name}" is a ${field.type}: fill it from a question or a choice whose values are ${choices(field)}, or a fixed value`, [...at, "value"]);
        }
        const wrong = possible.filter((p) => !takes(field, p));
        if (wrong.length) {
          return error(`${one[1]} can be ${wrong.map((w) => `"${w}"`).join(", ")}, but "${field.name}" takes ${choices(field)}`, [...at, "value"]);
        }
      } else if (m.value.includes("{{")) {
        error(`"${field.name}" is a ${field.type}: fill it from one answer, or a fixed value, not from text`, [...at, "value"]);
      } else if (!takes(field, m.value)) {
        error(`"${m.value}" isn't something "${field.name}" can take: ${choices(field)}`, [...at, "value"]);
      }
    });
  });
  return problems;
}
