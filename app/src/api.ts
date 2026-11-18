// The page's side of the API: the catalog, each process's documents, publishing, people, the AI.
// Deployed, every call carries the sign-in token on a header of our own, and the SHA-256 of its
// body (CloudFront's signed origin requests need it); locally neither is needed, so neither is sent.

import type { Auth } from "./auth.ts";
import type { Values } from "./engine.ts";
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
export interface Person {
  id: string; // the account's own id; builder changes go by it
  email: string;
  builder: boolean;
  status: string;
  invitedAt: string;
}
export interface Status {
  catalog: string;
  model: string;
  user: string;
  builder: boolean;
  auth: boolean;
}

let auth: Auth | null = null;
export function useAuth(a: Auth) {
  auth = a;
}

export class NotSignedIn extends Error {}

const hex = (bytes: ArrayBuffer) => [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");
async function sha256(body: BodyInit | undefined): Promise<string> {
  const data = body === undefined ? new Uint8Array() : typeof body === "string" ? new TextEncoder().encode(body) : new Uint8Array(await new Response(body).arrayBuffer());
  return hex(await crypto.subtle.digest("SHA-256", data));
}

// The headers a call to our own API needs. None for a link somewhere else (S3).
export async function headersFor(url: string, body?: BodyInit): Promise<Record<string, string>> {
  if (!auth?.on || !url.startsWith("/")) return {};
  const token = await auth.token();
  if (!token) throw new NotSignedIn("Sign in first.");
  return { "x-admin-token": token, "x-amz-content-sha256": await sha256(body) };
}

async function call<T>(method: string, url: string, body?: unknown): Promise<T> {
  const text = body === undefined ? undefined : JSON.stringify(body);
  const res = await fetch(url, {
    method,
    headers: { ...(text !== undefined ? { "Content-Type": "application/json" } : {}), ...(await headersFor(url, text)) },
    body: text,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((data as { error?: string }).error ?? `${res.status} ${res.statusText}`);
  return data as T;
}

const p = (id: string) => `/api/processes/${encodeURIComponent(id)}`;
const d = (id: string, name: string) => `${p(id)}/docs/${encodeURIComponent(name)}`;

// A document's bytes, once per file: the link to it, then the file.
const bytesOf = new Map<string, Promise<ArrayBuffer>>();

export const api = {
  status: () => call<Status>("GET", "/api/status"),
  list: () => call<Process[]>("GET", "/api/processes"),
  published: () => call<Process[]>("GET", "/api/published"),
  create: (name: string) => call<Version>("POST", "/api/processes", { name }),
  open: (id: string) => call<Opened>("GET", p(id)),
  get: (id: string, version: number) => call<Version>("GET", `${p(id)}/v/${version}`),
  save: (id: string, json: string, note: string) => call<Version>("POST", `${p(id)}/v`, { json, note }),
  publish: (id: string, version: number) => call<Process>("POST", `${p(id)}/publish`, { version }),
  rename: (id: string, title: string) => call<Version>("POST", `${p(id)}/rename`, { title }),
  unpublish: (id: string) => call<Process>("DELETE", `${p(id)}/publish`),
  deleteProcess: (id: string) => call<{ ok: true; rows: number }>("DELETE", p(id)),
  docs: (id: string) => call<DocInfo[]>("GET", `${p(id)}/docs`),
  // Three calls: where to put the bytes, the bytes, then the file's record.
  upload: async (id: string, file: File): Promise<DocInfo> => {
    const link = await call<{ url: string; method: string; headers?: Record<string, string> }>("POST", `${p(id)}/docs/upload`, { name: file.name, type: file.type, size: file.size });
    const put = await fetch(link.url, { method: link.method, headers: { ...(link.headers ?? {}), ...(await headersFor(link.url, file)) }, body: file });
    if (!put.ok) throw new Error(`The upload failed (${put.status})`);
    return call<DocInfo>("POST", `${d(id, file.name)}/register`);
  },
  removeDoc: (id: string, name: string) => call<{ ok: true }>("DELETE", d(id, name)),
  docBytes: (id: string, doc: Doc): Promise<ArrayBuffer> => {
    const key = `${id}/${doc.name}/${doc.sha256}`;
    if (!bytesOf.has(key)) {
      const job = (async () => {
        const { url } = await call<{ url: string }>("GET", `${d(id, doc.name)}/link`);
        const res = await fetch(url, { headers: await headersFor(url) });
        if (!res.ok) throw new Error("the document isn't there");
        return res.arrayBuffer();
      })();
      bytesOf.set(key, job);
      job.catch(() => bytesOf.delete(key));
    }
    return bytesOf.get(key)!;
  },
  people: () => call<Person[]>("GET", "/api/people"),
  invite: (email: string, builder: boolean) => call<Person>("POST", "/api/people", { email, builder }),
  setBuilder: (id: string, builder: boolean) => call<{ ok: true }>("PUT", `/api/people/${encodeURIComponent(id)}`, { builder }),
  // Demo only: made-up answers for this page text's forms, for the Run tab's Autofill button.
  demoSamples: (id: string, json: string) => call<{ samples: Record<string, string>; problems: string[]; cached: boolean }>("POST", `${p(id)}/demo-samples`, { json }),
  // One AI step of a run: what it drafts for the next step. Keepalive lines while it works, then
  // the result.
  aiStep: async (id: string, block: string, body: { json?: string; inputs: Values; files: Record<string, { file: string; type: string; data: string }> }): Promise<{ draft: Values; cost: number }> => {
    const url = `${p(id)}/steps/${encodeURIComponent(block)}`;
    const text = JSON.stringify(body);
    const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json", ...(await headersFor(url, text)) }, body: text });
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error ?? `${res.status} ${res.statusText}`);
    const events = (await res.text()).split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l) as { type: string; draft?: Values; cost?: number; message?: string });
    const last = events.filter((e) => e.type !== "keepalive").pop();
    if (last?.type !== "done") throw new Error(last?.message ?? "The step didn't finish");
    return { draft: last.draft ?? {}, cost: last.cost ?? 0 };
  },
  // The AI's run, streamed one JSON line per event.
  aiStream: async (id: string, body: { json: string; request: string; history: unknown[] }, signal: AbortSignal): Promise<Response> => {
    const url = `${p(id)}/ai`;
    const text = JSON.stringify(body);
    return fetch(url, { method: "POST", headers: { "Content-Type": "application/json", ...(await headersFor(url, text)) }, body: text, signal });
  },
};

// Hands the person a file: a download in the browser's usual way.
export function saveAs(name: string, bytes: ArrayBuffer | Blob, type = "application/octet-stream") {
  const url = URL.createObjectURL(bytes instanceof Blob ? bytes : new Blob([bytes], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
