import fs from "node:fs";
import path from "node:path";
import { expect, test } from "vitest";
import { samplesFor } from "../src/demo.ts";

test("demo samples: only for the two made-up examples, and only for fields they have", async () => {
  for (const id of ["student-hire", "hospitality"]) {
    const process = JSON.parse(fs.readFileSync(path.join(__dirname, `../examples/${id}.json`), "utf8"));
    const fields = new Map<string, { type: string; options?: { value: string }[] }>(
      process.blocks.flatMap((b: { fields?: { name: string }[] }) => (b.fields ?? []).map((f) => [f.name, f])),
    );
    for (const [name, sample] of Object.entries(samplesFor(id)!)) {
      const f = fields.get(name);
      expect(f, `${id}: no field "${name}"`).toBeDefined();
      if (f!.type === "choice") expect(f!.options!.map((o) => o.value)).toContain(sample);
      if (f!.type === "file") expect((await (sample as () => Promise<File>)()).name).toBe("receipt.pdf");
    }
  }
  expect(samplesFor("student-hire-real-documents")).toBeUndefined();
  expect(samplesFor("travel-claim")).toBeUndefined();
});
