# CSUB Admin Assistant

One place where university admin staff get a process done, step by step: which form, what goes in
it, who signs, what happens next. Builders upload an office's documents, have the Process
Assistant draft the process, fix it up on a diagram, test it and publish it; everyone else picks a
published process and goes through it. The end goal is `docs/plan.md`; the pictures are
`docs/platform.drawio` (page 7 is the AWS layout).

| Folder | |
|---|---|
| `blocks/` | The app: the page (Vite, TypeScript) and the server it talks to. `blocks/README.md` has how it works |
| `infra/` | The AWS deployment, one CDK stack: `admin-assistant` |
| `docs/` | The plan and the diagrams |

## Running it locally

```bash
cd blocks
npm install
aws sso login --profile csub-admin   # the catalog and the AI are in AWS (csub-admin, us-west-2)
npm run dev                          # http://localhost:5173, no sign-in: you're the one local builder
npm test && npm run browser          # unit tests; the page in headless Chromium, offline
```

## Deploying

The first time, in the account's `us-west-2` (CDK is already bootstrapped there):

```bash
cd infra && npm install
aws sso login --profile csub-admin
AWS_PROFILE=csub-admin npx cdk diff      # builds the page and the Lambda, then shows what would change
AWS_PROFILE=csub-admin npx cdk deploy    # the stack: admin-assistant
```

The deploy prints the site's address, the table name and the documents bucket. Then, from `blocks/`:

```bash
npm run invite -- you@csub.edu --builder                      # the first builder; Cognito emails a temporary password
npm run copy-catalog -- --to admin-assistant --bucket <DocumentsBucket>   # the processes built locally, and their files
```

After that, builders invite people from the People screen, and every later `cdk deploy` ships
the current code without touching the table, the bucket or the sign-ins (all three are kept if
the stack is ever deleted).

What's deployed, in one line each:

- **CloudFront**, one address: the page from S3, `/api/*` to the Lambda, signed so nothing else
  can call it; it waits up to 60s between bytes and the server sends a keepalive every 15s.
- **Lambda**, Node 22 behind the Lambda Web Adapter: `blocks/server/lambda.ts`, the same
  `route()` as the local server, streaming AI runs for up to 15 minutes.
- **Cognito**, invite only: a temporary password by email, your own on first sign-in, a code by
  email for a forgotten one. One group, `builders`; everyone else gets the Processes screen.
- **DynamoDB** `admin-assistant`, one table grouped by process. **S3** for the documents and the
  Autofill cache. **Bedrock** for the AI, through the US inference profile.

The Lambda learns the user pool from one Parameter Store value, `/admin-assistant/auth`, rather
than a direct reference: the pool's invitation email names the site, the site sends `/api` to the
Lambda, and a reference back to the pool would be a cycle.

## Where things stand (2026-10-20)

- Deployed: the `admin-assistant` stack is live at the address in the stack's outputs, with the
  catalog copied over and the first builder invited. A smoke test through real Cognito and
  CloudFront passed: sign in, an AI run streaming over the edge (first line in 0.3s), publish, and
  a staff sign-in running the published version.
- Built and tested locally: the catalog, the Process Assistant with follow-ups, click-to-edit on
  the diagram, runs one step at a time, sign-in on the page, Settings with People. 94 unit tests and
  160 browser checks pass.
- Redeployed 2026-10-20 with Processes as the home, the process name's menu (Rename and Delete
  above switching), version history on the clock beside the name, and deleting a process; checked
  live through Cognito and CloudFront, including a delete against the real table.
- Open: a csub.edu address and email sender, campus sign-in, AI steps inside a run, saved runs,
  problem reports (page 7, "Later"). CSUB's AI guidelines don't list Bedrock as approved; flagged
  for the project lead.
