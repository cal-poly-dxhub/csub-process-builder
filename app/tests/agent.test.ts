import fs from "node:fs";
import path from "node:path";
import type Anthropic from "@anthropic-ai/sdk";
import { describe, expect, test } from "vitest";
import { busy, costOf, draftCap, edit, firstMessage, MAX_ROUNDS, PRICES, problemsOf, type Event, type Input, type Model } from "../server/agent.ts";
import { fakeModel, modelName, thinkingFor } from "../server/model.ts";
import { SYSTEM } from "../server/prompt.ts";
import type { Doc } from "../src/sources.ts";

const text = fs.readFileSync(path.join(__dirname, "../examples/hospitality.json"), "utf8");
const pdf = fs.readFileSync(path.join(__dirname, "../examples/files/hospitality-request.pdf"));
const doc: Doc = { name: "hospitality-request.pdf", size: pdf.length, type: "application/pdf", sha256: "x", fields: [
  { name: "fund", type: "radio", options: ["state", "foundation"] },
  { name: "meal", type: "radio", options: ["breakfast", "lunch", "dinner", "reception"] },
  { name: "headcount", type: "text" },
  { name: "total", type: "text" },
  { name: "purpose", type: "text" },
] };
const input = (over: Partial<Input> = {}): Input => ({ id: "hospitality", json: text, request: "Draft this process from its documents.", docs: [{ doc, bytes: pdf }], ...over });

async function all(model: Model, i = input()): Promise<Event[]> {
  const out: Event[] = [];
  for await (const e of edit(model, i)) out.push(e);
  return out;
}

// A model that replies with these, in order, and records what it was sent.
function scripted(replies: { content: unknown[]; stop?: string; details?: unknown }[]) {
  const sent: Anthropic.MessageParam[][] = [];
  const model: Model = {
    name: "scripted",
    price: PRICES["Claude Opus 5"],
    async complete({ messages }) {
      sent.push(structuredClone(messages));
      const r = replies[Math.min(sent.length - 1, replies.length - 1)];
      return {
        id: "m", type: "message", role: "assistant", model: "x", content: r.content, stop_reason: r.stop ?? "tool_use", stop_sequence: null, stop_details: r.details ?? null,
        usage: { input_tokens: 1000, output_tokens: 100, cache_creation_input_tokens: 500, cache_read_input_tokens: 2000 },
      } as unknown as Anthropic.Message;
    },
  };
  return { model, sent };
}
const use = (name: string, input: unknown, id = "t1") => ({ type: "tool_use", id, name, input });
const say = (t: string) => ({ type: "text", text: t });

describe("the AI's three things", () => {
  test("the first message: every document, its fields, the page, its problems, the request", () => {
    const m = firstMessage(input());
    const blocks = m.content as Anthropic.ContentBlockParam[];
    expect(blocks[0]).toMatchObject({ type: "document", title: "hospitality-request.pdf", source: { type: "base64", media_type: "application/pdf" }, cache_control: { type: "ephemeral" } });
    const t = (blocks[1] as { text: string }).text;
    expect(t).toContain(
      'hospitality-request.pdf: a PDF with form fields:\n  text: "headcount", "total", "purpose"\n  radio "fund": "state" | "foundation"\n  radio "meal": "breakfast" | "lunch" | "dinner" | "reception"',
    );
    expect(t).toContain('"id": "hospitality"');
    expect(t).toContain("Its problems now:\nNone.");
    expect(t).toContain("The request: Draft this process from its documents.");
  });

  test("a follow-up carries the conversation so far: what was asked, what it replied", () => {
    const history = [
      { request: "Draft this process from its documents.", reply: "Summary: Two forms.\nOpen questions:\n- Who signs for a grant?" },
      { request: "The PI signs first for a grant.", reply: "Summary: The PI signs first now." },
    ];
    const t = ((firstMessage(input({ request: "Make that shorter.", history })).content as Anthropic.ContentBlockParam[])[1] as { text: string }).text;
    expect(t).toContain("Earlier in this conversation, oldest first. The page above already has whatever came of it:\n1. They asked: Draft this process from its documents.\n   You replied: Summary: Two forms.\n   Open questions:\n   - Who signs for a grant?\n2. They asked: The PI signs first for a grant.\n   You replied: Summary: The PI signs first now.");
    expect(t.indexOf("Earlier in this conversation")).toBeLessThan(t.indexOf("The request: Make that shorter."));
    const fresh = ((firstMessage(input()).content as Anthropic.ContentBlockParam[])[1] as { text: string }).text;
    expect(fresh).not.toContain("Earlier in this conversation");
    expect(SYSTEM).toContain("A request can follow up on earlier in the conversation");
  });

  test("problems name the block they're in", () => {
    const broken = text.replace('{ "to": "receipt" }', '{ "to": "receit" }');
    expect(broken).not.toBe(text);
    expect(problemsOf(broken, [doc]).lines).toContain('error: blocks[2] (purchase).arrows[1].to: Goes to "receit", which isn\'t a block');
    expect(problemsOf('{ "id": ', []).lines[0]).toMatch(/^error: the JSON doesn't parse at character \d+/);
    expect(problemsOf(text, []).lines).toContain(
      'error: blocks[9] (fill).file: The process has no document named "hospitality-request.pdf". Its documents: none yet',
    );
  });

  test("model names for the page", () => {
    expect(modelName("us.anthropic.claude-opus-5")).toBe("Claude Opus 5");
    expect(modelName("us.anthropic.claude-opus-5-5")).toBe("Claude Opus 5.5");
    expect(modelName("anthropic.claude-haiku-4-5-20251001-v1:0")).toBe("Claude Haiku 4.5");
    expect(modelName("us.anthropic.claude-sonnet-4-6")).toBe("Claude Sonnet 4.6");
    expect(PRICES[modelName("us.anthropic.claude-sonnet-5-5")]).toEqual({ input: 2, cacheWrite: 2.5, cacheRead: 0.2, output: 10 });
  });

  test("thinking off, in the form each model takes", () => {
    expect(thinkingFor("us.anthropic.claude-sonnet-4-6", "off")).toBeUndefined(); // off unless asked
    expect(thinkingFor("us.anthropic.claude-sonnet-5-5", "off")).toEqual({ type: "between_tools" }); // "disabled" is a 400
    expect(thinkingFor("us.anthropic.claude-opus-5-5", "off")).toBeUndefined(); // always thinks
    expect(thinkingFor("us.anthropic.claude-opus-5", "off")).toEqual({ type: "disabled" });
    expect(thinkingFor("us.anthropic.claude-sonnet-4-6", "on")).toEqual({ type: "adaptive" });
  });

  test("the instructions carry the schema", () => {
    expect(SYSTEM).toContain('"$id":"process.schema.json"');
    expect(SYSTEM).toContain("Never copy personal details");
  });
});

describe("a first draft keeps to 15 blocks", () => {
  const skeleton = JSON.stringify({ id: "x", title: "X", start: "start", blocks: [{ id: "start", type: "info", title: "Not written yet", text: "." }] });
  // A page of n info blocks in a row, the last one an end.
  const long = (n: number) =>
    JSON.stringify({ id: "x", title: "X", start: "b0", blocks: Array.from({ length: n }, (_, i) => ({ id: `b${i}`, type: "info", title: `Step ${i}`, text: "Do this.", ...(i < n - 1 && { arrows: [{ to: `b${i + 1}` }] }) })) });

  test("a first draft gets 15, a change none, and a size in the request wins", () => {
    expect(SYSTEM).toContain("a first draft (a new page, or redrafting the page from the documents) has at most 15 blocks");
    expect(draftCap(skeleton, "Make it about travel")).toBe(15); // a new process
    expect(draftCap(text, "Draft this process from its documents.")).toBe(15);
    expect(draftCap(text, "Redraft it, shorter")).toBe(15);
    expect(draftCap(text, "Make the help text plainer")).toBeUndefined(); // a change, not a draft
    expect(draftCap(skeleton, "Draft it in 20 blocks")).toBe(20);
    expect(draftCap(text, "Draft this process from its documents. Keep it to a maximum of 20 blocks; concise and helpful.")).toBe(20); // the button's request
    expect(draftCap(text, "Cut it down to 10 steps")).toBe(10);
    expect(draftCap(skeleton, "Draft it, no limit on size")).toBeUndefined();
  });

  test("past the cap, the AI is told; the person's own list isn't", () => {
    expect(problemsOf(long(15), [], 15).lines).toEqual([]);
    expect(problemsOf(long(17), [], 15).lines).toEqual([
      "warning: the page: it has 17 blocks, and this draft should have at most 15. Combine steps the person does at the same moment, or leave out what they don't need; if a rule from the documents doesn't fit, list it as an open question.",
    ]);
    expect(problemsOf(long(17), []).lines).toEqual([]);
  });

  test("in a run: a 17-block draft hears about it, and so it's cut back", async () => {
    const { model, sent } = scripted([
      { content: [use("write_json", { json: long(17) })] },
      { content: [use("write_json", { json: long(14) }, "t2")] },
      { content: [say("Summary: fourteen steps.\nOpen questions:\n- None")], stop: "end_turn" },
    ]);
    const events = await all(model, input({ json: skeleton, request: "Write this process from its documents." }));
    const after = (sent[1].at(-1)!.content as Anthropic.ToolResultBlockParam[])[0].content as string;
    expect(after).toContain("it has 17 blocks, and this draft should have at most 15");
    const edits = events.filter((e): e is Extract<Event, { type: "edit" }> => e.type === "edit");
    expect(edits.map((e) => e.problems.length)).toEqual([1, 0]);
  });
});

describe("the loop", () => {
  test("the scripted fake: a draft with a mistake, the problem goes back, a fix, a summary", async () => {
    const events = await all(fakeModel());
    expect(events.map((e) => e.type)).toEqual(["start", "usage", "note", "edit", "usage", "edit", "usage", "done"]);
    const [first, second] = events.filter((e): e is Extract<Event, { type: "edit" }> => e.type === "edit");
    expect(first.errors).toBe(1);
    expect(first.problems[0]).toContain('Goes to "nowhere"');
    expect(second.errors).toBe(0);
    const done = events.at(-1) as Extract<Event, { type: "done" }>;
    expect(done).toMatchObject({ changed: true, summary: expect.stringContaining("Open questions:") });
    expect(JSON.parse(done.json).title).toBe("Food for a department event (AI draft)");
  });

  test("an edit's problems go back to the model; refused edits say why", async () => {
    const { model, sent } = scripted([
      { content: [use("replace_in_json", { old: '"title": "Not there"', new: "x" }, "a")] },
      { content: [use("replace_in_json", { old: '"type": "info"', new: '"type": "card"' }, "b")] },
      { content: [use("replace_in_json", { old: '"title": "Done",', new: '"title": "All done",' }, "c")] },
      { content: [say("Summary: renamed.\nOpen questions:\n- None")], stop: "end_turn" },
    ]);
    const events = await all(model);
    expect(events.filter((e) => e.type === "refused").map((e) => (e as { reason: string }).reason)).toEqual([
      "That text isn't on the page. Copy it exactly from the page, including spaces.",
      "That text is on the page 3 times. Include more around it so it's there once.",
    ]);
    const lastResult = (sent[3].at(-1)!.content as Anthropic.ToolResultBlockParam[])[0];
    expect(lastResult).toMatchObject({ tool_use_id: "c", content: "Applied. The page's problems now:\nNone." });
    const done = events.at(-1) as Extract<Event, { type: "done" }>;
    expect(JSON.parse(done.json).blocks.find((b: { id: string }) => b.id === "done").title).toBe("All done");
  });

  test("it stops after the edit limit", async () => {
    const { model } = scripted([{ content: [use("replace_in_json", { old: '"Done"', new: '"Done"' })] }]);
    const events = await all(model);
    expect(events.filter((e) => e.type === "edit").length).toBe(MAX_ROUNDS);
    expect(events.filter((e) => e.type === "refused").at(-1)).toMatchObject({ reason: "No more edits: the limit is 10 replies with edits. Stop and give your summary." });
    expect((events.at(-1) as { stoppedEarly?: string }).stoppedEarly).toMatch(/kept going past/);
  });

  test("many edits in one reply count once against the limit", async () => {
    const many = Array.from({ length: MAX_ROUNDS + 2 }, (_, i) => use("replace_in_json", { old: '"Done"', new: '"Done"' }, `t${i}`));
    const { model } = scripted([{ content: many }, { content: [say("Summary: fine.\nOpen questions:\n- None")], stop: "end_turn" }]);
    const events = await all(model);
    expect(events.filter((e) => e.type === "edit").length).toBe(MAX_ROUNDS + 2);
    expect(events.filter((e) => e.type === "refused")).toEqual([]);
    expect((events.at(-1) as { stoppedEarly?: string }).stoppedEarly).toBeUndefined();
  });

  test("a refusal stops it and says so", async () => {
    const { model } = scripted([{ content: [], stop: "refusal", details: { category: "cyber" } }]);
    const done = (await all(model)).at(-1) as Extract<Event, { type: "done" }>;
    expect(done).toMatchObject({ changed: false, stoppedEarly: "the model declined (cyber)" });
  });

  test("when Bedrock is busy it waits and asks again, a few times, then gives up", async () => {
    expect(busy(new Error('{"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}'))).toBe("overloaded");
    expect(busy(Object.assign(new Error("Too many requests"), { status: 429 }))).toBe("throttled");
    expect(busy(new Error("Invalid model"))).toBeUndefined();
    let calls = 0;
    const flaky: Model = {
      name: "flaky",
      price: PRICES["Claude Opus 5"],
      async complete(r) {
        if (++calls < 3) throw new Error("Overloaded");
        return scripted([{ content: [say("Summary: fine.\nOpen questions:\n- None")], stop: "end_turn" }]).model.complete(r);
      },
    };
    const events: Event[] = [];
    for await (const e of edit(flaky, input(), undefined, [0, 0, 0])) events.push(e);
    expect(events.filter((e) => e.type === "note").map((e) => (e as { text: string }).text)).toEqual([
      "Bedrock is busy (overloaded). Trying again in 0 seconds...",
      "Bedrock is busy (overloaded). Trying again in 0 seconds...",
    ]);
    expect(events.at(-1)).toMatchObject({ type: "done", summary: "Summary: fine.\nOpen questions:\n- None" });
    const down: Model = { name: "down", price: PRICES["Claude Opus 5"], complete: async () => { throw new Error("Overloaded"); } };
    await expect((async () => { for await (const _ of edit(down, input(), undefined, [0, 0])); })()).rejects.toThrow("Overloaded");
  });

  test("notes and a summary written as thinking blocks with text still show (Sonnet 5.5, thinking off)", async () => {
    const thought = (t: string) => ({ type: "thinking", thinking: t, signature: "s" });
    const { model } = scripted([
      { content: [thought("Fixing the title."), use("replace_in_json", { old: '"title": "Hospitality', new: '"title": "Hosting' })] },
      { content: [thought("Summary: renamed it."), { type: "thinking", thinking: "", signature: "s" }], stop: "end_turn" },
    ]);
    const events = await all(model);
    expect(events.filter((e) => e.type === "note")).toEqual([{ type: "note", text: "Fixing the title." }]);
    expect(events.at(-1)).toMatchObject({ type: "done", summary: "Summary: renamed it." });
  });

  test("cost adds up every reply", async () => {
    const { model } = scripted([{ content: [say("Summary: nothing to do.\nOpen questions:\n- None")], stop: "end_turn" }]);
    const done = (await all(model)).at(-1) as Extract<Event, { type: "done" }>;
    expect(done.usage).toEqual({ input: 1000, cacheWrite: 500, cacheRead: 2000, output: 100 });
    expect(done.cost).toBeCloseTo(costOf(done.usage, PRICES["Claude Opus 5"]));
    expect(done.cost).toBeCloseTo((1000 * 5 + 500 * 6.25 + 2000 * 0.5 + 100 * 25) / 1e6);
  });
});
