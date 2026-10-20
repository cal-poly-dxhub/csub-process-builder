# Blocks

The building blocks every process is made of. `process.schema.json` defines the format.

```bash
npm install
aws sso login --profile csub-admin   # the catalog and the AI are in AWS (csub-admin, us-west-2)
npm run setup      # once: creates the catalog table if it isn't there
npm run move-catalog                 # once: copies the old one-item-per-version table into it
npm run dev        # the page at http://localhost:5173: Build (the AI left; Diagram and Run right) and Processes
                   # add ?json to the address for the developer view: the JSON editor and the run's details
ADMIN_ASSISTANT_OFFLINE=1 npm run dev         # no AWS: the catalog is a local file
ADMIN_ASSISTANT_FAKE_MODEL=1 npm run dev      # the AI tab uses a scripted fake, not Bedrock
npm test           # checker, model and layout
ADMIN_ASSISTANT_TEST_DYNAMO=1 npm test        # also the catalog checks on a throwaway DynamoDB table
npm run typecheck
npm run browser    # the demo in headless Chromium, see tests/browser.mjs
npm run eval                                                            # the baseline eval, below
npm run eval -- --model us.anthropic.claude-opus-5 --thinking on         # the same, another model
npm run eval -- --compare                                               # every eval run, side by side
```

| File | |
|---|---|
| `src/read.ts` | Reads the JSON, keeping where each block sits in the text |
| `src/check.ts` | Lists every problem: the schema per block type, then the rules below |
| `src/formula.ts` | Formulas: the answers and facts they can use, checking and running them |
| `src/model.ts` | Blocks to boxes and arrows. The one place that says what each block looks like |
| `src/layout.ts` | Sizes boxes and labels to their text, then ELK places them |
| `src/render.ts` | Draws the result as SVG |
| `src/engine.ts` | Runs a process from its notebook (below) |
| `src/runview.ts` | A run, one step at a time: what's new since the last answer, the next thing to answer, the answers so far (each with Change). The Run tab and the Processes screen both use it |
| `src/inspector.ts` | Click a box on the diagram: its text, to change. Formulas, ids and documents show but don't change here |
| `src/library.ts` | The Processes screen: the published processes, a search, and going through one |
| `src/demo.ts` | Demo only: the Run tab's small Autofill button. Hand-written answers for the two made-up examples; the rest come from `server/samples.ts`. Not in any process's JSON |
| `server/samples.ts` | Demo only: made-up answers for any other process's forms, from its own model call, checked against the fields and rules, cached per page text in `.data/demo-samples/` |
| `src/details.ts` | Run details under the editor (`?json`): facts, answers now, the notebook |
| `src/files.ts` | The source files: checks them, fills PDFs in the browser |
| `src/main.ts` | The page: the Build screen, and switching to Processes |
| `src/api.ts` | The page's calls to the local server |
| `server/api.ts` | The local server's API, inside `npm run dev`: the catalog and each process's documents |
| `server/catalog.ts` | Every process with its versions and document records: the DynamoDB table, or a local file offline |
| `server/docs.ts` | Each process's document files, kept together in `.data/docs/<process id>/` (not in git) |
| `server/agent.ts` | The AI: edits one process's JSON, seeing its documents and its problems |
| `server/prompt.ts` | The instructions it works from, with the schema |
| `server/model.ts` | Claude on Bedrock, or the scripted fake |
| `src/aiview.ts` | The AI, the Build screen's left side |
| `examples/` | Student hire and hospitality, made up; seeded, published, into an empty catalog |
| `examples/files/` | Their made-up PDFs, drawn by `scripts/make-forms.mjs` |
| `examples/sources/` | Made-up documents the eval drafts student hire from |
| `scripts/eval.ts` | The baseline eval |

**How a run works.** The notebook is the record of a run: one line per answer, in order. The
engine replays it from the start every time, so Back drops the last line and an edit to the JSON
mid-run is just a replay; lines that no longer fit turn gray. Answers now is the notebook boiled
down to one value per name, and with the facts it's what formulas, `{{text}}`, forms and AI steps
read. An AI step's result is a draft: it prefills the next Ask, and no formula reads it until the
person confirms. In the demo there's no model yet, so you play it.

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

**The catalog.** One DynamoDB table, `admin-assistant-catalog`, with everything filed under its
process id (docs/platform.drawio, page 7):

| id | row | |
|---|---|---|
| student-hire | `process` | The list entry: title, owner, newest version, and the published one |
| student-hire | `v#000012` | A version: the JSON, a note on what saved it, its documents' names and fingerprints, who saved it |
| student-hire | `doc#form-105.pdf` | A document's record: size, fingerprint, PDF fields. The file is in `.data/docs/` (S3 later) |

Opening a process is one query. The `processes` index holds only the `process` rows, so the list
is one query too. Versions never change: Save makes a new one, and going back is opening an old one
and saving it. Publish marks a saved version as the one the Processes tab runs; `/api/published`
lists those. Until there's a sign-in, who saved or published is `ADMIN_ASSISTANT_USER` (default "Local
user"). The old table, `admin-assistant-processes`, is left as it was by `npm run move-catalog`.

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
