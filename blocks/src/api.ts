// The page's side of the local server's API: the catalog and each process's documents.

import type { Doc } from "./sources.ts";

export interface Summary {
  id: string;
  title: string;
  latest: number;
  savedAt: string;
}
export interface VersionInfo {
  id: string;
  version: number;
  title: string;
  owner: string;
  note: string;
  sources: { name: string; size: number; sha256: string }[];
  savedAt: string;
}
export interface Version extends VersionInfo {
  json: string;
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
  status: () => call<{ catalog: string; model: string }>("GET", "/api/status"),
  list: () => call<Summary[]>("GET", "/api/processes"),
  create: (name: string) => call<Version>("POST", "/api/processes", { name }),
  versions: (id: string) => call<VersionInfo[]>("GET", p(id)),
  get: (id: string, version: number) => call<Version>("GET", `${p(id)}/v/${version}`),
  save: (id: string, json: string, note: string) => call<Version>("POST", `${p(id)}/v`, { json, note }),
  docs: (id: string) => call<Doc[]>("GET", `${p(id)}/docs`),
  upload: (id: string, file: File) => call<Doc>("POST", `${p(id)}/docs?name=${encodeURIComponent(file.name)}`, undefined, file),
  removeDoc: (id: string, name: string) => call<{ ok: true }>("DELETE", `${p(id)}/docs/${encodeURIComponent(name)}`),
  // Demo only: made-up answers for this page text's forms, for the Run tab's Autofill button.
  demoSamples: (id: string, json: string) => call<{ samples: Record<string, string>; problems: string[]; cached: boolean }>("POST", `${p(id)}/demo-samples`, { json }),
  // The fingerprint in the link means a replaced document is never served from an old copy.
  docUrl: (id: string, doc: Doc) => `${p(id)}/docs/${encodeURIComponent(doc.name)}?v=${doc.sha256.slice(0, 12)}`,
};
