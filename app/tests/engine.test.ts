import { describe, expect, test } from "vitest";
import hospitality from "../examples/hospitality.json";
import studentHire from "../examples/student-hire.json";
import { answer, back, readFields, run, type FileRef, type Line } from "../src/engine.ts";

const copy = <T>(x: T): T => JSON.parse(JSON.stringify(x));
const kinds = (r: ReturnType<typeof run>) => r.steps.map((s) => `${s.kind}:${s.block}`);

const details = { position_title: "Lab assistant", department: "chemistry", hours_per_week: 12, pay_rate: 17.5, start_date: "2026-10-19", end_date: "2027-05-28", account_string: "1234-56789" };
const receipt: FileRef = { file: "receipt.pdf", size: 1200, type: "application/pdf", key: "f1" };

describe("student hire", () => {
  test("waits at the first question", () => {
    const r = run(studentHire, []);
    expect(r.at).toMatchObject({ kind: "question", block: "kind", options: [{ label: "New", value: "new" }, { label: "Continuing", value: "continuing" }] });
    expect(r.steps).toEqual([]);
    expect(r.facts).toEqual({ max_hours: 20 });
  });

  test("a new student on a grant, filled in together", () => {
    const notebook: Line[] = [
      { block: "kind", answer: "new" },
      { block: "funding", answer: "grant" },
      { block: "together", answer: "yes" },
      { block: "details", answer: details },
    ];
    const r = run(studentHire, notebook);
    expect(kinds(r)).toEqual([
      "question:kind", "file:form_105", "question:funding", "card:signers_b", "question:together", "fields:details", "fill:fill_105", "info:done",
    ]);
    expect(r.at).toMatchObject({ kind: "end", block: "done" });
    expect(r.used).toBe(4);
    expect(r.answers).toMatchObject({ kind: "new", funding: "grant", together: "yes", hours_per_week: 12 });
    const fill = r.steps.find((s) => s.kind === "fill");
    expect(fill).toMatchObject({ file: "form-105.pdf" });
    expect(fill && "values" in fill && fill.values[2]).toEqual({ field: "hours_per_week", value: "12" });
    const card = r.steps.find((s) => s.kind === "card");
    expect(card).toMatchObject({ yours: 2, rows: expect.arrayContaining([{ who: "Grant PI", what: "Signs as the fund owner" }]) });
    expect(r.taken.slice(0, 3)).toEqual([["start", "kind"], ["kind", "form_105"], ["form_105", "funding"]]);
  });

  test("too many hours loops back; the latest answer wins; Back brings the earlier one back", () => {
    const notebook: Line[] = [
      { block: "kind", answer: "continuing" },
      { block: "funding", answer: "state" },
      { block: "together", answer: "yes" },
      { block: "details", answer: { ...details, hours_per_week: 25 } },
    ];
    let r = run(studentHire, notebook);
    expect(kinds(r).slice(-2)).toEqual(["fields:details", "info:too_many_hours"]);
    expect(r.steps.at(-1)).toMatchObject({ text: "25 hours a week is over the 20-hour limit during the term. Change the hours to go on." });
    expect(r.at).toMatchObject({ kind: "fields", block: "details", prefill: { hours_per_week: 25 } });

    const fixed = answer(notebook, r, { block: "details", answer: details });
    r = run(studentHire, fixed);
    expect(r.at).toMatchObject({ kind: "end", block: "done" });
    expect(r.answers.hours_per_week).toBe(12);
    expect(kinds(r)).toContain("fill:fill_108");

    r = run(studentHire, back(fixed, r));
    expect(r.answers.hours_per_week).toBe(25);
    expect(r.at).toMatchObject({ kind: "fields", block: "details" });
  });

  test("a bad saved answer stops there, with the errors and what was typed", () => {
    const r = run(studentHire, [
      { block: "kind", answer: "new" }, { block: "funding", answer: "state" }, { block: "together", answer: "yes" },
      { block: "details", answer: { ...details, hours_per_week: "lots", start_date: "next week" } },
    ]);
    expect(r.at).toMatchObject({ kind: "fields", errors: { hours_per_week: "Enter a number", start_date: "Use a date like 2026-09-01" }, prefill: { hours_per_week: "lots" } });
    expect(r.used).toBe(3);
  });

  test("after an edit, answers replay; one that no longer fits stops the run there", () => {
    const notebook: Line[] = [{ block: "kind", answer: "new" }, { block: "funding", answer: "grant" }, { block: "together", answer: "no" }];
    const edited = copy(studentHire);
    edited.blocks[3].options![2].value = "grants";
    const r = run(edited, notebook);
    expect(r.at).toMatchObject({ kind: "question", block: "funding" });
    expect(r.used).toBe(1); // lines 2 and 3 no longer fit
    expect(answer(notebook, r, { block: "funding", answer: "state" })).toEqual([{ block: "kind", answer: "new" }, { block: "funding", answer: "state" }]);
  });
});

describe("hospitality", () => {
  const upTo = (extra: Line[] = []): Line[] => [
    { block: "occasion", answer: "no" },
    { block: "purchase", answer: { funding: "state", items: "food" } },
    { block: "receipt", answer: { receipt } },
    ...extra,
  ];

  test("an AI step waits for its result, with its inputs and the fields it fills", () => {
    const r = run(hospitality, upTo());
    expect(r.at).toMatchObject({ kind: "ai", block: "read_receipt", inputs: { receipt }, target: { block: "event" } });
    expect(r.at.kind === "ai" && r.at.target.fields?.map((f) => f.name)).toEqual(["meal", "headcount", "total"]);
  });

  test("its draft prefills the next Ask, and no formula reads it until confirmed", () => {
    const r = run(hospitality, upTo([{ block: "read_receipt", draft: { meal: "dinner", headcount: 10, total: 500, ignored: "x" } }]));
    expect(r.at).toMatchObject({ kind: "fields", block: "event", prefill: { meal: "dinner", headcount: 10, total: 500 }, drafted: ["meal", "headcount", "total"] });
    expect(r.drafts).toEqual({ meal: "dinner", headcount: 10, total: 500 });
    expect(r.answers).not.toHaveProperty("total");
  });

  test("confirmed: over the cap shows the exception; a failed draft leaves the next Ask empty; the form is filled", () => {
    const r = run(hospitality, upTo([
      { block: "read_receipt", draft: { meal: "dinner", headcount: 10, total: 500 } },
      { block: "event", answer: { meal: "dinner", headcount: 10, total: 500 } },
      { block: "draft_purpose", failed: true },
    ]));
    expect(kinds(r).slice(-3)).toEqual(["fields:event", "info:exception", "ai:draft_purpose"]);
    expect(r.steps.find((s) => s.block === "exception")).toMatchObject({ text: expect.stringContaining("cap for dinner") });
    expect(r.at).toMatchObject({ kind: "fields", block: "purpose", prefill: {}, drafted: [] });
    expect(r.drafts).toEqual({});

    const done = run(hospitality, [...upTo([
      { block: "read_receipt", draft: { meal: "dinner", headcount: 10, total: 500 } },
      { block: "event", answer: { meal: "dinner", headcount: 10, total: 500 } },
      { block: "draft_purpose", failed: true },
    ]), { block: "purpose", answer: { purpose: "Dinner for the visiting review panel." } }]);
    expect(done.at).toMatchObject({ kind: "end", block: "done" });
    const fill = done.steps.find((s) => s.kind === "fill");
    expect(fill && "values" in fill && fill.values).toEqual([
      { field: "fund", value: "state" }, { field: "meal", value: "dinner" }, { field: "headcount", value: "10" },
      { field: "total", value: "500" }, { field: "purpose", value: "Dinner for the visiting review panel." },
    ]);
  });

  test("text shows what a formula in it works out to: the cap, looked up by the answers", () => {
    const p = copy(hospitality);
    p.blocks.find((b) => b.id === "exception")!.text = "The cap for {{meal}} is {{cap[funding][meal]}} a person. Pay date: {{nothing_yet}}";
    const row = p.facts[0].rows.find((x) => x.match[0] === "state" && x.match[1] === "dinner")!;
    const r = run(p, upTo([
      { block: "read_receipt", draft: { meal: "dinner", headcount: 10, total: 500 } },
      { block: "event", answer: { meal: "dinner", headcount: 10, total: 500 } },
    ]));
    expect(r.steps.find((s) => s.block === "exception")).toMatchObject({ text: `The cap for dinner is ${row.value} a person. Pay date: ` });
  });

  test("Back from the step after an AI step goes to the person's last answer, not the AI's", () => {
    const notebook = upTo([
      { block: "read_receipt", draft: { meal: "dinner", headcount: 10, total: 500 } },
      { block: "event", answer: { meal: "dinner", headcount: 10, total: 500 } },
      { block: "draft_purpose", draft: { purpose: "A dinner." } },
    ]);
    const r = run(hospitality, notebook);
    expect(r.at).toMatchObject({ kind: "fields", block: "purpose" });
    const b = back(notebook, r);
    expect(b.at(-1)).toEqual({ block: "read_receipt", draft: { meal: "dinner", headcount: 10, total: 500 } });
    expect(run(hospitality, b).at).toMatchObject({ kind: "fields", block: "event" });
  });

  test("under the cap skips the exception", () => {
    const r = run(hospitality, upTo([
      { block: "read_receipt", failed: true },
      { block: "event", answer: { meal: "lunch", headcount: 10, total: 150 } },
    ]));
    expect(kinds(r)).not.toContain("info:exception");
    expect(r.at).toMatchObject({ kind: "ai", block: "draft_purpose" });
  });

  test("alcohol on state funds ends at the policy link", () => {
    const r = run(hospitality, [{ block: "occasion", answer: "no" }, { block: "purchase", answer: { funding: "state", items: "alcohol" } }]);
    expect(kinds(r)).toEqual(["question:occasion", "fields:purchase", "info:not_allowed", "link:policy"]);
    expect(r.at).toMatchObject({ kind: "end", block: "policy" });
  });

  test("a missing cap row stops the run at that arrow, saying why", () => {
    const edited = copy(hospitality);
    edited.facts[0].rows = edited.facts[0].rows.filter((row) => row.match.join() !== "state,dinner");
    const r = run(edited, upTo([
      { block: "read_receipt", failed: true },
      { block: "event", answer: { meal: "dinner", headcount: 10, total: 500 } },
    ]));
    expect(r.at).toMatchObject({ kind: "stopped", block: "event", path: ["blocks", 5, "arrows", 0, "when"] });
    expect(r.at.kind === "stopped" && r.at.message).toMatch(/^This arrow's formula failed: /);
  });

  test("an arrow to a missing block stops the run there", () => {
    const edited = copy(hospitality);
    edited.blocks[0].options![1].to = "purchse";
    const r = run(edited, [{ block: "occasion", answer: "no" }]);
    expect(r.at).toEqual({ kind: "stopped", message: 'Goes to "purchse", which isn\'t a block', path: ["blocks", 0, "options", 1, "to"], block: undefined, index: undefined });
  });
});

describe("readFields", () => {
  const fields = [
    { name: "n", label: "N", type: "number", required: true },
    { name: "d", label: "D", type: "date", required: true },
    { name: "c", label: "C", type: "choice", required: true, options: [{ label: "A", value: "a" }] },
    { name: "f", label: "F", type: "file", required: true },
    { name: "t", label: "T", type: "text", required: false },
  ];
  test("converts and checks each type", () => {
    expect(readFields(fields, { n: " 12.5 ", d: "2026-10-19", c: "a", f: receipt, t: "  hi " })).toEqual({ values: { n: 12.5, d: "2026-10-19", c: "a", f: receipt, t: "hi" }, errors: {} });
    expect(readFields(fields, { n: "x", d: "10/19", c: "b", f: "receipt.pdf" }).errors).toEqual({
      n: "Enter a number", d: "Use a date like 2026-09-01", c: "Pick one of the options", f: "Choose a file",
    });
    expect(readFields(fields, {}).errors).toEqual({ n: "Required", d: "Required", c: "Required", f: "Choose a file" });
  });

  test("a blank optional text, date or choice is '', so a formula can test it; a blank number or file has no value", () => {
    const optional = fields.map((f) => ({ ...f, required: false }));
    expect(readFields(optional, { t: " " })).toEqual({ values: { d: "", c: "", t: "" }, errors: {} });
  });

  test("a check on a blank optional field sends the person to fix it, and the blank isn't listed as an answer", () => {
    const p = {
      id: "t", title: "T", start: "kind",
      blocks: [
        { id: "kind", type: "question", title: "Kind", text: "Which?", options: [{ label: "Reappointment", value: "reappoint", to: "details" }, { label: "Recruitment", value: "recruit", to: "details" }] },
        {
          id: "details", type: "fields", title: "Details", text: "Details", fields: [{ name: "name", label: "Name", type: "text", required: false }],
          arrows: [{ to: "fix", when: "kind == 'reappoint' && name == ''", label: "name missing" }, { to: "done" }],
        },
        { id: "fix", type: "info", title: "Fix", text: "Add the name.", arrows: [{ to: "details" }] },
        { id: "done", type: "info", title: "Done", text: "Done." },
      ],
    };
    const r = run(p, [{ block: "kind", answer: "reappoint" }, { block: "details", answer: { name: "" } }]);
    expect(kinds(r)).toEqual(["question:kind", "fields:details", "info:fix"]);
    expect(r.steps[1]).toMatchObject({ kind: "fields", answer: [] });
    expect(kinds(run(p, [{ block: "kind", answer: "recruit" }, { block: "details", answer: { name: "" } }]))).toEqual(["question:kind", "fields:details", "info:done"]);
  });
});
