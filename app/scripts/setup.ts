// Creates the catalog table in AWS if it isn't there. Safe to run again.
//
//   aws sso login --profile csub-admin
//   npm run setup

import path from "node:path";
import { fileURLToPath } from "node:url";
import { ensureTable } from "../server/catalog.ts";
import { dynamo, optionsFrom } from "../server/service.ts";

const options = optionsFrom(process.env, path.join(path.dirname(fileURLToPath(import.meta.url)), ".."));
const result = await ensureTable(dynamo(options), options.table);
console.log(`${options.table} in ${options.profile} (${options.region}): ${result === "created" ? "created" : "already there"}`);
