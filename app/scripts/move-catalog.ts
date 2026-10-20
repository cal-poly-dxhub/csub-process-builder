// Moves the catalog from the old table (one item per version, admin-assistant-processes) into the
// new one, grouped by process (server/catalog.ts), with each process's document records read from
// the local documents folder. The old table isn't changed. Safe to run again: rows already in the
// new table are left as they are. Nothing is published; that's done from the page.
//
//   aws sso login --profile csub-admin
//   npm run move-catalog

import path from "node:path";
import { fileURLToPath } from "node:url";
import { DynamoDBDocumentClient, ScanCommand } from "@aws-sdk/lib-dynamodb";
import { descriptionOf, docRow, ensureTable, now, PROCESS, TableCatalog, titleOf, versionRow } from "../server/catalog.ts";
import { DocStore } from "../server/docs.ts";
import { dynamo, optionsFrom } from "../server/service.ts";

interface Old {
  id: string;
  version: number;
  json: string;
  owner: string;
  note: string;
  sources?: { name: string; size: number; sha256: string }[];
  savedAt: string;
}

const options = optionsFrom(process.env, path.join(path.dirname(fileURLToPath(import.meta.url)), ".."));
const from = process.env.BLOCKS_OLD_TABLE ?? "admin-assistant-processes";
const client = dynamo(options);
console.log(`${options.table}: ${(await ensureTable(client, options.table)) === "created" ? "created" : "already there"}`);
const target = new TableCatalog(options.table, client);
const files = new DocStore(path.join(options.data, "docs"));
const by = "Before sign-in";

const old: Old[] = [];
let start: Record<string, unknown> | undefined;
do {
  const page = await DynamoDBDocumentClient.from(client).send(new ScanCommand({ TableName: from, ExclusiveStartKey: start }));
  old.push(...((page.Items ?? []) as Old[]));
  start = page.LastEvaluatedKey;
} while (start);

const ids = [...new Set(old.map((v) => v.id))].sort();
for (const id of ids) {
  const versions = old.filter((v) => v.id === id).sort((a, b) => a.version - b.version);
  const latest = versions[versions.length - 1];
  let wrote = 0;
  let had = 0;
  const put = async (row: Record<string, unknown>) => ((await target.putNew(row)) ? wrote++ : had++);
  // Versions and documents first, the list entry last, so a run cut short never lists a process
  // whose versions aren't all there.
  for (const v of versions) {
    await put({ id, row: versionRow(v.version), version: v.version, json: v.json, title: titleOf(v.json, id), description: descriptionOf(v.json), note: v.note, sources: v.sources ?? [], savedAt: v.savedAt, savedBy: by });
  }
  const docs = await files.list(id);
  for (const d of docs) await put({ id, row: docRow(d.name), ...d, savedAt: now(), savedBy: by });
  await put({ id, row: PROCESS, kind: PROCESS, title: titleOf(latest.json, id), owner: latest.owner, latest: latest.version, savedAt: latest.savedAt, savedBy: by });
  console.log(`${id}: ${versions.length} versions, ${docs.length} documents; ${wrote} rows written${had ? `, ${had} already there` : ""}`);
}
console.log(`Moved ${ids.length} processes from ${from} to ${options.table}. ${from} is unchanged.`);
