// The page's side of the local server's API: the catalog, each process's documents, publishing.

import type { Doc } from "./sources.ts";

export interface Published {
  version: number;
  title: string;
  description: string;
  at: string;
  by: string;
}
export interface Process {
  id: string;
  title: string;
  owner: string;
  latest: number;
  savedAt: string;
  savedBy: string;
  published?: Published;
}
export interface VersionInfo {
  id: string;
  version: number;
  title: string;
  description: string;
  note: string;
  sources: { name: string; size: number; sha256: string }[];
  savedAt: string;
  savedBy: string;
}
export interface Version extends VersionInfo {
  json: string;
}
export type DocInfo = Doc & { savedAt: string; savedBy: string };
export interface Opened {
  process: Process;
  versions: VersionInfo[]; // newest first
  docs: DocInfo[];
}

async function call<T>(method: string, url: string, body?: unknown, raw?: Blob): Promise<T> {
  const res = await fetch(url, {
    method,
    headers: raw ? { "Content-Type": "application/octet-stream" } : body ? { "Content-Type": "application/json" } : undefined,
    body: raw ?? (body ? JSON.stringify(body) : undefined),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((data as { error?: string }).error ?? `${res.status} ${res.statusText}`);
  return data as T;
}

const p = (id: string) => `/api/processes/${encodeURIComponent(id)}`;

export const api = {
  status: () => call<{ catalog: string; model: string; user: string }>("GET", "/api/status"),
  list: () => call<Process[]>("GET", "/api/processes"),
  published: () => call<Process[]>("GET", "/api/published"),
  create: (name: string) => call<Version>("POST", "/api/processes", { name }),
  open: (id: string) => call<Opened>("GET", p(id)),
  get: (id: string, version: number) => call<Version>("GET", `${p(id)}/v/${version}`),
  save: (id: string, json: string, note: string) => call<Version>("POST", `${p(id)}/v`, { json, note }),
  publish: (id: string, version: number) => call<Process>("POST", `${p(id)}/publish`, { version }),
  docs: (id: string) => call<Doc[]>("GET", `${p(id)}/docs`),
  upload: (id: string, file: File) => call<Doc>("POST", `${p(id)}/docs?name=${encodeURIComponent(file.name)}`, undefined, file),
  removeDoc: (id: string, name: string) => call<{ ok: true }>("DELETE", `${p(id)}/docs/${encodeURIComponent(name)}`),
  // Demo only: made-up answers for this page text's forms, for the Run tab's Autofill button.
  demoSamples: (id: string, json: string) => call<{ samples: Record<string, string>; problems: string[]; cached: boolean }>("POST", `${p(id)}/demo-samples`, { json }),
  // The fingerprint in the link means a replaced document is never served from an old copy.
  docUrl: (id: string, doc: Doc) => `${p(id)}/docs/${encodeURIComponent(doc.name)}?v=${doc.sha256.slice(0, 12)}`,
};
