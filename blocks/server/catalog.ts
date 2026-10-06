// The catalog: every process, every version. One item per version, keyed by process id and
// version number; versions are never changed except for their status. The process JSON is the
// tree, title, description and example questions (docs/platform.drawio, page 3); owner, status
// and the documents' fingerprints sit beside it, out of the AI's reach.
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
import { DynamoDBDocumentClient, GetCommand, PutCommand, QueryCommand, ScanCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";

export type Status = "draft" | "live" | "paused";
export const STATUSES: Status[] = ["draft", "live", "paused"];

export interface Source {
  name: string;
  size: number;
  sha256: string;
}

export interface Version {
  id: string;
  version: number;
  json: string; // the process JSON, as typed
  title: string;
  status: Status;
  owner: string;
  note: string; // who or what saved it: "Saved from the editor", "AI: Draft this process..."
  sources: Source[]; // the process's documents when this version was saved
  savedAt: string;
}

export type VersionInfo = Omit<Version, "json">;
export interface Summary {
  id: string;
  title: string;
  latest: number;
  status: Status;
  savedAt: string;
}
export type NewVersion = Omit<Version, "version" | "savedAt" | "title">;

export interface Catalog {
  list(): Promise<Summary[]>;
  versions(id: string): Promise<VersionInfo[]>; // newest first
  get(id: string, version: number): Promise<Version | undefined>;
  save(v: NewVersion): Promise<Version>; // becomes the next version
  setStatus(id: string, version: number, status: Status): Promise<void>;
}

export function titleOf(json: string, fallback: string): string {
  try {
    const t = (JSON.parse(json) as { title?: unknown }).title;
    return typeof t === "string" && t.trim() ? t : fallback;
  } catch {
    return fallback;
  }
}

const info = ({ json: _, ...rest }: Version): VersionInfo => rest;

function summaries(items: VersionInfo[]): Summary[] {
  const latest = new Map<string, VersionInfo>();
  for (const v of items) if ((latest.get(v.id)?.version ?? 0) < v.version) latest.set(v.id, v);
  return [...latest.values()]
    .map((v) => ({ id: v.id, title: v.title, latest: v.version, status: v.status, savedAt: v.savedAt }))
    .sort((a, b) => a.title.localeCompare(b.title));
}

// A local JSON file. Same behavior as the table.
export class FileCatalog implements Catalog {
  constructor(private file: string) {}

  private async all(): Promise<Version[]> {
    try {
      return JSON.parse(await fs.readFile(this.file, "utf8")) as Version[];
    } catch {
      return [];
    }
  }

  private async write(items: Version[]) {
    await fs.mkdir(path.dirname(this.file), { recursive: true });
    await fs.writeFile(this.file, JSON.stringify(items, null, 2));
  }

  async list() {
    return summaries((await this.all()).map(info));
  }

  async versions(id: string) {
    return (await this.all()).filter((v) => v.id === id).sort((a, b) => b.version - a.version).map(info);
  }

  async get(id: string, version: number) {
    return (await this.all()).find((v) => v.id === id && v.version === version);
  }

  async save(v: NewVersion) {
    const items = await this.all();
    const version = Math.max(0, ...items.filter((x) => x.id === v.id).map((x) => x.version)) + 1;
    const saved: Version = { ...v, version, title: titleOf(v.json, v.id), savedAt: new Date().toISOString() };
    items.push(saved);
    await this.write(items);
    return saved;
  }

  async setStatus(id: string, version: number, status: Status) {
    const items = await this.all();
    const v = items.find((x) => x.id === id && x.version === version);
    if (!v) throw new Error(`No version ${version} of "${id}"`);
    v.status = status;
    await this.write(items);
  }
}

// The DynamoDB table.
export class TableCatalog implements Catalog {
  private db: DynamoDBDocumentClient;
  constructor(
    private table: string,
    client: DynamoDBClient,
  ) {
    this.db = DynamoDBDocumentClient.from(client);
  }

  async list() {
    const items: VersionInfo[] = [];
    let start: Record<string, unknown> | undefined;
    do {
      const page = await this.db.send(
        new ScanCommand({
          TableName: this.table,
          ProjectionExpression: "id, version, title, #s, savedAt",
          ExpressionAttributeNames: { "#s": "status" },
          ExclusiveStartKey: start,
        }),
      );
      items.push(...((page.Items ?? []) as VersionInfo[]));
      start = page.LastEvaluatedKey;
    } while (start);
    return summaries(items);
  }

  async versions(id: string) {
    const out = await this.db.send(
      new QueryCommand({
        TableName: this.table,
        KeyConditionExpression: "id = :id",
        ExpressionAttributeValues: { ":id": id },
        ScanIndexForward: false,
      }),
    );
    return ((out.Items ?? []) as Version[]).map(info);
  }

  async get(id: string, version: number) {
    const out = await this.db.send(new GetCommand({ TableName: this.table, Key: { id, version } }));
    return out.Item as Version | undefined;
  }

  async save(v: NewVersion) {
    // The next number, written only if nobody took it first; one retry if they did.
    for (let attempt = 0; attempt < 2; attempt++) {
      const latest = await this.db.send(
        new QueryCommand({ TableName: this.table, KeyConditionExpression: "id = :id", ExpressionAttributeValues: { ":id": v.id }, ScanIndexForward: false, Limit: 1, ProjectionExpression: "version" }),
      );
      const version = ((latest.Items?.[0]?.version as number | undefined) ?? 0) + 1;
      const saved: Version = { ...v, version, title: titleOf(v.json, v.id), savedAt: new Date().toISOString() };
      try {
        await this.db.send(new PutCommand({ TableName: this.table, Item: saved, ConditionExpression: "attribute_not_exists(version)" }));
        return saved;
      } catch (e) {
        if ((e as { name?: string }).name !== "ConditionalCheckFailedException" || attempt === 1) throw e;
      }
    }
    throw new Error("unreachable");
  }

  async setStatus(id: string, version: number, status: Status) {
    await this.db.send(
      new UpdateCommand({
        TableName: this.table,
        Key: { id, version },
        UpdateExpression: "SET #s = :s",
        ConditionExpression: "attribute_exists(version)",
        ExpressionAttributeNames: { "#s": "status" },
        ExpressionAttributeValues: { ":s": status },
      }),
    );
  }
}

// Make the table if it isn't there: on-demand billing, keyed by process id and version.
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
        { AttributeName: "version", AttributeType: "N" },
      ],
      KeySchema: [
        { AttributeName: "id", KeyType: "HASH" },
        { AttributeName: "version", KeyType: "RANGE" },
      ],
      BillingMode: "PAY_PER_REQUEST",
      Tags: [{ Key: "project", Value: "admin-assistant" }],
    }),
  );
  await waitUntilTableExists({ client, maxWaitTime: 120 }, { TableName: table });
  return "created";
}
