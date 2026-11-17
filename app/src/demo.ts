// For demos only: sample answers behind the Run tab's Autofill button, so a walkthrough doesn't
// stop to type. Hand-written here for the two made-up examples; any other process gets answers a
// model makes up (server/samples.ts). Not part of any process: nothing here is in the JSON.

import { PDFDocument, StandardFonts } from "pdf-lib";
import { api } from "./api.ts";
import { formOf } from "./formkey.ts";

export type Sample = string | (() => Promise<File>);

// A made-up receipt, drawn when it's needed.
async function receipt(): Promise<File> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([400, 300]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const lines = ["Made-up receipt for the demo", "", "Riverside Bistro", "Dinner, 12 people", "Total: $540.00"];
  lines.forEach((t, i) => page.drawText(t, { x: 40, y: 250 - i * 22, size: i === 0 ? 10 : 14, font }));
  return new File([(await doc.save()) as BlobPart], "receipt.pdf", { type: "application/pdf" });
}

// Any other upload: a one-page PDF that says what it stands in for.
export async function madeUpFile(label: string): Promise<File> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([400, 200]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  page.drawText("Made up for the demo", { x: 40, y: 150, size: 10, font });
  page.drawText(label.replace(/[^\x20-\x7e]/g, "").slice(0, 40), { x: 40, y: 120, size: 16, font }); // the font has plain characters only
  const name = `${label.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "file"}.pdf`;
  return new File([(await doc.save()) as BlobPart], name, { type: "application/pdf" });
}

// By process id, then by field name, as typed into the form.
const SAMPLES: Record<string, Record<string, Sample>> = {
  "student-hire": {
    position_title: "Lab assistant",
    department: "biology",
    hours_per_week: "15",
    pay_rate: "18.50",
    start_date: "2026-11-02",
    end_date: "2026-12-18",
    account_string: "1234-56789",
  },
  hospitality: {
    funding: "foundation",
    items: "food",
    receipt,
    meal: "dinner",
    headcount: "12",
    total: "540",
    purpose: "Dinner for the visiting accreditation review panel and the department's faculty, to discuss the panel's findings.",
  },
};

// The hand-written answers, when this is the example they were written for: every field they name
// is in the process. A real process can take an example's id (one named "Student hire" is
// student-hire), and then they'd answer fields it doesn't have.
export function ownSamples(processId: string, process: unknown): Record<string, Sample> | undefined {
  const own = SAMPLES[processId];
  const blocks = (process as { blocks?: unknown })?.blocks;
  const names = new Set(
    (Array.isArray(blocks) ? blocks : []).flatMap((b: { fields?: unknown }) => (Array.isArray(b?.fields) ? b.fields : []).map((f: { name?: unknown }) => f?.name)),
  );
  return own && Object.keys(own).every((name) => names.has(name)) ? own : undefined;
}

// The Autofill button's answers for a page: hand-written for the two examples; for any other page
// with a form, made up by a model on the server, once per form (src/formkey.ts): rewording
// doesn't ask again. Undefined when there's no form.
const madeUp = new Map<string, Promise<Record<string, Sample>>>();
export function samplesGetter(processId: string, json: string): (() => Promise<Record<string, Sample>>) | undefined {
  let value: { blocks?: { type?: unknown }[] } | undefined;
  try {
    value = JSON.parse(json);
  } catch {
    return undefined;
  }
  if (!Array.isArray(value?.blocks) || !value.blocks.some((b) => b?.type === "fields")) return undefined;
  const own = ownSamples(processId, value);
  if (own) return async () => own;
  return () => {
    const key = `${processId}\n${formOf(value)}`;
    if (!madeUp.has(key)) {
      const job = api.demoSamples(processId, json).then((r) => r.samples);
      madeUp.set(key, job);
      job.catch(() => madeUp.delete(key)); // a failure can be tried again
    }
    return madeUp.get(key)!;
  };
}
