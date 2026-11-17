// What the server runs on: the catalog (DynamoDB, or a local file), the documents (S3, or a local
// folder), who can sign in (Cognito, or nobody locally), and how to reach AWS. Settings come from
// the environment, with defaults for local work; infra/ sets them for the Lambda.

import fs from "node:fs/promises";
import path from "node:path";
import { CognitoIdentityProviderClient } from "@aws-sdk/client-cognito-identity-provider";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { S3Client } from "@aws-sdk/client-s3";
import type { Model } from "./agent.ts";
import { cognitoVerifier, fakeVerifier, type Verifier } from "./auth.ts";
import { FileCatalog, sourcesOf, TableCatalog, type Catalog } from "./catalog.ts";
import { DocStore, S3Docs, type Docs } from "./docs.ts";
import { bedrockModel, fakeModel } from "./model.ts";
import { CognitoPeople, NoPeople, type People } from "./people.ts";
import { S3SampleStore, SampleStore, type SampleStoreLike } from "./samples.ts";

export interface Options {
  root: string; // the blocks folder
  data: string; // local data: documents, and the catalog file when offline
  offline: boolean; // no AWS: the catalog is a local file
  fakeModel: boolean; // a scripted model, for tests; never calls Bedrock
  runSteps: boolean; // AI steps in a run call the model (config.yaml's ai.run_steps)
  profile: string;
  region: string;
  table: string;
  bucket?: string; // set: documents and the Autofill cache in this bucket, not on disk
  auth?: { userPoolId: string; clientId: string } | "fake"; // set: every call needs a token. "fake" is for the browser checks
  user: string; // who saves and publishes when there's no sign-in
  seed: boolean; // put the two examples into an empty catalog
  model: string;
  thinking: "on" | "off";
}

export function optionsFrom(env: NodeJS.ProcessEnv, root: string): Options {
  const auth = env.ADMIN_ASSISTANT_AUTH === "fake" ? "fake" : env.ADMIN_ASSISTANT_USER_POOL_ID && env.ADMIN_ASSISTANT_CLIENT_ID ? { userPoolId: env.ADMIN_ASSISTANT_USER_POOL_ID, clientId: env.ADMIN_ASSISTANT_CLIENT_ID } : undefined;
  return {
    root,
    data: env.ADMIN_ASSISTANT_DATA ? path.resolve(root, env.ADMIN_ASSISTANT_DATA) : path.join(root, ".data"),
    offline: env.ADMIN_ASSISTANT_OFFLINE === "1",
    fakeModel: env.ADMIN_ASSISTANT_FAKE_MODEL === "1",
    runSteps: env.ADMIN_ASSISTANT_RUN_STEPS !== "off",
    profile: env.ADMIN_ASSISTANT_AWS_PROFILE ?? "csub-admin",
    region: env.ADMIN_ASSISTANT_AWS_REGION ?? env.AWS_REGION ?? "us-west-2",
    table: env.ADMIN_ASSISTANT_TABLE ?? "admin-assistant-catalog",
    bucket: env.ADMIN_ASSISTANT_BUCKET || undefined,
    auth,
    user: env.ADMIN_ASSISTANT_USER ?? "Local user",
    seed: env.ADMIN_ASSISTANT_SEED !== "0",
    // A US cross-region inference profile: inference stays in US regions. Sonnet 5.5 with thinking
    // off: in the baseline eval (2026-10-06) it passed every scenario Opus 5 did, several times
    // faster and cheaper (npm run eval).
    model: env.ADMIN_ASSISTANT_MODEL ?? "us.anthropic.claude-sonnet-5-5",
    thinking: env.ADMIN_ASSISTANT_THINKING === "on" ? "on" : "off",
  };
}

export interface Service {
  options: Options;
  catalog: Catalog;
  docs: Docs;
  samples: SampleStoreLike;
  people: People;
  verifier?: Verifier; // set: calls carry a token
  where: string; // where the catalog is, in words
  newModel(): Model; // a fresh one per AI request
}

// The AWS SDKs read the profile from the environment. On Lambda the role is there already.
export function useProfile(options: Options) {
  if (!process.env.AWS_LAMBDA_FUNCTION_NAME) process.env.AWS_PROFILE ??= options.profile;
  process.env.AWS_REGION ??= options.region;
}

export function dynamo(options: Options): DynamoDBClient {
  useProfile(options);
  return new DynamoDBClient({ region: options.region });
}

export async function start(options: Options): Promise<Service> {
  const s3 = options.bucket ? (useProfile(options), new S3Client({ region: options.region })) : undefined;
  const docs: Docs = s3 ? new S3Docs(s3, options.bucket!) : new DocStore(path.join(options.data, "docs"));
  const samples: SampleStoreLike = s3 ? new S3SampleStore(s3, options.bucket!) : new SampleStore(path.join(options.data, "demo-samples"));
  const catalog = options.offline ? new FileCatalog(path.join(options.data, "table.json")) : new TableCatalog(options.table, dynamo(options));
  const where = options.offline ? "a local file (offline)" : `DynamoDB table ${options.table} (${options.region})`;
  const bedrock = options.fakeModel ? undefined : bedrockModel(options);
  const verifier = options.auth === "fake" ? fakeVerifier() : options.auth ? cognitoVerifier(options.auth.userPoolId, options.auth.clientId) : undefined;
  const people: People = options.auth && options.auth !== "fake" ? (useProfile(options), new CognitoPeople(new CognitoIdentityProviderClient({ region: options.region }), options.auth.userPoolId)) : new NoPeople(options.user);
  const service: Service = { options, catalog, docs, samples, people, verifier, where, newModel: () => bedrock ?? fakeModel() };
  if (options.seed) await seed(service);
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
