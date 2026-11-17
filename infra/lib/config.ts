// config.yaml, at the repo root: what a deployment can change. Read and checked at synth, so a bad
// value fails `cdk synth` rather than the deploy, and every problem is named at once.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { aws_logs as logs } from "aws-cdk-lib";
import { parse } from "yaml";

export interface Config {
  region: string;
  catalog: { tableName: string };
  ai: { model: string; thinking: boolean; runSteps: boolean };
  api: { timeoutMinutes: number; memoryMb: number; logRetention: logs.RetentionDays };
}

const FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), "../../config.yaml");

export function loadConfig(file = FILE): Config {
  const raw: unknown = parse(fs.readFileSync(file, "utf8"));
  const problems: string[] = [];
  const at = (keys: string[]): unknown => keys.reduce<unknown>((o, k) => (o && typeof o === "object" ? (o as Record<string, unknown>)[k] : undefined), raw);
  const text = (...keys: string[]) => {
    const v = at(keys);
    if (typeof v === "string" && v.trim()) return v.trim();
    problems.push(`${keys.join(".")} must be text`);
    return "";
  };
  const whole = (min: number, max: number, ...keys: string[]) => {
    const v = at(keys);
    if (Number.isInteger(v) && (v as number) >= min && (v as number) <= max) return v as number;
    problems.push(`${keys.join(".")} must be a whole number from ${min} to ${max}`);
    return min;
  };
  const yesNo = (...keys: string[]) => {
    const v = at(keys);
    if (typeof v === "boolean") return v;
    problems.push(`${keys.join(".")} must be true or false`);
    return false;
  };

  // The Lambda may call Claude only (its Bedrock permission in admin-assistant-stack.ts), so another
  // model is refused here rather than at its first AI run.
  const model = at(["ai", "model"]);
  if (typeof model === "string" && !/^(us\.)?anthropic\.claude-/.test(model.trim())) problems.push("ai.model must be a Claude model on Bedrock: anthropic.claude-..., or a us.anthropic.claude-... profile");

  const days = at(["api", "log_retention_days"]);
  const kept = Object.values(logs.RetentionDays).filter((d): d is number => typeof d === "number");
  if (!kept.includes(days as number)) problems.push(`api.log_retention_days must be one of CloudWatch's values: ${kept.join(", ")}`);

  const config: Config = {
    region: text("region"),
    catalog: { tableName: text("catalog", "table_name") },
    ai: { model: text("ai", "model"), thinking: yesNo("ai", "thinking"), runSteps: yesNo("ai", "run_steps") },
    api: {
      timeoutMinutes: whole(1, 15, "api", "timeout_minutes"),
      memoryMb: whole(128, 10240, "api", "memory_mb"),
      logRetention: days as logs.RetentionDays,
    },
  };
  if (problems.length) throw new Error(`config.yaml:\n  ${problems.join("\n  ")}`);
  return config;
}
