// Formulas read only what a run has collected on its way: the questions it asked and the fields it
// filled in. One that reads anything else stops the run there ("hasn't been answered on this
// path"). So the checker walks every way through the process, as a run would, knowing which
// option each question took and which fields were filled in, and reports an arrow whose formula
// can read an answer that isn't there.
//
// Testing the way first is fine: where prior is 'new', prior == 'back' && last_period == '' is
// false without reading last_period. So is an earlier arrow that takes that way elsewhere.

import { serialize, type ASTNode, type Environment } from "@marcbachmann/cel-js";
import { BLANK_IS_EMPTY, fieldsOf } from "./engine.ts";
import { answersOf, factValues, problemWith } from "./formula.ts";
import type { Path } from "./types.ts";

type Obj = Record<string, unknown>;
const isObj = (x: unknown): x is Obj => typeof x === "object" && x !== null && !Array.isArray(x);
const list = (x: unknown): unknown[] => (Array.isArray(x) ? x : []);
const str = (x: unknown): string | undefined => (typeof x === "string" ? x : undefined);

// Enough for any real process; past it, what was found so far is still right.
const MAX_WAYS = 5000;

// One way through, as far as a block.
interface Way {
  at: string;
  picks: Map<string, string>; // each question asked on the way, and the value it took, in order
  filled: Set<string>; // fields filled in on the way
  blankable: Set<string>; // optional numbers and files on the way, which a blank leaves with no value
}

// What a formula, or a part of it, comes out as on one way: a value known here (a question's pick,
// a fact, a literal), some value that depends on what was typed, or a stop for want of an answer,
// for sure or only for some typed values ("maybe").
type Out = { k: "known"; v: unknown } | { k: "some" } | { k: "maybe"; name: string } | { k: "stops"; name: string };
const SOME: Out = { k: "some" };

export function unansweredReads(process: unknown, env: Environment): { message: string; path: Path }[] {
  if (!isObj(process)) return [];
  const blocks = list(process.blocks);
  const where = new Map<string, number>();
  blocks.forEach((b, i) => {
    const id = isObj(b) ? str(b.id) : undefined;
    if (id !== undefined && !where.has(id)) where.set(id, i);
  });
  const start = str(process.start);
  if (start === undefined || !where.has(start)) return [];

  const answers = answersOf(process);
  const facts = factValues(process);
  const fieldType = new Map<string, string>();
  for (const b of blocks) if (isObj(b) && b.type === "fields") for (const f of fieldsOf(b)) fieldType.set(f.name, f.type);

  const parsed = new Map<string, ASTNode | undefined>();
  const parse = (formula: string) => {
    if (!parsed.has(formula)) parsed.set(formula, problemWith(env, formula) ? undefined : env.parse(formula).ast);
    return parsed.get(formula);
  };

  const lookup = (name: string, way: Way): Out => {
    if (answers.has(name)) {
      if (way.picks.has(name)) return { k: "known", v: way.picks.get(name) };
      if (way.filled.has(name)) return SOME;
      return way.blankable.has(name) ? { k: "maybe", name } : { k: "stops", name };
    }
    // A fact, or a name a macro binds, like the x in items.exists(x, x == 'alcohol').
    return name in facts ? { k: "known", v: facts[name] } : SOME;
  };

  // CEL's && and || don't care which side fails when the other settles it: false && anything is false.
  const logic = (a: Out, b: Out, settles: boolean): Out => {
    const settled = (o: Out) => o.k === "known" && o.v === settles;
    if (settled(a) || settled(b)) return { k: "known", v: settles };
    for (const [x, y] of [[a, b], [b, a]]) {
      if (x.k === "stops") return y.k === "known" || y.k === "stops" ? x : { k: "maybe", name: x.name };
    }
    if (a.k === "maybe") return a;
    if (b.k === "maybe") return b;
    return a.k === "known" && b.k === "known" ? { k: "known", v: !settles } : SOME;
  };

  const known = (way: Way) => ({ ...facts, ...Object.fromEntries(way.picks) });
  const evaluate = (node: ASTNode, way: Way): Out => {
    switch (node.op) {
      case "value":
        return { k: "known", v: node.args };
      case "id":
        return lookup(node.args, way);
      case "&&":
      case "||":
        return logic(evaluate(node.args[0], way), evaluate(node.args[1], way), node.op === "||");
      case "!_": {
        const a = evaluate(node.args, way);
        return a.k === "known" ? { k: "known", v: !a.v } : a;
      }
      case "?:": {
        const c = evaluate(node.args[0], way);
        if (c.k === "known") return evaluate(node.args[c.v === true ? 1 : 2], way);
        if (c.k === "stops") return c;
        const branches = [evaluate(node.args[1], way), evaluate(node.args[2], way)];
        const bad = c.k === "maybe" ? c : branches.find((o) => o.k === "stops" || o.k === "maybe");
        return bad ? { k: "maybe", name: (bad as { name: string }).name } : SOME;
      }
    }
    const parts: ASTNode[] =
      node.op === "." || node.op === ".?" ? [node.args[0]]
      : node.op === "call" ? node.args[1]
      : node.op === "rcall" ? [node.args[1], ...node.args[2]]
      : node.op === "map" ? node.args.flat()
      : node.op === "-_" ? [node.args]
      : (node.args as ASTNode[]);
    const outs = parts.map((p) => evaluate(p, way));
    const worst = outs.find((o) => o.k === "stops") ?? outs.find((o) => o.k === "maybe") ?? outs.find((o) => o.k === "some");
    if (worst) return worst;
    try {
      return { k: "known", v: env.evaluate(serialize(node), known(way)) };
    } catch {
      return SOME;
    }
  };

  const found = new Map<string, { message: string; path: Path }>();
  const report = (path: Path, out: { name: string }, way: Way) => {
    const key = path.join(".");
    if (found.has(key)) return;
    const { name } = out;
    const witness = [...way.picks].map(([q, v]) => `${q} is '${v}'`).join(" and ");
    const message = way.blankable.has(name)
      ? `Formula: reads "${name}", which can be left blank, and a run stops on a blank ${fieldType.get(name) === "file" ? "file" : "number"}. Make it required to test it here`
      : witness
        ? `Formula: reads "${name}", which isn't answered when ${witness}, so a run that way would stop here. Ask for it on that way too, or test the way first so this formula doesn't read it then`
        : `Formula: reads "${name}", which isn't answered by this point, so a run would stop here. Ask for it before this arrow`;
    found.set(key, { message, path });
  };

  const queue: Way[] = [{ at: start, picks: new Map(), filled: new Set(), blankable: new Set() }];
  const seen = new Set<string>();
  const go = (way: Way, to: unknown) => {
    if (typeof to === "string" && where.has(to)) queue.push({ ...way, at: to });
  };

  // Leave a block by its arrows, in order, as a run would, down every way that could be taken.
  const leave = (b: Obj, i: number, way: Way) => {
    for (const [j, a] of list(b.arrows).entries()) {
      if (!isObj(a)) return;
      const when = str(a.when);
      if (when === undefined) return go(way, a.to);
      const ast = parse(when);
      // A formula that can't run is reported on its own; carry on as if it could go either way.
      const out = ast ? evaluate(ast, way) : SOME;
      if (out.k === "stops" || out.k === "maybe") report(["blocks", i, "arrows", j, "when"], out, way);
      if (out.k === "stops") return;
      if (out.k === "known" && out.v === false) continue;
      go(way, a.to);
      if (out.k === "known") return;
    }
  };

  while (queue.length && seen.size < MAX_WAYS) {
    const way = queue.shift()!;
    const key = `${way.at}|${[...way.picks].sort().join(",")}|${[...way.filled].sort()}|${[...way.blankable].sort()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const i = where.get(way.at)!;
    const b = blocks[i];
    if (!isObj(b)) continue;
    if (b.type === "question") {
      for (const o of list(b.options)) {
        const value = isObj(o) ? str(o.value) : undefined;
        if (value === undefined) continue;
        const picks = new Map(way.picks);
        picks.delete(way.at);
        picks.set(way.at, value);
        go({ ...way, picks }, (o as Obj).to);
      }
    } else if (b.type === "fields") {
      const filled = new Set(way.filled);
      const blankable = new Set(way.blankable);
      for (const f of fieldsOf(b)) {
        const always = f.required || BLANK_IS_EMPTY.includes(f.type);
        (always ? filled : blankable).add(f.name);
        (always ? blankable : filled).delete(f.name);
      }
      leave(b, i, { ...way, filled, blankable });
    } else {
      leave(b, i, way);
    }
  }
  return [...found.values()];
}
