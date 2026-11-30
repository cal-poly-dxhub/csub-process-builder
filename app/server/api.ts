// The API: the catalog, each process's documents, publishing, people, and the AI. route() serves
// it for the local server (a Vite plugin, below, inside `npm run dev`) and for the Lambda
// (lambda.ts). Every call comes with who's calling; builders can do everything, anyone else can
// only read and run what's published.

import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { applyEdits, modify } from "jsonc-parser";
import type { Plugin } from "vite";
import { DEFAULT_REQUEST } from "../src/aiview.ts";
import { busy, edit } from "./agent.ts";
import { fakeVerifier, Unauthorized, whoFrom, type Who } from "./auth.ts";
import { sourcesOf, type Version } from "./catalog.ts";
import { formKey } from "../src/formkey.ts";
import { typeOf } from "./docs.ts";
import { fakeSamples, makeSamples, type Made } from "./samples.ts";
import { fakeDraft, runStep, stepOf, type StepFile } from "./steps.ts";
import type { Values } from "../src/engine.ts";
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

export function send(res: ServerResponse, status: number, data: unknown) {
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

// An error for the log: its stack, and what caused it, which is often where AWS's own words are.
export function details(e: unknown): string {
  const lines: string[] = [];
  for (let x = e, depth = 0; x && depth < 5; x = (x as { cause?: unknown }).cause, depth++) {
    lines.push(`${depth ? "  caused by: " : ""}${(x as Error).stack ?? String(x)}`);
  }
  return lines.join("\n");
}

// The AWS login is missing or has run out: the SDKs' own errors for it, by name, never a word in a
// message (Bedrock's "Too many tokens" when it's busy is not a sign-in problem).
const SIGNED_OUT = new Set(["CredentialsProviderError", "TokenProviderError", "ExpiredToken", "ExpiredTokenException", "UnrecognizedClientException", "InvalidClientTokenId"]);
// AWS too busy: DynamoDB, S3 or Cognito. Bedrock's busy errors come through busy() instead.
const AWS_BUSY = new Set(["ThrottlingException", "TooManyRequestsException", "ProvisionedThroughputExceededException", "RequestLimitExceeded", "SlowDown"]);

// Plain words for the errors people will actually hit, and a third value, a reference, when the
// words hide what happened. Locally (`npm run dev`) the developer gets what to run and AWS's own
// message. Deployed, people get plain words only: AWS's messages can name the account and its
// roles. Anything unexpected gets a reference, and the caller logs it next to the details.
export function explain(e: unknown, local = !process.env.AWS_LAMBDA_FUNCTION_NAME): [number, string, string?] {
  if (e instanceof HttpError) return [e.status, e.message];
  if (e instanceof Unauthorized) return [401, e.message];
  const name = (e as { name?: string }).name ?? "";
  const status = (e as { status?: number }).status;
  const message = (e as Error).message ?? String(e);
  // The SDKs' sign-in error, here or as the cause: the Bedrock SDK wraps it in one of its own.
  let signedOut: Error | undefined;
  for (let x = e, depth = 0; x && depth < 5 && !signedOut; x = (x as { cause?: unknown }).cause, depth++) {
    if (SIGNED_OUT.has((x as Error).name)) signedOut = x as Error;
  }
  // Or Bedrock's answer to a model call made with a login that has since run out.
  if (!signedOut && (status === 401 || status === 403) && /security token/i.test(message)) signedOut = e as Error;
  if (signedOut) {
    if (local) return [503, `AWS sign-in needed. Run: aws sso login --profile ${process.env.AWS_PROFILE ?? "csub-admin"}  (${signedOut.message})`];
  } else if (busy(e) || AWS_BUSY.has(name)) {
    return [503, "It's busy right now, and was still busy after a few tries. Try again in a few minutes."];
  } else if (local) {
    if (name === "ResourceNotFoundException") return [503, `The catalog table isn't there yet. Run: npm run setup  (${message})`];
    return [500, message];
  }
  const ref = randomUUID().slice(0, 8);
  return [500, `Something went wrong on the server. Try again, and if it keeps happening, tell a builder this reference: ${ref}`, ref];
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

export async function route(service: Service, req: IncomingMessage, res: ServerResponse, log: Log = () => {}, who: Who): Promise<boolean> {
  const url = new URL(req.url ?? "/", "http://local");
  const parts = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);
  if (parts[0] !== "api") return false;
  const { catalog, docs } = service;
  const by = who.email;
  const builders = () => {
    if (!who.builder) throw new HttpError(403, "Builders only");
  };
  const method = req.method ?? "GET";
  const [, area, id, sub, a, b] = parts;

  if (area === "status" && method === "GET") {
    return send(res, 200, { catalog: service.where, model: service.options.fakeModel ? "a scripted fake (tests)" : service.options.model, user: by, builder: who.builder, auth: !!service.verifier }), true;
  }
  // /api/published: what the Processes screen lists
  if (area === "published" && !id && method === "GET") return send(res, 200, await catalog.published()), true;

  // /api/people: who can sign in. Builders invite, and say who else is a builder.
  if (area === "people") {
    builders();
    if (!id && method === "GET") return send(res, 200, await service.people.list()), true;
    if (!id && method === "POST") {
      const input = await jsonBody(req);
      const person = await service.people.invite(String(input.email ?? ""), input.builder === true).catch((e: Error) => {
        throw new HttpError(400, e.message);
      });
      log(`  invited ${person.email}${person.builder ? " as a builder" : ""}`);
      return send(res, 201, person), true;
    }
    if (id && method === "PUT") {
      const input = await jsonBody(req);
      await service.people.setBuilder(id, input.builder === true).catch((e: Error) => {
        throw new HttpError(400, e.message);
      });
      return send(res, 200, { ok: true }), true;
    }
    throw new HttpError(404, "Not found");
  }
  if (area !== "processes") throw new HttpError(404, "Not found");

  // /api/processes
  if (!id) {
    builders();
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

  // The process, its versions and its documents, in one read. Anyone signed in can read a
  // published process; for them, only its published version is listed.
  const opened = async () => {
    const o = await catalog.open(id);
    if (!o) throw new HttpError(404, `No process "${id}"`);
    if (who.builder) return o;
    const live = o.process.published?.version;
    if (!live) throw new HttpError(403, "This process isn't published");
    return { ...o, versions: o.versions.filter((v) => v.version === live) };
  };

  // /api/processes/:id
  if (!sub && method === "GET") return send(res, 200, await opened()), true;

  // DELETE /api/processes/:id: the process, every version, its documents' records and files.
  if (!sub && method === "DELETE") {
    builders();
    await opened();
    const rows = await catalog.remove(id);
    await docs.removeAll(id);
    log(`  deleted ${id}: ${rows} rows and its documents, by ${by}`);
    return send(res, 200, { ok: true, rows }), true;
  }

  // /api/processes/:id/publish: this version is the one the Processes screen runs
  if (sub === "publish" && !a && method === "POST") {
    builders();
    await opened();
    const version = Number((await jsonBody(req)).version);
    if (!Number.isInteger(version)) throw new HttpError(400, "Say which version to publish");
    const p = await catalog.publish(id, version, by).catch((e: Error) => {
      throw new HttpError(404, e.message);
    });
    log(`  published ${id} v${version}`);
    return send(res, 200, p), true;
  }

  // DELETE /api/processes/:id/publish: off the Processes screen, until it's published again.
  if (sub === "publish" && !a && method === "DELETE") {
    builders();
    await opened();
    const p = await catalog.unpublish(id);
    log(`  unpublished ${id}`);
    return send(res, 200, p), true;
  }

  // /api/processes/:id/rename: the process's name, everywhere at once. The newest version is saved
  // again under it (so an older one being looked at never comes back), and when the process is
  // published, staff see the new name straight away; what they go through changes only on Publish.
  if (sub === "rename" && !a && method === "POST") {
    builders();
    const { process, docs: list } = await opened();
    const title = String((await jsonBody(req)).title ?? "").trim();
    if (!title) throw new HttpError(400, "Give the process a name");
    let v = await catalog.get(id, process.latest);
    if (!v) throw new HttpError(404, `No version ${process.latest} of "${id}"`);
    if (v.title !== title) {
      const json = applyEdits(v.json, modify(v.json, ["title"], title, { formattingOptions: { insertSpaces: true, tabSize: 2, eol: "\n" } }));
      v = await catalog.save({ id, json, note: `Renamed to "${title}"`, sources: sourcesOf(list), by });
    }
    if (process.published && process.published.title !== title) await catalog.retitle(id, title);
    log(`  renamed ${id} to "${title}"`);
    return send(res, 200, v), true;
  }

  // /api/processes/:id/v[/:version]
  if (sub === "v") {
    if (!a && method === "POST") {
      builders();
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
      const { process } = await opened();
      if (!who.builder && process.published?.version !== version) throw new HttpError(403, "Only the published version");
      const v: Version | undefined = await catalog.get(id, version);
      if (!v) throw new HttpError(404, `No version ${version} of "${id}"`);
      return send(res, 200, v), true;
    }
  }

  // /api/processes/:id/ai: the AI edits the page it's given. Events stream back one JSON line
  // each; when it's done, a changed page is saved as a new version.
  if (sub === "ai" && method === "POST") {
    builders();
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
    // A line every 15s while the model thinks, so nothing between here and the browser gives up
    // on a quiet connection (CloudFront waits 60s at most). The page ignores it.
    const keepalive = setInterval(() => res.write('{"type":"keepalive"}\n'), 15_000);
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
      const [, message, ref] = explain(err);
      log(`  AI ${id}: failed${ref ? ` (reference ${ref})` : ""}: ${details(err)}`);
      write({ type: "error", message });
    }
    clearInterval(keepalive);
    res.end();
    return true;
  }

  // POST /api/processes/:id/steps/:block: one AI step of a run (server/steps.ts), for staff going
  // through what's published and builders trying the page they're editing. Only a builder can send
  // a page; for staff the step comes from the published version, so the page can't change what the
  // model is told. A keepalive line every 15s, then the result.
  if (sub === "steps" && a && method === "POST") {
    if (!service.options.runSteps) throw new HttpError(404, "AI steps are off");
    const o = await opened();
    const input = await jsonBody(req);
    let json: string;
    if (who.builder && typeof input.json === "string") json = input.json;
    else {
      const version = who.builder ? o.process.latest : o.process.published!.version;
      const v = await catalog.get(id, version);
      if (!v) throw new HttpError(404, `No version ${version} of "${id}"`);
      json = v.json;
    }
    let process: unknown;
    try {
      process = JSON.parse(json);
    } catch {
      throw new HttpError(400, "The page doesn't parse");
    }
    const step = stepOf(process, a);
    if (!step) throw new HttpError(404, `No AI step "${a}" that leads to a question or a form`);
    // Only the answers the step names, and only files among them.
    const given = (input.inputs ?? {}) as Record<string, unknown>;
    const sent = (input.files ?? {}) as Record<string, unknown>;
    const inputs: Values = {};
    const files: Record<string, StepFile> = {};
    for (const n of step.inputs) {
      const v = given[n];
      if (typeof v === "string" || typeof v === "number") inputs[n] = v;
      else if (v && typeof v === "object" && typeof (v as { file?: unknown }).file === "string") inputs[n] = { file: (v as { file: string }).file, size: 0, type: "", key: "" };
      const f = sent[n] as Partial<StepFile> | undefined;
      if (f && typeof f.data === "string" && typeof f.type === "string") files[n] = { file: String(f.file ?? n), type: f.type, data: f.data };
    }
    res.statusCode = 200;
    res.setHeader("Content-Type", "application/x-ndjson");
    res.setHeader("Cache-Control", "no-cache");
    const stop = new AbortController();
    res.on("close", () => {
      if (!res.writableEnded) stop.abort();
    });
    const keepalive = setInterval(() => res.write('{"type":"keepalive"}\n'), 15_000);
    try {
      const out = service.options.fakeModel ? { draft: fakeDraft(step.target), cost: 0 } : await runStep(service.newModel(), step, inputs, files, stop.signal);
      log(`  AI step ${id}/${a}: ${Object.keys(out.draft).length} answers${Object.keys(files).length ? `, read ${Object.keys(files).length} files` : ""}; about $${out.cost.toFixed(3)}`);
      res.write(`${JSON.stringify({ type: "done", ...out })}\n`);
    } catch (e) {
      const [, message, ref] = explain(e);
      log(`  AI step ${id}/${a}: failed${ref ? ` (reference ${ref})` : ""}: ${details(e)}`);
      res.write(`${JSON.stringify({ type: "error", message })}\n`);
    }
    clearInterval(keepalive);
    res.end();
    return true;
  }

  // /api/processes/:id/demo-samples: made-up answers for the Run tab's Autofill button. Demo only;
  // the page's text in, answers out, nothing saved to the process.
  if (sub === "demo-samples" && method === "POST") {
    builders();
    await opened();
    const json = String((await jsonBody(req)).json ?? "");
    try {
      JSON.parse(json);
    } catch {
      throw new HttpError(400, "The JSON doesn't parse, so there's nothing to fill in");
    }
    const store = service.samples;
    const key = `${id}\n${formKey(json)}`; // one call at a time per form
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

  // /api/processes/:id/docs: the process's documents. Adding one takes three calls: "upload"
  // says where to put the bytes (the API's own bytes route locally, a signed S3 link deployed),
  // the browser puts them there, then "register" works out the file's record and keeps it.
  if (sub === "docs") {
    const { docs: list } = await opened();
    const refused = (e: Error) => {
      throw new HttpError(400, e.message);
    };
    if (!a && method === "GET") return send(res, 200, list), true;
    if (a === "upload" && !b && method === "POST") {
      builders();
      const input = await jsonBody(req);
      return send(res, 200, await docs.uploadLink(id, String(input.name ?? ""), String(input.type ?? ""), Number(input.size ?? 0)).catch(refused)), true;
    }
    if (a && b === "bytes" && method === "PUT") {
      builders();
      if (service.options.bucket) throw new HttpError(404, "Deployed, the bytes go straight to S3");
      await docs.save(id, a, await body(req)).catch(refused);
      return send(res, 200, { ok: true }), true;
    }
    if (a && b === "register" && method === "POST") {
      builders();
      const doc = await docs.describe(id, a).catch(refused);
      return send(res, 201, await catalog.putDoc(id, doc, by)), true;
    }
    if (a && b === "link" && method === "GET") {
      if (!list.some((d) => d.name === a)) throw new HttpError(404, `No document "${a}"`);
      return send(res, 200, { url: await docs.downloadLink(id, a) }), true;
    }
    if (a && !b && method === "GET") {
      if (!list.some((d) => d.name === a)) throw new HttpError(404, `No document "${a}"`);
      if (service.options.bucket) {
        res.statusCode = 302;
        res.setHeader("Location", await docs.downloadLink(id, a));
        res.end();
        return true;
      }
      const bytes = await docs.read(id, a).catch(() => {
        throw new HttpError(404, `No document "${a}"`);
      });
      res.setHeader("Content-Type", typeOf(a) ?? "application/octet-stream");
      if (url.searchParams.has("download")) res.setHeader("Content-Disposition", `attachment; filename="${a}"`);
      res.end(bytes);
      return true;
    }
    if (a && !b && method === "DELETE") {
      builders();
      await catalog.removeDoc(id, a);
      await docs.remove(id, a);
      return send(res, 200, { ok: true }), true;
    }
  }

  throw new HttpError(404, "Not found");
}

// The local server: no sign-in, and everyone is the one local builder. ADMIN_ASSISTANT_AUTH=fake, for the
// browser checks, serves a config.json that makes the page sign in, and takes any token at its
// word.
export function api(): Plugin {
  let ready: Promise<Service> | undefined;
  return {
    name: "admin-assistant-api",
    configureServer(server) {
      if (process.env.VITEST) return; // unit tests run without the API, and never reach AWS
      const options = optionsFrom(process.env, server.config.root);
      const local: Who = { email: options.user, builder: true };
      const fake = options.auth === "fake" ? fakeVerifier() : undefined;
      ready = start(options);
      ready.then(
        (s) => server.config.logger.info(`  admin-assistant: catalog in ${s.where}; AI model ${options.fakeModel ? "scripted fake" : options.model}`),
        (e) => server.config.logger.error(`  admin-assistant: couldn't start the catalog: ${explain(e)[1]}`),
      );
      server.middlewares.use((req, res, next) => {
        if (fake && req.url === "/config.json") return send(res, 200, { region: options.region, userPoolId: "local_fake", clientId: "fake", fake: true });
        if (!req.url?.startsWith("/api/")) return next();
        (async () => {
          try {
            const who = fake ? await whoFrom(req, fake) : local;
            const handled = await route(await ready!, req, res, (line) => server.config.logger.info(line, { timestamp: true }), who);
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
