// The model behind the AI: Claude on Bedrock, or a scripted fake for tests.

import AnthropicBedrock from "@anthropic-ai/bedrock-sdk";
import type Anthropic from "@anthropic-ai/sdk";
import { PRICES, type Model } from "./agent.ts";
import { useProfile, type Options } from "./service.ts";

// "us.anthropic.claude-opus-5" -> "Claude Opus 5"
export function modelName(id: string): string {
  const m = /claude-(opus|sonnet|haiku)-(\d+)(?:-(\d+))?/.exec(id);
  if (!m) return id;
  return `Claude ${m[1][0].toUpperCase()}${m[1].slice(1)} ${m[2]}${m[3] && m[3].length === 1 ? `.${m[3]}` : ""}`;
}

// Thinking on or off, in the form each model takes. Sonnet 4.6 thinks only when asked. Sonnet 5.5
// can't be "disabled"; "between_tools" is its lowest setting (no thinking, short notes between tool
// calls). Opus 5.5 always thinks. The rest think by default and can be disabled at effort high or
// below.
export function thinkingFor(id: string, thinking: "on" | "off"): Anthropic.ThinkingConfigParam | undefined {
  if (thinking === "on") return { type: "adaptive" };
  if (/claude-sonnet-4-6/.test(id)) return undefined;
  if (/claude-sonnet-5-5/.test(id)) return { type: "between_tools" };
  if (/claude-opus-5-5/.test(id)) return undefined;
  return { type: "disabled" };
}

// The older models on Bedrock (Sonnet 4.6, Opus 4.6 and before) take no top-level cache_control, so
// the conversation's last block is marked instead, on a copy: the history itself never changes.
const OLDER = /claude-(sonnet-4|opus-4-[0-6]|haiku-4)/;
function markLast(messages: Anthropic.MessageParam[]): Anthropic.MessageParam[] {
  const last = messages[messages.length - 1];
  const content: Anthropic.ContentBlockParam[] = typeof last.content === "string" ? [{ type: "text", text: last.content }] : [...last.content];
  content[content.length - 1] = { ...content[content.length - 1], cache_control: { type: "ephemeral" } } as Anthropic.ContentBlockParam;
  return [...messages.slice(0, -1), { ...last, content }];
}

// Bedrock's InvokeModel API, with the US cross-region profile, through the AWS login.
export function bedrockModel(options: Options): Model {
  useProfile(options);
  const client = new AnthropicBedrock({ awsRegion: options.region });
  const name = modelName(options.model);
  const thinking = thinkingFor(options.model, options.thinking);
  const older = OLDER.test(options.model);
  return {
    name: options.thinking === "off" ? `${name}, thinking off` : name,
    price: PRICES[name] ?? PRICES["Claude Opus 5"],
    async complete({ system, messages, tools, signal }) {
      const stream = client.messages.stream(
        {
          model: options.model,
          max_tokens: 64000,
          system: [{ type: "text", text: system, cache_control: { type: "ephemeral" } }],
          // And the conversation so far, each round.
          ...(older ? { messages: markLast(messages) } : { cache_control: { type: "ephemeral" }, messages }),
          ...(tools.length && { tools }),
          ...(thinking && { thinking }),
          output_config: { effort: "high" },
        },
        { signal },
      );
      return stream.finalMessage();
    },
  };
}

// For tests: one draft with a broken arrow, one fix, then a summary. Never calls Bedrock.
export function fakeModel(): Model {
  let original = "";
  const reply = (content: Anthropic.ContentBlock[], stop: Anthropic.StopReason): Anthropic.Message =>
    ({
      id: "msg_fake",
      type: "message",
      role: "assistant",
      model: "fake",
      content,
      stop_reason: stop,
      stop_sequence: null,
      stop_details: null,
      usage: { input_tokens: 1200, output_tokens: 300, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
    }) as unknown as Anthropic.Message;
  const use = (id: string, name: string, input: unknown) => ({ type: "tool_use", id, name, input }) as unknown as Anthropic.ContentBlock;
  const say = (text: string) => ({ type: "text", text, citations: null }) as unknown as Anthropic.ContentBlock;

  return {
    name: "a scripted fake",
    price: PRICES["Claude Opus 5"],
    async complete({ messages }) {
      const first = messages[0].content as Anthropic.ContentBlockParam[];
      const asked = (first.at(-1) as { text: string }).text;
      const page = /```json\n([\s\S]*?)\n```/.exec(asked)?.[1] ?? "{}";
      if (messages.length === 1) {
        // A draft: the title marked, and the first arrow sent somewhere that doesn't exist.
        const at = page.indexOf('"to": "', page.indexOf('"blocks"'));
        const end = page.indexOf('"', at + 7);
        original = page.slice(at, end + 1);
        const draft = page.replace(/"title": "([^"]*)"/, '"title": "$1 (AI draft)"').replace(original, '"to": "nowhere"');
        return reply([say("Drafting from the documents."), use("toolu_fake_1", "write_json", { json: draft })], "tool_use");
      }
      if (messages.length === 3) {
        return reply([use("toolu_fake_2", "replace_in_json", { old: '"to": "nowhere"', new: original })], "tool_use");
      }
      return reply([say("Summary: A scripted draft for the tests.\nOpen questions:\n- Is this a real model? No, a fake.")], "end_turn");
    },
  };
}
