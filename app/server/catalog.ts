// The catalog: every process, with everything that's its own filed under it (docs/platform.drawio,
// page 7). One table, keyed by process id and row:
//
//   student-hire  process            the list entry: title, owner, newest version, what's published
//   student-hire  v#000012           a saved version: the JSON, a note, its documents' fingerprints
//   student-hire  doc#form-105.pdf   a document's record: size, fingerprint, PDF fields
//
// Opening a process is one query. Versions are never changed once saved. The files themselves
// aren't here (a row holds 400 KB at most): docs.ts keeps them, filed the same way.
//
// DynamoDB in the csub-admin account, or a local file when there's no AWS (tests, offline).

import fs from "node:fs/promises";
import path from "node:path";
import {
  CreateTableCommand,
  DescribeTableCommand,
  DynamoDBClient,
  ResourceNotFoundException,
  waitUntilTableExists,
} from "@aws-sdk/client-dynamodb";
import { BatchWriteCommand, DeleteCommand, DynamoDBDocumentClient, GetCommand, PutCommand, QueryCommand, TransactWriteCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import type { Doc } from "../src/sources.ts";

export interface Source {
  name: string;
  size: number;
  sha256: string;
}

export interface Published {
  version: number;
  title: string; // the published version's, which is what the Processes tab shows
  description: string;
  at: string;
  by: string;
}

export interface Process {
  id: string;
  title: string; // the newest version's
  owner: string;
  latest: number;
  savedAt: string;
  savedBy: string;
  published?: Published;
}

export interface Version {
  id: string;
  version: number;
  json: string; // the process JSON, as typed
  title: string;
  description: string;
  note: string; // what saved it: "Saved from the editor", "AI: Draft this process..."
  sources: Source[]; // the process's documents when this version was saved
  savedAt: string;
  savedBy: string;
}

export type VersionInfo = Omit<Version, "json">;
export type DocInfo = Doc & { savedAt: string; savedBy: string };
export interface Opened {
  process: Process;
  versions: VersionInfo[]; // newest first
  docs: DocInfo[]; // by name
}

export interface Catalog {
  list(): Promise<Process[]>; // every process, by title
  published(): Promise<Process[]>; // the published ones, by their published title
  open(id: string): Promise<Opened | undefined>;
  get(id: string, version: number): Promise<Version | undefined>;
  create(p: { id: string; json: string; owner: string; note: string; sources: Source[]; by: string }): Promise<Version>; // its v1
  save(v: { id: string; json: string; note: string; sources: Source[]; by: string }): Promise<Version>; // its next version
  publish(id: string, version: number, by: string): Promise<Process>;
  retitle(id: string, title: string): Promise<void>; // the published name, without publishing again
  unpublish(id: string): Promise<Process>; // off the Processes screen; every version stays
  putDoc(id: string, doc: Doc, by: string): Promise<DocInfo>;
  removeDoc(id: string, name: string): Promise<void>;
  remove(id: string): Promise<number>; // the process and everything under it; how many rows went
}

export const PROCESS = "process";
export const versionRow = (n: number) => `v#${String(n).padStart(6, "0")}`;
export const docRow = (name: string) => `doc#${name}`;

export function titleOf(json: string, fallback: string): string {
  try {
    const t = (JSON.parse(json) as { title?: unknown }).title;
    return typeof t === "string" && t.trim() ? t : fallback;
  } catch {
    return fallback;
  }
}

export function descriptionOf(json: string): string {
  try {
    const d = (JSON.parse(json) as { description?: unknown }).description;
    return typeof d === "string" ? d : "";
  } catch {
    return "";
  }
}

export const sourcesOf = (docs: Doc[]): Source[] => docs.map(({ name, size, sha256 }) => ({ name, size, sha256 }));

// The rows as they're stored. `kind` is only on process rows, so only they are in the list index.
type ProcessRow = Process & { row: typeof PROCESS; kind: typeof PROCESS };
type VersionRow = Version & { row: string };
type DocRow = DocInfo & { id: string; row: string };
type Row = ProcessRow | VersionRow | DocRow;

const processOf = ({ row: _, kind: __, ...p }: ProcessRow): Process => p;
const infoOf = ({ row: _, json: __, ...v }: VersionRow): VersionInfo => v;
const docOf = ({ id: _, row: __, ...d }: DocRow): DocInfo => d;
const byTitle = (a: Process, b: Process) => a.title.localeCompare(b.title);
const byPublishedTitle = (a: Process, b: Process) => a.published!.title.localeCompare(b.published!.title);

// One process's rows, in the shape the page wants.
function opened(rows: Row[]): Opened | undefined {
  const p = rows.find((r): r is ProcessRow => r.row === PROCESS);
  if (!p) return undefined;
  return {
    process: processOf(p),
    versions: rows
      .filter((r): r is VersionRow => r.row.startsWith("v#"))
      .map(infoOf)
      .sort((a, b) => b.version - a.version),
    docs: rows
      .filter((r): r is DocRow => r.row.startsWith("doc#"))
      .map(docOf)
      .sort((a, b) => a.name.localeCompare(b.name)),
  };
}

function versionRowOf(v: { id: string; json: string; note: string; sources: Source[]; by: string }, version: number, at: string): VersionRow {
  return { id: v.id, row: versionRow(version), version, json: v.json, title: titleOf(v.json, v.id), description: descriptionOf(v.json), note: v.note, sources: v.sources, savedAt: at, savedBy: v.by };
}

export const now = () => new Date().toISOString();

// A local JSON file holding the rows. Same behavior as the table. Changes go one at a time.
export class FileCatalog implements Catalog {
  private queue: Promise<unknown> = Promise.resolve();
  constructor(private file: string) {}

  private async rows(): Promise<Row[]> {
    try {
      return JSON.parse(await fs.readFile(this.file, "utf8")) as Row[];
    } catch {
      return [];
    }
  }

  private change<T>(fn: (rows: Row[]) => T): Promise<T> {
    const next = this.queue.then(async () => {
      const rows = await this.rows();
      const out = fn(rows);
      await fs.mkdir(path.dirname(this.file), { recursive: true });
      await fs.writeFile(this.file, JSON.stringify(rows, null, 2));
      return out;
    });
    this.queue = next.catch(() => {});
    return next;
  }

  private static processRow(rows: Row[], id: string): ProcessRow | undefined {
    return rows.find((r): r is ProcessRow => r.id === id && r.row === PROCESS);
  }

  async list() {
    return (await this.rows()).filter((r): r is ProcessRow => r.row === PROCESS).map(processOf).sort(byTitle);
  }

  async published() {
    return (await this.list()).filter((p) => p.published).sort(byPublishedTitle);
  }

  async open(id: string) {
    return opened((await this.rows()).filter((r) => r.id === id));
  }

  async get(id: string, version: number) {
    const r = (await this.rows()).find((x): x is VersionRow => x.id === id && x.row === versionRow(version));
    return r && (({ row: _, ...v }) => v)(r);
  }

  create(p: Parameters<Catalog["create"]>[0]) {
    return this.change((rows) => {
      if (FileCatalog.processRow(rows, p.id)) throw new Error(`There's already a process with the id "${p.id}"`);
      const at = now();
      const v = versionRowOf(p, 1, at);
      rows.push({ id: p.id, row: PROCESS, kind: PROCESS, title: v.title, owner: p.owner, latest: 1, savedAt: at, savedBy: p.by }, v);
      return (({ row: _, ...x }) => x)(v);
    });
  }

  save(s: Parameters<Catalog["save"]>[0]) {
    return this.change((rows) => {
      const p = FileCatalog.processRow(rows, s.id);
      if (!p) throw new Error(`No process "${s.id}"`);
      const v = versionRowOf(s, p.latest + 1, now());
      Object.assign(p, { latest: v.version, title: v.title, savedAt: v.savedAt, savedBy: v.savedBy });
      rows.push(v);
      return (({ row: _, ...x }) => x)(v);
    });
  }

  publish(id: string, version: number, by: string) {
    return this.change((rows) => {
      const p = FileCatalog.processRow(rows, id);
      const v = rows.find((r): r is VersionRow => r.id === id && r.row === versionRow(version));
      if (!p || !v) throw new Error(`No version ${version} of "${id}"`);
      p.published = { version, title: v.title, description: v.description, at: now(), by };
      return processOf(p);
    });
  }

  unpublish(id: string) {
    return this.change((rows) => {
      const p = FileCatalog.processRow(rows, id);
      if (!p) throw new Error(`No process "${id}"`);
      delete p.published;
      return processOf(p);
    });
  }

  retitle(id: string, title: string) {
    return this.change((rows) => {
      const p = FileCatalog.processRow(rows, id);
      if (!p?.published) throw new Error(`"${id}" isn't published`);
      p.published.title = title;
    });
  }

  putDoc(id: string, doc: Doc, by: string) {
    return this.change((rows) => {
      const row: DocRow = { id, row: docRow(doc.name), ...doc, savedAt: now(), savedBy: by };
      const at = rows.findIndex((r) => r.id === id && r.row === row.row);
      if (at >= 0) rows[at] = row;
      else rows.push(row);
      return docOf(row);
    });
  }

  removeDoc(id: string, name: string) {
    return this.change((rows) => {
      const at = rows.findIndex((r) => r.id === id && r.row === docRow(name));
      if (at >= 0) rows.splice(at, 1);
    });
  }

  remove(id: string) {
    return this.change((rows) => {
      const before = rows.length;
      for (let i = rows.length - 1; i >= 0; i--) if (rows[i].id === id) rows.splice(i, 1);
      return before - rows.length;
    });
  }
}

// Every attribute but the JSON, for opening a process without reading every version's page. Some
// are DynamoDB reserved words (row, name, size, type), so all go through names.
const INFO = ["id", "row", "kind", "title", "description", "owner", "latest", "savedAt", "savedBy", "published", "version", "note", "sources", "name", "size", "type", "sha256", "fields"];
const INFO_NAMES = Object.fromEntries(INFO.map((a, i) => [`#a${i}`, a]));
const INFO_PROJECTION = Object.keys(INFO_NAMES).join(", ");

const cancelled = (e: unknown) => (e as { name?: string }).name === "TransactionCanceledException";

// The DynamoDB table, with one index: "processes", the process rows by title.
export class TableCatalog implements Catalog {
  private db: DynamoDBDocumentClient;
  constructor(
    private table: string,
    client: DynamoDBClient,
  ) {
    this.db = DynamoDBDocumentClient.from(client, { marshallOptions: { removeUndefinedValues: true } });
  }

  private async processRows(): Promise<ProcessRow[]> {
    const rows: ProcessRow[] = [];
    let start: Record<string, unknown> | undefined;
    do {
      const page = await this.db.send(
        new QueryCommand({
          TableName: this.table,
          IndexName: "processes",
          KeyConditionExpression: "#kind = :kind",
          ExpressionAttributeNames: { "#kind": "kind" },
          ExpressionAttributeValues: { ":kind": PROCESS },
          ExclusiveStartKey: start,
        }),
      );
      rows.push(...((page.Items ?? []) as ProcessRow[]));
      start = page.LastEvaluatedKey;
    } while (start);
    return rows;
  }

  async list() {
    return (await this.processRows()).map(processOf).sort(byTitle);
  }

  async published() {
    return (await this.list()).filter((p) => p.published).sort(byPublishedTitle);
  }

  async open(id: string) {
    const rows: Row[] = [];
    let start: Record<string, unknown> | undefined;
    do {
      const page = await this.db.send(
        new QueryCommand({
          TableName: this.table,
          KeyConditionExpression: "#a0 = :id",
          ProjectionExpression: INFO_PROJECTION,
          ExpressionAttributeNames: INFO_NAMES,
          ExpressionAttributeValues: { ":id": id },
          ConsistentRead: true,
          ExclusiveStartKey: start,
        }),
      );
      rows.push(...((page.Items ?? []) as Row[]));
      start = page.LastEvaluatedKey;
    } while (start);
    return opened(rows);
  }

  async get(id: string, version: number) {
    const out = await this.db.send(new GetCommand({ TableName: this.table, Key: { id, row: versionRow(version) }, ConsistentRead: true }));
    return out.Item && (({ row: _, ...v }) => v as Version)(out.Item as VersionRow);
  }

  async create(p: Parameters<Catalog["create"]>[0]) {
    const at = now();
    const v = versionRowOf(p, 1, at);
    const row: ProcessRow = { id: p.id, row: PROCESS, kind: PROCESS, title: v.title, owner: p.owner, latest: 1, savedAt: at, savedBy: p.by };
    try {
      await this.db.send(
        new TransactWriteCommand({
          TransactItems: [
            { Put: { TableName: this.table, Item: row, ConditionExpression: "attribute_not_exists(#id)", ExpressionAttributeNames: { "#id": "id" } } },
            { Put: { TableName: this.table, Item: v, ConditionExpression: "attribute_not_exists(#id)", ExpressionAttributeNames: { "#id": "id" } } },
          ],
        }),
      );
    } catch (e) {
      if (cancelled(e)) throw new Error(`There's already a process with the id "${p.id}"`);
      throw e;
    }
    return (({ row: _, ...x }) => x)(v);
  }

  // The next number, and the process row moved on to it, together or not at all. If someone else
  // saved first, one more try on the number after theirs.
  async save(s: Parameters<Catalog["save"]>[0]) {
    for (let attempt = 0; attempt < 2; attempt++) {
      const out = await this.db.send(new GetCommand({ TableName: this.table, Key: { id: s.id, row: PROCESS }, ConsistentRead: true, ProjectionExpression: "#latest", ExpressionAttributeNames: { "#latest": "latest" } }));
      if (!out.Item) throw new Error(`No process "${s.id}"`);
      const prev = out.Item.latest as number;
      const v = versionRowOf(s, prev + 1, now());
      try {
        await this.db.send(
          new TransactWriteCommand({
            TransactItems: [
              { Put: { TableName: this.table, Item: v, ConditionExpression: "attribute_not_exists(#id)", ExpressionAttributeNames: { "#id": "id" } } },
              {
                Update: {
                  TableName: this.table,
                  Key: { id: s.id, row: PROCESS },
                  UpdateExpression: "SET #latest = :v, #title = :t, #savedAt = :at, #savedBy = :by",
                  ConditionExpression: "#latest = :prev",
                  ExpressionAttributeNames: { "#latest": "latest", "#title": "title", "#savedAt": "savedAt", "#savedBy": "savedBy" },
                  ExpressionAttributeValues: { ":v": v.version, ":t": v.title, ":at": v.savedAt, ":by": v.savedBy, ":prev": prev },
                },
              },
            ],
          }),
        );
        return (({ row: _, ...x }) => x)(v);
      } catch (e) {
        if (!cancelled(e) || attempt === 1) throw e;
      }
    }
    throw new Error("unreachable");
  }

  async publish(id: string, version: number, by: string) {
    const v = await this.db.send(
      new GetCommand({ TableName: this.table, Key: { id, row: versionRow(version) }, ProjectionExpression: "#t, #d", ExpressionAttributeNames: { "#t": "title", "#d": "description" }, ConsistentRead: true }),
    );
    if (!v.Item) throw new Error(`No version ${version} of "${id}"`);
    const published: Published = { version, title: v.Item.title as string, description: (v.Item.description as string | undefined) ?? "", at: now(), by };
    const out = await this.db.send(
      new UpdateCommand({
        TableName: this.table,
        Key: { id, row: PROCESS },
        UpdateExpression: "SET #p = :p",
        ConditionExpression: "attribute_exists(#id)",
        ExpressionAttributeNames: { "#p": "published", "#id": "id" },
        ExpressionAttributeValues: { ":p": published },
        ReturnValues: "ALL_NEW",
      }),
    );
    return processOf(out.Attributes as ProcessRow);
  }

  async unpublish(id: string) {
    try {
      const out = await this.db.send(
        new UpdateCommand({
          TableName: this.table,
          Key: { id, row: PROCESS },
          UpdateExpression: "REMOVE #p",
          ConditionExpression: "attribute_exists(#id)",
          ExpressionAttributeNames: { "#p": "published", "#id": "id" },
          ReturnValues: "ALL_NEW",
        }),
      );
      return processOf(out.Attributes as ProcessRow);
    } catch (e) {
      if ((e as Error).name === "ConditionalCheckFailedException") throw new Error(`No process "${id}"`);
      throw e;
    }
  }

  async retitle(id: string, title: string) {
    try {
      await this.db.send(
        new UpdateCommand({
          TableName: this.table,
          Key: { id, row: PROCESS },
          UpdateExpression: "SET #p.#t = :t",
          ConditionExpression: "attribute_exists(#p)",
          ExpressionAttributeNames: { "#p": "published", "#t": "title" },
          ExpressionAttributeValues: { ":t": title },
        }),
      );
    } catch (e) {
      if ((e as Error).name === "ConditionalCheckFailedException") throw new Error(`"${id}" isn't published`);
      throw e;
    }
  }

  async putDoc(id: string, doc: Doc, by: string) {
    const row: DocRow = { id, row: docRow(doc.name), ...doc, savedAt: now(), savedBy: by };
    await this.db.send(new PutCommand({ TableName: this.table, Item: row }));
    return docOf(row);
  }

  async removeDoc(id: string, name: string) {
    await this.db.send(new DeleteCommand({ TableName: this.table, Key: { id, row: docRow(name) } }));
  }

  // Every row under the process: its keys, then deletes 25 at a time (DynamoDB's batch size).
  // The list entry goes last, so a delete cut short leaves a process that's still listed and can
  // be deleted again, never versions with no list entry.
  async remove(id: string) {
    const keys: { id: string; row: string }[] = [];
    let start: Record<string, unknown> | undefined;
    do {
      const page = await this.db.send(
        new QueryCommand({ TableName: this.table, KeyConditionExpression: "#id = :id", ProjectionExpression: "#id, #row", ExpressionAttributeNames: { "#id": "id", "#row": "row" }, ExpressionAttributeValues: { ":id": id }, ExclusiveStartKey: start }),
      );
      keys.push(...((page.Items ?? []) as { id: string; row: string }[]));
      start = page.LastEvaluatedKey;
    } while (start);
    const ordered = [...keys.filter((k) => k.row !== PROCESS), ...keys.filter((k) => k.row === PROCESS)];
    for (let i = 0; i < ordered.length; i += 25) {
      let requests: Record<string, unknown>[] | undefined = ordered.slice(i, i + 25).map((Key) => ({ DeleteRequest: { Key } }));
      for (let attempt = 0; requests?.length && attempt < 5; attempt++) {
        const out = await this.db.send(new BatchWriteCommand({ RequestItems: { [this.table]: requests } }));
        requests = out.UnprocessedItems?.[this.table] as Record<string, unknown>[] | undefined;
      }
      if (requests?.length) throw new Error(`Couldn't delete all of "${id}"; try again`);
    }
    return keys.length;
  }

  // For copying rows in from elsewhere (scripts/copy-catalog.ts): written only if not there yet.
  async putNew(row: Record<string, unknown>): Promise<boolean> {
    try {
      await this.db.send(new PutCommand({ TableName: this.table, Item: row, ConditionExpression: "attribute_not_exists(#id)", ExpressionAttributeNames: { "#id": "id" } }));
      return true;
    } catch (e) {
      if ((e as { name?: string }).name === "ConditionalCheckFailedException") return false;
      throw e;
    }
  }
}

// Make the table if it isn't there: on-demand billing, keyed by process id and row, with the
// "processes" index over the process rows.
export async function ensureTable(client: DynamoDBClient, table: string): Promise<"exists" | "created"> {
  try {
    await client.send(new DescribeTableCommand({ TableName: table }));
    return "exists";
  } catch (e) {
    if (!(e instanceof ResourceNotFoundException)) throw e;
  }
  await client.send(
    new CreateTableCommand({
      TableName: table,
      AttributeDefinitions: [
        { AttributeName: "id", AttributeType: "S" },
        { AttributeName: "row", AttributeType: "S" },
        { AttributeName: "kind", AttributeType: "S" },
        { AttributeName: "title", AttributeType: "S" },
      ],
      KeySchema: [
        { AttributeName: "id", KeyType: "HASH" },
        { AttributeName: "row", KeyType: "RANGE" },
      ],
      GlobalSecondaryIndexes: [
        {
          IndexName: "processes",
          KeySchema: [
            { AttributeName: "kind", KeyType: "HASH" },
            { AttributeName: "title", KeyType: "RANGE" },
          ],
          Projection: { ProjectionType: "ALL" },
        },
      ],
      BillingMode: "PAY_PER_REQUEST",
      Tags: [{ Key: "project", Value: "admin-assistant" }],
    }),
  );
  await waitUntilTableExists({ client, maxWaitTime: 120 }, { TableName: table });
  return "created";
}
