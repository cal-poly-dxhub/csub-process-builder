# Plan

The end goal.

## The goal

- One place where university admin staff get any process done, step by step: which form, what
  goes in it, who signs, what happens next.
- Hundreds to thousands of processes, added and kept current by the offices themselves.
- AI does the setup work, not the deciding. A person approves every process before anyone uses it.
- Close to free to run. AI only where it saves someone real time.

## Who uses it

| Person | What they do |
|---|---|
| Staff member | Gets a process done |
| Office editor | Adds and updates their office's processes |
| Validator | Reviews a drafted process and approves it |
| Developer | Works through problem reports and requests nothing matched |

## 1. Getting a process done

1. They say what they need in their own words ("I need to hire a student on a grant").
2. The app opens the right process. If it isn't sure, it asks which of a few. If nothing fits, it
   says so, and the request is logged so the gap gets filled.
3. They go one step at a time: questions answered with buttons, fields to type in, and help on
   every step saying what to enter and where to find it.
4. The app works out the next step from their answers. They never need to know the rules.
5. Along the way they get the blank form or the form filled in, who signs or approves in order
   (and where their part ends), and what to do next.
6. They can go back or start over at any point.

**AI help inside a process**, only where the process was set up with it:

- It reads something for them, like the total off a receipt, or drafts something, like a business
  purpose.
- They always see the result and confirm or edit it.

## 2. When something's wrong

- A Report a problem button on every screen. They say what went wrong.
- The report carries the process, the step and the buttons they picked. Never what they typed.
- Developers see reports and unmatched requests in one queue: what to fix or add next.

## 3. Adding a process

1. An office editor uploads the source files (forms, process documents, notes) and writes a short
   description.
2. AI drafts the process:
   - title, description, and example questions
   - every step and branch, the entire proccess tree
   - help text on every step
   - AI help naturally built in when deemed worth the cost
   - a list of what the files don't settle
3. A validator reviews it:
   - the whole process as a diagram
   - one sample conversation for each path
   - every open question answered (it can't go live until the list is empty)
   - edits, or sends it back for a redraft
4. Once approved, it's live. What staff see is exactly what the validator approved.

## 4. Keeping it current

- Every process has an owner and a list of its source files.
- When an office replaces a source file, every process built from it pauses and shows as being
  updated until someone re-confirms it.
- AI redrafts it and shows the validator only what changed.

## Two examples

**Hire a student assistant.** No AI anywhere.

New or continuing? That picks the form. How is it funded? That picks the signing order. They
get the blank form and who signs it. Fill in the department's part now? If yes, a few fields at
a time, each saying where the answer comes from, and the form comes back filled in. Done: the
student adds their details, then it goes to the signers.

**Food for a department event.** Two optional AI steps.

Personal occasion? Not allowed, and it says which rule. Which fund, and is this allowed on it?
If not, same. Meal, headcount and total, which AI can read off the receipt for them to confirm.
Over the per-person cap? It says an exception is needed and who approves it. The business
purpose: they write it, shown what it must say and an example, or AI drafts it for them to edit.
They get the filled form and who approves it, in order.

## What it doesn't do

| | Instead |
|---|---|
| Answer open questions ("can she work 25 hours during finals?") | Not for now. Later, as its own feature |
| Make judgment calls ("reasonable", exceptions) | Says who decides and what they need |
| Help someone off the standard path | They contact the office as today, and can report the missing path |
| Check status ("where's my claim?") | Says which system or office has the answer |
