// A process's source files: the documents kept with it. Checks that every File and Fill form names
// a document the process has, and that every field in a Fill form's map is in that PDF. Pure, so
// the page and the server (the AI's error list) report exactly the same problems.

import type { Problem } from "./check.ts";
import type { Path } from "./types.ts";

export interface Doc {
  name: string;
  size: number;
  type: string;
  sha256: string;
  fields: string[] | null; // a fillable PDF's field names; null when it has none
}

type Obj = Record<string, unknown>;
const isObj = (x: unknown): x is Obj => typeof x === "object" && x !== null && !Array.isArray(x);
const list = (x: unknown): unknown[] => (Array.isArray(x) ? x : []);

export function sourceProblems(value: unknown, docs: Doc[]): Problem[] {
  const problems: Problem[] = [];
  if (!isObj(value)) return problems;
  const byName = new Map(docs.map((d) => [d.name, d]));
  const error = (message: string, path: Path) => problems.push({ message, path, level: "error" });
  list(value.blocks).forEach((b, i) => {
    if (!isObj(b) || (b.type !== "file" && b.type !== "fill_form") || typeof b.file !== "string") return;
    const doc = byName.get(b.file);
    if (!doc) {
      const have = docs.map((d) => d.name).join(", ") || "none yet";
      return error(`The process has no document named "${b.file}". Its documents: ${have}`, ["blocks", i, "file"]);
    }
    if (b.type !== "fill_form") return;
    if (!doc.fields) return error(`${b.file} has no fillable fields, so it can't be filled in`, ["blocks", i, "file"]);
    list(b.map).forEach((m, j) => {
      const field = isObj(m) && typeof m.field === "string" ? m.field : undefined;
      if (field !== undefined && !doc.fields!.includes(field)) {
        error(`${b.file} has no field "${field}". Its fields: ${doc.fields!.join(", ")}`, ["blocks", i, "map", j, "field"]);
      }
    });
  });
  return problems;
}
