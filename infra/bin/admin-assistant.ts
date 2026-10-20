#!/usr/bin/env node
// One stack, admin-assistant, in whichever account the AWS login points at and the region
// config.yaml names. CDK names every resource inside it except the table.

import { App } from "aws-cdk-lib";
import { AdminAssistantStack } from "../lib/admin-assistant-stack.ts";
import { loadConfig } from "../lib/config.ts";

const app = new App();
const config = loadConfig();
new AdminAssistantStack(app, "admin-assistant", {
  config,
  description: "CSUB Admin Assistant: the process guide, its builder and its sign-in (docs/platform.drawio, page 7)",
  env: { account: process.env.CDK_DEFAULT_ACCOUNT, region: config.region },
});
