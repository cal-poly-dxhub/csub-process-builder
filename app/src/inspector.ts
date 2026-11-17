// The block editor: click a box on the diagram and every piece of its text a person reads can be
// changed here, the title oval for the process's own. Each change goes straight into the page (its
// JSON), so the diagram redraws; closing it saves a new version (main.ts). Ids, types, formulas and
// documents show but can't be changed here: one wrong character in a formula can quietly change
// which path people take.

import type { Problem } from "./check.ts";
import { TYPE_NAME, type BlockType, type Path } from "./types.ts";
import { el } from "./ui.ts";

export type Target = { kind: "process" } | { kind: "block"; id: string };

export interface InspectorHandlers {
  change(path: Path, value: string | undefined): void; // undefined takes an optional text out
  close(): void;
}

type Obj = Record<string, unknown>;
const isObj = (x: unknown): x is Obj => typeof x === "object" && x !== null && !Array.isArray(x);
const list = (x: unknown): unknown[] => (Array.isArray(x) ? x : []);
const str = (x: unknown): string => (typeof x === "string" ? x : "");
const startsWith = (path: Path, prefix: Path) => prefix.every((p, i) => path[i] === p);

const blocksOf = (process: unknown) => (isObj(process) ? list(process.blocks) : []);

export function blockIndex(process: unknown, id: string): number {
  return blocksOf(process).findIndex((b) => isObj(b) && b.id === id);
}

// "Funding source", or the id when there's no such block.
function nameOf(process: unknown, id: string): string {
  const b = blocksOf(process).find((x) => isObj(x) && x.id === id);
  return isObj(b) && str(b.title) ? str(b.title) : id;
}

interface Input {
  label: string;
  path: Path;
  value: string;
  long?: boolean;
  optional?: boolean; // emptied, it's taken out of the JSON
  hint?: string | Node;
}

function input(f: Input, on: InspectorHandlers, locked: boolean): HTMLElement {
  const box = f.long ? el("textarea", { rows: 3 }) : el("input", { type: "text" });
  box.value = f.value;
  box.disabled = locked;
  box.dataset.path = JSON.stringify(f.path);
  box.addEventListener("input", () => on.change(f.path, f.optional && !box.value.trim() ? undefined : box.value));
  return el("label", { class: "insp-field" }, el("span", { class: "insp-label" }, f.label, f.optional ? el("span", { class: "insp-opt" }, " optional") : null), box, f.hint ? el("span", { class: "insp-hint" }, f.hint) : null);
}

const section = (title: string, ...kids: (Node | null)[]) => el("section", { class: "insp-section" }, el("h3", {}, title), ...kids);
const code = (text: string) => el("code", {}, text);

// The arrows out of a Show, Fields or AI step block: each one's label, where it goes, and when.
function arrows(process: unknown, b: Obj, base: Path, on: InspectorHandlers, locked: boolean): HTMLElement | null {
  const all = list(b.arrows).filter(isObj);
  if (!all.length) return null;
  return section(
    all.length === 1 ? "Next" : "Where it goes next",
    ...all.map((a, j) => {
      const when = str(a.when);
      const last = j === all.length - 1 && all.length > 1;
      const hint = el("span", {}, `To "${nameOf(process, str(a.to))}"`, when ? [", when ", code(when)] : last ? ", otherwise" : null);
      return input({ label: all.length === 1 ? "Arrow label" : `Arrow ${j + 1} label`, path: [...base, "arrows", j, "label"], value: str(a.label), optional: true, hint }, on, locked);
    }),
  );
}

function blockParts(process: unknown, b: Obj, i: number, on: InspectorHandlers, locked: boolean): (HTMLElement | null)[] {
  const base: Path = ["blocks", i];
  const type = str(b.type);
  const parts: (HTMLElement | null)[] = [];
  const text = [input({ label: "Title", path: [...base, "title"], value: str(b.title) }, on, locked)];
  if (type === "ai_step") text.push(input({ label: "Instructions for the AI", path: [...base, "instructions"], value: str(b.instructions), long: true }, on, locked));
  else text.push(input({ label: "Text", path: [...base, "text"], value: str(b.text), long: true }, on, locked));
  if (type === "question" || type === "fields") text.push(input({ label: "Help", path: [...base, "help"], value: str(b.help), long: true, optional: true }, on, locked));
  parts.push(section("Text", ...text));

  if (type === "question") {
    parts.push(
      section(
        "Answers",
        ...list(b.options)
          .filter(isObj)
          .map((o, j) => input({ label: `Answer ${j + 1}`, path: [...base, "options", j, "label"], value: str(o.label), hint: el("span", {}, "Value ", code(str(o.value)), `, goes to "${nameOf(process, str(o.to))}"`) }, on, locked)),
      ),
    );
  }
  if (type === "fields") {
    parts.push(
      section(
        "Fields",
        ...list(b.fields)
          .filter(isObj)
          .map((f, j) => {
            const at: Path = [...base, "fields", j];
            const choices = list(f.options).filter(isObj);
            return el(
              "div",
              { class: "insp-group" },
              el("p", { class: "insp-meta" }, code(str(f.name)), ` ${str(f.type)}${f.required === false ? ", optional" : ""}`),
              input({ label: "Label", path: [...at, "label"], value: str(f.label) }, on, locked),
              input({ label: "Help", path: [...at, "help"], value: str(f.help), long: true, optional: true }, on, locked),
              choices.map((o, k) => input({ label: `Choice ${k + 1}`, path: [...at, "options", k, "label"], value: str(o.label), hint: el("span", {}, "Value ", code(str(o.value))) }, on, locked)),
            );
          }),
      ),
    );
  }
  if (type === "card") {
    const rows = list(b.rows).filter(isObj);
    const yours = typeof b.yours === "number" ? b.yours : rows.length;
    parts.push(
      section(
        "Who does what, in order",
        el("p", { class: "insp-note" }, `The person's part is the first ${yours} of ${rows.length}.`),
        ...rows.map((r, j) =>
          el(
            "div",
            { class: "insp-pair" },
            input({ label: `${j + 1}. Who`, path: [...base, "rows", j, "who"], value: str(r.who) }, on, locked),
            input({ label: "What", path: [...base, "rows", j, "what"], value: str(r.what) }, on, locked),
          ),
        ),
      ),
    );
  }
  if (type === "link") parts.push(section("Link", input({ label: "Web address", path: [...base, "url"], value: str(b.url) }, on, locked)));
  if (type === "file" || type === "fill_form") parts.push(section("Document", el("p", { class: "insp-note" }, code(str(b.file)))));
  if (type === "ai_step") parts.push(section("Reads", el("p", { class: "insp-note" }, list(b.inputs).map(str).join(", ") || "Nothing")));
  if (type !== "question") parts.push(arrows(process, b, base, on, locked));
  return parts;
}

function processParts(process: Obj, on: InspectorHandlers, locked: boolean): HTMLElement[] {
  const examples = list(process.examples).map(str);
  return [
    section(
      "Text",
      input({ label: "Title", path: ["title"], value: str(process.title) }, on, locked),
      input({ label: "Description", path: ["description"], value: str(process.description), long: true }, on, locked),
    ),
    section(
      "What people might say",
      el("p", { class: "insp-note" }, "How someone might ask for this process, in their own words."),
      ...examples.map((x, j) => input({ label: `Example ${j + 1}`, path: ["examples", j], value: x }, on, locked)),
    ),
  ];
}

export function problemsFor(problems: Problem[], target: Target, index: number): Problem[] {
  return problems.filter((p) => (target.kind === "process" ? p.path[0] !== "blocks" : startsWith(p.path, ["blocks", index])));
}

export function problemList(problems: Problem[]): HTMLElement {
  return el(
    "div",
    { class: "insp-problems" },
    problems.length ? el("ul", {}, problems.map((p) => el("li", { class: p.level }, p.message))) : null,
  );
}

// Draws the editor for the target. False when the target isn't in the page any more.
export function renderInspector(root: HTMLElement, process: unknown, target: Target, problems: Problem[], on: InspectorHandlers, locked: boolean): boolean {
  let kind = "Process";
  let parts: (HTMLElement | null)[];
  let index = -1;
  if (target.kind === "process") {
    if (!isObj(process)) return false;
    parts = processParts(process, on, locked);
  } else {
    index = blockIndex(process, target.id);
    const b = blocksOf(process)[index];
    if (!isObj(b)) return false;
    kind = TYPE_NAME[str(b.type) as BlockType] ?? "Block";
    parts = blockParts(process, b, index, on, locked);
  }
  root.replaceChildren(
    el(
      "header",
      { class: "insp-head" },
      el("span", { class: "insp-kind" }, kind),
      el("button", { type: "button", class: "insp-close", title: "Close (Esc)", onclick: () => on.close() }, "Close"),
    ),
    problemList(problemsFor(problems, target, index)),
    el("div", { class: "insp-body" }, ...parts),
    el("p", { class: "insp-foot" }, locked ? "The Process Assistant is editing; wait for it to finish." : "Changes show on the diagram right away and are saved when you close this."),
  );
  return true;
}
