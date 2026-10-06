# Blocks

The building blocks every process is made of. `process.schema.json` defines the format.

```bash
npm install
npm run dev        # the demo: JSON on the left, the diagram on the right, at http://localhost:5173
npm test           # checker, model and layout
npm run typecheck
npm run browser    # the demo in headless Chromium, see tests/browser.mjs
```

| File | |
|---|---|
| `src/read.ts` | Reads the JSON, keeping where each block sits in the text |
| `src/check.ts` | Lists every problem: the schema per block type, then the rules below |
| `src/formula.ts` | Formulas: the answers and facts they can use, checking and running them |
| `src/model.ts` | Blocks to boxes and arrows. The one place that says what each block looks like |
| `src/layout.ts` | Sizes boxes and labels to their text, then ELK places them |
| `src/render.ts` | Draws the result as SVG |
| `src/main.ts` | The demo page |
| `examples/` | Student hire and hospitality, made up |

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
