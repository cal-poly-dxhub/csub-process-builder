// What the AI sees of a fillable PDF: a copy with a small red number inside every field's box, and,
// for the field list it's given, which number is which field. Field names are often no help on
// their own ("Check Box29"), or wrong (the Auxiliary form's "Name" is HR's NO: box), and the page
// shows only the printed labels, so without this the AI can't tell which field is which. The
// number sits on the box itself, so it can't be read as belonging to the line above. Each option
// of a radio button has its own box and number. The person never sees this copy; forms are filled
// from the original.

import { PDFDocument, PDFRadioGroup, rgb, StandardFonts, type PDFPage, type PDFWidgetAnnotation } from "pdf-lib";

// Where each field is on the marked copy: its boxes' numbers, and for a radio button the value
// each box picks.
export type Boxes = Record<string, { box: number; value?: string }[]>;

// The page a box is on: the widget says, or the page whose annotations list it.
function pageOf(pdf: PDFDocument, pages: PDFPage[], w: PDFWidgetAnnotation): PDFPage | undefined {
  const ref = w.P();
  const named = ref && pages.find((p) => p.ref === ref);
  if (named) return named;
  return pages.find((p) => p.node.Annots()?.asArray().some((a) => pdf.context.lookup(a) === w.dict));
}

// The copy and its boxes, or undefined when the PDF has no fields or can't be read.
export async function markFields(bytes: Uint8Array): Promise<{ bytes: Uint8Array; boxes: Boxes } | undefined> {
  try {
    const pdf = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false });
    const fields = pdf.getForm().getFields();
    if (!fields.length) return undefined;
    const font = await pdf.embedFont(StandardFonts.HelveticaBold);
    const pages = pdf.getPages();
    const boxes: Boxes = {};
    const spots: { page: PDFPage; x: number; y: number; width: number; height: number; box: number }[] = [];
    let n = 0;
    for (const field of fields) {
      // A radio button's options are its boxes' values, in the boxes' order.
      const options = field instanceof PDFRadioGroup ? field.getOptions() : undefined;
      for (const [k, w] of field.acroField.getWidgets().entries()) {
        const page = pageOf(pdf, pages, w);
        if (!page) continue;
        const box = ++n;
        const value = options?.[k];
        (boxes[field.getName()] ??= []).push(value === undefined ? { box } : { box, value });
        spots.push({ page, ...w.getRectangle(), box });
      }
    }
    // The boxes drawn into the page first: left as fields, a checkbox would cover its number.
    // This copy is only looked at, never filled.
    try {
      pdf.getForm().flatten();
    } catch {
      // Unflattened, text boxes still show their numbers.
    }
    for (const { page, x, y: bottom, height: h, box } of spots) {
      // Inside the box, at its top left; a box too small for the number gets it across its middle.
      const label = String(box);
      const size = Math.max(5, Math.min(7, h - 2));
      const width = font.widthOfTextAtSize(label, size) + 2;
      const y = h >= size + 2 ? bottom + h - size - 1.5 : bottom + (h - size) / 2 - 0.5;
      page.drawRectangle({ x: x + 0.5, y, width, height: size + 1.5, color: rgb(1, 1, 0.75), opacity: 0.95 });
      page.drawText(label, { x: x + 1.5, y: y + 1.2, size, font, color: rgb(0.85, 0, 0) });
    }
    return { bytes: await pdf.save(), boxes };
  } catch {
    return undefined;
  }
}
