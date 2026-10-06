// Makes the examples' fillable PDFs, made up for the demo. Field names match the examples' maps.
//
//   node scripts/make-forms.mjs

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";

const OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), "../examples/files");
const DATE = new Date("2026-01-01T00:00:00Z"); // fixed, so the files don't change on every run

const hire = (number, who) => ({
  file: `form-${number}.pdf`,
  title: `Form ${number}: ${who} student assistant`,
  sections: [
    ["The department fills in", [
      ["position_title", "Position title"], ["department", "Department"], ["hours_per_week", "Hours per week"],
      ["pay_rate", "Hourly pay rate"], ["start_date", "Start date"], ["end_date", "End date"], ["account_string", "Account string"],
    ]],
    ["The student fills in", [["student_name", "Student's name"], ["student_id", "Student ID"]]],
  ],
});

const FORMS = [
  hire("105", "New"),
  hire("108", "Continuing"),
  {
    file: "hospitality-request.pdf",
    title: "Hospitality request",
    sections: [
      ["The event", [
        ["fund", "Fund", { radio: ["state", "foundation"] }],
        ["meal", "Meal", { radio: ["breakfast", "lunch", "dinner", "reception"] }],
        ["headcount", "Number of people"],
        ["total", "Total cost"],
      ]],
      ["Business purpose", [["purpose", "Purpose", 70]]],
    ],
  },
];

fs.mkdirSync(OUT, { recursive: true });
for (const form of FORMS) {
  const doc = await PDFDocument.create();
  doc.setTitle(form.title);
  doc.setAuthor("Made up for the demo");
  doc.setCreator("blocks/scripts/make-forms.mjs");
  doc.setProducer("pdf-lib");
  doc.setCreationDate(DATE);
  doc.setModificationDate(DATE);
  const page = doc.addPage([612, 792]);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const regular = await doc.embedFont(StandardFonts.Helvetica);
  const fields = doc.getForm();

  page.drawText(form.title, { x: 50, y: 740, size: 18, font: bold });
  page.drawText("Made up for the demo. Not a real form.", { x: 50, y: 718, size: 10, font: regular, color: rgb(0.75, 0.1, 0.1) });
  let y = 680;
  for (const [heading, inputs] of form.sections) {
    page.drawText(heading, { x: 50, y, size: 12, font: bold });
    y -= 26;
    for (const [name, label, kind = 22] of inputs) {
      page.drawText(label, { x: 50, y: y + 6, size: 10, font: regular });
      if (typeof kind === "object") {
        // Radio buttons, one per option, each with its option as the label.
        const group = fields.createRadioGroup(name);
        kind.radio.forEach((option, i) => {
          const x = 200 + i * 95;
          group.addOptionToPage(option, page, { x, y: y + 2, width: 14, height: 14, borderColor: rgb(0.6, 0.6, 0.6) });
          page.drawText(option, { x: x + 20, y: y + 5, size: 10, font: regular });
        });
        y -= 34;
        continue;
      }
      const height = kind;
      const field = fields.createTextField(name);
      if (height > 22) field.enableMultiline();
      field.addToPage(page, { x: 200, y: y - (height - 22), width: 360, height, font: regular, borderColor: rgb(0.6, 0.6, 0.6) });
      y -= height + 12;
    }
    y -= 10;
  }
  fs.writeFileSync(path.join(OUT, form.file), await doc.save());
  console.log(`${form.file}: ${fields.getFields().map((f) => f.getName()).join(", ")}`);
}
