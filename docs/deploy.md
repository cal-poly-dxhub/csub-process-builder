# Deploy guide

Doc order:

1. [Check you have the prerequisites](#1-before-you-start)
2. [Deploy](#2-deploy)
3. [Invite the first builder](#3-invite-the-first-builder)
4. [Sign in and test](#4-sign-in-and-test)

Later: [updating](#updating), [what the outputs are](#outputs), [tearing it down](#tearing-it-down).

## 1. Before you start

**On your computer:** Node.js 22 and the AWS CLI. You don't need Docker or a global CDK install.
The page and the Lambda build with Vite and esbuild, and the CDK comes from `infra/`'s own packages.

**In your AWS account:** credentials that can create IAM, Lambda, S3, DynamoDB, Cognito, CloudFront
and Parameter Store resources. Admin is simplest.

**Turn on Claude.** Bedrock turns models on by default now, but Claude still needs a one-time use
case form per account. In the Bedrock console for `us-west-2`, open the model catalog, pick Claude
Sonnet 5.5, and submit the form if it asks. If your account has used Claude on Bedrock before, it
won't ask.

Do this before you deploy. Without it the whole app deploys and signs in fine, and only breaks the
first time someone asks the Process Assistant for something.

**You do not need to edit any configuration to deploy.** The defaults in
[`config.yaml`](../config.yaml) are complete.

To use another region, it has to be a US one, because the model is a US inference profile. Change
`region` in `config.yaml`, and run `export ADMIN_ASSISTANT_AWS_REGION=your-region` before step 3,
because `npm run invite` doesn't read that file. Use your region in place of `us-west-2` in the
commands below.

## 2. Deploy

Log in first. The stack goes into whichever account this login points at, so check it's the right
one:

```bash
export AWS_PROFILE=your-profile
aws sso login                  # skip this if your profile doesn't use SSO
aws sts get-caller-identity
```

Then, from the repo root:

```bash
(cd app && npm install)
cd infra
npm install
npx cdk bootstrap              # once per account and region; safe to run again
npx cdk deploy
```

Type `y` when it asks to approve the security changes.

**This takes about 5 minutes.** `cdk deploy` builds the page and the Lambda itself, so there's
nothing to build first.

When it finishes it prints a block of outputs. You need `SiteUrl` in step 4 and `UserPoolId` if you
ever have to resend an invitation:

```
Outputs:
admin-assistant.SiteUrl = https://d1234abcd5678.cloudfront.net
admin-assistant.UserPoolId = us-west-2_AbC123XyZ
...
```

**If you lose that terminal,** print them again at any time:

```bash
aws cloudformation describe-stacks \
  --stack-name admin-assistant --region us-west-2 \
  --query "Stacks[0].Outputs" --output table
```

## 3. Invite the first builder

Nobody can sign themselves up. The first person is invited from the command line, and after that
builders invite everyone else from the app.

In the same terminal, so `AWS_PROFILE` is still set (without it, the script looks for a profile
called `csub-admin`):

```bash
cd ../app
npm run invite -- you@csub.edu --builder
```

**What you should see:**

```
Invited you@csub.edu as a builder. Cognito emailed them a temporary password.
```

**Keep `--builder` on the end.** Without it you get a sign-in with no Build screen and no way to
invite anyone. If you already left it off, running the invite again won't fix it, because the person
already has a sign-in. Add them to the group instead, then sign in again:

```bash
aws cognito-idp admin-add-user-to-group \
  --region us-west-2 \
  --user-pool-id us-west-2_AbC123XyZ \
  --username you@csub.edu \
  --group-name builders
```

**The email** comes from `no-reply@verificationemail.com`, with the subject "Your sign-in for the
CSUB Admin Assistant". The temporary password lasts 7 days.

**No email, or the 7 days ran out?** Check junk and any campus quarantine first. To send a new one:

```bash
aws cognito-idp admin-create-user \
  --region us-west-2 \
  --user-pool-id us-west-2_AbC123XyZ \
  --username you@csub.edu \
  --message-action RESEND \
  --desired-delivery-mediums EMAIL
```

Use the `UserPoolId` from **your** outputs, not the one above.

## 4. Sign in and test

Open the `SiteUrl` from your outputs.

1. Sign in with your email and the temporary password.
2. Choose your own password: 12 characters or more, with upper and lower case, a number and a symbol.
3. You land on Processes, which says "Nothing is published yet". A new install starts empty, so
   that's correct.
4. Open **Build**. It says **The catalog is empty** in red. Also correct.
5. Click the small arrow at the top left, then **New process**, and give it any name.
6. Ask the Process Assistant: **Draft a simple two-step process for requesting a parking permit.**

**What a healthy install looks like:** the diagram fills in and the assistant finishes with "Saved
as v2". That one request goes through CloudFront, the Lambda, streaming, DynamoDB and Bedrock, and
costs a few cents. Delete the test process from the same arrow menu when you're done.

**If the assistant errors instead:** it's almost always the Bedrock form from step 1. Submit it,
give it a few minutes, and ask again. The page won't say so itself: it says "Something went wrong
on the server" with a reference, and what AWS actually said is in the log
([Looking up an error](#looking-up-an-error)).

**Then invite everyone else** from Settings (the gear at the top right), as builders or Processes
only.

That's the deploy. Everything below is for later.

## Updating

Change the code or `config.yaml`, then:

```bash
cd infra
npx cdk diff     # optional: shows what would change
npx cdk deploy
```

In a new terminal, do the login from step 2 first. An update takes a minute or two, and the
processes, documents and sign-ins aren't touched. Every setting is explained in the README's
[Configuration Reference](../README.md#configuration-reference).

## Looking up an error

When something unexpected fails, the page says "Something went wrong on the server" with an
eight-character reference, and nothing more: AWS's own error messages can name the account and its
roles. The details are in the server's log under that reference. In the CloudWatch console, open the
log group whose name starts with `admin-assistant-ApiLogs` and search for the reference, or:

```bash
aws logs filter-log-events \
  --log-group-name "$(aws logs describe-log-groups --log-group-name-prefix admin-assistant-ApiLogs --query 'logGroups[0].logGroupName' --output text)" \
  --filter-pattern '"1a2b3c4d"' --query 'events[].message' --output text
```

## Outputs

| Output | What it is |
| --- | --- |
| `SiteUrl` | The app. This is the link you give people. |
| `FirstBuilder` | A reminder of the command in step 3. |
| `UserPoolId` / `ClientId` | The sign-in setup. You need `UserPoolId` for the commands in step 3. |
| `TableName` | The DynamoDB table holding the processes. |
| `DocumentsBucket` | The S3 bucket holding the uploaded documents. |
| `ApiFunctionUrl` | The Lambda's own address. Only CloudFront can call it, so there's nothing to do with it. |

## Tearing it down

```bash
cd infra
npx cdk destroy
```

This removes everything **except the catalog table, the documents bucket and the user pool**, which
are kept on purpose because they hold the only copy of the processes, their files and the sign-ins.

That has one consequence worth knowing before you try it: destroying and then redeploying fails on
the leftover table's name until you delete that table by hand or change `catalog.table_name` in
`config.yaml`. Either way the new install starts empty, with a new documents bucket and a new user
pool, so everyone needs inviting again.

To remove the leftovers for good, delete them in the AWS console. The bucket has to be emptied
first, and the user pool has deletion protection on, so turn that off first.
