import { describe, expect, test } from "vitest";
import hospitality from "../examples/hospitality.json";
import studentHire from "../examples/student-hire.json";
import { check } from "../src/check";

// A small process that uses every block type once, and passes.
const sample = () => ({
  id: "sample",
  title: "Every block once",
  start: "funding",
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
      arrows: [{ to: "exception", when: "total / headcount > 40", label: "over the cap" }, { to: "fill" }],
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
    expect(broken((p) => (fields(p)[0].options as unknown[]).pop())).toEqual(["A choice needs two or more options @ blocks.3.fields.0.options"]);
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
