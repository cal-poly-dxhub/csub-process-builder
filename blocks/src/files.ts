// Fills a process's PDF in the browser. The same document and values give the same link.

import { PDFDocument } from "pdf-lib";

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
        for (const { field, value } of values) form.getTextField(field).setText(value);
        const bytes = await doc.save();
        return URL.createObjectURL(new Blob([bytes as BlobPart], { type: "application/pdf" }));
      })(),
    );
  }
  return filled.get(key)!;
}
