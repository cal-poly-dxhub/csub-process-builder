// Run details, under the editor while running: the facts the process carries, the answers the
// program reads right now, and the notebook those answers are built from.

import type { Line, Run } from "./engine.ts";
import { el, written } from "./ui.ts";

type Obj = Record<string, unknown>;
const isObj = (x: unknown): x is Obj => typeof x === "object" && x !== null && !Array.isArray(x);
const list = (x: unknown): unknown[] => (Array.isArray(x) ? x : []);

export function renderDetails(root: HTMLElement, process: unknown, r: Run, notebook: Line[]): void {
  root.replaceChildren(
    el("section", {}, el("h3", {}, "Facts"), facts(process)),
    el("section", {}, el("h3", {}, "Answers now"), answers(r)),
    el("section", {}, el("h3", {}, "Notebook"), lines(r, notebook)),
  );
}

function facts(process: unknown): HTMLElement {
  const all = isObj(process) ? list(process.facts).filter(isObj) : [];
  if (!all.length) return el("p", { class: "muted" }, "None");
  return el(
    "div",
    {},
    all.map((f) => {
      if (!Array.isArray(f.keys)) return el("p", { class: "fact" }, el("code", {}, String(f.name)), " = ", written(f.value));
      const rows = list(f.rows).filter(isObj);
      // Two keys read best as a grid: the first key down the side, the second across the top.
      if (f.keys.length === 2) {
        const across = [...new Set(rows.map((r) => String(list(r.match)[1])))];
        const down = [...new Set(rows.map((r) => String(list(r.match)[0])))];
        const at = (a: string, b: string) => rows.find((r) => list(r.match)[0] === a && list(r.match)[1] === b)?.value;
        return el(
          "div",
          { class: "fact" },
          el("code", {}, `${f.name}[${f.keys.join("][")}]`),
          el(
            "table",
            {},
            el("tr", {}, el("th", {}, ""), across.map((b) => el("th", {}, b))),
            down.map((a) => el("tr", {}, el("th", {}, a), across.map((b) => el("td", {}, written(at(a, b) ?? ""))))),
          ),
        );
      }
      return el(
        "div",
        { class: "fact" },
        el("code", {}, `${f.name}[${list(f.keys).join("][")}]`),
        el("ul", {}, rows.map((r) => el("li", {}, `${list(r.match).join(", ")} → ${written(r.value)}`))),
      );
    }),
  );
}

function answers(r: Run): HTMLElement {
  const names = Object.keys(r.answers);
  const drafts = Object.keys(r.drafts);
  return el(
    "div",
    {},
    names.length
      ? el("table", { class: "answers-now" }, names.map((n) => el("tr", {}, el("th", {}, n), el("td", {}, written(r.answers[n])))))
      : el("p", { class: "muted" }, "Nothing answered yet"),
    drafts.length
      ? el(
          "div",
          { class: "drafts" },
          el("p", { class: "muted" }, "Drafts, until the person confirms. No formula reads these."),
          el("table", {}, drafts.map((n) => el("tr", {}, el("th", {}, n), el("td", {}, written(r.drafts[n]))))),
        )
      : null,
  );
}

function lines(r: Run, notebook: Line[]): HTMLElement {
  if (!notebook.length) return el("p", { class: "muted" }, "Empty");
  return el(
    "div",
    {},
    el(
      "ol",
      { class: "notebook" },
      notebook.map((l, i) =>
        el(
          "li",
          { class: i < r.used ? "" : "unused" },
          el("code", {}, l.block),
          " → ",
          "answer" in l ? written(l.answer) : "draft" in l ? el("span", { class: "draft" }, `draft ${written(l.draft)}`) : el("span", { class: "draft" }, "failed"),
        ),
      ),
    ),
    r.used < notebook.length ? el("p", { class: "muted" }, "Gray lines no longer fit after the edit. They're dropped when you answer.") : null,
  );
}
