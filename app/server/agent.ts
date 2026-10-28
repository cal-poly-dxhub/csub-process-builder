// The AI: an editor of one process. It sees the process's documents, its JSON page and the page's
// problems, and changes the page with two tools. Each request works from the current page, with
// what was said earlier in the conversation (sent by the page, which alone keeps it) as context.
//
// Every edit is checked with the same code the page uses, sent to the page so the diagram and Run
// follow along, and its problems go back to the model, until it stops or runs out of edits.

import type Anthropic from "@anthropic-ai/sdk";
import { check, type Problem } from "../src/check.ts";
import { read } from "../src/read.ts";
import { sourceProblems, type Doc, type PdfField } from "../src/sources.ts";
import type { Path } from "../src/types.ts";
import { markFields, type Boxes } from "./marks.ts";
import { SYSTEM } from "./prompt.ts";

// List prices, per million tokens. Bedrock's may differ; shown as an estimate.
export interface Price {
  input: number;
  cacheWrite: number;
  cacheRead: number;
  output: number;
}
export const PRICES: Record<string, Price> = {
  "Claude Opus 5": { input: 5, cacheWrite: 6.25, cacheRead: 0.5, output: 25 },
  "Claude Opus 5.5": { input: 4, cacheWrite: 5, cacheRead: 0.2, output: 20 },
  "Claude Sonnet 5.5": { input: 2, cacheWrite: 2.5, cacheRead: 0.2, output: 10 },
  "Claude Sonnet 4.6": { input: 3, cacheWrite: 3.75, cacheRead: 0.3, output: 15 },
};

export interface Model {
  name: string; // shown on the page: which model did the work
  price: Price;
  complete(request: { system: string; messages: Anthropic.MessageParam[]; tools: Anthropic.Tool[]; signal?: AbortSignal }): Promise<Anthropic.Message>;
}

export interface Usage {
  input: number;
  cacheWrite: number;
  cacheRead: number;
  output: number;
}

export type Event =
  | { type: "start"; docs: number; model: string }
  | { type: "note"; text: string } // what the model says between edits
  | { type: "edit"; tool: string; json: string; problems: string[]; errors: number }
  | { type: "refused"; tool: string; reason: string } // an edit that couldn't be applied
  | { type: "usage"; usage: Usage; cost: number }
  | { type: "done"; json: string; changed: boolean; summary: string; usage: Usage; cost: number; stoppedEarly?: string };

// Replies that edit the page. A reply's edits count once, however many it makes: some models fix
// several things in one reply.
export const MAX_ROUNDS = 10;
// When Bedrock is busy (overloaded, throttled, a server error), wait and ask again.
export const RETRY_WAITS = [10, 30, 60];

export function busy(e: unknown): string | undefined {
  const status = (e as { status?: number }).status;
  const message = String((e as Error).message ?? e);
  if (/overloaded/i.test(message) || status === 529) return "overloaded";
  if (/throttl|too many requests/i.test(message) || status === 429) return "throttled";
  if (status !== undefined && status >= 500) return `error ${status}`;
  return undefined;
}

const sleep = (seconds: number, signal?: AbortSignal) =>
  new Promise<void>((done) => {
    const t = setTimeout(done, seconds * 1000);
    signal?.addEventListener("abort", () => {
      clearTimeout(t);
      done();
    });
  });
const MAX_CALLS = MAX_ROUNDS + 4; // a few replies without edits, then it stops regardless

export const costOf = (u: Usage, p: Price) => (u.input * p.input + u.cacheWrite * p.cacheWrite + u.cacheRead * p.cacheRead + u.output * p.output) / 1e6;

export const TOOLS: Anthropic.Tool[] = [
  {
    name: "write_json",
    description: "Replace the whole JSON page with this text. Returns the page's problems after the change.",
    input_schema: {
      type: "object",
      properties: { json: { type: "string", description: "The complete process JSON." } },
      required: ["json"],
      additionalProperties: false,
    },
  },
  {
    name: "replace_in_json",
    description: "Replace one exact piece of the JSON page with new text. old must appear exactly once on the page. Returns the page's problems after the change.",
    input_schema: {
      type: "object",
      properties: {
        old: { type: "string", description: "Text on the page now, exactly, including spaces." },
        new: { type: "string", description: "What replaces it." },
      },
      required: ["old", "new"],
      additionalProperties: false,
    },
  },
];

// A place in the page in words: blocks[5] (event).arrows[0].when
function where(path: Path, value: unknown): string {
  let out = "";
  let node: unknown = value;
  for (const part of path) {
    out += typeof part === "number" ? `[${part}]` : out ? `.${part}` : part;
    node = node && typeof node === "object" ? (node as Record<string | number, unknown>)[part] : undefined;
    if (typeof part === "number" && node && typeof node === "object" && typeof (node as { id?: unknown }).id === "string") {
      out += ` (${(node as { id: string }).id})`;
    }
  }
  return out || "the page";
}

// A first draft keeps to this many blocks unless the request sets a size of its own.
export const FIRST_DRAFT_BLOCKS = 15;

const blocksIn = (json: string) => {
  try {
    const b = (JSON.parse(json) as { blocks?: unknown }).blocks;
    return Array.isArray(b) ? b.length : 0;
  } catch {
    return 0;
  }
};

// The most blocks this run's page should have. A size in the request wins ("in 20 blocks", "a
// maximum of 12 blocks"; "no limit" for none). Otherwise a first draft, a new process (a block at
// most) or a request to draft or redraft it, gets FIRST_DRAFT_BLOCKS, and a change gets no cap.
export function draftCap(json: string, request: string): number | undefined {
  const size = /\b(\d+)\s*(?:blocks?|steps?|boxes)\b/i.exec(request);
  if (size) return Number(size[1]);
  if (/\bno (?:block |size )?(?:limit|cap)\b/i.test(request)) return undefined;
  return blocksIn(json) <= 1 || /\b(re)?draft/i.test(request) ? FIRST_DRAFT_BLOCKS : undefined;
}

// The page's problems, as the person sees them: broken JSON, the checker, the documents. With a
// cap (draftCap), a page past it is one more, for the AI only.
export function problemsOf(json: string, docs: Doc[], cap?: number): { lines: string[]; errors: number } {
  const r = read(json);
  if (r.syntax.length) {
    return { lines: r.syntax.map((s) => `error: the JSON doesn't parse at character ${s.range.from}: ${s.message}`), errors: r.syntax.length };
  }
  const problems: Problem[] = [...check(r.value), ...sourceProblems(r.value, docs)];
  const lines = problems.map((p) => `${p.level}: ${where(p.path, r.value)}: ${p.message}`);
  const n = blocksIn(json);
  if (cap !== undefined && n > cap) {
    lines.push(`warning: the page: it has ${n} blocks, and this draft should have at most ${cap}. Combine steps the person does at the same moment, or leave out what they don't need; if a rule from the documents doesn't fit, list it as an open question.`);
  }
  return { lines, errors: problems.filter((p) => p.level === "error").length };
}

const listed = (lines: string[]) => (lines.length ? lines.map((l) => `- ${l}`).join("\n") : "None.");

// A PDF's fields for the AI: text fields by name; checkboxes, radio buttons and dropdowns with
// what they take; signatures to leave alone.
function describeFields(fields: PdfField[], boxes?: Boxes): string {
  const of = (t: string) => fields.filter((f) => f.type === t);
  // On a marked copy, the number on each field's box ("box 7"); for a radio button, on each option.
  const at = (name: string, value?: string) => {
    const n = (boxes?.[name] ?? []).filter((b) => value === undefined || b.value === value).map((b) => b.box);
    return n.length ? ` (box${n.length > 1 ? "es" : ""} ${n.join(", ")})` : "";
  };
  const lines = [];
  if (of("text").length) lines.push(`  text: ${of("text").map((f) => `"${f.name}"${at(f.name)}`).join(", ")}`);
  for (const f of of("checkbox")) lines.push(`  checkbox "${f.name}"${at(f.name)}: Yes or No`);
  for (const f of of("radio")) lines.push(`  radio "${f.name}": ${(f.options ?? []).map((o) => `"${o}"${at(f.name, o)}`).join(" | ")}`);
  for (const f of of("dropdown")) lines.push(`  dropdown "${f.name}"${at(f.name)}: ${(f.options ?? []).map((o) => `"${o}"`).join(" | ")}`);
  const leave = [...of("signature"), ...of("other")];
  if (leave.length) lines.push(`  signatures and buttons, never filled: ${leave.map((f) => `"${f.name}"${at(f.name)}`).join(", ")}`);
  return lines.join("\n");
}

function describeDocs(docs: { doc: Doc; boxes?: Boxes }[]): string {
  if (!docs.length) return "None yet.";
  return docs
    .map(({ doc: d, boxes }) => {
      const pdf = d.fields ? `a PDF with form fields${boxes ? ", each numbered in red at its box on the page" : ""}:\n${describeFields(d.fields, boxes)}` : "a PDF with no form fields";
      return `- ${d.name}: ${d.type === "application/pdf" ? pdf : "a text document"}`;
    })
    .join("\n");
}

export interface Input {
  id: string;
  json: string;
  request: string;
  history?: { request: string; reply: string }[]; // earlier in this conversation, oldest first
  docs: { doc: Doc; bytes: Buffer; boxes?: Boxes }[]; // boxes: sent as a marked copy (marks.ts)
}

// A PDF with form fields goes to the model as a copy with a number on each field's box
// (marks.ts), and its field list says which number is which, so it can tell which field is which.
// The original stays as it is.
export async function withMarks(input: Input): Promise<Input> {
  const docs = await Promise.all(
    input.docs.map(async (d) => {
      if (d.doc.type !== "application/pdf" || !d.doc.fields?.length) return d;
      const marked = await markFields(d.bytes);
      return marked ? { ...d, bytes: Buffer.from(marked.bytes), boxes: marked.boxes } : d;
    }),
  );
  return { ...input, docs };
}

// The first message: every document, then the page, its problems, what was said earlier in the
// conversation, and the request.
export function firstMessage(input: Input): Anthropic.MessageParam {
  const content: Anthropic.ContentBlockParam[] = input.docs.map(({ doc, bytes }) =>
    doc.type === "application/pdf"
      ? { type: "document", title: doc.name, source: { type: "base64", media_type: "application/pdf", data: bytes.toString("base64") } }
      : { type: "document", title: doc.name, source: { type: "text", media_type: "text/plain", data: bytes.toString("utf8") } },
  );
  // The documents don't change between edits, so they're cached after the first call.
  if (content.length) (content[content.length - 1] as { cache_control?: unknown }).cache_control = { type: "ephemeral" };
  const now = problemsOf(input.json, input.docs.map((d) => d.doc));
  content.push({
    type: "text",
    text: [
      `The process: ${input.id}`,
      `Its documents:\n${describeDocs(input.docs)}`,
      `The JSON page now:\n\`\`\`json\n${input.json}\n\`\`\``,
      `Its problems now:\n${listed(now.lines)}`,
      ...(input.history?.length
        ? [`Earlier in this conversation, oldest first. The page above already has whatever came of it:\n${input.history.map((h, i) => `${i + 1}. They asked: ${h.request}\n   You replied: ${h.reply.trim().replace(/\n/g, "\n   ")}`).join("\n")}`]
        : []),
      `The request: ${input.request}`,
    ].join("\n\n"),
  });
  return { role: "user", content };
}

export async function* edit(model: Model, input: Input, signal?: AbortSignal, waits: number[] = RETRY_WAITS): AsyncGenerator<Event> {
  const docs = input.docs.map((d) => d.doc);
  const cap = draftCap(input.json, input.request);
  const messages: Anthropic.MessageParam[] = [firstMessage(await withMarks(input))];
  const usage: Usage = { input: 0, cacheWrite: 0, cacheRead: 0, output: 0 };
  let page = input.json;
  let rounds = 0;
  let stoppedEarly: string | undefined;
  let summary = "";
  let calls = 0;
  yield { type: "start", docs: docs.length, model: model.name };

  for (;;) {
    if (++calls > MAX_CALLS) {
      stoppedEarly = `it kept going past ${MAX_CALLS} replies`;
      break;
    }
    if (signal?.aborted) {
      stoppedEarly = "the page closed the request";
      break;
    }
    let reply: Anthropic.Message | undefined;
    for (let attempt = 0; !reply; attempt++) {
      try {
        reply = await model.complete({ system: SYSTEM, messages, tools: TOOLS, signal });
      } catch (e) {
        const why = busy(e);
        if (!why || attempt >= waits.length || signal?.aborted) throw e;
        yield { type: "note", text: `Bedrock is busy (${why}). Trying again in ${waits[attempt]} seconds...` };
        await sleep(waits[attempt], signal);
      }
    }
    messages.push({ role: "assistant", content: reply.content }); // as returned, unchanged
    usage.input += reply.usage.input_tokens;
    usage.cacheWrite += reply.usage.cache_creation_input_tokens ?? 0;
    usage.cacheRead += reply.usage.cache_read_input_tokens ?? 0;
    usage.output += reply.usage.output_tokens;
    yield { type: "usage", usage: { ...usage }, cost: costOf(usage, model.price) };

    const said = reply.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("\n").trim();
    // Sonnet 5.5 with thinking off writes its longer notes as thinking blocks with text.
    const noted = reply.content.flatMap((b) => (b.type === "thinking" && b.thinking ? [b.thinking] : [])).join("\n").trim();
    const text = said || noted;
    const uses = reply.content.filter((b): b is Anthropic.ToolUseBlock => b.type === "tool_use");
    if (reply.stop_reason === "refusal") {
      stoppedEarly = `the model declined (${reply.stop_details?.category ?? "no reason given"})`;
      break;
    }
    if (reply.stop_reason === "max_tokens") {
      stoppedEarly = "the model ran out of room for its answer";
      break;
    }
    if (!uses.length) {
      summary = text;
      break;
    }
    if (text) yield { type: "note", text };

    const results: Anthropic.ToolResultBlockParam[] = [];
    const allowed = rounds < MAX_ROUNDS;
    let edited = false;
    for (const call of uses) {
      const args = call.input as Record<string, unknown>;
      let next: string | undefined;
      let refusal: string | undefined;
      if (!allowed) refusal = `No more edits: the limit is ${MAX_ROUNDS} replies with edits. Stop and give your summary.`;
      else if (call.name === "write_json") {
        if (typeof args.json === "string") next = args.json;
        else refusal = "write_json needs json: the whole page as text";
      } else if (call.name === "replace_in_json") {
        const old = typeof args.old === "string" ? args.old : "";
        const count = old ? page.split(old).length - 1 : 0;
        if (typeof args.new !== "string") refusal = "replace_in_json needs new: the replacement text";
        else if (count === 0) refusal = "That text isn't on the page. Copy it exactly from the page, including spaces.";
        else if (count > 1) refusal = `That text is on the page ${count} times. Include more around it so it's there once.`;
        else next = page.replace(old, () => args.new as string);
      } else refusal = `There's no tool called ${call.name}`;

      if (next === undefined) {
        yield { type: "refused", tool: call.name, reason: refusal! };
        results.push({ type: "tool_result", tool_use_id: call.id, content: refusal!, is_error: true });
        continue;
      }
      page = next;
      edited = true;
      const now = problemsOf(page, docs, cap);
      yield { type: "edit", tool: call.name, json: page, problems: now.lines, errors: now.errors };
      results.push({ type: "tool_result", tool_use_id: call.id, content: `Applied. The page's problems now:\n${listed(now.lines)}` });
    }
    if (edited) rounds++;
    messages.push({ role: "user", content: results });
  }

  yield { type: "done", json: page, changed: page !== input.json, summary, usage, cost: costOf(usage, model.price), stoppedEarly };
}
