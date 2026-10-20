// Fills a process's PDF in the browser. The same document and values give the same file.

import { PDFCheckBox, PDFDocument, PDFDropdown, PDFOptionList, PDFRadioGroup, PDFTextField } from "pdf-lib";
import { checkboxValue } from "./sources.ts";

const filled = new Map<string, Promise<Blob>>();

export function fillPdf(key: string, bytes: () => Promise<ArrayBuffer>, values: { field: string; value: string }[]): Promise<Blob> {
  const cacheKey = JSON.stringify([key, values]);
  if (!filled.has(cacheKey)) {
    const job = (async () => {
      const doc = await PDFDocument.load(await bytes());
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
      return new Blob([(await doc.save()) as BlobPart], { type: "application/pdf" });
    })();
    filled.set(cacheKey, job);
    job.catch(() => filled.delete(cacheKey));
  }
  return filled.get(cacheKey)!;
}
