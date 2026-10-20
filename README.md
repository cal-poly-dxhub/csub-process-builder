# CSUB Admin Assistant

## Index

| Section | Purpose |
|---------|---------|
| [Overview](#overview) | What this is and who it is for |
| [Description](#description) | Technology stack and repository structure |
| [Architecture](#architecture) | Diagram and how a request travels |
| [Deployment](#deployment) | Prerequisites, deploy steps, and the first sign-in |
| [Configuration Reference](#configuration-reference) | The settings the stack and local development use |
| [Usage](#usage) | Building a process, going through one, and running it locally |
| [License](#license) | Project licensing details |
| [Collaboration](#collaboration) | Contact information for the team |
| [Disclaimers](#disclaimers) | Legal and usage disclaimers |

## Overview

One place where university admin staff get a process done, step by step: which form, what goes
in it, who signs, and what happens next. Built with Cal Poly DxHub for CSU Bakersfield.

Builders turn an office's documents into a process. They upload the forms and guides, the
Process Assistant drafts the process from them, and they fix it up on a diagram, try it, and
publish it. Everyone else picks a published process and goes through it one step at a time, with
the forms filled in from their answers.

## Description

**Tech stack overview** (AWS-native):

- **Frontend:** TypeScript and Vite, no framework. The diagram is laid out with ELK and drawn as
  SVG; PDFs are filled in the browser with pdf-lib
- **Backend:** one Node 22 Lambda running the same HTTP server as local development, behind the
  Lambda Web Adapter, so an AI run streams for up to 15 minutes
- **Edge:** one CloudFront distribution: the page from a private S3 bucket, and `/api/*` to the
  Lambda's Function URL, signed with origin access control so nothing else can call it
- **AI:** Claude Sonnet 5.5 on Amazon Bedrock through the US cross-region inference profile. It
  edits one process with two tools, and every edit is checked by the same checker the page uses
- **Auth:** a Cognito user pool, invite only: a temporary password by email, then the person's
  own. One group, `builders`; everyone else gets the Processes screen
- **Storage:** one DynamoDB table with every row filed under its process (the list entry, each
  version, each document's record), and an S3 bucket for the documents, which the browser reads
  and writes through signed links
- **Infrastructure:** AWS CDK (TypeScript), one stack: `admin-assistant`

**Repository structure:**

- `app/` the page and its server, one TypeScript package. [`app/README.md`](app/README.md) is how
  it works: the file map, how a run works, the catalog, the AI, and the eval
- `infra/` the CDK app
- `docs/` the diagrams: [`platform.drawio`](docs/platform.drawio), from using the app to the AWS
  layout, and its overview exported as `architecture.png`

## Architecture

![Architecture diagram](docs/architecture.png)

The editable source is page 8 of [`docs/platform.drawio`](docs/platform.drawio); page 7 is the
same layout with what each part does. Open it at [draw.io](https://app.diagrams.net) or with the
VS Code draw.io extension.

The browser loads the page through CloudFront and signs in with Cognito directly. Every API call
goes to `/api/*` on the same address with the sign-in token, and the Lambda checks the token and
the person's group on every call. Documents go between the browser and S3 through signed links: a
Lambda request takes 6 MB at most, and a form can be 20 MB.

## Deployment

**Prerequisites:** AWS credentials for an account and region bootstrapped for CDK (`us-west-2`
here), Bedrock model access for Claude Sonnet 5.5, Node.js 22, and the AWS CLI. No Docker: the
page and the Lambda are built on the machine with Vite and esbuild.

**Steps:**

```bash
(cd app && npm install)
cd infra && npm install
aws sso login --profile csub-admin
AWS_PROFILE=csub-admin npx cdk diff      # builds the page and the Lambda, then shows what would change
AWS_PROFILE=csub-admin npx cdk deploy    # the stack: admin-assistant
```

`cdk deploy` provisions everything: the site bucket and CloudFront, the Lambda and its Function
URL, the Cognito pool and its `builders` group, the catalog table, the documents bucket, and the
Parameter Store value that tells the Lambda which pool to trust.

**The first builder.** Self-signup is off, so the first person is invited from the command line.
After that, builders invite people from Settings.

```bash
cd app
npm run invite -- you@csub.edu --builder     # Cognito emails a temporary password
```

**A local catalog** can come over too: from `app/`, `npm run copy-catalog -- --to admin-assistant
--bucket <DocumentsBucket>` copies the processes built locally, with their files.

**Updating.** `cdk deploy` again ships the current code; the table, the bucket and the sign-ins
are untouched.

**Tearing down.** `cdk destroy` removes the stack but keeps the catalog table, the documents
bucket and the user pool on purpose: they hold the only copy of the processes, their files and
the sign-ins. Delete them by hand if you mean to.

**Outputs worth keeping:** `SiteUrl` is the app. `UserPoolId` and `ClientId` are the sign-in.
`TableName` and `DocumentsBucket` are where the processes and their files live. `ApiFunctionUrl`
is the Lambda's own address, which only CloudFront can call.

## Configuration Reference

There's no `config.yaml`. The stack sets what the Lambda needs, and local development reads a
few environment variables.

**On the Lambda,** set by `infra/lib/admin-assistant-stack.ts`: `ADMIN_ASSISTANT_TABLE` and
`ADMIN_ASSISTANT_BUCKET` (where the processes and their files live), `ADMIN_ASSISTANT_AUTH_PARAMETER`
(the Parameter Store value naming the user pool, read at start: a direct reference would be a
cycle, since the pool's invitation email names the site), and `ADMIN_ASSISTANT_SEED=0` (no
made-up examples in a real catalog).

**For local development,** in `app/`:

| Variable | Default | |
|---|---|---|
| `ADMIN_ASSISTANT_OFFLINE` | off | `1`: no AWS at all; the catalog is a local file |
| `ADMIN_ASSISTANT_FAKE_MODEL` | off | `1`: a scripted model instead of Bedrock, as the tests use |
| `ADMIN_ASSISTANT_AUTH` | no sign-in | `fake`: a pretend sign-in, to try the sign-in screens locally |
| `ADMIN_ASSISTANT_MODEL` | `us.anthropic.claude-sonnet-5-5` | the Bedrock model or inference profile |
| `ADMIN_ASSISTANT_THINKING` | `off` | `on`: extended thinking |
| `ADMIN_ASSISTANT_TABLE` | `admin-assistant-catalog` | the catalog table |
| `ADMIN_ASSISTANT_BUCKET` | none | keep documents in this bucket instead of `app/.data/docs/` |
| `ADMIN_ASSISTANT_DATA` | `app/.data` | where local files go (not in git) |
| `ADMIN_ASSISTANT_AWS_PROFILE`, `ADMIN_ASSISTANT_AWS_REGION` | `csub-admin`, `us-west-2` | the AWS sign-in for local work |
| `ADMIN_ASSISTANT_USER` | `Local user` | who saves and publishes, locally |
| `ADMIN_ASSISTANT_SEED` | on | `0`: don't add the two made-up examples to an empty catalog |
| `ADMIN_ASSISTANT_USER_POOL_ID`, `ADMIN_ASSISTANT_CLIENT_ID` | none | a real user pool, for `npm run invite` |
| `ADMIN_ASSISTANT_TEST_DYNAMO` | off | `1`: `npm test` also checks the catalog on a throwaway table |

## Usage

**Building a process.** Sign in as a builder and open Build. Start a process from New process in
the menu under the process's name, add the office's documents under the Process Assistant, and
ask it to draft the process. The diagram updates as it works: click a box to change its text,
and try it on Run. Save keeps a version and the clock beside the name lists them; Publish puts one
on the Processes screen.

**Going through a process.** Processes, the home screen, lists what's published. Pick one and it
goes a step at a time: what to fill in, who signs, and what happens next, with the forms filled
in from the answers.

**People.** Builders invite people from Settings, as builders or Processes only.

**Running it locally:**

```bash
cd app
npm install
aws sso login --profile csub-admin   # the catalog and the AI are in AWS
npm run setup                        # once: creates the development catalog table in AWS
npm run dev                          # http://localhost:5173, no sign-in: you're the one local builder
npm test && npm run browser          # unit tests; the page in headless Chromium, offline
```

## License

MIT. See [LICENSE](LICENSE).

## Collaboration

Thanks for your interest in our solution. Having specific examples of replication and cloning
allows us to continue to grow and scale our work. If you clone or download this repository, kindly
shoot us a quick email to let us know you are interested in this work!

[wwps-cic@amazon.com]

## Disclaimers

Customers are responsible for making their own independent assessment of the information in this document.

This document:

(a) is for informational purposes only,

(b) references AWS product offerings and practices, which are subject to change without notice,

(c) does not create any commitments or assurances from AWS and its affiliates, suppliers or licensors. AWS products or services are provided "as is" without warranties, representations, or conditions of any kind, whether express or implied. The responsibilities and liabilities of AWS to its customers are controlled by AWS agreements, and this document is not part of, nor does it modify, any agreement between AWS and its customers, and

(d) is not to be considered a recommendation or viewpoint of AWS.

Additionally, you are solely responsible for testing, security and optimizing all code and assets on GitHub repo, and all such code and assets should be considered:

(a) as-is and without warranties or representations of any kind,

(b) not suitable for production environments, or on production or other critical data, and

(c) to include shortcuts in order to support rapid prototyping such as, but not limited to, relaxed authentication and authorization and a lack of strict adherence to security best practices.

All work produced is open source. More information can be found in the GitHub repo.
