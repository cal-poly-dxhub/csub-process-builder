// Gives someone a sign-in to the deployed app, from your own AWS login: the first builder, before
// anyone can invite from the People screen. Cognito emails them a temporary password.
//
//   aws sso login --profile csub-admin
//   npm run invite -- someone@csub.edu --builder
//
// The user pool comes from the stack's Parameter Store value (infra/), or ADMIN_ASSISTANT_USER_POOL_ID.

import { CognitoIdentityProviderClient } from "@aws-sdk/client-cognito-identity-provider";
import { GetParameterCommand, SSMClient } from "@aws-sdk/client-ssm";
import { CognitoPeople } from "../server/people.ts";

const args = process.argv.slice(2);
const email = args.find((a) => !a.startsWith("--"));
const builder = args.includes("--builder");
if (!email) {
  console.error("Usage: npm run invite -- someone@csub.edu [--builder]");
  process.exit(1);
}
process.env.AWS_PROFILE ??= process.env.ADMIN_ASSISTANT_AWS_PROFILE ?? "csub-admin";
const region = process.env.ADMIN_ASSISTANT_AWS_REGION ?? "us-west-2";
let poolId = process.env.ADMIN_ASSISTANT_USER_POOL_ID;
if (!poolId) {
  const name = process.env.ADMIN_ASSISTANT_AUTH_PARAMETER ?? "/admin-assistant/auth";
  const out = await new SSMClient({ region }).send(new GetParameterCommand({ Name: name }));
  poolId = (JSON.parse(out.Parameter?.Value ?? "{}") as { userPoolId?: string }).userPoolId;
  if (!poolId) throw new Error(`${name} has no userPoolId; is the stack deployed?`);
}
const person = await new CognitoPeople(new CognitoIdentityProviderClient({ region }), poolId).invite(email, builder);
console.log(`Invited ${person.email}${person.builder ? " as a builder" : ""}. Cognito emailed them a temporary password.`);
