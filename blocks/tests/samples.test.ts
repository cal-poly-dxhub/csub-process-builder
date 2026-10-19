import fs from "node:fs";
import path from "node:path";
import type Anthropic from "@anthropic-ai/sdk";
import { describe, expect, test } from "vitest";
import { PRICES, type Model } from "../server/agent.ts";
import { checkSamples, fakeSamples, makeSamples, parseSamples } from "../server/samples.ts";

const read = (name: string) => fs.readFileSync(path.join(__dirname, `../examples/${name}.json`), "utf8");
const hire = JSON.parse(read("student-hire"));
const good = { position_title: "Lab assistant", department: "biology", hours_per_week: "15", pay_rate: "18.50", start_date: "2026-11-02", end_date: "2026-12-18", account_string: "1234-56789" };

describe("demo samples", () => {
  test("the reply's JSON, every value as text", () => {
    expect(parseSamples('Here:\n```json\n{"a": "x", "b": 15, "c": null}\n```')).toEqual({ a: "x", b: "15" });
    expect(parseSamples('{"a": "x"}')).toEqual({ a: "x" });
    expect(() => parseSamples("no JSON here")).toThrow();
  });

  test("good answers pass; a limit, a date check, a wrong option or an empty required field don't", () => {
    expect(checkSamples(hire, good)).toEqual([]);
    expect(checkSamples(hire, { ...good, hours_per_week: "25" })).toEqual(['details: the answers trip "over 20 hours" (hours_per_week > max_hours)']);
    expect(checkSamples(hire, { ...good, end_date: "2026-10-01" })).toEqual(['details: the answers trip "ends before it starts" (end_date <= start_date)']);
    expect(checkSamples(hire, { ...good, department: "History" })).toEqual(['department: "History" won\'t do (Pick one of the options)']);
    const { account_string: _, ...missing } = good;
    expect(checkSamples(hire, missing)).toEqual(["account_string: left empty, but it's required"]);
    const optional = structuredClone(hire);
    optional.blocks.find((b: { id: string }) => b.id === "details").fields.find((f: { name: string }) => f.name === "account_string").required = false;
    expect(checkSamples(optional, missing)).toEqual([]);
  });

  test("a rule that depends on a question is checked for every answer to it", () => {
    const p = structuredClone(hire);
    p.blocks.find((b: { id: string }) => b.id === "details").arrows[0].when = "kind == 'new' && hours_per_week > 10";
    expect(checkSamples(p, good)).toEqual(['details: the answers trip "over 20 hours" (kind == \'new\' && hours_per_week > 10) when kind is new']);
  });

  test("answers that trip a rule are sent back once, with what's wrong", async () => {
    const sent: Anthropic.MessageParam[][] = [];
    const replies = [{ ...good, hours_per_week: "25" }, good];
    const model: Model = {
      name: "scripted",
      price: PRICES["Claude Sonnet 5.5"],
      async complete({ messages, tools }) {
        expect(tools).toEqual([]);
        sent.push(structuredClone(messages));
        const json = JSON.stringify(replies[sent.length - 1]);
        return { content: [{ type: "text", text: `\`\`\`json\n${json}\n\`\`\`` }], usage: { input_tokens: 1000, output_tokens: 200 } } as unknown as Anthropic.Message;
      },
    };
    const made = await makeSamples(model, read("student-hire"), "2026-10-19");
    expect(made).toEqual({ samples: good, problems: [], cost: (2000 * 2 + 400 * 10) / 1e6 });
    expect(sent[1].at(-1)!.content).toContain('details: the answers trip "over 20 hours"');
  });

  test("offline: plain values by type", () => {
    expect(fakeSamples(hire, "2026-10-19")).toMatchObject({ position_title: "Example position title", department: "biology", hours_per_week: "1", start_date: "2026-10-19" });
  });
});
