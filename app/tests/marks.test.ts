import fs from "node:fs";
import path from "node:path";
import { PDFDocument } from "pdf-lib";
import { describe, expect, test } from "vitest";
import { firstMessage, withMarks, type Input } from "../server/agent.ts";
import { describeBytes } from "../server/docs.ts";
import { markFields } from "../server/marks.ts";

const file = (name: string) => fs.readFileSync(path.join(__dirname, "../examples/files", name));

describe("the marked copy the AI sees of a fillable PDF", () => {
  test("the same pages, every field numbered, drawn into the page; the same bytes every time", async () => {
    const original = file("form-108.pdf");
    const result = await markFields(original);
    expect(result).toBeDefined();
    const marked = result!.bytes;
    const [a, b] = await Promise.all([PDFDocument.load(original), PDFDocument.load(marked)]);
    expect(b.getPageCount()).toBe(a.getPageCount());
    expect(Object.keys(result!.boxes).sort()).toEqual(a.getForm().getFields().map((f) => f.getName()).sort());
    // Flattened: only looked at, never filled, so nothing covers the numbers.
    expect(b.getForm().getFields()).toEqual([]);
    expect(Buffer.from((await markFields(original))!.bytes).equals(Buffer.from(marked!))).toBe(true);
  });

  test("every box gets its own number; each option of a radio button says what it picks", async () => {
    const { boxes } = (await markFields(file("hospitality-request.pdf")))!;
    expect(boxes.fund).toEqual([{ box: 1, value: "state" }, { box: 2, value: "foundation" }]);
    expect(boxes.headcount).toHaveLength(1);
    const all = Object.values(boxes).flat().map((b) => b.box);
    expect(new Set(all).size).toBe(all.length);
  });

  test("a PDF with no fields, or one that isn't a PDF, has no marked copy", async () => {
    const plain = await PDFDocument.create();
    plain.addPage();
    expect(await markFields(await plain.save())).toBeUndefined();
    expect(await markFields(Buffer.from("not a pdf"))).toBeUndefined();
  });

  test("the AI gets the marked copy and is told so; a text document goes as it is", async () => {
    const pdf = file("hospitality-request.pdf");
    const notes = Buffer.from("Ask the analyst first.");
    const input: Input = {
      id: "hospitality", json: "{}", request: "Draft it.",
      docs: [{ doc: await describeBytes("hospitality-request.pdf", pdf), bytes: pdf }, { doc: await describeBytes("notes.md", notes), bytes: notes }],
    };
    const shown = await withMarks(input);
    expect(shown.docs[0].boxes?.fund).toBeDefined();
    expect(shown.docs[0].bytes.equals(pdf)).toBe(false);
    expect(shown.docs[1]).toBe(input.docs[1]);
    const text = (firstMessage(shown).content as { type: string; text?: string }[]).at(-1)!.text!;
    expect(text).toContain("hospitality-request.pdf: a PDF with form fields, each numbered in red at its box on the page:");
    expect(text).toMatch(/radio "fund": "state" \(box \d+\) \| "foundation" \(box \d+\)/);
    expect(text).toMatch(/text: "headcount" \(box \d+\)/);
  });
});
