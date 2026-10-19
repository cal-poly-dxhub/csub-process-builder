// Each process's document files, kept together in a folder of their own: <data>/docs/<process id>/.
// The catalog keeps each file's record (its doc# row); this keeps the bytes. Local for now; S3
// when the app is deployed. list() reads the folder itself, for scripts that have no catalog.

import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { PDFCheckBox, PDFDocument, PDFDropdown, PDFOptionList, PDFRadioGroup, PDFSignature, PDFTextField, type PDFField } from "pdf-lib";
import type { Doc, PdfField } from "../src/sources.ts";

function describeField(f: PDFField): PdfField {
  const name = f.getName();
  if (f instanceof PDFTextField) return { name, type: "text" };
  if (f instanceof PDFCheckBox) return { name, type: "checkbox" };
  if (f instanceof PDFRadioGroup) return { name, type: "radio", options: f.getOptions() };
  if (f instanceof PDFDropdown || f instanceof PDFOptionList) return { name, type: "dropdown", options: f.getOptions() };
  if (f instanceof PDFSignature) return { name, type: "signature" };
  return { name, type: "other" };
}

const TYPES: Record<string, string> = { ".pdf": "application/pdf", ".txt": "text/plain", ".md": "text/markdown" };
export const MAX_BYTES = 20 * 1024 * 1024;

export class DocStore {
  constructor(private dir: string) {}

  private folder(id: string) {
    if (!/^[a-z0-9][a-z0-9-]*$/.test(id)) throw new Error(`Not a process id: "${id}"`);
    return path.join(this.dir, id);
  }

  // A safe file name: no folders, plain characters only.
  static clean(name: string): string {
    const base = path.basename(name).replace(/[^A-Za-z0-9._ -]+/g, "-").trim();
    if (!base || base.startsWith(".")) throw new Error(`Not a usable file name: "${name}"`);
    return base;
  }

  static typeOf(name: string): string | undefined {
    return TYPES[path.extname(name).toLowerCase()];
  }

  async list(id: string): Promise<Doc[]> {
    const folder = this.folder(id);
    let names: string[];
    try {
      names = (await fs.readdir(folder)).filter((n) => !n.startsWith(".")).sort();
    } catch {
      return [];
    }
    return Promise.all(names.map((n) => this.describe(path.join(folder, n), n)));
  }

  private async describe(file: string, name: string): Promise<Doc> {
    const bytes = await fs.readFile(file);
    const type = DocStore.typeOf(name) ?? "application/octet-stream";
    let fields: PdfField[] | null = null;
    if (type === "application/pdf") {
      try {
        const all = (await PDFDocument.load(bytes, { ignoreEncryption: true })).getForm().getFields().map(describeField);
        fields = all.length ? all : null;
      } catch {
        fields = null;
      }
    }
    return { name, size: bytes.length, type, sha256: crypto.createHash("sha256").update(bytes).digest("hex"), fields };
  }

  async read(id: string, name: string): Promise<Buffer> {
    return fs.readFile(path.join(this.folder(id), DocStore.clean(name)));
  }

  async save(id: string, name: string, bytes: Buffer): Promise<Doc> {
    const clean = DocStore.clean(name);
    if (!DocStore.typeOf(clean)) throw new Error(`Only PDF, text and markdown files: "${clean}"`);
    if (bytes.length > MAX_BYTES) throw new Error(`"${clean}" is over 20 MB`);
    const folder = this.folder(id);
    await fs.mkdir(folder, { recursive: true });
    await fs.writeFile(path.join(folder, clean), bytes);
    return this.describe(path.join(folder, clean), clean);
  }

  async remove(id: string, name: string): Promise<void> {
    await fs.rm(path.join(this.folder(id), DocStore.clean(name)), { force: true });
  }
}
