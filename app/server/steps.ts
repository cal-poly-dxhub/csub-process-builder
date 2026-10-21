// One AI step in a run (an ai_step block): the model gets the step's instructions, the answers it
// names and any files among them, and answers for the step it leads to, through a tool shaped like
// that step: a form's fields, or a question's options. Only those names come back, each checked;
// what doesn't fit is left out, and the person fills it in. They confirm it either way.

import type Anthropic from "@anthropic-ai/sdk";
import { fieldsOf, optionsOf, type FieldSpec, type Option, type Values } from "../src/engine.ts";
import { costOf, type Model, type Usage } from "./agent.ts";

type Obj = Record<string, unknown>;
const isObj = (x: unknown): x is Obj => typeof x === "object" && x !== null && !Array.isArray(x);
const list = (x: unknown): unknown[] => (Array.isArray(x) ? x : []);
const str = (x: unknown): string | undefined => (typeof x === "string" ? x : undefined);

// What the step answers for: the next Ask.
export type Target = { kind: "fields"; fields: FieldSpec[] } | { kind: "question"; name: string; options: Option[] };

export interface Step {
  id: string;
  instructions: string;
  inputs: string[]; // the answers it may see
  target: Target;
}

// The step and what it leads to, from the process. Undefined if the block isn't an AI step that
// points at a question or a form.
export function stepOf(process: unknown, block: string): Step | undefined {
  const blocks = isObj(process) ? list(process.blocks).filter(isObj) : [];
  const b = blocks.find((x) => x.id === block && x.type === "ai_step");
  const to = b && isObj(list(b.arrows)[0]) ? str((list(b.arrows)[0] as Obj).to) : undefined;
  const next = blocks.find((x) => x.id === to);
  if (!b || !next) return undefined;
  const target: Target | undefined =
    next.type === "fields" ? { kind: "fields", fields: fieldsOf(next).filter((f) => f.type !== "file") } : next.type === "question" ? { kind: "question", name: to!, options: optionsOf(next) } : undefined;
  if (!target) return undefined;
  return { id: block, instructions: str(b.instructions) ?? "", inputs: list(b.inputs).filter((x): x is string => typeof x === "string"), target };
}

// The tool the model answers with: one property per field, or the question's values. None
// required: what the answers don't support is left out.
export function stepTool(target: Target): Anthropic.Tool {
  const properties: Record<string, unknown> = {};
  if (target.kind === "question") {
    properties[target.name] = { type: "string", enum: target.options.map((o) => o.value), description: target.options.map((o) => `${o.value}: ${o.label}`).join("; ") };
  } else {
    for (const f of target.fields) {
      const about = [f.label, f.help].filter(Boolean).join(". ");
      if (f.type === "number") properties[f.name] = { type: "number", description: about };
      else if (f.type === "choice") properties[f.name] = { type: "string", enum: (f.options ?? []).map((o) => o.value), description: about };
      else if (f.type === "date") properties[f.name] = { type: "string", description: `${about}. YYYY-MM-DD` };
      else properties[f.name] = { type: "string", description: about };
    }
  }
  return {
    name: "answer",
    description: "The answer for the next step the person sees, for them to check. Fill in what the answers and files support; leave out anything they don't.",
    input_schema: { type: "object", properties, additionalProperties: false },
  };
}

// What the model answered, kept only where it fits the next step.
export function draftFrom(target: Target, input: unknown): Values {
  const draft: Values = {};
  if (!isObj(input)) return draft;
  if (target.kind === "question") {
    const v = input[target.name];
    if (typeof v === "string" && target.options.some((o) => o.value === v)) draft[target.name] = v;
    return draft;
  }
  for (const f of target.fields) {
    const v = input[f.name];
    if (v === undefined || v === null || v === "") continue;
    if (f.type === "number") {
      const n = typeof v === "number" ? v : Number(String(v).replace(/[$,\s]/g, ""));
      if (Number.isFinite(n)) draft[f.name] = n;
    } else if (f.type === "choice") {
      if (typeof v === "string" && (f.options ?? []).some((o) => o.value === v)) draft[f.name] = v;
    } else if (f.type === "date") {
      if (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v)) draft[f.name] = v;
    } else if (typeof v === "string" || typeof v === "number") {
      draft[f.name] = String(v).trim();
    }
  }
  return draft;
}

// A file the person chose, as sent with the step: PDFs and pictures reach the model.
export interface StepFile {
  file: string;
  type: string;
  data: string; // base64
}
const PICTURES = ["image/jpeg", "image/png", "image/gif", "image/webp"];

export const stepPrompt = `You do one step of a step-by-step process that university staff at CSU Bakersfield go through. The step's instructions say what to do. You see only the answers this step was given, and the files among them.

Answer with the answer tool, for the next step the person sees; they check it before it counts. Never make up a fact: a name, a number, a date or a detail the answers and files don't give is left out. When the instructions ask you to write something, write it from what you have, with a short [bracketed blank] where the person has to add what you don't know.`;

// The step's input as the model reads it: the instructions, the answers, then each file.
function content(step: Step, inputs: Values, files: Record<string, StepFile>): Anthropic.ContentBlockParam[] {
  const shown = step.inputs.filter((n) => inputs[n] !== undefined).map((n) => {
    const v = inputs[n];
    return `- ${n}: ${typeof v === "object" ? `the file ${v.file}${files[n] ? ", below" : ", which you can't open"}` : v}`;
  });
  const out: Anthropic.ContentBlockParam[] = [{ type: "text", text: `Instructions: ${step.instructions}\n\nThe answers:\n${shown.join("\n") || "(none)"}` }];
  for (const n of step.inputs) {
    const f = files[n];
    if (!f) continue;
    if (f.type === "application/pdf") out.push({ type: "text", text: `${n}, ${f.file}:` }, { type: "document", source: { type: "base64", media_type: "application/pdf", data: f.data } });
    else if (PICTURES.includes(f.type)) out.push({ type: "text", text: `${n}, ${f.file}:` }, { type: "image", source: { type: "base64", media_type: f.type as "image/png", data: f.data } });
  }
  return out;
}

// The call: once, and once more if it answered in words instead of with the tool.
export async function runStep(model: Model, step: Step, inputs: Values, files: Record<string, StepFile>, signal?: AbortSignal): Promise<{ draft: Values; cost: number }> {
  const tool = stepTool(step.target);
  const messages: Anthropic.MessageParam[] = [{ role: "user", content: content(step, inputs, files) }];
  const usage: Usage = { input: 0, cacheWrite: 0, cacheRead: 0, output: 0 };
  for (let attempt = 0; attempt < 2; attempt++) {
    const reply = await model.complete({ system: stepPrompt, messages, tools: [tool], signal });
    usage.input += reply.usage.input_tokens;
    usage.cacheWrite += reply.usage.cache_creation_input_tokens ?? 0;
    usage.cacheRead += reply.usage.cache_read_input_tokens ?? 0;
    usage.output += reply.usage.output_tokens;
    const call = reply.content.find((b): b is Anthropic.ToolUseBlock => b.type === "tool_use" && b.name === "answer");
    if (call) return { draft: draftFrom(step.target, call.input), cost: costOf(usage, model.price) };
    messages.push({ role: "assistant", content: reply.content }, { role: "user", content: "Answer with the answer tool." });
  }
  throw new Error("The model didn't answer with the tool");
}

// For tests and offline: a value of the right kind for every field, never calling a model.
export function fakeDraft(target: Target): Values {
  if (target.kind === "question") return target.options[0] ? { [target.name]: target.options[0].value } : {};
  const draft: Values = {};
  for (const f of target.fields) {
    if (f.type === "number") draft[f.name] = 1;
    else if (f.type === "choice") {
      if (f.options?.[0]) draft[f.name] = f.options[0].value;
    } else if (f.type === "date") draft[f.name] = new Date().toISOString().slice(0, 10);
    else draft[f.name] = "Written by the scripted model";
  }
  return draft;
}
