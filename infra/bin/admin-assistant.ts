#!/usr/bin/env node
// One stack, admin-assistant, in whichever account and region the AWS login points at
// (csub-admin, us-west-2). CDK names every resource inside it except the table.

import { App } from "aws-cdk-lib";
import { AdminAssistantStack } from "../lib/admin-assistant-stack.ts";

const app = new App();
new AdminAssistantStack(app, "admin-assistant", {
  description: "CSUB Admin Assistant: the process guide, its builder and its sign-in (docs/platform.drawio, page 7)",
  env: { account: process.env.CDK_DEFAULT_ACCOUNT, region: process.env.CDK_DEFAULT_REGION ?? "us-west-2" },
});
