# The app

The page (TypeScript and Vite) and the server it talks to, one package. Locally `npm run dev` runs
both; deployed, the page is on S3 behind CloudFront and the server is `server/lambda.ts` on Lambda,
the same routes either way. A process is JSON made of blocks: `process.schema.json` defines it.

```bash
npm install
aws sso login --profile csub-admin   # the catalog and the AI are in AWS (csub-admin, us-west-2)
npm run setup      # once: creates the development catalog table if it isn't there
npm run dev        # http://localhost:5173: Processes (the home) and Build (the AI left; Diagram and Run right)
                   # add ?json to the address for the developer view: the JSON editor and the run's details
ADMIN_ASSISTANT_OFFLINE=1 npm run dev         # no AWS: the catalog is a local file
ADMIN_ASSISTANT_FAKE_MODEL=1 npm run dev      # the AI uses a scripted fake, not Bedrock
ADMIN_ASSISTANT_AUTH=fake npm run dev         # a pretend sign-in, to try the sign-in screens
npm test           # checker, engine, layout, catalog, API
ADMIN_ASSISTANT_TEST_DYNAMO=1 npm test        # also the catalog checks on a throwaway DynamoDB table
npm run typecheck
npm run browser    # the page in headless Chromium, offline, see tests/browser.mjs
npm run eval                                                            # the baseline eval, below
npm run eval -- --model us.anthropic.claude-opus-5 --thinking on         # the same, another model
npm run eval -- --compare                                               # every eval run, side by side
```

The page, `src/`:

| File | |
|---|---|
| `main.ts` | The page: the Build screen, and switching screens |
| `read.ts` | Reads the JSON, keeping where each block sits in the text |
| `check.ts` | Lists every problem: the schema per block type, then the rules below |
| `formula.ts` | Formulas: the answers and facts they can use, checking and running them |
| `paths.ts` | Walks every way through a process, as a run would, for formulas that read an answer the run doesn't have yet |
| `sources.ts` | A process's documents: every File and Fill form names one it has, and every mapped field is in that PDF and takes its value (a checkbox can follow a condition, like `{{type == 'new'}}`) |
| `types.ts` | The block format as TypeScript, kept in step with `process.schema.json` |
| `model.ts` | Blocks to boxes and arrows. The one place that says what each block looks like. Checks to the same block are one "9 checks" arrow that lists them when clicked |
| `layout.ts` | Sizes boxes and labels to their text, then ELK places them |
| `render.ts` | Draws the result as SVG |
| `inspector.ts` | Click a box on the diagram: its text, to change. Formulas, ids and documents show but don't change here |
| `engine.ts` | Runs a process from its notebook (below) |
| `runview.ts` | A run, one step at a time: what's new since the last answer, the next thing to answer, the answers so far (each with Change). The Run tab and the Processes screen both use it |
| `files.ts` | Fills PDFs in the browser |
| `aiview.ts` | The Process Assistant, the Build screen's left side |
| `aistep.ts` | AI steps in a run: one call each time a step is reached, its files sent along, the result recorded as a draft |
| `library.ts` | The Processes screen: the published processes as a list or a grid, a search, and going through one |
| `people.ts` | Settings, for builders: People, who can sign in, and inviting someone |
| `auth.ts`, `gate.ts` | Sign-in: the page talks to Cognito itself (SRP), and the sign-in, new-password and forgot-password screens |
| `api.ts` | The page's calls to the server, with the sign-in token |
| `demo.ts` | Demo only: the Run tab's small Autofill button. Hand-written answers for the two made-up examples; the rest come from `server/samples.ts`. Not in any process's JSON |
| `details.ts` | Run details under the editor (`?json`): facts, answers now, the notebook |
| `ui.ts`, `style.css` | A small helper for building HTML, and the styles |

The server, `server/`:

| File | |
|---|---|
| `api.ts` | The API, the same routes inside `npm run dev` and on Lambda: the catalog, each process's documents, publishing, people, the AI |
| `lambda.ts` | The server on Lambda: a plain Node HTTP server the Lambda Web Adapter forwards each request to, streaming the response back |
| `service.ts` | What the server runs on, from its settings: the catalog, the documents, the sign-in, and how to reach AWS |
| `auth.ts` | Who's calling: checks the Cognito ID token on each request, and whether they're a builder |
| `people.ts` | Inviting people and making them builders, in Cognito |
| `catalog.ts` | Every process with its versions and document records: the DynamoDB table, or a local file offline |
| `docs.ts` | Each process's document files: the S3 bucket deployed, `.data/docs/<process id>/` locally (not in git) |
| `agent.ts` | The AI: edits one process's JSON, seeing its documents and its problems |
| `marks.ts` | The copy of a fillable PDF the AI sees: a number on every field's box, so a field named "Check Box29" can be matched to its label on the page |
| `steps.ts` | One AI step of a run: a tool shaped like the next step, and only the answers that fit it |
| `prompt.ts` | The instructions it works from, with the schema |
| `model.ts` | Claude on Bedrock, or the scripted fake |
| `samples.ts` | Demo only: made-up answers for any other process's forms, from its own model call, checked against the fields and rules, kept per form (`src/formkey.ts`): rewording doesn't make a new set |

Everything else:

| File | |
|---|---|
| `scripts/setup.ts` | Creates the development catalog table if it isn't there |
| `scripts/build-lambda.mjs` | Bundles the server for Lambda into `lambda-dist/`; `infra/` ships that folder |
| `scripts/invite.ts` | Gives someone a sign-in to the deployed app from your own AWS login: the first builder |
| `scripts/copy-catalog.ts` | Copies a catalog to another table, and its document files into the documents bucket |
| `scripts/eval.ts` | The baseline eval |
| `scripts/make-forms.mjs` | Draws the examples' made-up PDFs |
| `scripts/extract-how-to.mjs` | Turns the NSME Grant How-To page into one documents folder per process |
| `examples/` | Student hire and hospitality, made up; seeded, published, into an empty catalog. `files/` holds their PDFs, `sources/` the documents the eval drafts student hire from |
| `tests/` | Unit tests (`npm test`) and the browser checks (`tests/browser.mjs`) |

**How a run works.** The notebook is the record of a run: one line per answer, in order. The
engine replays it from the start every time, so Back drops the last line and an edit to the JSON
mid-run is just a replay; lines that no longer fit turn gray. Answers now is the notebook boiled
down to one value per name, and with the facts it's what formulas, `{{text}}`, forms and AI steps
read. An AI step's result is a draft: it prefills the next Ask, and no formula reads it until the
person confirms. Reaching one calls the model (`src/aistep.ts`, `server/steps.ts`): it gets the step's
instructions, only the answers the step names and the PDFs or pictures among them, and answers with a
tool shaped like the next step; only what fits that step comes back. It fails to an empty next step.
Staff get the published step; on the Run tab, builders try the page they're editing.

| Type | Kind | Drawn as |
|---|---|---|
| `question` | Ask | Blue hexagon |
| `fields` | Ask | Blue box |
| `info`, `card`, `file`, `link` | Show | Green box |
| `fill_form` | Show | Orange box |
| `ai_step` | Do | Red dashed box |

The schema stays inside what Bedrock's structured outputs accept, so the builder can be held to
it later: no open-ended objects, no nesting, no number or length limits. These rules can't be
written in it, so the checker enforces them:

- Block ids are unique, lowercase with underscores; `start` is one of them
- Every `to` points at a block that exists
- A question has two or more options, with different values
- A choice field has two or more options, with different values; other field types have none
- In every arrow list, all arrows but the last have a `when` and a `label`; the last has neither
- Only Show blocks can be ends (no arrows); questions, fields and AI steps must lead somewhere
- A link's `url` is a full web address, starting with https://
- An AI step has exactly one arrow, and it points at a question or fields block
- Field names are unique across the process, and don't reuse a question's id
- Every block can be reached from the start
- Facts are named apart from every answer. A table's keys are questions or choice fields, every
  row matches real values, and every combination has a row
- Every formula parses, uses only answers and facts that exist, with the right types, and comes
  out true or false (CEL, see `src/formula.ts`). Every `{{name}}` in text is an answer or a fact
- Every formula reads only answers the run has by then, whichever way it came (`src/paths.ts`).
  Testing the way first is fine (`prior == 'back' && last_period == ''`), and so is an earlier
  arrow that takes that way elsewhere. A blank optional text, date or choice is `''`, so it can be
  tested; a blank optional number or file has no value, so a formula can't read one

**The catalog.** One DynamoDB table (`admin-assistant` deployed, `admin-assistant-catalog` for
local work), with everything filed under its process id (`docs/platform.drawio`, page 7):

| id | row | |
|---|---|---|
| student-hire | `process` | The list entry: title, owner, newest version, and the published one |
| student-hire | `v#000012` | A version: the JSON, a note on what saved it, its documents' names and fingerprints, who saved it |
| student-hire | `doc#form-105.pdf` | A document's record: size, fingerprint, PDF fields. The file is in the documents bucket, or `.data/docs/` locally |

Opening a process is one query. The `processes` index holds only the `process` rows, so the list
is one query too. Versions never change: an edit is saved as a new one when the builder closes the
box editor or moves on (main.ts, `flush`), and Restore saves an old one again as the newest. Publish
marks a version as the one the Processes tab runs; `/api/published`
lists those. Who saved or published is the signed-in person's email, and only a verified one: people
can't change their own (the app client can't write it, and a change waits for verification), and
`auth.ts` refuses a token whose email isn't verified. Builder or not comes from the account's group,
never the email, and the People screen changes it by the account's id. Locally, with no sign-in,
it's `ADMIN_ASSISTANT_USER` (default "Local user").

**The AI.** An editor of whichever process is open, and nothing else. It gets three things: the
process's documents (PDFs and text, with each fillable PDF's field names), its JSON page, and the
page's problems from the same checker the page uses. It changes the page with two tools,
`write_json` (the whole page) and `replace_in_json` (one exact piece); every edit is checked, sent
to the page, and its problems go back to it, for up to 10 replies with edits (a reply's edits
count once, however many). It ends with a summary and the
open questions the documents don't settle, and the result is saved as a new version. Follow-ups
work as a conversation: the page keeps it in memory only and sends the last ten requests with the
replies they got (not the edits or old pages); reloading, another process or New conversation ends
it. Claude Sonnet 5.5 with thinking off by default (`us.` cross-region profile,
csub-admin), effort high; `ADMIN_ASSISTANT_MODEL` picks another and `ADMIN_ASSISTANT_THINKING=on` turns thinking on.
The documents and instructions are cached between rounds. A first draft (a new process, or a request to draft or redraft it) keeps to 15 blocks unless the
request gives a size of its own ("in 20 blocks"); past that, it hears so with its problems
(`draftCap` in `server/agent.ts`). The person's own problem list doesn't show it.

**The baseline eval.** Hospitality is the AI's worked example; student hire is held back as the
test. `npm run eval` gives the AI the made-up student hire documents (the two PDFs and
`examples/sources/student-hire/`) and a new, empty process, and compares its draft with the
hand-written `examples/student-hire.json`: problems, size, help, forms filled, signing orders,
facts, and five scenarios (new or continuing, each kind of funding, too many hours, dates out of
order) walked through both by picking options by their labels and filling fields by their names.
It reports the time and cost too, and writes the draft and report to `.data/evals/`. `--compare`
prints every run side by side; `--rescore` scores finished runs again after the checks change.

On 2026-10-06 every model tried passed all five scenarios, so the default went to the fastest.
On the made-up documents: Sonnet 5.5, thinking off, 25s and $0.05; Opus 5, thinking on, 1m 29s
and $0.25. On the real student hire documents: Sonnet 5.5, thinking off, 1m 26s and $0.24;
Opus 5, thinking off, 2m 27s and $0.63; Opus 5, thinking on, 7m 24s and $1.40 (an older prompt).
