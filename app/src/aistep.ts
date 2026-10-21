// AI steps in a run. Reaching one asks the server (server/steps.ts) and records what comes back as
// a draft for the next step, or a failure that leaves it empty for the person. One call each time
// the step is reached with the same inputs, however often the run redraws. Files the person chose
// go with it when the model can read them.

import { api } from "./api.ts";
import type { At, FileRef, Values } from "./engine.ts";

type AiAt = Extract<At, { kind: "ai" }>;
export type Outcome = { draft: Values } | { failed: true };

// A bigger file would push the request past what the Lambda takes (6 MB), so the step goes without
// it, and the model leaves blank what it would have read there.
const MAX_FILE = 4 * 1024 * 1024;
const READABLE = ["application/pdf", "image/jpeg", "image/png", "image/gif", "image/webp"];

const isFile = (v: unknown): v is FileRef => typeof v === "object" && v !== null && typeof (v as FileRef).key === "string";

async function base64(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let text = "";
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(text);
}

export function aiSteps(o: {
  processId: () => string;
  page: () => string | undefined; // the page being tried on Build's Run tab; undefined runs what's published
  uploads: Map<string, File>;
  current: () => At | undefined;
  record: (block: string, outcome: Outcome) => void;
}): (at: At) => void {
  const made = new Map<string, Promise<Values>>();
  const keyOf = (at: AiAt) => JSON.stringify([o.processId(), at.block, at.instructions, at.target, at.inputs]);
  const call = async (at: AiAt): Promise<Values> => {
    const files: Record<string, { file: string; type: string; data: string }> = {};
    for (const [name, v] of Object.entries(at.inputs)) {
      const f = isFile(v) ? o.uploads.get(v.key) : undefined;
      if (f && f.size <= MAX_FILE && READABLE.includes(f.type)) files[name] = { file: f.name, type: f.type, data: await base64(f) };
    }
    return (await api.aiStep(o.processId(), at.block, { json: o.page(), inputs: at.inputs, files })).draft;
  };
  return (at) => {
    if (at.kind !== "ai") return;
    const key = keyOf(at);
    if (!made.has(key)) {
      const job = call(at);
      made.set(key, job);
      job.catch(() => made.delete(key)); // a failure can be tried again by coming back to it
    }
    // Only if the run is still waiting on this step: the person may have gone back meanwhile.
    const still = () => {
      const now = o.current();
      return now?.kind === "ai" && keyOf(now) === key;
    };
    made.get(key)!.then(
      (draft) => still() && o.record(at.block, { draft }),
      () => still() && o.record(at.block, { failed: true }),
    );
  };
}
