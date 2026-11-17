// Demo only: made-up answers for a process's forms, behind the Run tab's Autofill button, so a
// walkthrough doesn't stop to type. A model call of its own, on its own prompt: nothing here
// touches the process, its JSON, the catalog or the AI that drafts it. Kept by the process's form
// (src/formkey.ts): a change to a field, a rule or a fact makes a new set; rewording doesn't.

import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import type Anthropic from "@anthropic-ai/sdk";
import { GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { fieldsOf, optionsOf, readFields, type Values } from "../src/engine.ts";
import { environment, factValues, holds } from "../src/formula.ts";
import { formKey } from "../src/formkey.ts";
import { costOf, type Model, type Usage } from "./agent.ts";

export type Samples = Record<string, string>; // field name -> what a person would type
export interface Made {
  samples: Samples;
  problems: string[]; // what's still wrong with them, if the retry didn't fix it all
  cost: number;
}

export const samplesPrompt = (today: string) => `You make up sample answers for a live demo of a step-by-step guide that university staff use. The person giving the demo clicks Autofill and each form in the guide fills in with your answers, so they should look real and let the walkthrough go smoothly to the end.

You get one process as JSON. Reply with one JSON object, in a \`\`\`json block and nothing else: every field of every fields block, by its name, with the value a person would type.

- Values are text: numbers like 15 or 18.50, dates as YYYY-MM-DD, and for a choice field one of its option values exactly.
- Follow each field's label and help: its format, its example, where the value comes from.
- Pass every rule. Read the formulas on the arrows and the facts, and pick values that trip no limit, minimum or date check, whatever the person answers to the questions where you can: enough units for every minimum, hours under every cap, an end date after the start date. Dates soon after ${today}.
- Make up every person and number: names like Pat Example, IDs of zeros, 555 phone numbers, example.edu email addresses. Nothing real.
- Leave out file fields.`;

type Obj = Record<string, unknown>;
const isObj = (x: unknown): x is Obj => typeof x === "object" && x !== null && !Array.isArray(x);
const list = (x: unknown): unknown[] => (Array.isArray(x) ? x : []);
const str = (x: unknown): string | undefined => (typeof x === "string" ? x : undefined);
const SHOW = ["info", "card", "file", "link", "fill_form"];

// The model's reply: the JSON object in it, every value as text.
export function parseSamples(text: string): Samples {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(text)?.[1];
  const raw = fenced ?? text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1);
  const value: unknown = JSON.parse(raw);
  if (!isObj(value)) throw new Error("The sample answers weren't a JSON object");
  const samples: Samples = {};
  for (const [k, v] of Object.entries(value)) if (typeof v === "string" || typeof v === "number") samples[k] = String(v);
  return samples;
}

// Every combination of answers to these questions.
function combinations(questions: { id: string; values: string[] }[]): Record<string, string>[] {
  return questions.reduce<Record<string, string>[]>((all, q) => all.flatMap((c) => q.values.map((v) => ({ ...c, [q.id]: v }))), [{}]);
}

// What's wrong with the samples: a value a field won't take, a required field left empty, or a rule
// they trip.
// A rule is tripped when, whatever the questions were answered, a form's arrows send the person to
// a note that sends them back to that form ("Too many hours", then fix it).
export function checkSamples(process: unknown, samples: Samples): string[] {
  const problems: string[] = [];
  if (!isObj(process)) return problems;
  const blocks = list(process.blocks).filter(isObj);
  const byId = new Map(blocks.map((b) => [str(b.id), b]));
  const forms = blocks.filter((b) => b.type === "fields");
  const typed: Values = {};
  for (const b of forms) {
    const fields = fieldsOf(b).filter((f) => f.type !== "file");
    for (const f of fields) if (f.required && !samples[f.name]?.trim()) problems.push(`${f.name}: left empty, but it's required`);
    const { values, errors } = readFields(fields.map((f) => ({ ...f, required: false })), samples);
    Object.assign(typed, values);
    for (const [name, why] of Object.entries(errors)) problems.push(`${name}: "${samples[name]}" won't do (${why})`);
  }
  const env = (() => {
    try {
      return environment(process);
    } catch {
      return undefined;
    }
  })();
  if (!env) return problems;
  const facts = factValues(process);
  const questions = blocks.filter((b) => b.type === "question").map((b) => ({ id: str(b.id) ?? "", values: optionsOf(b).map((o) => o.value) }));
  for (const b of forms) {
    const arrows = list(b.arrows).filter(isObj);
    const formulas = arrows.map((a) => str(a.when) ?? "").join(" ");
    const asked = questions.filter((q) => q.id && new RegExp(`\\b${q.id}\\b`).test(formulas));
    const all = combinations(asked).slice(0, 64);
    const tripped = all.flatMap((answers) => {
      const arrow = arrows.find((a) => {
        const when = str(a.when);
        if (when === undefined) return true;
        try {
          return holds(env, when, { ...facts, ...typed, ...answers });
        } catch {
          return false;
        }
      });
      const target = arrow ? byId.get(str(arrow.to)) : undefined;
      const back = target && SHOW.includes(str(target.type) ?? "") && list(target.arrows).some((a) => isObj(a) && a.to === b.id);
      return back ? [{ arrow: arrow!, answers }] : [];
    });
    if (!tripped.length) continue;
    // Name the answers only when it isn't every one of them.
    const { arrow, answers } = tripped[0];
    const when = tripped.length < all.length ? ` when ${Object.entries(answers).map(([q, v]) => `${q} is ${v}`).join(", ")}` : "";
    problems.push(`${str(b.id)}: the answers trip "${str(arrow.label) ?? str(arrow.when)}" (${str(arrow.when)})${when}`);
  }
  return problems;
}

// For tests and offline: plain values by field type. Never calls a model.
export function fakeSamples(process: unknown, today: string): Samples {
  const samples: Samples = {};
  const blocks = isObj(process) ? list(process.blocks).filter(isObj) : [];
  for (const b of blocks.filter((x) => x.type === "fields")) {
    for (const f of fieldsOf(b)) {
      if (f.type === "number") samples[f.name] = "1";
      else if (f.type === "date") samples[f.name] = today;
      else if (f.type === "choice") samples[f.name] = f.options?.[0]?.value ?? "";
      else if (f.type !== "file") samples[f.name] = `Example ${f.label.toLowerCase()}`;
    }
  }
  return samples;
}

const replyText = (m: Anthropic.Message) =>
  m.content.flatMap((b) => (b.type === "text" ? [b.text] : b.type === "thinking" && b.thinking ? [b.thinking] : [])).join("\n");

// One call; if the answers still have problems, one more with the problems listed.
export async function makeSamples(model: Model, json: string, today: string, signal?: AbortSignal): Promise<Made> {
  const process: unknown = JSON.parse(json);
  const system = samplesPrompt(today);
  const messages: Anthropic.MessageParam[] = [{ role: "user", content: `The process:\n\`\`\`json\n${json}\n\`\`\`` }];
  const usage: Usage = { input: 0, cacheWrite: 0, cacheRead: 0, output: 0 };
  let best: { samples: Samples; problems: string[] } | undefined;
  for (let attempt = 0; attempt < 2; attempt++) {
    const reply = await model.complete({ system, messages, tools: [], signal });
    usage.input += reply.usage.input_tokens;
    usage.cacheWrite += reply.usage.cache_creation_input_tokens ?? 0;
    usage.cacheRead += reply.usage.cache_read_input_tokens ?? 0;
    usage.output += reply.usage.output_tokens;
    let samples: Samples;
    try {
      samples = parseSamples(replyText(reply));
    } catch (e) {
      if (attempt === 1 && best) break;
      if (attempt === 1) throw e;
      messages.push({ role: "assistant", content: reply.content }, { role: "user", content: `That wasn't a JSON object (${(e as Error).message}). Reply with just the \`\`\`json block.` });
      continue;
    }
    const problems = checkSamples(process, samples);
    if (!best || problems.length < best.problems.length) best = { samples, problems };
    if (!problems.length) break;
    messages.push({ role: "assistant", content: reply.content }, { role: "user", content: `Some answers won't do:\n${problems.map((p) => `- ${p}`).join("\n")}\nReply with the whole object again, fixed.` });
  }
  return { ...best!, cost: costOf(usage, model.price) };
}

// The made-up answers, kept one file per form: demo-samples/<process id>/<hash>.json, on disk
// locally or in the documents bucket when deployed.
export interface SampleStoreLike {
  get(id: string, json: string): Promise<Made | undefined>;
  save(id: string, json: string, made: Made): Promise<void>;
}

function fileOf(id: string, json: string): string {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(id)) throw new Error(`Not a process id: "${id}"`);
  return `${id}/${crypto.createHash("sha256").update(formKey(json)).digest("hex").slice(0, 32)}.json`;
}

export class SampleStore implements SampleStoreLike {
  constructor(private dir: string) {}

  async get(id: string, json: string): Promise<Made | undefined> {
    try {
      return JSON.parse(await fs.readFile(path.join(this.dir, fileOf(id, json)), "utf8")) as Made;
    } catch {
      return undefined;
    }
  }

  async save(id: string, json: string, made: Made): Promise<void> {
    const file = path.join(this.dir, fileOf(id, json));
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, JSON.stringify(made, null, 2));
  }
}

export class S3SampleStore implements SampleStoreLike {
  constructor(
    private s3: S3Client,
    private bucket: string,
    private prefix = "demo-samples/",
  ) {}

  async get(id: string, json: string): Promise<Made | undefined> {
    try {
      const out = await this.s3.send(new GetObjectCommand({ Bucket: this.bucket, Key: this.prefix + fileOf(id, json) }));
      return JSON.parse(await out.Body!.transformToString()) as Made;
    } catch {
      return undefined;
    }
  }

  async save(id: string, json: string, made: Made): Promise<void> {
    await this.s3.send(new PutObjectCommand({ Bucket: this.bucket, Key: this.prefix + fileOf(id, json), Body: JSON.stringify(made), ContentType: "application/json" }));
  }
}
