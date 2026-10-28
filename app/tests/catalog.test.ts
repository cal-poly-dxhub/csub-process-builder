import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import hospitality from "../examples/hospitality.json";
import { slug, skeleton } from "../server/api.ts";
import { DeleteTableCommand, type DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { ensureTable, FileCatalog, TableCatalog, titleOf, type Catalog } from "../server/catalog.ts";
import { dynamo, optionsFrom } from "../server/service.ts";
import { DocStore } from "../server/docs.ts";
import { environment, fill } from "../src/formula.ts";
import { checkboxValue, sourceProblems, type Doc } from "../src/sources.ts";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "blocks-test-"));
const copy = <T>(x: T): T => JSON.parse(JSON.stringify(x));

// The same checks for the local file and the DynamoDB table. The table's run makes a throwaway
// table in AWS and deletes it after: ADMIN_ASSISTANT_TEST_DYNAMO=1 npm test (needs the AWS sign-in).
function catalogChecks(make: () => Catalog) {
  const by = "Pat Example";
  const make1 = (c: Catalog, id: string, title: string) => c.create({ id, json: JSON.stringify({ title, description: `About ${title}` }), owner: "Office", note: "New process", sources: [], by });

  test("versions count up per process; the list shows each one's newest title", async () => {
    const c = make();
    expect((await make1(c, "a", "A one")).version).toBe(1);
    expect((await c.save({ id: "a", json: '{"title":"A two"}', note: "n", sources: [{ name: "f.pdf", size: 1, sha256: "x" }], by })).version).toBe(2);
    expect((await make1(c, "b", "B")).version).toBe(1);
    expect((await c.save({ id: "b", json: "not json", note: "n", sources: [], by })).title).toBe("b");
    expect((await c.list()).map((p) => [p.id, p.title, p.latest, p.owner, p.savedBy])).toEqual([["a", "A two", 2, "Office", by], ["b", "b", 2, "Office", by]]);
    const a = (await c.open("a"))!;
    expect(a.versions.map((v) => [v.version, v.title])).toEqual([[2, "A two"], [1, "A one"]]);
    expect(a.versions[0]).not.toHaveProperty("json");
    expect(a.versions[0].sources).toEqual([{ name: "f.pdf", size: 1, sha256: "x" }]);
    expect((await c.get("a", 1))?.json).toBe('{"title":"A one","description":"About A one"}');
    expect(await c.get("a", 9)).toBeUndefined();
    expect(await c.open("nope")).toBeUndefined();
  });

  test("a taken id, and saving to a process that isn't there", async () => {
    const c = make();
    await make1(c, "a", "A");
    await expect(make1(c, "a", "Again")).rejects.toThrow('already a process with the id "a"');
    await expect(c.save({ id: "nope", json: "{}", note: "n", sources: [], by })).rejects.toThrow('No process "nope"');
  });

  test("two saves at once both land, one after the other", async () => {
    const c = make();
    await make1(c, "a", "A");
    const saves = await Promise.all([1, 2].map((n) => c.save({ id: "a", json: `{"title":"A${n}"}`, note: "n", sources: [], by })));
    expect(saves.map((v) => v.version).sort()).toEqual([2, 3]);
    expect((await c.open("a"))!.process.latest).toBe(3);
  });

  test("publishing: only published processes are listed, under the published version's title", async () => {
    const c = make();
    await make1(c, "a", "Alpha");
    await make1(c, "b", "Beta");
    expect(await c.published()).toEqual([]);
    const p = await c.publish("a", 1, by);
    expect(p.published).toMatchObject({ version: 1, title: "Alpha", description: "About Alpha", by });
    await c.save({ id: "a", json: '{"title":"Alpha renamed"}', note: "n", sources: [], by });
    expect((await c.published()).map((x) => [x.id, x.published?.title, x.published?.version, x.latest])).toEqual([["a", "Alpha", 1, 2]]);
    expect((await c.list()).map((x) => x.title)).toEqual(["Alpha renamed", "Beta"]);
    await c.publish("a", 2, by);
    expect((await c.open("a"))!.process.published?.version).toBe(2);
    await expect(c.publish("a", 9, by)).rejects.toThrow('No version 9 of "a"');
  });

  test("unpublishing takes it off the Processes list and keeps every version", async () => {
    const c = make();
    await make1(c, "a", "Alpha");
    await c.save({ id: "a", json: '{"title":"Alpha two"}', note: "n", sources: [], by });
    await c.publish("a", 2, by);
    const p = await c.unpublish("a");
    expect(p.published).toBeUndefined();
    expect(await c.published()).toEqual([]);
    expect((await c.open("a"))!.versions.map((v) => v.version)).toEqual([2, 1]);
    await expect(c.unpublish("nope")).rejects.toThrow('No process "nope"');
  });

  test("retitling changes only the name staff see: same published version, same date", async () => {
    const c = make();
    await make1(c, "a", "Alpha");
    await make1(c, "b", "Beta");
    const before = (await c.publish("a", 1, by)).published!;
    await c.retitle("a", "Aardvark");
    expect((await c.published()).map((x) => x.published)).toEqual([{ ...before, title: "Aardvark" }]);
    await expect(c.retitle("b", "Bee")).rejects.toThrow(`"b" isn't published`);
    expect((await c.open("b"))!.process.published).toBeUndefined();
  });

  test("deleting a process takes every row under it, and nothing else", async () => {
    const c = make();
    await make1(c, "a", "A");
    await make1(c, "b", "B");
    await c.save({ id: "a", json: '{"title":"A2"}', note: "n", sources: [], by });
    await c.publish("a", 2, by);
    await c.putDoc("a", { name: "f.pdf", size: 1, type: "application/pdf", sha256: "s", fields: null }, by);
    expect(await c.remove("a")).toBe(4); // the list entry, two versions, one document
    expect(await c.open("a")).toBeUndefined();
    expect(await c.get("a", 1)).toBeUndefined();
    expect((await c.list()).map((p) => p.id)).toEqual(["b"]);
    expect(await c.published()).toEqual([]);
    expect((await c.open("b"))!.versions.length).toBe(1);
    expect(await c.remove("a")).toBe(0);
  });

  test("documents are filed under their process", async () => {
    const c = make();
    await make1(c, "a", "A");
    await make1(c, "b", "B");
    const doc = { name: "z.pdf", size: 3, type: "application/pdf", sha256: "s1", fields: [{ name: "total", type: "text" as const }] };
    expect(await c.putDoc("a", doc, by)).toMatchObject({ ...doc, savedBy: by });
    await c.putDoc("a", { ...doc, name: "notes.md", type: "text/markdown", fields: null }, by);
    await c.putDoc("a", { ...doc, sha256: "s2" }, by); // replaced
    const a = (await c.open("a"))!;
    expect(a.docs.map((d) => [d.name, d.sha256, d.fields?.length ?? null])).toEqual([["notes.md", "s1", null], ["z.pdf", "s2", 1]]);
    expect((await c.open("b"))!.docs).toEqual([]);
    await c.removeDoc("a", "notes.md");
    expect((await c.open("a"))!.docs.map((d) => d.name)).toEqual(["z.pdf"]);
  });
}

describe("catalog (local file)", () => {
  catalogChecks(() => new FileCatalog(path.join(tmp(), "table.json")));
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

describe.skipIf(!process.env.ADMIN_ASSISTANT_TEST_DYNAMO)("catalog (DynamoDB, a throwaway table)", () => {
  const table = `admin-assistant-test-${Date.now()}`;
  let client: DynamoDBClient;
  let n = 0;
  beforeAll(async () => {
    client = dynamo(optionsFrom(process.env, path.join(__dirname, "..")));
    await ensureTable(client, table);
  }, 180_000);
  afterAll(async () => {
    await client?.send(new DeleteTableCommand({ TableName: table }));
  }, 60_000);
  // Each check gets its own process ids, so they don't see each other's rows.
  catalogChecks(() => {
    const c = new TableCatalog(table, client);
    const prefix = `t${++n}-`;
    const id = (x: string) => (x === "nope" ? x : prefix + x);
    // Results and error messages read as if the ids had no prefix.
    const strip = async <T>(run: () => Promise<T>): Promise<T> => {
      try {
        const x = await run();
        return x === undefined ? x : JSON.parse(JSON.stringify(x).replaceAll(prefix, ""));
      } catch (e) {
        throw new Error((e as Error).message.replaceAll(prefix, ""));
      }
    };
    return {
      list: () => strip(async () => (await c.list()).filter((p) => p.id.startsWith(prefix))),
      published: () => strip(async () => (await c.published()).filter((p) => p.id.startsWith(prefix))),
      open: (x) => strip(() => c.open(id(x))),
      get: (x, v) => strip(() => c.get(id(x), v)),
      create: (p) => strip(() => c.create({ ...p, id: id(p.id) })),
      save: (v) => strip(() => c.save({ ...v, id: id(v.id) })),
      publish: (x, v, b) => strip(() => c.publish(id(x), v, b)),
      retitle: (x, t) => strip(() => c.retitle(id(x), t)),
      unpublish: (x) => strip(() => c.unpublish(id(x))),
      putDoc: (x, d, b) => strip(() => c.putDoc(id(x), d, b)),
      removeDoc: (x, name) => c.removeDoc(id(x), name),
      remove: (x) => c.remove(id(x)),
    };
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

  test("a checkbox can follow a condition, so one question ticks the right box of several", () => {
    const withMap = (map: { field: string; value: string }[]) => {
      const p = copy(hospitality);
      (p.blocks.find((b) => b.type === "fill_form") as { map: unknown }).map = map;
      return sourceProblems(p, [{ ...docs[0], fields: [...docs[0].fields!, { name: "Check Box7", type: "checkbox" as const }] }]).map((x) => x.message);
    };
    expect(withMap([{ field: "Check Box7", value: "{{items == 'alcohol'}}" }, { field: "Check Box7", value: "{{funding == 'state' && total > 100}}" }])).toEqual([]);
    expect(withMap([{ field: "Check Box7", value: "{{items}}" }])).toEqual(['items can be "food", "alcohol", but "Check Box7" takes Yes or No']);
    expect(withMap([{ field: "Check Box7", value: "{{total}}" }])).toEqual([
      '"Check Box7" is a checkbox: fill it with Yes or No, or a condition that is true when it\'s ticked, like {{type == \'new\'}}. This one: A condition comes out true or false, not double',
    ]);
    expect(withMap([{ field: "Check Box7", value: "{{itmes == 'alcohol'}}" }])).toEqual([
      '"Check Box7" is a checkbox: fill it with Yes or No, or a condition that is true when it\'s ticked, like {{type == \'new\'}}. This one: Unknown variable: itmes',
    ]);
    // In a run, the condition comes out true or false, which ticks the box or leaves it.
    const env = environment(hospitality);
    expect(checkboxValue(fill("{{items == 'alcohol'}}", { items: "alcohol" }, env))).toBe(true);
    expect(checkboxValue(fill("{{items == 'alcohol'}}", { items: "food" }, env))).toBe(false);
  });
});
