import { describe, expect, test } from "vitest";
import hospitality from "../examples/hospitality.json";
import studentHire from "../examples/student-hire.json";
import { check } from "../src/check.ts";

// A small process that uses every block type once, and passes.
const sample = () => ({
  id: "sample",
  title: "Every block once",
  start: "funding",
  facts: [
    { name: "max_people", value: 40 },
    {
      name: "cap", keys: ["funding", "meal"],
      rows: [
        { match: ["state", "lunch"], value: 20 }, { match: ["state", "dinner"], value: 35 },
        { match: ["grant", "lunch"], value: 25 }, { match: ["grant", "dinner"], value: 45 },
      ],
    },
  ] as Record<string, unknown>[],
  blocks: [
    {
      id: "funding", type: "question", title: "Funding", text: "How is it paid for?", help: "Ask your analyst.",
      options: [{ label: "State", value: "state", to: "upload" }, { label: "Grant", value: "grant", to: "signers" }],
    },
    { id: "upload", type: "fields", title: "Receipt", text: "Upload the receipt", fields: [{ name: "receipt", label: "Receipt", type: "file" }], arrows: [{ to: "read" }] },
    { id: "read", type: "ai_step", title: "Read the receipt", instructions: "Read the total.", inputs: ["receipt"], arrows: [{ to: "event" }] },
    {
      id: "event", type: "fields", title: "Headcount and total", text: "About the event",
      fields: [
        { name: "meal", label: "Meal", type: "choice", options: [{ label: "Lunch", value: "lunch" }, { label: "Dinner", value: "dinner" }] },
        { name: "headcount", label: "People", type: "number" },
        { name: "total", label: "Total", type: "number", required: true },
      ],
      arrows: [{ to: "exception", when: "total / headcount > cap[funding][meal]", label: "over the cap" }, { to: "fill" }],
    },
    { id: "exception", type: "info", title: "Exception needed", text: "Over the cap.", arrows: [{ to: "fill" }] },
    {
      id: "fill", type: "fill_form", title: "Fill the request", text: "Filled in.", file: "request.pdf",
      map: [{ field: "event_total", value: "{{total}}" }], arrows: [{ to: "signers" }],
    },
    {
      id: "signers", type: "card", title: "Signing order", text: "Who signs",
      rows: [{ who: "You", what: "Sign" }, { who: "Dean", what: "Signs" }], yours: 1, arrows: [{ to: "form" }],
    },
    { id: "form", type: "file", title: "Form 105", text: "The blank form.", file: "form-105.pdf", arrows: [{ to: "policy" }] },
    { id: "policy", type: "link", title: "Policy", text: "The policy.", url: "https://example.edu/policy" },
  ],
});

type Sample = ReturnType<typeof sample> & Record<string, unknown>;
// Break the sample one way and list the problems: "message @ path".
function broken(change: (p: Sample) => void): string[] {
  const p = sample() as Sample;
  change(p);
  return check(p).map((x) => `${x.level === "warning" ? "warning: " : ""}${x.message} @ ${x.path.join(".")}`);
}

// The demo's shape: a new or returning student, one details form for both, the last term asked
// only of a returning one.
const hire = (arrows: Record<string, unknown>[], details: Record<string, unknown>[] = []) => ({
  id: "hire",
  title: "Hire",
  start: "prior",
  blocks: [
    {
      id: "prior", type: "question", title: "Worked here before?", text: "Worked here before?",
      options: [{ label: "No (Form 105)", value: "new", to: "details" }, { label: "Yes (Form 108)", value: "back", to: "last" }],
    },
    { id: "last", type: "fields", title: "Last term", text: "Last term", fields: [{ name: "last_period", label: "Last term", type: "text" }], arrows: [{ to: "details" }] },
    {
      id: "details", type: "fields", title: "Details", text: "Details",
      fields: [{ name: "units", label: "Units", type: "number" }, ...details], arrows,
    },
    { id: "fix", type: "info", title: "Fix", text: "Fix it.", arrows: [{ to: "details" }] },
    { id: "elsewhere", type: "info", title: "Elsewhere", text: "Elsewhere.", arrows: [{ to: "done" }] },
    { id: "done", type: "info", title: "Done", text: "Done." },
  ],
});
const found = (p: unknown) => check(p).filter((x) => x.level === "error").map((x) => `${x.message} @ ${x.path.join(".")}`);
const reads = (when: string, details?: Record<string, unknown>[]) => found(hire([{ to: "fix", when, label: "x" }, { to: "done" }], details));

describe("formulas read only what the run has by then, whichever way it came", () => {
  test("an answer one way never asks for stops a run that way", () => {
    expect(reads("last_period == ''")).toEqual([
      "Formula: reads \"last_period\", which isn't answered when prior is 'new', so a run that way would stop here. Ask for it on that way too, or test the way first so this formula doesn't read it then @ blocks.2.arrows.0.when",
    ]);
  });

  test("testing the way first is fine, on either side of && or ||", () => {
    expect(reads("prior == 'back' && last_period == ''")).toEqual([]);
    expect(reads("last_period == '' && prior == 'back'")).toEqual([]);
    expect(reads("prior == 'new' || last_period == ''")).toEqual([]);
    expect(reads("prior == 'back' ? last_period == '' : units < 6")).toEqual([]);
  });

  test("so is an earlier arrow that takes that way elsewhere", () => {
    const p = hire([{ to: "elsewhere", when: "prior == 'new'", label: "new" }, { to: "fix", when: "last_period == ''", label: "no term" }, { to: "done" }]);
    expect(found(p)).toEqual([]);
  });

  test("a test on a typed answer doesn't rule a way out", () => {
    expect(reads("units < 6 && last_period == ''")).toEqual([
      "Formula: reads \"last_period\", which isn't answered when prior is 'new', so a run that way would stop here. Ask for it on that way too, or test the way first so this formula doesn't read it then @ blocks.2.arrows.0.when",
    ]);
  });

  test("an answer asked only later", () => {
    const p = hire([{ to: "done" }]);
    p.start = "details";
    (p.blocks[2].arrows as Record<string, unknown>[]).unshift({ to: "fix", when: "prior == 'new'", label: "new" });
    expect(found(p)).toContain(
      "Formula: reads \"prior\", which isn't answered by this point, so a run would stop here. Ask for it before this arrow @ blocks.2.arrows.0.when",
    );
  });

  test("a blank optional text or date is '', so a formula can test it; a blank number can't be", () => {
    expect(reads("name == ''", [{ name: "name", label: "Name", type: "text", required: false }])).toEqual([]);
    expect(reads("end != '' && end < '2027-01-01'", [{ name: "end", label: "End", type: "date", required: false }])).toEqual([]);
    expect(reads("hours > 20", [{ name: "hours", label: "Hours", type: "number", required: false }])).toEqual([
      "Formula: reads \"hours\", which can be left blank, and a run stops on a blank number. Make it required to test it here @ blocks.2.arrows.0.when",
    ]);
  });
});

describe("passes", () => {
  test("the sample, with every block type", () => expect(check(sample())).toEqual([]));
  test("the student hire example", () => expect(check(studentHire)).toEqual([]));
  test("the hospitality example", () => expect(check(hospitality)).toEqual([]));
});

describe("schema", () => {
  test("not an object", () => expect(check([]).map((p) => p.message)).toEqual(['A process is an object: { "id", "title", "start", "blocks" }']));
  test("process missing start", () => expect(broken((p) => delete (p as Partial<Sample>).start)).toEqual(['Missing "start" @ start']));
  test("unknown block type", () =>
    expect(broken((p) => ((p.blocks[4] as { type: string }).type = "message"))).toEqual([
      'Unknown block type "message". Use one of: question, fields, info, card, file, link, fill_form, ai_step @ blocks.4.type',
    ]));
  test("block missing its title", () => expect(broken((p) => delete (p.blocks[0] as { title?: string }).title)).toEqual(['Missing "title" @ blocks.0.title']));
  test("extra field on a block", () =>
    expect(broken((p) => ((p.blocks[4] as Record<string, unknown>).colour = "red"))).toEqual(['"colour" isn\'t part of a info block @ blocks.4.colour']));
  test("extra field on an arrow", () =>
    expect(broken((p) => ((p.blocks[3] as { arrows: Record<string, unknown>[] }).arrows[0].colour = "red"))).toEqual([
      '"colour" isn\'t part of an arrow @ blocks.3.arrows.0.colour',
    ]));
  test("unknown field type", () =>
    expect(broken((p) => ((p.blocks[3] as { fields: { type: string }[] }).fields[1].type = "dropdown"))).toEqual([
      "Must be one of: text, longtext, number, date, file, choice @ blocks.3.fields.1.type",
    ]));
  test("option with next instead of to", () =>
    expect(
      broken((p) => {
        const o = (p.blocks[0] as { options: Record<string, unknown>[] }).options[0];
        o.next = o.to;
        delete o.to;
      }),
    ).toEqual(['Missing "to" @ blocks.0.options.0.to', '"next" isn\'t part of an option @ blocks.0.options.0.next', ...[1, 2, 3, 4, 5].map((i) => `warning: Nothing leads here from the start @ blocks.${i}`)]));
});

describe("rules the schema can't express", () => {
  const blocks = (p: Sample) => p.blocks as Record<string, unknown>[];

  test("ids: format, duplicates, start", () => {
    expect(broken((p) => (blocks(p)[4].id = "Exception"))).toContain("Ids are lowercase letters, digits and underscores, like form_105 @ blocks.4.id");
    expect(broken((p) => (blocks(p)[4].id = "fill"))).toContain('Another block already has the id "fill" @ blocks.5.id');
    expect(broken((p) => (p.start = "nowhere"))).toEqual(['Starts at "nowhere", which isn\'t a block @ start']);
  });

  test("every arrow and option goes somewhere real", () => {
    expect(broken((p) => ((blocks(p)[4].arrows as { to: string }[])[0].to = "nowhere"))).toEqual(['Goes to "nowhere", which isn\'t a block @ blocks.4.arrows.0.to']);
    expect(broken((p) => ((blocks(p)[0].options as { to: string }[])[1].to = "nowhere"))).toContain('Goes to "nowhere", which isn\'t a block @ blocks.0.options.1.to');
  });

  test("a question needs two options with different values", () => {
    expect(broken((p) => (blocks(p)[0].options as unknown[]).pop())).toContain("A question needs two or more options @ blocks.0.options");
    expect(broken((p) => ((blocks(p)[0].options as { value: string }[])[1].value = "state"))).toContain(
      'Another option already has the value "state" @ blocks.0.options.1.value',
    );
  });

  test("a choice needs two options; other fields have none", () => {
    const fields = (p: Sample) => blocks(p)[3].fields as Record<string, unknown>[];
    // The cap table's dinner rows go wrong too, since dinner is no longer a meal.
    expect(broken((p) => (fields(p)[0].options as unknown[]).pop())).toEqual([
      "A choice needs two or more options @ blocks.3.fields.0.options",
      '"dinner" isn\'t one of meal\'s values: lunch @ facts.1.rows.1.match.1',
      '"dinner" isn\'t one of meal\'s values: lunch @ facts.1.rows.3.match.1',
    ]);
    expect(broken((p) => delete fields(p)[0].options)).toEqual(["A choice needs two or more options @ blocks.3.fields.0"]);
    expect(broken((p) => (fields(p)[1].options = [{ label: "A", value: "a" }]))).toEqual(["Only a choice field has options @ blocks.3.fields.1.options"]);
  });

  test("all arrows but the last have a when and a label; the last has neither", () => {
    const arrows = (p: Sample) => blocks(p)[3].arrows as Record<string, unknown>[];
    expect(broken((p) => delete arrows(p)[0].when)).toEqual(["Every arrow but the last needs a when (its formula) and a label @ blocks.3.arrows.0"]);
    expect(broken((p) => delete arrows(p)[0].label)).toEqual(["An arrow with a when needs a label, the words drawn on the line @ blocks.3.arrows.0"]);
    expect(broken((p) => (arrows(p)[1].when = "true"))).toEqual(["The last arrow is the otherwise: leave out when and label @ blocks.3.arrows.1"]);
    expect(broken((p) => ((blocks(p)[4].arrows as Record<string, unknown>[])[0].label = "next"))).toEqual([
      'A single arrow is just "next": leave out when and label @ blocks.4.arrows.0',
    ]);
  });

  test("only Show blocks can end a process", () => {
    expect(broken((p) => (blocks(p)[1].arrows = []))).toContain("A fields block needs an arrow; only Show blocks can end a process @ blocks.1.arrows");
    expect(broken((p) => (blocks(p)[2].arrows = []))).toContain("A ai step block needs an arrow; only Show blocks can end a process @ blocks.2.arrows");
  });

  test("an AI step has one arrow, to an Ask", () => {
    expect(broken((p) => ((blocks(p)[2].arrows as unknown[]).push({ to: "fill" })))).toContain("An AI step has exactly one arrow @ blocks.2.arrows");
    expect(broken((p) => ((blocks(p)[2].arrows as { to: string }[])[0].to = "exception"))).toContain(
      "An AI step's arrow points at a question or fields block, which shows its result to confirm @ blocks.2.arrows.0.to",
    );
    expect(broken((p) => ((blocks(p)[2].inputs as string[])[0] = "receipts"))).toEqual(['No answer is named "receipts" @ blocks.2.inputs.0']);
  });

  test("answer names are unique and well formed", () => {
    const fields = (p: Sample) => blocks(p)[3].fields as Record<string, unknown>[];
    expect(broken((p) => (fields(p)[1].name = "total"))).toContain('"total" is already an answer\'s name @ blocks.3.fields.2.name');
    expect(broken((p) => (fields(p)[1].name = "funding"))).toContain('"funding" is already an answer\'s name @ blocks.3.fields.1.name');
    expect(broken((p) => (fields(p)[1].name = "Head count"))).toContain("Names are lowercase letters, digits and underscores, like start_date @ blocks.3.fields.1.name");
  });

  test("a file has a file, a link has a full web address", () => {
    expect(broken((p) => (blocks(p)[8].url = "example.edu/policy"))).toEqual(["A link needs a full web address, starting with https:// @ blocks.8.url"]);
    expect(broken((p) => (blocks(p)[8].url = "https://intranet"))).toEqual(["A link needs a full web address, starting with https:// @ blocks.8.url"]);
    expect(broken((p) => ((blocks(p)[7].url = "https://example.edu/form"), delete blocks(p)[7].file))).toEqual([
      'Missing "file" @ blocks.7.file',
      '"url" isn\'t part of a file block @ blocks.7.url',
    ]);
    expect(broken((p) => (blocks(p)[8].file = "policy.pdf"))).toEqual(['"file" isn\'t part of a link block @ blocks.8.file']);
  });

  test("facts: named apart from answers, tables keyed by pick-one answers and complete", () => {
    const facts = (p: Sample) => p.facts as Record<string, unknown>[];
    const rows = (p: Sample) => facts(p)[1].rows as { match: string[] }[];
    expect(broken((p) => (facts(p)[0].name = "total"))).toEqual(['"total" is already an answer\'s name @ facts.0.name']);
    // The second "cap" is the duplicate, and the formula now sees the first: a number, which can't be looked up by meal.
    expect(broken((p) => (facts(p)[0].name = "cap"))).toEqual([
      'Another fact is already named "cap" @ facts.1.name',
      "Formula: Cannot index type 'double' @ blocks.3.arrows.0.when",
    ]);
    expect(broken((p) => rows(p).pop())).toEqual(["No row for grant, dinner @ facts.1.rows"]);
    expect(broken((p) => (rows(p)[0].match[1] = "brunch"))).toEqual([
      '"brunch" isn\'t one of meal\'s values: lunch, dinner @ facts.1.rows.0.match.1',
      "No row for state, lunch @ facts.1.rows",
    ]);
    expect(broken((p) => (rows(p)[0].match = ["state"]))).toEqual(["Needs 2 values, one per key @ facts.1.rows.0.match", "No row for state, lunch @ facts.1.rows"]);
    expect(broken((p) => (rows(p)[1].match = ["state", "lunch"]))).toEqual(["Another row already matches these values @ facts.1.rows.1.match", "No row for state, dinner @ facts.1.rows"]);
    expect(broken((p) => ((facts(p)[1].keys as string[])[1] = "total"))).toContain('"total" isn\'t a question or a choice, so its values can\'t be listed @ facts.1.keys.1');
    expect(broken((p) => ((facts(p)[1].keys as string[])[0] = "fund"))).toContain('"fund" isn\'t an answer @ facts.1.keys.0');
    expect(broken((p) => (facts(p)[0].unit = "people"))).toEqual(['"unit" isn\'t part of a constant @ facts.0.unit']);
  });

  test("formulas: known names, right types, true or false", () => {
    const when = (p: Sample, f: string) => ((blocks(p)[3].arrows as Record<string, unknown>[])[0].when = f);
    expect(broken((p) => when(p, "totl / headcount > 40"))).toEqual(["Formula: Unknown variable: totl @ blocks.3.arrows.0.when"]);
    expect(broken((p) => when(p, "total > 40 &&"))).toEqual(["Formula: Unexpected token: EOF @ blocks.3.arrows.0.when"]);
    expect(broken((p) => when(p, "meal > 3"))).toEqual(["Formula: no such overload: string > int @ blocks.3.arrows.0.when"]);
    expect(broken((p) => when(p, "total / headcount"))).toEqual(["Formula: A condition comes out true or false, not double @ blocks.3.arrows.0.when"]);
    expect(broken((p) => when(p, "headcount > max_people && total / 7 > 2"))).toEqual([]);
  });

  test("every {{name}} in text is an answer or a fact", () => {
    expect(broken((p) => ((blocks(p)[5].map as { value: string }[])[0].value = "{{totl}}"))).toEqual(["{{totl}} isn't an answer or a fact @ blocks.5.map.0.value"]);
    expect(broken((p) => (blocks(p)[4].text = "Over the {{cap}} for {{meal}}, {{max_people}} max."))).toEqual([]);
  });

  test("any other {{...}} in text is a formula that can run, like a table looked up by answers", () => {
    expect(broken((p) => (blocks(p)[4].text = "The cap is {{cap[funding][meal]}} a person, {{max_people * 2}} for two rooms."))).toEqual([]);
    expect(broken((p) => (blocks(p)[4].text = "The cap is {{cap[fundng][meal]}}."))).toEqual(["{{cap[fundng][meal]}} can't be worked out: Unknown variable: fundng @ blocks.4.text"]);
    expect(broken((p) => (blocks(p)[4].text = "The cap is {{cap[funding][}}."))).toEqual(["{{cap[funding][}} can't be worked out: Unexpected token: EOF @ blocks.4.text"]);
  });

  test("blocks nothing leads to are a warning", () => {
    expect(broken((p) => ((blocks(p)[0].options as { to: string }[])[0].to = "signers"))).toEqual([
      "warning: Nothing leads here from the start @ blocks.1",
      "warning: Nothing leads here from the start @ blocks.2",
      "warning: Nothing leads here from the start @ blocks.3",
      "warning: Nothing leads here from the start @ blocks.4",
      "warning: Nothing leads here from the start @ blocks.5",
    ]);
  });
});
