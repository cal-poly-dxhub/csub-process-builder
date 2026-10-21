import { describe, expect, test } from "vitest";
import hospitality from "../examples/hospitality.json";
import studentHire from "../examples/student-hire.json";
import { check } from "../src/check.ts";
import { layout, roughMeasure } from "../src/layout.ts";
import { toDiagram } from "../src/model.ts";
import { read } from "../src/read.ts";

const diagram = (p: unknown) => toDiagram(p, check(p));
const copy = <T>(x: T): T => JSON.parse(JSON.stringify(x));

// Student hire with two more checks to "Too many hours", one after a branch elsewhere.
function withChecks() {
  const p = copy(studentHire);
  const arrows = (p.blocks[7] as { arrows: Record<string, string>[] }).arrows;
  arrows.splice(1, 0, { to: "too_many_hours", when: "hours_per_week > 30", label: "over 30 hours" });
  arrows.splice(3, 0, { to: "too_many_hours", when: "hours_per_week > 40", label: "over 40 hours" });
  return p;
}

describe("model", () => {
  test("a box per block, shown as Type: Title, plus the title oval", () => {
    const d = diagram(studentHire);
    expect(d.nodes[0]).toMatchObject({ id: "start", kind: "start", text: "Hire a student assistant" });
    expect(d.nodes.slice(1).map((n) => n.text)).toEqual([
      "Question: New or continuing",
      "File: Form 105",
      "File: Form 108",
      "Question: Funding",
      "Card: Signing order A",
      "Card: Signing order B",
      "Question: Fill it in together?",
      "Fields: Department's part",
      "Info: Too many hours",
      "Info: Dates out of order",
      "Fill form: Fill Form 105",
      "Fill form: Fill Form 108",
      "Info: Done",
      "Info: Done, blank form",
    ]);
  });

  test("options to the same block share one arrow", () => {
    const funding = diagram(studentHire).edges.filter((e) => e.from === "b3");
    expect(funding.map((e) => [e.label, e.to])).toEqual([
      ["State funds or Foundation", "b4"],
      ["A grant", "b5"],
    ]);
  });

  test("conditional arrows carry label and formula; the last says otherwise; a lone arrow says nothing", () => {
    const d = diagram(studentHire);
    expect(d.edges.filter((e) => e.from === "b7").map((e) => [e.label, e.formula])).toEqual([
      ["over 20 hours", "hours_per_week > max_hours"],
      ["ends before it starts", "end_date <= start_date"],
      ["new student", "kind == 'new'"],
      ["otherwise", undefined],
    ]);
    expect(d.edges.find((e) => e.from === "b1")).toMatchObject({ to: "b3", label: undefined, formula: undefined });
  });

  test("checks to the same block fold into one arrow; branches elsewhere and otherwise keep their own", () => {
    const d = diagram(withChecks());
    expect(d.edges.filter((e) => e.from === "b7").map((e) => [e.label, e.to])).toEqual([
      ["3 checks", "b8"],
      ["ends before it starts", "b9"],
      ["new student", "b10"],
      ["otherwise", "b11"],
    ]);
    const folded = d.edges.find((e) => e.checks)!;
    expect(folded).toMatchObject({ id: "b7:checks:too_many_hours", open: false, error: false, path: ["blocks", 7, "arrows", 0] });
    expect(folded.formula).toBeUndefined();
    expect(folded.checks!.map((c) => [c.label, c.formula, c.path.join(".")])).toEqual([
      ["over 20 hours", "hours_per_week > max_hours", "blocks.7.arrows.0"],
      ["over 30 hours", "hours_per_week > 30", "blocks.7.arrows.1"],
      ["over 40 hours", "hours_per_week > 40", "blocks.7.arrows.3"],
    ]);
  });

  test("an opened check arrow is marked open; a broken check marks it and itself", () => {
    const p = withChecks();
    (p.blocks[7] as { arrows: { when?: string }[] }).arrows[3].when = "hours_per_week >";
    const folded = toDiagram(p, check(p), new Set(["b7:checks:too_many_hours"])).edges.find((e) => e.checks)!;
    expect(folded.open).toBe(true);
    expect(folded.error).toBe(true);
    expect(folded.checks!.map((c) => c.error)).toEqual([false, false, true]);
  });

  test("blocks with no arrows are ends", () => {
    const ends = diagram(hospitality).nodes.filter((n) => n.end).map((n) => n.text);
    expect(ends).toEqual(["Info: Done", "Link: Hospitality policy"]);
  });

  test("mistakes are drawn where they are", () => {
    const p = copy(hospitality);
    (p.blocks[6] as { arrows: { to: string }[] }).arrows[0].to = "draft_purpse"; // a typo
    (p.blocks[1] as { type: string }).type = "message";
    const d = diagram(p);
    expect(d.nodes.find((n) => n.kind === "missing")).toMatchObject({ text: "Missing: draft_purpse", error: true });
    expect(d.edges.find((e) => e.from === "b6")).toMatchObject({ to: "missing:draft_purpse", error: true });
    expect(d.nodes.find((n) => n.block === 1)).toMatchObject({ kind: "unknown", text: "message: Not allowed", error: true });
    expect(d.nodes.filter((n) => n.faded)).toEqual([]);
  });

  test("a block nothing leads to is faded", () => {
    const p = copy(hospitality);
    (p.blocks[5] as { arrows: { to: string }[] }).arrows[0].to = "draft_purpose"; // skips the exception step
    expect(diagram(p).nodes.filter((n) => n.faded).map((n) => n.text)).toEqual(["Info: Exception needed"]);
  });
});

describe("read", () => {
  test("knows where every block is in the text", () => {
    const text = JSON.stringify(hospitality, null, 2);
    const r = read(text);
    expect(r.syntax).toEqual([]);
    expect(r.blocks).toHaveLength(hospitality.blocks.length);
    expect(JSON.parse(text.slice(r.blocks[2].from, r.blocks[2].to))).toEqual(hospitality.blocks[2]);
    expect(text.slice(r.rangeOf(["blocks", 2, "arrows", 0, "label"]).from, r.rangeOf(["blocks", 2, "arrows", 0, "label"]).to)).toBe('"alcohol on state funds"');
  });

  test("broken JSON is reported, not thrown", () => {
    const r = read('{ "id": "x" "title": "y" }');
    expect(r.value).toBeUndefined();
    expect(r.syntax.map((s) => s.message)).toContain("Comma expected");
  });
});

describe("layout", () => {
  for (const [name, p] of [["student hire", studentHire], ["hospitality", hospitality]] as const) {
    test(`${name}: every box placed, no two overlapping, every arrow routed`, async () => {
      const placed = await layout(diagram(p), roughMeasure);
      for (const n of placed.nodes) expect(Number.isFinite(n.x) && Number.isFinite(n.y)).toBe(true);
      for (const [i, a] of placed.nodes.entries()) {
        for (const b of placed.nodes.slice(i + 1)) {
          const apart = a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y;
          expect(apart, `${a.text} overlaps ${b.text}`).toBe(true);
        }
      }
      for (const e of placed.edges) expect(e.points.length, e.id).toBeGreaterThanOrEqual(2);
      for (const e of placed.edges.filter((x) => x.label)) expect(e.box, e.id).toBeDefined();
    });
  }

  test("an open check arrow lists every check under its label, in a bigger box", async () => {
    const p = withChecks();
    const closed = (await layout(diagram(p), roughMeasure)).edges.find((e) => e.checks)!;
    const open = (await layout(toDiagram(p, check(p), new Set(["b7:checks:too_many_hours"])), roughMeasure)).edges.find((e) => e.checks)!;
    expect(closed.labelLines).toEqual(["3 checks"]);
    expect(closed.checkLines).toBeUndefined();
    expect(open.labelLines).toEqual(["3 checks"]);
    expect(open.checkLines!.map((c) => c.labelLines.join(" "))).toEqual(["over 20 hours", "over 30 hours", "over 40 hours"]);
    expect(open.box!.height).toBeGreaterThan(closed.box!.height * 3);
  });
});
