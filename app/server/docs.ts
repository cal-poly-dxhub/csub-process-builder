// Each process's document files, filed under it: docs/<process id>/<name>. On disk for local
// work; in S3 when deployed, where the browser moves the bytes itself through signed links (a
// Lambda request takes 6 MB at most, and a form can be 20 MB). The catalog keeps each file's
// record (its doc# row); this keeps the bytes and works out the record from them.

import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { DeleteObjectCommand, GetObjectCommand, ListObjectsV2Command, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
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

// A process id as a folder name: nothing that could leave the folder.
export function checkId(id: string): string {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(id)) throw new Error(`Not a process id: "${id}"`);
  return id;
}

// A safe file name: no folders, plain characters only.
export function cleanName(name: string): string {
  const base = path.basename(name).replace(/[^A-Za-z0-9._ -]+/g, "-").trim();
  if (!base || base.startsWith(".")) throw new Error(`Not a usable file name: "${name}"`);
  return base;
}

export function typeOf(name: string): string | undefined {
  return TYPES[path.extname(name).toLowerCase()];
}

// A file's record, from its bytes: size, fingerprint, and a PDF's fillable fields.
export async function describeBytes(name: string, bytes: Buffer): Promise<Doc> {
  const type = typeOf(name) ?? "application/octet-stream";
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

function checkFile(name: string, size?: number): string {
  const clean = cleanName(name);
  if (!typeOf(clean)) throw new Error(`Only PDF, text and markdown files: "${clean}"`);
  if (size !== undefined && size > MAX_BYTES) throw new Error(`"${clean}" is over 20 MB`);
  return clean;
}

// Where the browser sends a file's bytes, and where it gets them back.
export interface Link {
  url: string;
  method: "PUT" | "GET";
  headers?: Record<string, string>;
}

export interface Docs {
  where: string; // in words
  list(id: string): Promise<Doc[]>; // every file filed under the process, by name
  read(id: string, name: string): Promise<Buffer>;
  save(id: string, name: string, bytes: Buffer): Promise<Doc>; // written here, then described
  remove(id: string, name: string): Promise<void>;
  removeAll(id: string): Promise<void>; // every file the process has
  describe(id: string, name: string): Promise<Doc>; // the stored file's record; too big, it's removed and refused
  uploadLink(id: string, name: string, type: string, size: number): Promise<Link>;
  downloadLink(id: string, name: string): Promise<string>;
}

// The local folder. The browser's uploads go to the API's own bytes route.
export class DocStore implements Docs {
  where: string;
  constructor(private dir: string) {
    this.where = `${dir} (local)`;
  }

  // Kept for the eval and the move script, which describe files on disk.
  static clean = cleanName;
  static typeOf = typeOf;

  private file(id: string, name: string) {
    return path.join(this.dir, checkId(id), cleanName(name));
  }

  async list(id: string): Promise<Doc[]> {
    const folder = path.join(this.dir, checkId(id));
    let names: string[];
    try {
      names = (await fs.readdir(folder)).filter((n) => !n.startsWith(".")).sort();
    } catch {
      return [];
    }
    return Promise.all(names.map(async (n) => describeBytes(n, await fs.readFile(path.join(folder, n)))));
  }

  read(id: string, name: string): Promise<Buffer> {
    return fs.readFile(this.file(id, name));
  }

  async save(id: string, name: string, bytes: Buffer): Promise<Doc> {
    const clean = checkFile(name, bytes.length);
    await fs.mkdir(path.join(this.dir, checkId(id)), { recursive: true });
    await fs.writeFile(this.file(id, clean), bytes);
    return describeBytes(clean, bytes);
  }

  async remove(id: string, name: string): Promise<void> {
    await fs.rm(this.file(id, name), { force: true });
  }

  async removeAll(id: string): Promise<void> {
    await fs.rm(path.join(this.dir, checkId(id)), { recursive: true, force: true });
  }

  async describe(id: string, name: string): Promise<Doc> {
    const clean = checkFile(name);
    const bytes = await this.read(id, clean);
    if (bytes.length > MAX_BYTES) {
      await this.remove(id, clean);
      throw new Error(`"${clean}" is over 20 MB`);
    }
    return describeBytes(clean, bytes);
  }

  async uploadLink(id: string, name: string, _type: string, size: number): Promise<Link> {
    const clean = checkFile(name, size);
    return { url: `/api/processes/${encodeURIComponent(checkId(id))}/docs/${encodeURIComponent(clean)}/bytes`, method: "PUT" };
  }

  async downloadLink(id: string, name: string): Promise<string> {
    return `/api/processes/${encodeURIComponent(checkId(id))}/docs/${encodeURIComponent(cleanName(name))}`;
  }
}

// The bucket, under docs/<process id>/<name>. Signed links let the browser put and get the bytes
// itself; the bucket's CORS rule (infra) allows that from the site.
export class S3Docs implements Docs {
  where: string;
  constructor(
    private s3: S3Client,
    private bucket: string,
    private prefix = "docs/",
  ) {
    this.where = `s3://${bucket}/${prefix}`;
  }

  private key(id: string, name: string) {
    return `${this.prefix}${checkId(id)}/${cleanName(name)}`;
  }

  async list(id: string): Promise<Doc[]> {
    const under = `${this.prefix}${checkId(id)}/`;
    const names: string[] = [];
    let token: string | undefined;
    do {
      const page = await this.s3.send(new ListObjectsV2Command({ Bucket: this.bucket, Prefix: under, ContinuationToken: token }));
      names.push(...(page.Contents ?? []).map((o) => o.Key!.slice(under.length)).filter((n) => n && !n.includes("/")));
      token = page.NextContinuationToken;
    } while (token);
    return Promise.all(names.sort().map((n) => this.describe(id, n)));
  }

  async read(id: string, name: string): Promise<Buffer> {
    const out = await this.s3.send(new GetObjectCommand({ Bucket: this.bucket, Key: this.key(id, name) }));
    return Buffer.from(await out.Body!.transformToByteArray());
  }

  async save(id: string, name: string, bytes: Buffer): Promise<Doc> {
    const clean = checkFile(name, bytes.length);
    await this.s3.send(new PutObjectCommand({ Bucket: this.bucket, Key: this.key(id, clean), Body: bytes, ContentType: typeOf(clean) }));
    return describeBytes(clean, bytes);
  }

  async remove(id: string, name: string): Promise<void> {
    await this.s3.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: this.key(id, name) }));
  }

  async removeAll(id: string): Promise<void> {
    const under = `${this.prefix}${checkId(id)}/`;
    let token: string | undefined;
    do {
      const page = await this.s3.send(new ListObjectsV2Command({ Bucket: this.bucket, Prefix: under, ContinuationToken: token }));
      for (const o of page.Contents ?? []) await this.s3.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: o.Key! }));
      token = page.NextContinuationToken;
    } while (token);
  }

  async describe(id: string, name: string): Promise<Doc> {
    const clean = checkFile(name);
    const bytes = await this.read(id, clean);
    if (bytes.length > MAX_BYTES) {
      await this.remove(id, clean);
      throw new Error(`"${clean}" is over 20 MB`);
    }
    return describeBytes(clean, bytes);
  }

  async uploadLink(id: string, name: string, type: string, size: number): Promise<Link> {
    const clean = checkFile(name, size);
    const contentType = typeOf(clean)!;
    const url = await getSignedUrl(this.s3, new PutObjectCommand({ Bucket: this.bucket, Key: this.key(id, clean), ContentType: contentType }), { expiresIn: 15 * 60 });
    void type;
    return { url, method: "PUT", headers: { "Content-Type": contentType } };
  }

  downloadLink(id: string, name: string): Promise<string> {
    const clean = cleanName(name);
    return getSignedUrl(
      this.s3,
      new GetObjectCommand({ Bucket: this.bucket, Key: this.key(id, clean), ResponseContentDisposition: `attachment; filename="${clean}"`, ResponseContentType: typeOf(clean) }),
      { expiresIn: 60 * 60 },
    );
  }
}
