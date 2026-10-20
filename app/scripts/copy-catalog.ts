// Copies the catalog from one table to another, rows as they are, and each process's document
// files from the local folder into the documents bucket: how the deployed app gets what was built
// locally. Rows already in the target are left alone, so it's safe to run again.
//
//   aws sso login --profile csub-admin
//   npm run copy-catalog -- --to admin-assistant --bucket <DocumentsBucket from the stack's outputs>
//
// --from is the local table (admin-assistant-catalog) unless given. Nothing is published or
// changed in the source.

import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { S3Client } from "@aws-sdk/client-s3";
import { DynamoDBDocumentClient, ScanCommand } from "@aws-sdk/lib-dynamodb";
import { TableCatalog } from "../server/catalog.ts";
import { S3Docs } from "../server/docs.ts";
import { dynamo, optionsFrom } from "../server/service.ts";

const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
const options = optionsFrom(process.env, path.join(path.dirname(fileURLToPath(import.meta.url)), ".."));
const from = arg("from") ?? options.table;
const to = arg("to");
const bucket = arg("bucket");
if (!to || !bucket) {
  console.error("Usage: npm run copy-catalog -- --to <table> --bucket <documents bucket> [--from <table>]");
  process.exit(1);
}
if (from === to) throw new Error("--from and --to are the same table");

const client = dynamo(options);
const target = new TableCatalog(to, client);
const s3 = new S3Docs(new S3Client({ region: options.region }), bucket);
const localDocs = path.join(options.data, "docs");

const rows: Record<string, unknown>[] = [];
let start: Record<string, unknown> | undefined;
do {
  const page = await DynamoDBDocumentClient.from(client).send(new ScanCommand({ TableName: from, ExclusiveStartKey: start }));
  rows.push(...((page.Items ?? []) as Record<string, unknown>[]));
  start = page.LastEvaluatedKey;
} while (start);
if (!rows.length) throw new Error(`${from} is empty`);
if (!rows.every((r) => typeof r.row === "string")) throw new Error(`${from} isn't in the grouped layout (no "row"); run npm run move-catalog first`);

const ids = [...new Set(rows.map((r) => String(r.id)))].sort();
for (const id of ids) {
  const mine = rows.filter((r) => r.id === id);
  // The list entry last, so a copy cut short never lists a process whose rows aren't all there.
  const ordered = [...mine.filter((r) => r.row !== "process"), ...mine.filter((r) => r.row === "process")];
  let wrote = 0;
  for (const r of ordered) if (await target.putNew(r)) wrote++;
  let files = 0;
  for (const r of mine.filter((r) => String(r.row).startsWith("doc#"))) {
    const name = String(r.name);
    try {
      await s3.save(id, name, await fs.readFile(path.join(localDocs, id, name)));
      files++;
    } catch (e) {
      console.warn(`  ${id}/${name}: not copied (${(e as Error).message})`);
    }
  }
  console.log(`${id}: ${mine.length} rows, ${wrote} written${wrote < mine.length ? ` (${mine.length - wrote} already there)` : ""}; ${files} files to s3://${bucket}/docs/${id}/`);
}
console.log(`Copied ${ids.length} processes from ${from} to ${to}. ${from} is unchanged.`);
