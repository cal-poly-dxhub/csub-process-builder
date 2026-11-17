import fs from "node:fs";
import path from "node:path";
import { expect, test } from "vitest";
import { ownSamples } from "../src/demo.ts";

const example = (id: string) => JSON.parse(fs.readFileSync(path.join(__dirname, `../examples/${id}.json`), "utf8"));

test("demo samples: only for the two made-up examples, and only for fields they have", async () => {
  for (const id of ["student-hire", "hospitality"]) {
    const process = example(id);
    const fields = new Map<string, { type: string; options?: { value: string }[] }>(
      process.blocks.flatMap((b: { fields?: { name: string }[] }) => (b.fields ?? []).map((f) => [f.name, f])),
    );
    for (const [name, sample] of Object.entries(ownSamples(id, process)!)) {
      const f = fields.get(name);
      expect(f, `${id}: no field "${name}"`).toBeDefined();
      if (f!.type === "choice") expect(f!.options!.map((o) => o.value)).toContain(sample);
      if (f!.type === "file") expect((await (sample as () => Promise<File>)()).name).toBe("receipt.pdf");
    }
  }
  expect(ownSamples("student-hire-real-documents", example("student-hire"))).toBeUndefined();
  expect(ownSamples("travel-claim", example("hospitality"))).toBeUndefined();
});

test("demo samples: a real process that took an example's id gets the server's, not the example's", () => {
  const real = { blocks: [{ type: "fields", fields: [{ name: "student_name" }, { name: "position_title" }] }] };
  expect(ownSamples("student-hire", real)).toBeUndefined();
  expect(ownSamples("student-hire", "not a process")).toBeUndefined();
});
