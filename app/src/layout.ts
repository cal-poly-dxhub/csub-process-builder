// Steps 4 and 5: size every box and label to fit its text, then let ELK place them.

import ELK, { type ElkExtendedEdge, type ElkNode } from "elkjs/lib/elk.bundled.js";
import type { Check, DEdge, Diagram, DNode } from "./model.ts";

// How wide a piece of text is in a font. The page measures with a canvas; tests use a rough guess.
export type Measure = (text: string, font: string) => number;

export const FONT = {
  box: "13px system-ui, -apple-system, sans-serif",
  label: "12px system-ui, -apple-system, sans-serif",
  formula: "11px ui-monospace, SFMono-Regular, Menlo, monospace",
};
export const LINE = { box: 17, label: 15, formula: 14 };

export const roughMeasure: Measure = (text, font) => text.length * (font.startsWith("11px") ? 6.7 : font.startsWith("12px") ? 6.6 : 7.2);

export function canvasMeasure(): Measure {
  const ctx = document.createElement("canvas").getContext("2d")!;
  return (text, font) => {
    ctx.font = font;
    return ctx.measureText(text).width;
  };
}

// Break text into lines no wider than `max`. A single long word gets a line of its own.
export function wrap(text: string, max: number, font: string, measure: Measure): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const next = line ? `${line} ${word}` : word;
    if (line && measure(next, font) > max) {
      lines.push(line);
      line = word;
    } else line = next;
  }
  if (line) lines.push(line);
  return lines.length ? lines : [""];
}

const BOX = { maxText: 190, minWidth: 150, padX: 16, padY: 12, hexInset: 18 };
const LABEL = { maxText: 210, pad: 4 };
const CHECKS = { maxText: 320, gap: 6, pad: 8, chevron: 16 }; // a "9 checks" arrow: its chevron, its list

export interface PlacedNode extends DNode {
  x: number;
  y: number;
  width: number;
  height: number;
  lines: string[];
}

export interface PlacedEdge extends DEdge {
  points: { x: number; y: number }[];
  box?: { x: number; y: number; width: number; height: number };
  labelLines: string[];
  formulaLines: string[];
  // A "9 checks" arrow's list, drawn over the diagram from its label when it's open (render.ts).
  // Sized here; it takes no room in the layout, so opening it moves nothing.
  checkLines?: (Check & { labelLines: string[]; formulaLines: string[] })[];
  listSize?: { width: number; height: number };
}

export interface Placed {
  nodes: PlacedNode[];
  edges: PlacedEdge[];
  width: number;
  height: number;
}

const OPTIONS: Record<string, string> = {
  "elk.algorithm": "layered",
  "elk.direction": "DOWN",
  "elk.edgeRouting": "ORTHOGONAL",
  "elk.spacing.nodeNode": "48",
  "elk.layered.spacing.nodeNodeBetweenLayers": "44",
  "elk.layered.spacing.edgeNodeBetweenLayers": "18",
  "elk.spacing.edgeNode": "20",
  "elk.spacing.edgeEdge": "14",
  "elk.spacing.edgeLabel": "4",
  "elk.layered.feedbackEdges": "true",
  "elk.layered.considerModelOrder.strategy": "NODES_AND_EDGES",
  "elk.layered.nodePlacement.strategy": "BRANDES_KOEPF",
  "elk.layered.nodePlacement.bk.fixedAlignment": "BALANCED",
  "elk.padding": "[top=20,left=20,bottom=20,right=20]",
};

// Labels sit on their line, like the drawio pages.
const LABEL_OPTIONS = { "elk.edgeLabels.placement": "CENTER", "elk.edgeLabels.inline": "true" };

const elk = new ELK();

export async function layout(d: Diagram, measure: Measure): Promise<Placed> {
  const sized = d.nodes.map((n) => {
    const lines = wrap(n.text, BOX.maxText, FONT.box, measure);
    const textWidth = Math.max(...lines.map((l) => measure(l, FONT.box)));
    const extra = n.kind === "question" ? BOX.hexInset * 2 : n.kind === "start" ? 30 : 0;
    const width = Math.ceil(Math.max(BOX.minWidth, textWidth + BOX.padX * 2 + extra));
    const height = Math.ceil(lines.length * LINE.box + BOX.padY * 2 + (n.kind === "start" ? 6 : 0));
    return { ...n, lines, width, height };
  });

  const labelled = d.edges.map((e) => {
    const labelLines = e.label ? wrap(e.label, LABEL.maxText, FONT.label, measure) : [];
    const formulaLines = e.formula ? wrap(e.formula, LABEL.maxText, FONT.formula, measure) : [];
    const chevron = e.checks ? CHECKS.chevron : 0;
    const width = Math.max(0, ...labelLines.map((l) => measure(l, FONT.label) + chevron), ...formulaLines.map((l) => measure(l, FONT.formula)));
    const height = labelLines.length * LINE.label + formulaLines.length * LINE.formula;
    const checkLines = e.checks?.map((c) => ({ ...c, labelLines: wrap(c.label, CHECKS.maxText, FONT.label, measure), formulaLines: wrap(c.formula, CHECKS.maxText, FONT.formula, measure) }));
    const listSize = checkLines && {
      width: Math.ceil(
        Math.max(
          ...labelLines.map((l) => measure(l, FONT.label) + chevron),
          ...checkLines.flatMap((c) => c.labelLines).map((l) => measure(l, FONT.label)),
          ...checkLines.flatMap((c) => c.formulaLines).map((l) => measure(l, FONT.formula)),
        ) + CHECKS.pad * 2,
      ),
      height: labelLines.length * LINE.label + checkLines.reduce((h, c) => h + CHECKS.gap + c.labelLines.length * LINE.label + c.formulaLines.length * LINE.formula, 0) + CHECKS.pad * 2,
    };
    return { ...e, labelLines, formulaLines, checkLines, listSize, labelSize: height ? { width: Math.ceil(width + LABEL.pad * 2), height: height + LABEL.pad * 2 } : undefined };
  });

  const graph: ElkNode = {
    id: "root",
    layoutOptions: OPTIONS,
    children: sized.map((n) => ({ id: n.id, width: n.width, height: n.height })),
    edges: labelled.map(
      (e): ElkExtendedEdge => ({
        id: e.id,
        sources: [e.from],
        targets: [e.to],
        labels: e.labelSize
          ? [{ id: `${e.id}:label`, text: e.label ?? e.formula ?? "", ...e.labelSize, layoutOptions: LABEL_OPTIONS }]
          : [],
      }),
    ),
  };

  const out = await elk.layout(graph);
  const at = new Map((out.children ?? []).map((c) => [c.id, c]));
  const routed = new Map((out.edges ?? []).map((e) => [e.id, e as ElkExtendedEdge]));

  const nodes = sized.map((n) => {
    const c = at.get(n.id)!;
    return { ...n, x: c.x ?? 0, y: c.y ?? 0 };
  });
  const edges = labelled.map(({ labelSize: _, ...e }) => {
    const r = routed.get(e.id);
    const points = (r?.sections ?? []).flatMap((s) => [s.startPoint, ...(s.bendPoints ?? []), s.endPoint]);
    const l = r?.labels?.[0];
    const box = l && l.width ? { x: l.x ?? 0, y: l.y ?? 0, width: l.width, height: l.height ?? 0 } : undefined;
    return { ...e, points, box };
  });
  return { nodes, edges, width: out.width ?? 0, height: out.height ?? 0 };
}
