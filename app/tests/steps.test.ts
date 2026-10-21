import type Anthropic from "@anthropic-ai/sdk";
import { describe, expect, test } from "vitest";
import hospitality from "../examples/hospitality.json";
import { PRICES, type Model } from "../server/agent.ts";
import { draftFrom, fakeDraft, runStep, stepOf, stepTool } from "../server/steps.ts";

const receiptStep = stepOf(hospitality, "read_receipt")!;
const meals = (receiptStep.target.kind === "fields" ? receiptStep.target.fields.find((f) => f.name === "meal")!.options ?? [] : []).map((o) => o.value);
const purposeStep = stepOf(hospitality, "draft_purpose")!;

// A model that says the given replies in turn, keeping what it was sent.
function scripted(replies: Anthropic.ContentBlock[][]) {
  const sent: Parameters<Model["complete"]>[0][] = [];
  const model: Model = {
    name: "scripted",
    price: PRICES["Claude Sonnet 5.5"],
    async complete(r) {
      sent.push(structuredClone(r));
      const content = replies.shift()!;
      return { id: "m", type: "message", role: "assistant", model: "x", content, stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 1000, output_tokens: 100 } } as unknown as Anthropic.Message;
    },
  };
  return { model, sent };
}
const tool = (input: unknown) => ({ type: "tool_use", id: "t", name: "answer", input }) as Anthropic.ContentBlock;
const words = (text: string) => ({ type: "text", text, citations: null }) as Anthropic.ContentBlock;

describe("AI steps", () => {
  test("a step answers for the step it leads to, and sees only the answers it names", () => {
    expect(receiptStep.inputs).toEqual(["receipt"]);
    expect(receiptStep.target.kind === "fields" && receiptStep.target.fields.map((f) => f.name)).toEqual(["meal", "headcount", "total"]);
    expect(stepOf(hospitality, "occasion")).toBeUndefined();
  });

  test("the tool is shaped like that step: types, and a choice only from its options", () => {
    const schema = stepTool(receiptStep.target).input_schema as { properties: Record<string, { type: string; enum?: string[] }>; required?: string[] };
    expect(schema.properties.meal).toMatchObject({ type: "string", enum: meals });
    expect(schema.properties.headcount.type).toBe("number");
    expect(schema.required).toBeUndefined();
  });

  test("only answers that fit the next step come back", () => {
    expect(draftFrom(receiptStep.target, { meal: "dinner", headcount: "12", total: "$1,540.00", tip: 20 })).toEqual({ meal: "dinner", headcount: 12, total: 1540 });
    expect(draftFrom(receiptStep.target, { meal: "brunch", headcount: "a dozen", total: "" })).toEqual({});
    const question = { kind: "question" as const, name: "occasion", options: [{ label: "Yes", value: "yes" }, { label: "No", value: "no" }] };
    expect(draftFrom(question, { occasion: "no" })).toEqual({ occasion: "no" });
    expect(draftFrom(question, { occasion: "maybe" })).toEqual({});
  });

  test("it reads the file and the answers it's given, and answers with the tool", async () => {
    const { model, sent } = scripted([[tool({ meal: "dinner", headcount: 12, total: 540 })]]);
    const receipt = { file: "receipt.pdf", size: 1200, type: "application/pdf", key: "k" };
    const out = await runStep(model, receiptStep, { receipt }, { receipt: { file: "receipt.pdf", type: "application/pdf", data: "JVBERi0=" } });
    expect(out.draft).toEqual({ meal: "dinner", headcount: 12, total: 540 });
    expect(out.cost).toBeGreaterThan(0);
    const content = sent[0].messages[0].content as Anthropic.ContentBlockParam[];
    expect(content[0]).toMatchObject({ type: "text", text: expect.stringContaining("Read the meal, the number of people and the total") });
    expect(content.some((b) => b.type === "document")).toBe(true);
    expect(sent[0].tools[0].name).toBe("answer");
  });

  test("an answer in words gets one more try; two, and the step fails", async () => {
    const once = scripted([[words("It's a dinner for twelve.")], [tool({ purpose: "Dinner for the review panel." })]]);
    expect((await runStep(once.model, purposeStep, { meal: "dinner", headcount: 12, total: 540 }, {})).draft).toEqual({ purpose: "Dinner for the review panel." });
    expect(once.sent[1].messages.at(-1)).toEqual({ role: "user", content: "Answer with the answer tool." });
    const twice = scripted([[words("Hmm.")], [words("Still thinking.")]]);
    await expect(runStep(twice.model, purposeStep, {}, {})).rejects.toThrow("didn't answer with the tool");
  });

  test("offline: a value of the right kind for every field", () => {
    expect(fakeDraft(receiptStep.target)).toEqual({ meal: meals[0], headcount: 1, total: 1 });
  });
});
