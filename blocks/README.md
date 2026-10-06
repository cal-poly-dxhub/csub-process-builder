# Blocks

The building blocks every process is made of. `process.schema.json` defines the format.

| Type | Kind | Drawn as |
|---|---|---|
| `question` | Ask | Blue hexagon |
| `fields` | Ask | Blue box |
| `info`, `card`, `blank_form` | Show | Green box |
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
- An AI step has exactly one arrow, and it points at a question or fields block
- Field names are unique across the process, and don't reuse a question's id
- Every block can be reached from the start
