// What the local server runs on: the catalog (DynamoDB, or a local file), the documents, and how
// to reach AWS. Settings come from the environment, with defaults for this project.

import fs from "node:fs/promises";
import path from "node:path";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import type { Model } from "./agent.ts";
import { DocStore } from "./docs.ts";
import { FileCatalog, sourcesOf, TableCatalog, type Catalog } from "./catalog.ts";
import { bedrockModel, fakeModel } from "./model.ts";

export interface Options {
  root: string; // the blocks folder
  data: string; // local data: documents, and the catalog file when offline
  offline: boolean; // no AWS: the catalog is a local file
  fakeModel: boolean; // a scripted model, for tests; never calls Bedrock
  profile: string;
  region: string;
  table: string;
  user: string; // who saves and publishes, until there's a sign-in
  model: string;
  thinking: "on" | "off";
}

export function optionsFrom(env: NodeJS.ProcessEnv, root: string): Options {
  return {
    root,
    data: env.BLOCKS_DATA ? path.resolve(root, env.BLOCKS_DATA) : path.join(root, ".data"),
    offline: env.BLOCKS_OFFLINE === "1",
    fakeModel: env.BLOCKS_FAKE_MODEL === "1",
    profile: env.BLOCKS_AWS_PROFILE ?? "csub-admin",
    region: env.BLOCKS_AWS_REGION ?? "us-west-2",
    table: env.BLOCKS_TABLE ?? "admin-assistant-catalog",
    user: env.BLOCKS_USER ?? "Local user",
    // A US cross-region inference profile: inference stays in US regions. Sonnet 5.5 with thinking
    // off: in the baseline eval (2026-10-06) it passed every scenario Opus 5 did, several times
    // faster and cheaper (npm run eval).
    model: env.BLOCKS_MODEL ?? "us.anthropic.claude-sonnet-5-5",
    thinking: env.BLOCKS_THINKING === "on" ? "on" : "off",
  };
}

export interface Service {
  options: Options;
  catalog: Catalog;
  docs: DocStore;
  where: string; // where the catalog is, in words
  newModel(): Model; // a fresh one per AI request
}

// The AWS SDKs (DynamoDB and Bedrock) read the profile from the environment.
export function useProfile(options: Options) {
  process.env.AWS_PROFILE ??= options.profile;
  process.env.AWS_REGION ??= options.region;
}

export function dynamo(options: Options): DynamoDBClient {
  useProfile(options);
  return new DynamoDBClient({ region: options.region });
}

export async function start(options: Options): Promise<Service> {
  const docs = new DocStore(path.join(options.data, "docs"));
  const catalog = options.offline ? new FileCatalog(path.join(options.data, "table.json")) : new TableCatalog(options.table, dynamo(options));
  const where = options.offline ? "a local file (offline)" : `DynamoDB table ${options.table} (${options.profile}, ${options.region})`;
  const bedrock = options.fakeModel ? undefined : bedrockModel(options);
  const service = { options, catalog, docs, where, newModel: () => bedrock ?? fakeModel() };
  await seed(service);
  return service;
}

// The two examples, with their made-up PDFs, published, when the catalog is empty.
const EXAMPLES = [
  { id: "student-hire", file: "examples/student-hire.json", docs: ["form-105.pdf", "form-108.pdf"] },
  { id: "hospitality", file: "examples/hospitality.json", docs: ["hospitality-request.pdf"] },
];

async function seed({ options, catalog, docs }: Service) {
  if ((await catalog.list()).length) return;
  for (const ex of EXAMPLES) {
    const saved = [];
    for (const name of ex.docs) saved.push(await docs.save(ex.id, name, await fs.readFile(path.join(options.root, "examples/files", name))));
    const json = await fs.readFile(path.join(options.root, ex.file), "utf8");
    const by = options.user;
    await catalog.create({ id: ex.id, json, owner: "College office (made up)", note: "Hand-written example", sources: sourcesOf(saved), by });
    for (const doc of saved) await catalog.putDoc(ex.id, doc, by);
    await catalog.publish(ex.id, 1, by);
  }
}
