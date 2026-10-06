// The process's source files, for the demo: the made-up PDFs in examples/files. Checks that every
// File and Fill form names a file that exists, and that every field in a Fill form's map is in its
// PDF. Fills PDFs in the browser.

import { PDFDocument } from "pdf-lib";
import type { Problem } from "./check";
import type { Path } from "./types";

const found = import.meta.glob("../examples/files/*", { query: "?url", import: "default", eager: true }) as Record<string, string>;
export const FILES: Record<string, string> = Object.fromEntries(Object.entries(found).map(([p, url]) => [p.split("/").pop()!, url]));

type Obj = Record<string, unknown>;
const isObj = (x: unknown): x is Obj => typeof x === "object" && x !== null && !Array.isArray(x);
const list = (x: unknown): unknown[] => (Array.isArray(x) ? x : []);

const fieldNames = new Map<string, Promise<string[]>>();
function fieldsIn(file: string): Promise<string[]> {
  if (!fieldNames.has(file)) {
    fieldNames.set(
      file,
      fetch(FILES[file])
        .then((r) => r.arrayBuffer())
        .then((b) => PDFDocument.load(b))
        .then((d) => d.getForm().getFields().map((f) => f.getName())),
    );
  }
  return fieldNames.get(file)!;
}

export async function checkFiles(value: unknown): Promise<Problem[]> {
  const problems: Problem[] = [];
  if (!isObj(value)) return problems;
  const error = (message: string, path: Path) => problems.push({ message, path, level: "error" });
  await Promise.all(
    list(value.blocks).map(async (b, i) => {
      if (!isObj(b) || (b.type !== "file" && b.type !== "fill_form") || typeof b.file !== "string") return;
      if (!FILES[b.file]) return error(`There's no source file named "${b.file}"`, ["blocks", i, "file"]);
      if (b.type !== "fill_form" || !b.file.endsWith(".pdf")) return;
      let names: string[];
      try {
        names = await fieldsIn(b.file);
      } catch {
        return error(`"${b.file}" couldn't be read as a PDF`, ["blocks", i, "file"]);
      }
      list(b.map).forEach((m, j) => {
        const field = isObj(m) && typeof m.field === "string" ? m.field : undefined;
        if (field !== undefined && !names.includes(field)) {
          error(`${b.file} has no field "${field}". Its fields: ${names.join(", ")}`, ["blocks", i, "map", j, "field"]);
        }
      });
    }),
  );
  return problems;
}

// A filled copy of the PDF, as a link to download. The same file and values give the same link.
const filled = new Map<string, Promise<string>>();
export function fillPdf(file: string, values: { field: string; value: string }[]): Promise<string> {
  const key = JSON.stringify([file, values]);
  if (!filled.has(key)) {
    filled.set(
      key,
      (async () => {
        if (!FILES[file]) throw new Error(`There's no source file named "${file}"`);
        const doc = await PDFDocument.load(await (await fetch(FILES[file])).arrayBuffer());
        const form = doc.getForm();
        for (const { field, value } of values) form.getTextField(field).setText(value);
        const bytes = await doc.save();
        return URL.createObjectURL(new Blob([bytes as BlobPart], { type: "application/pdf" }));
      })(),
    );
  }
  return filled.get(key)!;
}
