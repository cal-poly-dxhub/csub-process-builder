// Step 3: blocks to boxes and arrows. The one place that says what each block looks like.
// Pure data: knows nothing about layout or drawing. Draws whatever it can of a broken process.

import type { Problem } from "./check.ts";
import { BLOCK_TYPES, TYPE_NAME, type BlockType, type Path } from "./types.ts";

export type Kind = "start" | "question" | "fields" | "show" | "fill" | "ai" | "unknown" | "missing";

export interface DNode {
  id: string;
  kind: Kind;
  text: string;
  block?: number; // place in the blocks list
  end?: boolean;
  faded?: boolean; // nothing leads here
  error?: boolean;
}

export interface DEdge {
  id: string;
  from: string;
  to: string;
  label?: string;
  formula?: string;
  error?: boolean; // points nowhere, or breaks an arrow rule
  path: Path; // where the arrow or option sits in the JSON
  checks?: Check[]; // two or more checks to the same block, drawn as this one arrow
  open?: boolean; // with its checks listed on it
}

// One arrow with a formula, folded into a "3 checks" arrow with the others to the same block.
export interface Check {
  label: string;
  formula: string;
  path: Path;
  error: boolean;
}

export interface Diagram {
  nodes: DNode[];
  edges: DEdge[];
}

const KIND: Record<BlockType, Kind> = {
  question: "question",
  fields: "fields",
  info: "show",
  card: "show",
  file: "show",
  link: "show",
  fill_form: "fill",
  ai_step: "ai",
};

type Obj = Record<string, unknown>;
const isObj = (x: unknown): x is Obj => typeof x === "object" && x !== null && !Array.isArray(x);
const list = (x: unknown): unknown[] => (Array.isArray(x) ? x : []);
const str = (x: unknown): string | undefined => (typeof x === "string" ? x : undefined);

// ["A", "B", "C"] -> "A, B or C"
function either(labels: string[]): string {
  return labels.length < 2 ? labels.join("") : `${labels.slice(0, -1).join(", ")} or ${labels[labels.length - 1]}`;
}

const startsWith = (path: Path, prefix: Path) => prefix.every((p, i) => path[i] === p);

// `open` names the folded check arrows (by edge id) to draw with their checks listed.
export function toDiagram(value: unknown, problems: Problem[], open: ReadonlySet<string> = new Set()): Diagram {
  const nodes: DNode[] = [];
  const edges: DEdge[] = [];
  if (!isObj(value)) return { nodes, edges };

  const errors = problems.filter((p) => p.level === "error");
  // A problem on a block's own fields marks its box; one inside an arrow or option marks that arrow.
  const boxError = (i: number) =>
    errors.some((p) => startsWith(p.path, ["blocks", i]) && p.path[2] !== "arrows" && p.path[2] !== "options");
  const arrowError = (path: Path) => errors.some((p) => startsWith(p.path, path));

  const blocks = list(value.blocks);
  const nodeOf = new Map<string, string>(); // block id -> node id; the first block wins a duplicate id
  blocks.forEach((b, i) => {
    const id = isObj(b) ? str(b.id) : undefined;
    if (id !== undefined && !nodeOf.has(id)) nodeOf.set(id, `b${i}`);
  });

  // Arrows to an id that doesn't exist end at a red box saying so.
  const target = (to: string): string => {
    const found = nodeOf.get(to);
    if (found) return found;
    const ghost = `missing:${to}`;
    if (!nodes.some((n) => n.id === ghost)) nodes.push({ id: ghost, kind: "missing", text: `Missing: ${to}`, error: true });
    return ghost;
  };

  nodes.push({ id: "start", kind: "start", text: str(value.title) ?? "Untitled process" });
  const start = str(value.start);
  if (start !== undefined) edges.push({ id: "start->", from: "start", to: target(start), path: ["start"], error: arrowError(["start"]) });

  blocks.forEach((b, i) => {
    const node = `b${i}`;
    if (!isObj(b)) {
      nodes.push({ id: node, kind: "unknown", text: "Not a block", block: i, error: true });
      return;
    }
    const type = str(b.type);
    const known = type !== undefined && BLOCK_TYPES.includes(type as BlockType);
    const name = known ? TYPE_NAME[type as BlockType] : type ?? "No type";
    const title = str(b.title) ?? str(b.id) ?? "(no title)";
    const faded = problems.some((p) => p.level === "warning" && p.path.length === 2 && p.path[1] === i);

    if (type === "question") {
      // Options that go to the same block share one arrow: "State funds or Foundation".
      const groups = new Map<string, { labels: string[]; first: number; paths: Path[] }>();
      list(b.options).forEach((o, j) => {
        const to = isObj(o) ? str(o.to) : undefined;
        if (to === undefined) return;
        const g = groups.get(to) ?? { labels: [], first: j, paths: [] };
        g.labels.push(str((o as Obj).label) ?? "(no label)");
        g.paths.push(["blocks", i, "options", j]);
        groups.set(to, g);
      });
      for (const [to, g] of groups) {
        edges.push({
          id: `${node}:o${g.first}`,
          from: node,
          to: target(to),
          label: either(g.labels),
          path: g.paths[0],
          error: g.paths.some(arrowError),
        });
      }
    } else {
      const arrows = list(b.arrows);
      // Checks (arrows with a formula) that go to the same block are one arrow, "9 checks", that
      // lists them when it's open. A form's checks mostly lead to one "fix this" block, and an
      // arrow each buries the diagram. Branches elsewhere and "otherwise" keep their own.
      const checksTo = new Map<string, number[]>();
      arrows.forEach((a, j) => {
        const to = isObj(a) ? str(a.to) : undefined;
        if (to !== undefined && str((a as Obj).when) !== undefined) checksTo.set(to, [...(checksTo.get(to) ?? []), j]);
      });
      arrows.forEach((a, j) => {
        const to = isObj(a) ? str(a.to) : undefined;
        if (to === undefined) return;
        const path: Path = ["blocks", i, "arrows", j];
        const when = str((a as Obj).when);
        const label = str((a as Obj).label);
        const folded = when === undefined ? [] : checksTo.get(to)!;
        if (folded.length > 1) {
          if (folded[0] !== j) return; // drawn once, where the first of them is
          const id = `${node}:checks:${to}`;
          const checks = folded.map((k): Check => {
            const at: Path = ["blocks", i, "arrows", k];
            const x = arrows[k] as Obj;
            return { label: str(x.label) ?? "(no label)", formula: str(x.when)!, path: at, error: arrowError(at) };
          });
          edges.push({ id, from: node, to: target(to), label: `${checks.length} checks`, path, error: checks.some((c) => c.error), checks, open: open.has(id) });
          return;
        }
        const only = arrows.length === 1 && when === undefined && label === undefined;
        const otherwise = j === arrows.length - 1 && when === undefined && label === undefined;
        edges.push({
          id: `${node}:a${j}`,
          from: node,
          to: target(to),
          label: only ? undefined : otherwise ? "otherwise" : label ?? "(no label)",
          formula: when,
          path,
          error: arrowError(path),
        });
      });
    }

    const end = type !== "question" && list(b.arrows).length === 0;
    nodes.push({
      id: node,
      kind: known ? KIND[type as BlockType] : "unknown",
      text: `${name}: ${title}`,
      block: i,
      end,
      faded,
      error: !known || boxError(i),
    });
  });

  // Keep the blocks in their JSON order, ahead of any missing-target boxes, so the layout follows it.
  nodes.sort((a, b) => rank(a) - rank(b));
  return { nodes, edges };
}

function rank(n: DNode): number {
  if (n.kind === "start") return -1;
  if (n.kind === "missing") return 1e9;
  return n.block ?? 0;
}
