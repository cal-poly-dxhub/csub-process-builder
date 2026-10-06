// Step 2: find everything wrong with a process. Never stops at the first problem.
//
// Each block is checked against the schema for its own type, so a mistake in a question reads
// as a question's mistake. Then the rules the schema can't express (README.md).

import Ajv2020, { type ErrorObject, type ValidateFunction } from "ajv/dist/2020";
import schema from "../process.schema.json";
import { ASK, BLOCK_TYPES, TYPE_NAME, type BlockType, type Path } from "./types";

export interface Problem {
  message: string;
  path: Path;
  level: "error" | "warning";
}

// "uri" is declared for the builder's sake; the link rule below checks it in plain words.
const ajv = new Ajv2020({ allErrors: true, strict: true, formats: { uri: true } });
ajv.addSchema(schema);
const ID = "process.schema.json";
const validateProcess = ajv.getSchema(ID) as ValidateFunction;
const validateBlock = Object.fromEntries(
  BLOCK_TYPES.map((t) => [t, ajv.getSchema(`${ID}#/$defs/${t}`) as ValidateFunction]),
) as Record<BlockType, ValidateFunction>;

const NAME = /^[a-z][a-z0-9_]*$/;

function webAddress(url: string): boolean {
  try {
    const u = new URL(url);
    return (u.protocol === "https:" || u.protocol === "http:") && u.hostname.includes(".");
  } catch {
    return false;
  }
}

type Obj = Record<string, unknown>;
const isObj = (x: unknown): x is Obj => typeof x === "object" && x !== null && !Array.isArray(x);
const list = (x: unknown): unknown[] => (Array.isArray(x) ? x : []);
const str = (x: unknown): string | undefined => (typeof x === "string" ? x : undefined);

function pathOf(instancePath: string): Path {
  return instancePath
    .split("/")
    .slice(1)
    .map((p) => (/^\d+$/.test(p) ? Number(p) : p.replace(/~1/g, "/").replace(/~0/g, "~")));
}

// What sits at the end of a path: ["arrows", 0] is an arrow. `what` is the thing being checked.
const PART: Record<string, string> = {
  arrows: "an arrow",
  options: "an option",
  fields: "a field",
  rows: "a row",
  map: "a map entry",
};
function thing(path: Path, what: string): string {
  const parent = path[path.length - 2];
  return typeof path[path.length - 1] === "number" && typeof parent === "string" ? PART[parent] ?? what : what;
}

// One schema error in plain words.
function say(e: ErrorObject, what: string): Problem {
  const path = pathOf(e.instancePath);
  const p = e.params as Record<string, unknown>;
  switch (e.keyword) {
    case "required":
      return { message: `Missing "${p.missingProperty}"`, path: [...path, String(p.missingProperty)], level: "error" };
    case "additionalProperties":
      return {
        message: `"${p.additionalProperty}" isn't part of ${thing(path, what)}`,
        path: [...path, String(p.additionalProperty)],
        level: "error",
      };
    case "enum":
      return { message: `Must be one of: ${(p.allowedValues as string[]).join(", ")}`, path, level: "error" };
    case "type":
      return { message: `Should be ${p.type === "array" ? "a list" : `a ${p.type}`}`, path, level: "error" };
    default:
      return { message: e.message ?? "Doesn't match the format", path, level: "error" };
  }
}

export function check(value: unknown): Problem[] {
  const problems: Problem[] = [];
  const error = (message: string, path: Path) => problems.push({ message, path, level: "error" });

  if (!isObj(value)) {
    error("A process is an object: { \"id\", \"title\", \"start\", \"blocks\" }", []);
    return problems;
  }

  // The process itself. Errors inside blocks are left to the per-block check below.
  if (!validateProcess(value)) {
    for (const e of validateProcess.errors ?? []) {
      if (/^\/blocks\/\d+/.test(e.instancePath)) continue;
      problems.push(say(e, "a process"));
    }
  }

  const blocks = list(value.blocks);
  const ids = new Map<string, number>();
  const typeOf = new Map<string, string>();

  // Ids first, whatever else is wrong with a block, so arrows to it still count as arriving.
  blocks.forEach((b, i) => {
    const id = isObj(b) ? str(b.id) : undefined;
    if (id === undefined) return;
    if (!NAME.test(id)) error("Ids are lowercase letters, digits and underscores, like form_105", ["blocks", i, "id"]);
    if (ids.has(id)) error(`Another block already has the id "${id}"`, ["blocks", i, "id"]);
    else {
      ids.set(id, i);
      typeOf.set(id, str((b as Obj).type) ?? "");
    }
  });

  blocks.forEach((b, i) => {
    const at: Path = ["blocks", i];
    if (!isObj(b)) return error("A block is an object", at);
    const type = str(b.type);
    if (!type) return error('Missing "type"', [...at, "type"]);
    if (!BLOCK_TYPES.includes(type as BlockType)) {
      return error(`Unknown block type "${type}". Use one of: ${BLOCK_TYPES.join(", ")}`, [...at, "type"]);
    }
    const validate = validateBlock[type as BlockType];
    if (!validate(b)) {
      for (const e of validate.errors ?? []) {
        const p = say(e, `a ${TYPE_NAME[type as BlockType].toLowerCase()} block`);
        problems.push({ ...p, path: [...at, ...p.path] });
      }
    }
  });

  const start = str(value.start);
  if (start !== undefined && !ids.has(start)) error(`Starts at "${start}", which isn't a block`, ["start"]);

  const goesTo = (to: unknown, path: Path) => {
    const id = str(to);
    if (id !== undefined && !ids.has(id)) error(`Goes to "${id}", which isn't a block`, path);
  };

  // Every answer's name: a question's id, or a field's name.
  const names = new Map<string, Path>();
  blocks.forEach((b, i) => {
    if (isObj(b) && b.type === "question" && str(b.id)) names.set(str(b.id)!, ["blocks", i, "id"]);
  });

  blocks.forEach((b, i) => {
    if (!isObj(b)) return;
    const at: Path = ["blocks", i];
    const type = str(b.type) as BlockType | undefined;
    if (!type || !BLOCK_TYPES.includes(type)) return;
    const arrows = list(b.arrows);

    if (type === "question") {
      const options = list(b.options);
      if (Array.isArray(b.options) && options.length < 2) error("A question needs two or more options", [...at, "options"]);
      const seen = new Set<string>();
      options.forEach((o, j) => {
        if (!isObj(o)) return;
        goesTo(o.to, [...at, "options", j, "to"]);
        const v = str(o.value);
        if (v !== undefined && seen.has(v)) error(`Another option already has the value "${v}"`, [...at, "options", j, "value"]);
        if (v !== undefined) seen.add(v);
      });
    }

    if (type === "fields") {
      list(b.fields).forEach((f, j) => {
        if (!isObj(f)) return;
        const fp: Path = [...at, "fields", j];
        const name = str(f.name);
        if (name !== undefined) {
          if (!NAME.test(name)) error("Names are lowercase letters, digits and underscores, like start_date", [...fp, "name"]);
          if (names.has(name)) error(`"${name}" is already an answer's name`, [...fp, "name"]);
          else names.set(name, [...fp, "name"]);
        }
        const options = list(f.options);
        if (f.type === "choice") {
          if (options.length < 2) error("A choice needs two or more options", Array.isArray(f.options) ? [...fp, "options"] : fp);
          const seen = new Set<string>();
          options.forEach((o, k) => {
            const v = isObj(o) ? str(o.value) : undefined;
            if (v !== undefined && seen.has(v)) error(`Another option already has the value "${v}"`, [...fp, "options", k, "value"]);
            if (v !== undefined) seen.add(v);
          });
        } else if (f.options !== undefined) {
          error("Only a choice field has options", [...fp, "options"]);
        }
      });
    }

    // Arrows: all but the last have a when and a label; the last has neither.
    arrows.forEach((a, j) => {
      if (!isObj(a)) return;
      const ap: Path = [...at, "arrows", j];
      goesTo(a.to, [...ap, "to"]);
      const last = j === arrows.length - 1;
      if (last && (a.when !== undefined || a.label !== undefined)) {
        error(
          arrows.length === 1
            ? 'A single arrow is just "next": leave out when and label'
            : "The last arrow is the otherwise: leave out when and label",
          ap,
        );
      } else if (!last && a.when === undefined) {
        error("Every arrow but the last needs a when (its formula) and a label", ap);
      } else if (!last && a.label === undefined) {
        error("An arrow with a when needs a label, the words drawn on the line", ap);
      }
    });

    // Only Show blocks can end a process.
    if ((type === "fields" || type === "ai_step") && Array.isArray(b.arrows) && arrows.length === 0) {
      error(`A ${TYPE_NAME[type].toLowerCase()} block needs an arrow; only Show blocks can end a process`, [...at, "arrows"]);
    }

    if (type === "link" && typeof b.url === "string" && !webAddress(b.url)) {
      error("A link needs a full web address, starting with https://", [...at, "url"]);
    }

    if (type === "ai_step") {
      if (arrows.length > 1) error("An AI step has exactly one arrow", [...at, "arrows"]);
      const to = isObj(arrows[0]) ? str(arrows[0].to) : undefined;
      const target = to !== undefined ? typeOf.get(to) : undefined;
      if (target !== undefined && !ASK.includes(target as BlockType)) {
        error("An AI step's arrow points at a question or fields block, which shows its result to confirm", [...at, "arrows", 0, "to"]);
      }
    }
  });

  // An AI step only sees answers that exist.
  blocks.forEach((b, i) => {
    if (!isObj(b) || b.type !== "ai_step") return;
    list(b.inputs).forEach((n, j) => {
      const name = str(n);
      if (name !== undefined && !names.has(name)) error(`No answer is named "${name}"`, ["blocks", i, "inputs", j]);
    });
  });

  // Every block can be reached from the start.
  if (start !== undefined && ids.has(start)) {
    const reached = new Set<number>();
    const queue = [ids.get(start)!];
    while (queue.length) {
      const i = queue.shift()!;
      if (reached.has(i)) continue;
      reached.add(i);
      const b = blocks[i];
      if (!isObj(b)) continue;
      for (const x of [...list(b.options), ...list(b.arrows)]) {
        const to = isObj(x) ? str(x.to) : undefined;
        if (to !== undefined && ids.has(to)) queue.push(ids.get(to)!);
      }
    }
    blocks.forEach((b, i) => {
      if (!reached.has(i) && isObj(b)) problems.push({ message: "Nothing leads here from the start", path: ["blocks", i], level: "warning" });
    });
  }

  return problems;
}
