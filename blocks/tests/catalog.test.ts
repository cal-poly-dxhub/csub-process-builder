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
    const base = { owner: "Office", note: "n", sources: [], status: "draft" as const };
    expect((await c.save({ ...base, id: "a", json: '{"title":"A one"}' })).version).toBe(1);
    expect((await c.save({ ...base, id: "a", json: '{"title":"A two"}' })).version).toBe(2);
    expect((await c.save({ ...base, id: "b", json: "not json" })).version).toBe(1);
    expect((await c.list()).map((s) => [s.id, s.title, s.latest])).toEqual([["a", "A two", 2], ["b", "b", 1]]);
    expect((await c.versions("a")).map((v) => v.version)).toEqual([2, 1]);
    expect(await c.versions("a")).not.toHaveProperty("0.json");
    expect((await c.get("a", 1))?.json).toBe('{"title":"A one"}');
    await c.setStatus("a", 1, "live");
    expect((await c.get("a", 1))?.status).toBe("live");
    await expect(c.setStatus("a", 9, "live")).rejects.toThrow("No version 9");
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
    expect(saved.fields).toEqual(["fund", "meal", "headcount", "total", "purpose"]);
    expect(saved.sha256).toMatch(/^[0-9a-f]{64}$/);
    await d.save("hospitality", "notes.md", Buffer.from("# Notes"));
    expect((await d.list("hospitality")).map((x) => [x.name, x.fields])).toEqual([["hospitality-request.pdf", ["fund", "meal", "headcount", "total", "purpose"]], ["notes.md", null]]);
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
  const docs: Doc[] = [{ name: "hospitality-request.pdf", size: 1, type: "application/pdf", sha256: "x", fields: ["fund", "meal", "headcount", "total", "purpose"] }];
  test("the hospitality example has what it needs", () => expect(sourceProblems(hospitality, docs)).toEqual([]));
  test("a missing document, a field not in the PDF, a PDF with no fields", () => {
    const p = copy(hospitality);
    const fill = p.blocks.find((b) => b.type === "fill_form") as { map: { field: string }[]; file: string };
    fill.map[0].field = "funds";
    expect(sourceProblems(p, docs).map((x) => x.message)).toEqual(['hospitality-request.pdf has no field "funds". Its fields: fund, meal, headcount, total, purpose']);
    expect(sourceProblems(p, []).map((x) => x.message)).toEqual(['The process has no document named "hospitality-request.pdf". Its documents: none yet']);
    expect(sourceProblems(p, [{ ...docs[0], fields: null }]).map((x) => x.message)).toEqual(["hospitality-request.pdf has no fillable fields, so it can't be filled in"]);
  });
});
