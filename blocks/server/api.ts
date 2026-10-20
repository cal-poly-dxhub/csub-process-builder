// The local server's API, as a Vite plugin: the catalog, each process's documents, publishing,
// and the AI. Runs inside `npm run dev`, which is where the AWS login lives; the page never sees it.

import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import type { Plugin } from "vite";
import { DEFAULT_REQUEST } from "../src/aiview.ts";
import { edit } from "./agent.ts";
import { sourcesOf, type Version } from "./catalog.ts";
import { DocStore } from "./docs.ts";
import { fakeSamples, makeSamples, SampleStore, type Made } from "./samples.ts";
import { optionsFrom, start, type Service } from "./service.ts";

class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

async function body(req: IncomingMessage, limit = 25 * 1024 * 1024): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > limit) throw new HttpError(413, "Too large");
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks);
}

async function jsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  try {
    return JSON.parse((await body(req)).toString("utf8") || "{}");
  } catch {
    throw new HttpError(400, "The request wasn't JSON");
  }
}

function send(res: ServerResponse, status: number, data: unknown) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json");
  res.end(JSON.stringify(data));
}

export { DEFAULT_REQUEST };

// "Travel claim" -> "travel-claim"
export function slug(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);
}

export function skeleton(id: string, title: string): string {
  return JSON.stringify(
    {
      id,
      title,
      description: "",
      examples: [],
      start: "start",
      blocks: [{ id: "start", type: "info", title: "Not written yet", text: "This process hasn't been written yet." }],
    },
    null,
    2,
  );
}

// Plain words for the errors people will actually hit.
function explain(e: unknown): [number, string] {
  if (e instanceof HttpError) return [e.status, e.message];
  const name = (e as { name?: string }).name ?? "";
  const message = (e as Error).message ?? String(e);
  if (/Token|SSO|expired|credential/i.test(name + message)) {
    return [503, `AWS sign-in needed. Run: aws sso login --profile ${process.env.AWS_PROFILE ?? "csub-admin"}  (${message})`];
  }
  if (name === "ResourceNotFoundException") return [503, `The catalog table isn't there yet. Run: npm run setup  (${message})`];
  if (/overloaded/i.test(message)) return [503, "Bedrock is busy (overloaded) and was still busy after a few tries. Try again in a few minutes."];
  return [500, message];
}

// One line per AI event in the terminal running `npm run dev`, so a long run can be followed there.
export type Log = (line: string) => void;
function logEvent(log: Log, id: string, e: { type: string } & Record<string, unknown>) {
  const at = `  AI ${id}:`;
  if (e.type === "start") log(`${at} ${e.model} reading ${e.docs} documents`);
  else if (e.type === "note") log(`${at} ${String(e.text).split("\n")[0].slice(0, 160)}`);
  else if (e.type === "edit") log(`${at} ${e.tool}: ${e.errors} errors, ${(e.problems as string[]).length} problems`);
  else if (e.type === "refused") log(`${at} edit refused: ${e.reason}`);
  else if (e.type === "done") log(`${at} done${e.version ? `, saved v${e.version}` : ", nothing changed"}${e.stoppedEarly ? ` (stopped early: ${e.stoppedEarly})` : ""}; about $${(e.cost as number).toFixed(2)}`);
  else if (e.type === "error") log(`${at} error: ${e.message}`);
}

// Demo samples being made now, so a second ask for the same page waits for the first.
const making = new Map<string, Promise<Made>>();

export async function route(service: Service, req: IncomingMessage, res: ServerResponse, log: Log = () => {}): Promise<boolean> {
  const url = new URL(req.url ?? "/", "http://local");
  const parts = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);
  if (parts[0] !== "api") return false;
  const { catalog, docs } = service;
  const by = service.options.user; // who's doing it; from the sign-in once there is one
  const method = req.method ?? "GET";
  const [, area, id, sub, a, b] = parts;

  if (area === "status" && method === "GET") {
    return send(res, 200, { catalog: service.where, model: service.options.fakeModel ? "a scripted fake (tests)" : service.options.model, user: by }), true;
  }
  // /api/published: what the Processes tab lists
  if (area === "published" && !id && method === "GET") return send(res, 200, await catalog.published()), true;
  if (area !== "processes") throw new HttpError(404, "Not found");

  // /api/processes
  if (!id) {
    if (method === "GET") return send(res, 200, await catalog.list()), true;
    if (method === "POST") {
      const name = String((await jsonBody(req)).name ?? "").trim();
      const newId = slug(name);
      if (!newId) throw new HttpError(400, "Give the process a name");
      if (await catalog.open(newId)) throw new HttpError(409, `There's already a process with the id "${newId}"`);
      const v = await catalog.create({ id: newId, json: skeleton(newId, name), owner: by, note: "New process", sources: [], by });
      return send(res, 201, v), true;
    }
  }

  // The process, its versions and its documents, in one read.
  const opened = async () => {
    const o = await catalog.open(id);
    if (!o) throw new HttpError(404, `No process "${id}"`);
    return o;
  };

  // /api/processes/:id
  if (!sub && method === "GET") return send(res, 200, await opened()), true;

  // /api/processes/:id/publish: this version is the one the Processes tab runs
  if (sub === "publish" && !a && method === "POST") {
    await opened();
    const version = Number((await jsonBody(req)).version);
    if (!Number.isInteger(version)) throw new HttpError(400, "Say which version to publish");
    const p = await catalog.publish(id, version, by).catch((e: Error) => {
      throw new HttpError(404, e.message);
    });
    log(`  published ${id} v${version}`);
    return send(res, 200, p), true;
  }

  // /api/processes/:id/v[/:version]
  if (sub === "v") {
    if (!a && method === "POST") {
      const { docs: list } = await opened();
      const input = await jsonBody(req);
      const json = String(input.json ?? "");
      let parsedId: unknown;
      try {
        parsedId = (JSON.parse(json) as { id?: unknown }).id;
      } catch {
        parsedId = undefined;
      }
      if (parsedId !== undefined && parsedId !== id) throw new HttpError(400, `The JSON's id is "${String(parsedId)}", but this process is "${id}"`);
      const v = await catalog.save({ id, json, note: String(input.note ?? "Saved from the editor"), sources: sourcesOf(list), by });
      return send(res, 201, v), true;
    }
    const version = Number(a);
    if (!Number.isInteger(version)) throw new HttpError(404, "Not found");
    if (!b && method === "GET") {
      const v: Version | undefined = await catalog.get(id, version);
      if (!v) throw new HttpError(404, `No version ${version} of "${id}"`);
      return send(res, 200, v), true;
    }
  }

  // /api/processes/:id/ai: the AI edits the page it's given. Events stream back one JSON line
  // each; when it's done, a changed page is saved as a new version.
  if (sub === "ai" && method === "POST") {
    const { docs: list } = await opened();
    const input = await jsonBody(req);
    const json = String(input.json ?? "");
    const request = String(input.request ?? "").trim() || DEFAULT_REQUEST;
    // The conversation so far, from the page: each request and the reply it got. Kept short.
    const history = (Array.isArray(input.history) ? input.history : [])
      .filter((h): h is { request: string; reply: string } => typeof h?.request === "string" && typeof h?.reply === "string")
      .slice(-10)
      .map((h) => ({ request: h.request.slice(0, 4000), reply: h.reply.slice(0, 6000) }));
    const withBytes = await Promise.all(list.map(async (doc) => ({ doc, bytes: await docs.read(id, doc.name) })));
    res.statusCode = 200;
    res.setHeader("Content-Type", "application/x-ndjson");
    res.setHeader("Cache-Control", "no-cache");
    const write = (e: { type: string } & Record<string, unknown>) => {
      logEvent(log, id, e);
      res.write(`${JSON.stringify(e)}\n`);
    };
    const stop = new AbortController();
    res.on("close", () => {
      if (res.writableEnded) return;
      log(`  AI ${id}: the page went away, stopping`);
      stop.abort();
    });
    try {
      for await (const e of edit(service.newModel(), { id, json, request, history, docs: withBytes }, stop.signal)) {
        if (e.type !== "done" || !e.changed) {
          write(e as { type: string } & Record<string, unknown>);
          continue;
        }
        const note = `AI: ${request.length > 70 ? `${request.slice(0, 70)}...` : request}${e.stoppedEarly ? " (stopped early)" : ""}`;
        const saved = await catalog.save({ id, json: e.json, note, sources: sourcesOf(list), by });
        write({ ...e, version: saved.version });
      }
    } catch (err) {
      write({ type: "error", message: explain(err)[1] });
    }
    res.end();
    return true;
  }

  // /api/processes/:id/demo-samples: made-up answers for the Run tab's Autofill button. Demo only;
  // the page's text in, answers out, nothing saved to the process.
  if (sub === "demo-samples" && method === "POST") {
    await opened();
    const json = String((await jsonBody(req)).json ?? "");
    try {
      JSON.parse(json);
    } catch {
      throw new HttpError(400, "The JSON doesn't parse, so there's nothing to fill in");
    }
    const store = new SampleStore(path.join(service.options.data, "demo-samples"));
    const key = `${id}\n${json}`;
    let made = await store.get(id, json);
    const cached = !!made;
    if (!made) {
      if (!making.has(key)) {
        const today = new Date().toISOString().slice(0, 10);
        const job = (service.options.fakeModel
          ? Promise.resolve({ samples: fakeSamples(JSON.parse(json), today), problems: [], cost: 0 })
          : makeSamples(service.newModel(), json, today)
        ).then(async (m) => (await store.save(id, json, m), m));
        making.set(key, job.finally(() => making.delete(key)));
      }
      made = await making.get(key)!;
    }
    log(`  demo samples ${id}: ${Object.keys(made.samples).length} answers, ${made.problems.length} problems${cached ? " (made earlier)" : `; about $${made.cost.toFixed(3)}`}`);
    return send(res, 200, { ...made, cached }), true;
  }

  // /api/processes/:id/docs[/:name]
  if (sub === "docs") {
    const { docs: list } = await opened();
    if (!a && method === "GET") return send(res, 200, list), true;
    if (!a && method === "POST") {
      const name = url.searchParams.get("name") ?? "";
      const doc = await docs.save(id, name, await body(req));
      return send(res, 201, await catalog.putDoc(id, doc, by)), true;
    }
    if (a && method === "GET") {
      const bytes = await docs.read(id, a).catch(() => {
        throw new HttpError(404, `No document "${a}"`);
      });
      res.setHeader("Content-Type", DocStore.typeOf(a) ?? "application/octet-stream");
      res.end(bytes);
      return true;
    }
    if (a && method === "DELETE") {
      await catalog.removeDoc(id, DocStore.clean(a));
      await docs.remove(id, a);
      return send(res, 200, { ok: true }), true;
    }
  }

  throw new HttpError(404, "Not found");
}

export function api(): Plugin {
  let ready: Promise<Service> | undefined;
  return {
    name: "blocks-api",
    configureServer(server) {
      if (process.env.VITEST) return; // unit tests run without the API, and never reach AWS
      const options = optionsFrom(process.env, server.config.root);
      ready = start(options);
      ready.then(
        (s) => server.config.logger.info(`  blocks: catalog in ${s.where}; AI model ${options.fakeModel ? "scripted fake" : options.model}`),
        (e) => server.config.logger.error(`  blocks: couldn't start the catalog: ${explain(e)[1]}`),
      );
      server.middlewares.use((req, res, next) => {
        if (!req.url?.startsWith("/api/")) return next();
        (async () => {
          try {
            const handled = await route(await ready!, req, res, (line) => server.config.logger.info(line, { timestamp: true }));
            if (!handled) next();
          } catch (e) {
            const [status, message] = explain(e);
            send(res, status, { error: message });
          }
        })();
      });
    },
  };
}
