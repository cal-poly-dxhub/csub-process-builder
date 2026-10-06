// Fills a process's PDF in the browser. The same document and values give the same link.

import { PDFCheckBox, PDFDocument, PDFDropdown, PDFOptionList, PDFRadioGroup, PDFTextField } from "pdf-lib";
import { checkboxValue } from "./sources.ts";

const filled = new Map<string, Promise<string>>();

export function fillPdf(url: string, values: { field: string; value: string }[]): Promise<string> {
  const key = JSON.stringify([url, values]);
  if (!filled.has(key)) {
    filled.set(
      key,
      (async () => {
        const res = await fetch(url);
        if (!res.ok) throw new Error("the document isn't there");
        const doc = await PDFDocument.load(await res.arrayBuffer());
        const form = doc.getForm();
        for (const { field, value } of values) {
          const f = form.getFieldMaybe(field);
          if (!f) throw new Error(`the form has no field "${field}"`);
          if (f instanceof PDFTextField) f.setText(value);
          else if (f instanceof PDFCheckBox) {
            const on = checkboxValue(value);
            if (on === undefined) throw new Error(`"${field}" is a checkbox; "${value}" isn't Yes or No`);
            if (on) f.check();
            else f.uncheck();
          } else if (f instanceof PDFRadioGroup || f instanceof PDFDropdown || f instanceof PDFOptionList) {
            if (!value) f.clear();
            else if (!f.getOptions().includes(value)) throw new Error(`"${value}" isn't one of "${field}"'s options: ${f.getOptions().join(", ")}`);
            else f.select(value);
          } else throw new Error(`"${field}" can't be filled in`);
        }
        const bytes = await doc.save();
        return URL.createObjectURL(new Blob([bytes as BlobPart], { type: "application/pdf" }));
      })(),
    );
  }
  return filled.get(key)!;
}
