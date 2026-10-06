import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, test } from "vitest";
import hospitality from "../examples/hospitality.json";
import { slug, skeleton } from "../server/api.ts";
import { FileCatalog, titleOf } from "../server/catalog.ts";
import { DocStore } from "../server/docs.ts";
import { sourceProblems, type Doc } from "../src/sources.ts";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "blocks-test-"));
const copy = <T>(x: T): T => JSON.parse(JSON.stringify(x));

describe("catalog (local file)", () => {
  test("versions count up per process; the list shows each process's latest", async () => {
    const c = new FileCatalog(path.join(tmp(), "catalog.json"));
    const base = { owner: "Office", note: "n", sources: [] };
    expect((await c.save({ ...base, id: "a", json: '{"title":"A one"}' })).version).toBe(1);
    expect((await c.save({ ...base, id: "a", json: '{"title":"A two"}' })).version).toBe(2);
    expect((await c.save({ ...base, id: "b", json: "not json" })).version).toBe(1);
    expect((await c.list()).map((s) => [s.id, s.title, s.latest])).toEqual([["a", "A two", 2], ["b", "b", 1]]);
    expect((await c.versions("a")).map((v) => v.version)).toEqual([2, 1]);
    expect(await c.versions("a")).not.toHaveProperty("0.json");
    expect((await c.get("a", 1))?.json).toBe('{"title":"A one"}');
    expect(await c.get("a", 9)).toBeUndefined();
  });

  test("titles come from the JSON", () => {
    expect(titleOf('{"title":"Travel"}', "x")).toBe("Travel");
    expect(titleOf("{", "x")).toBe("x");
  });

  test("a new process: an id from its name, and a skeleton that passes the checker's format", () => {
    expect(slug("  Travel claim (CSU) ")).toBe("travel-claim-csu");
    const s = JSON.parse(skeleton("travel-claim", "Travel claim"));
    expect(s).toMatchObject({ id: "travel-claim", title: "Travel claim", start: "start" });
  });
});

describe("documents", () => {
  test("kept per process, with fingerprints and a PDF's fillable fields", async () => {
    const d = new DocStore(tmp());
    const pdf = fs.readFileSync(path.join(__dirname, "../examples/files/hospitality-request.pdf"));
    const saved = await d.save("hospitality", "hospitality-request.pdf", pdf);
    expect(saved.fields).toEqual([
  { name: "fund", type: "radio", options: ["state", "foundation"] },
  { name: "meal", type: "radio", options: ["breakfast", "lunch", "dinner", "reception"] },
  { name: "headcount", type: "text" },
  { name: "total", type: "text" },
  { name: "purpose", type: "text" },
]);
    expect(saved.sha256).toMatch(/^[0-9a-f]{64}$/);
    await d.save("hospitality", "notes.md", Buffer.from("# Notes"));
    expect((await d.list("hospitality")).map((x) => [x.name, x.fields?.length ?? null])).toEqual([["hospitality-request.pdf", 5], ["notes.md", null]]);
    expect(await d.list("student-hire")).toEqual([]);
    await d.remove("hospitality", "notes.md");
    expect((await d.list("hospitality")).length).toBe(1);
  });

  test("only safe names and known types", async () => {
    const d = new DocStore(tmp());
    expect(DocStore.clean("../../etc/passwd")).toBe("passwd");
    await expect(d.save("x", "virus.exe", Buffer.from("x"))).rejects.toThrow("Only PDF, text and markdown files");
    await expect(d.save("../x", "a.md", Buffer.from("x"))).rejects.toThrow("Not a process id");
  });
});

describe("source files", () => {
  const docs: Doc[] = [{ name: "hospitality-request.pdf", size: 1, type: "application/pdf", sha256: "x", fields: [
  { name: "fund", type: "radio", options: ["state", "foundation"] },
  { name: "meal", type: "radio", options: ["breakfast", "lunch", "dinner", "reception"] },
  { name: "headcount", type: "text" },
  { name: "total", type: "text" },
  { name: "purpose", type: "text" },
] }];
  test("the hospitality example has what it needs", () => expect(sourceProblems(hospitality, docs)).toEqual([]));
  test("a missing document, a field not in the PDF, a PDF with no fields", () => {
    const p = copy(hospitality);
    const fill = p.blocks.find((b) => b.type === "fill_form") as { map: { field: string }[]; file: string };
    fill.map[0].field = "funds";
    expect(sourceProblems(p, docs).map((x) => x.message)).toEqual(['hospitality-request.pdf has no field "funds". Its fields: fund, meal, headcount, total, purpose']);
    expect(sourceProblems(p, []).map((x) => x.message)).toEqual(['The process has no document named "hospitality-request.pdf". Its documents: none yet']);
    expect(sourceProblems(p, [{ ...docs[0], fields: null }]).map((x) => x.message)).toEqual(["hospitality-request.pdf has no fillable fields, so it can't be filled in"]);
  });

  test("checkboxes, radio buttons and signatures take only what they can", () => {
    const withMap = (map: { field: string; value: string }[], fields = docs[0].fields!) => {
      const p = copy(hospitality);
      (p.blocks.find((b) => b.type === "fill_form") as { map: unknown }).map = map;
      return sourceProblems(p, [{ ...docs[0], fields }]).map((x) => x.message);
    };
    // The example fills its radio buttons from choices whose values are their options.
    expect(withMap([{ field: "meal", value: "{{meal}}" }, { field: "fund", value: "{{funding}}" }])).toEqual([]);
    expect(withMap([{ field: "meal", value: "dinner" }, { field: "fund", value: "" }])).toEqual([]);
    expect(withMap([{ field: "meal", value: "Dinner" }])).toEqual(['"Dinner" isn\'t something "meal" can take: "breakfast", "lunch", "dinner", "reception"']);
    expect(withMap([{ field: "fund", value: "{{items}}" }])).toEqual(['items can be "food", "alcohol", but "fund" takes "state", "foundation"']);
    expect(withMap([{ field: "meal", value: "{{total}}" }])).toEqual(['"meal" is a radio: fill it from a question or a choice whose values are "breakfast", "lunch", "dinner", "reception", or a fixed value']);
    expect(withMap([{ field: "meal", value: "{{meal}} lunch" }])).toEqual(['"meal" is a radio: fill it from one answer, or a fixed value, not from text']);
    const box = [...docs[0].fields!, { name: "alcohol", type: "checkbox" as const }, { name: "Approver Signature", type: "signature" as const }];
    expect(withMap([{ field: "alcohol", value: "Yes" }, { field: "alcohol", value: "off" }], box)).toEqual([]);
    expect(withMap([{ field: "alcohol", value: "maybe" }], box)).toEqual(['"maybe" isn\'t something "alcohol" can take: Yes or No']);
    expect(withMap([{ field: "Approver Signature", value: "x" }], box)).toEqual(['"Approver Signature" in hospitality-request.pdf is a signature field; leave it out']);
  });
});
