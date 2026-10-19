// For demos only: sample answers for the two made-up examples, so a walkthrough doesn't stop to
// type. Not part of any process: nothing here is in the JSON, and a process without an entry (the
// AI's, a new one) gets no Autofill button.

import { PDFDocument, StandardFonts } from "pdf-lib";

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

export function samplesFor(processId: string): Record<string, Sample> | undefined {
  return SAMPLES[processId];
}
