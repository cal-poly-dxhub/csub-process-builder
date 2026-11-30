// The API over a real HTTP server, the way the page and the Lambda call it: who may do what, and
// the three-call document upload. Offline: a local catalog file, documents on disk, the fake model.

import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { APIConnectionError, APIError } from "@anthropic-ai/sdk";
import { ResourceNotFoundException } from "@aws-sdk/client-dynamodb";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { explain, route } from "../server/api.ts";
import { fakeVerifier, Unauthorized, whoFrom, type Who } from "../server/auth.ts";
import { optionsFrom, start, type Service } from "../server/service.ts";

const ROOT = path.join(__dirname, "..");
const BUILDER: Who = { email: "pat@example.edu", builder: true };
const STAFF: Who = { email: "sam@example.edu", builder: false };

let service: Service;
let server: http.Server;
let base = "";
let who: Who = BUILDER;

beforeAll(async () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), "admin-assistant-api-"));
  service = await start(optionsFrom({ ADMIN_ASSISTANT_OFFLINE: "1", ADMIN_ASSISTANT_FAKE_MODEL: "1", ADMIN_ASSISTANT_DATA: data }, ROOT));
  server = http.createServer((req, res) => {
    route(service, req, res, () => {}, who).catch((e) => {
      res.statusCode = (e as { status?: number }).status ?? 500;
      res.end(JSON.stringify({ error: (e as Error).message }));
    });
  });
  await new Promise<void>((r) => server.listen(0, r));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
afterAll(() => server.close());

const call = async (method: string, url: string, body?: unknown, raw?: Buffer) => {
  const res = await fetch(base + url, {
    method,
    headers: raw ? { "Content-Type": "application/octet-stream" } : body ? { "Content-Type": "application/json" } : undefined,
    body: raw ? new Uint8Array(raw) : body ? JSON.stringify(body) : undefined,
    redirect: "manual",
  });
  const text = await res.text();
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    data = text;
  }
  return { status: res.status, data: data as Record<string, unknown> & unknown[] };
};

describe("who may do what", () => {
  test("status says who's calling, and whether sign-in is on", async () => {
    who = BUILDER;
    expect((await call("GET", "/api/status")).data).toMatchObject({ user: "pat@example.edu", builder: true, auth: false });
  });

  test("builders see every process; others only what's published, at its published version", async () => {
    who = BUILDER;
    expect((await call("GET", "/api/processes")).data.length).toBe(2); // the two examples, seeded and published
    const { data: v2 } = await call("POST", "/api/processes/student-hire/v", { json: '{"id":"student-hire","title":"Hire, edited","start":"s","blocks":[{"id":"s","type":"info","title":"S","text":"."}]}', note: "n" });
    expect(v2.version).toBe(2);
    who = STAFF;
    expect((await call("GET", "/api/processes")).status).toBe(403);
    expect(((await call("GET", "/api/published")).data as { id: string }[]).map((p) => p.id)).toEqual(["hospitality", "student-hire"]);
    const opened = await call("GET", "/api/processes/student-hire");
    expect(opened.status).toBe(200);
    expect((opened.data.versions as { version: number }[]).map((v) => v.version)).toEqual([1]); // not the unpublished v2
    expect((await call("GET", "/api/processes/student-hire/v/1")).status).toBe(200);
    expect((await call("GET", "/api/processes/student-hire/v/2")).status).toBe(403);
    for (const [method, url, body] of [
      ["POST", "/api/processes", { name: "X" }],
      ["POST", "/api/processes/student-hire/v", { json: "{}" }],
      ["POST", "/api/processes/student-hire/publish", { version: 2 }],
      ["POST", "/api/processes/student-hire/ai", { json: "{}" }],
      ["POST", "/api/processes/student-hire/demo-samples", { json: "{}" }],
      ["POST", "/api/processes/student-hire/docs/upload", { name: "a.md", type: "text/markdown", size: 1 }],
      ["DELETE", "/api/processes/student-hire/docs/form-105.pdf"],
      ["GET", "/api/people"],
      ["POST", "/api/people", { email: "x@example.edu" }],
    ] as [string, string, unknown?][]) {
      expect((await call(method, url, body)).status, `${method} ${url}`).toBe(403);
    }
    who = BUILDER;
    await call("POST", "/api/processes", { name: "Unpublished" });
    who = STAFF;
    expect((await call("GET", "/api/processes/unpublished")).status).toBe(403);
  });

  test("the token header: no token, a bad one, a usable one", async () => {
    const verifier = fakeVerifier();
    const token = (payload: object) => `h.${Buffer.from(JSON.stringify(payload)).toString("base64url")}.s`;
    const req = (header?: string) => ({ headers: header === undefined ? {} : { "x-admin-token": header } }) as unknown as http.IncomingMessage;
    await expect(whoFrom(req(), verifier)).rejects.toThrow("Sign in first.");
    await expect(whoFrom(req("nonsense"), verifier)).rejects.toThrow("Not a usable token");
    expect(await whoFrom(req(`Bearer ${token({ email: "a@example.edu", email_verified: true, "cognito:groups": ["builders"] })}`), verifier)).toEqual({ email: "a@example.edu", builder: true });
    expect(await whoFrom(req(token({ email: "b@example.edu", email_verified: true })), verifier)).toEqual({ email: "b@example.edu", builder: false });
    expect(await whoFrom(req(token({ email: "c@example.edu", email_verified: "true" })), verifier)).toEqual({ email: "c@example.edu", builder: false });
  });

  // Someone who changed their account's email to a builder's: Cognito marks it unverified. Refused,
  // so they can't sign anything as the builder; and builder or not was never the email's to say.
  test("the token header: an email that isn't verified is refused", async () => {
    const verifier = fakeVerifier();
    const token = (payload: object) => `h.${Buffer.from(JSON.stringify(payload)).toString("base64url")}.s`;
    const req = (payload: object) => ({ headers: { "x-admin-token": token(payload) } }) as unknown as http.IncomingMessage;
    for (const claims of [
      { email: "pat@example.edu", email_verified: false },
      { email: "pat@example.edu" },
      { email: "pat@example.edu", email_verified: false, "cognito:groups": ["builders"] },
      { email_verified: true },
    ]) {
      await expect(whoFrom(req(claims), verifier)).rejects.toBeInstanceOf(Unauthorized);
    }
    await expect(whoFrom(req({ email: "pat@example.edu", email_verified: false }), verifier)).rejects.toThrow("isn't verified");
  });

  test("people: locally, just the one builder and no inviting", async () => {
    who = BUILDER;
    expect((await call("GET", "/api/people")).data).toEqual([{ id: "Local user", email: "Local user", builder: true, status: "Signed up", invitedAt: "" }]);
    const invited = await call("POST", "/api/people", { email: "x@example.edu", builder: true });
    expect(invited.status).toBe(400);
    expect(invited.data.error).toContain("no sign-in locally");
  });
});

describe("deleting a process", () => {
  test("builders only; the versions, the document records and the files all go", async () => {
    who = BUILDER;
    await call("POST", "/api/processes", { name: "Throwaway" });
    const where = await call("POST", "/api/processes/throwaway/docs/upload", { name: "a.md", type: "text/markdown", size: 3 });
    await call("PUT", where.data.url as string, undefined, Buffer.from("# A"));
    await call("POST", "/api/processes/throwaway/docs/a.md/register");
    who = STAFF;
    expect((await call("DELETE", "/api/processes/throwaway")).status).toBe(403);
    who = BUILDER;
    const gone = await call("DELETE", "/api/processes/throwaway");
    expect(gone.status).toBe(200);
    expect(gone.data.rows).toBe(3); // the list entry, v1, the document
    expect((await call("GET", "/api/processes/throwaway")).status).toBe(404);
    expect(fs.existsSync(path.join(service.options.data, "docs", "throwaway"))).toBe(false);
    expect(((await call("GET", "/api/processes")).data as { id: string }[]).map((p) => p.id)).not.toContain("throwaway");
    expect((await call("DELETE", "/api/processes/throwaway")).status).toBe(404);
  });
});

describe("documents, in three calls", () => {
  test("upload says where, the bytes go there, register keeps the record; then a link, and delete", async () => {
    who = BUILDER;
    const where = await call("POST", "/api/processes/student-hire/docs/upload", { name: "notes.md", type: "text/markdown", size: 7 });
    expect(where.data).toEqual({ url: "/api/processes/student-hire/docs/notes.md/bytes", method: "PUT" });
    expect((await call("PUT", where.data.url as string, undefined, Buffer.from("# Notes"))).status).toBe(200);
    const doc = await call("POST", "/api/processes/student-hire/docs/notes.md/register");
    expect(doc.status).toBe(201);
    expect(doc.data).toMatchObject({ name: "notes.md", size: 7, type: "text/markdown", fields: null, savedBy: "pat@example.edu" });
    const listed = (await call("GET", "/api/processes/student-hire/docs")).data as { name: string }[];
    expect(listed.map((d) => d.name)).toEqual(["form-105.pdf", "form-108.pdf", "notes.md"]);
    expect((await call("GET", "/api/processes/student-hire/docs/notes.md/link")).data).toEqual({ url: "/api/processes/student-hire/docs/notes.md" });
    expect((await call("GET", "/api/processes/student-hire/docs/notes.md")).data).toBe("# Notes");
    who = STAFF;
    expect((await call("GET", "/api/processes/student-hire/docs/notes.md/link")).status).toBe(200); // published, so readable
    who = BUILDER;
    expect((await call("DELETE", "/api/processes/student-hire/docs/notes.md")).status).toBe(200);
    expect((await call("GET", "/api/processes/student-hire/docs/notes.md/link")).status).toBe(404);
  });

  test("only PDF, text and markdown, under 20 MB, and no folders in names", async () => {
    who = BUILDER;
    expect((await call("POST", "/api/processes/student-hire/docs/upload", { name: "virus.exe", type: "x", size: 1 })).data.error).toContain("Only PDF, text and markdown");
    expect((await call("POST", "/api/processes/student-hire/docs/upload", { name: "big.pdf", type: "application/pdf", size: 21 * 1024 * 1024 })).data.error).toContain("over 20 MB");
    expect((await call("POST", "/api/processes/student-hire/docs/upload", { name: "../../etc/passwd.md", type: "x", size: 1 })).data.url).toBe("/api/processes/student-hire/docs/passwd.md/bytes");
  });
});

describe("AI steps in a run", () => {
  // The reply's last line: one line parses as JSON on its own; with keepalives before it, it doesn't.
  const last = (data: unknown) => (typeof data === "string" ? JSON.parse(data.trim().split("\n").pop()!) : data);
  const page = async () => {
    who = BUILDER;
    const opened = (await call("GET", "/api/processes/hospitality")).data as unknown as { versions: { version: number }[] };
    return JSON.parse((await call("GET", `/api/processes/hospitality/v/${opened.versions[0].version}`)).data.json as string);
  };

  test("staff get the published step, whatever page they send, and only for the step's own answers", async () => {
    who = STAFF;
    const r = await call("POST", "/api/processes/hospitality/steps/read_receipt", { json: '{"blocks":[]}', inputs: { receipt: { file: "receipt.pdf" } } });
    expect(r.status).toBe(200);
    expect(last(r.data)).toMatchObject({ type: "done", draft: { meal: expect.any(String), headcount: 1, total: 1 } });
  });

  test("a builder tries the page they're editing; staff can't send one", async () => {
    const edited = await page();
    edited.blocks.find((b: { id: string }) => b.id === "read_receipt").id = "read_it";
    who = BUILDER;
    expect(last((await call("POST", "/api/processes/hospitality/steps/read_it", { json: JSON.stringify(edited), inputs: {} })).data)).toMatchObject({ type: "done" });
    who = STAFF;
    expect((await call("POST", "/api/processes/hospitality/steps/read_it", { json: JSON.stringify(edited), inputs: {} })).status).toBe(404);
  });

  test("only AI steps, and only on what the caller may see", async () => {
    who = BUILDER;
    expect((await call("POST", "/api/processes/hospitality/steps/occasion", { inputs: {} })).status).toBe(404);
    who = STAFF;
    expect((await call("POST", "/api/processes/unpublished/steps/read_receipt", { inputs: {} })).status).toBe(403);
  });
});

describe("explain: what the page is told when something fails", () => {
  // Built the way the Anthropic SDK builds them from Bedrock's answers.
  const bedrock = (status: number, message: string) => APIError.generate(status, { message }, undefined, new Headers());
  const LOCAL = true;
  const DEPLOYED = false;

  test("Bedrock busy is busy, not a sign-in problem, locally and deployed", () => {
    const busy = bedrock(429, "Too many tokens, please wait before trying again.");
    for (const local of [LOCAL, DEPLOYED]) {
      const [status, message, ref] = explain(busy, local);
      expect(status).toBe(503);
      expect(message).toContain("busy right now");
      expect(message).not.toMatch(/sso|sign-in|profile/i);
      expect(ref).toBeUndefined();
    }
  });

  test("a model call that's too long is reported as itself, not as a sign-in", () => {
    const long = bedrock(400, "prompt is too long: 250000 tokens > 200000 maximum");
    expect(explain(long, LOCAL)).toEqual([500, "400 prompt is too long: 250000 tokens > 200000 maximum"]);
    expect(explain(long, DEPLOYED)[1]).not.toMatch(/tokens|sso/i);
  });

  test("an AWS login that has run out: what to run, locally; deployed, plain words and a reference", () => {
    const expired = [
      Object.assign(new Error("The SSO session associated with this profile has expired or is otherwise invalid."), { name: "CredentialsProviderError" }),
      Object.assign(new Error("The security token included in the request is expired"), { name: "ExpiredTokenException" }),
      bedrock(403, "The security token included in the request is expired"),
      // How the Bedrock SDK hands it over: its own error, with AWS's as the cause.
      new APIConnectionError({
        message: "Failed to resolve AWS credentials from the credential provider chain.",
        cause: Object.assign(new Error("The SSO session token associated with profile=x was not found or is invalid."), { name: "CredentialsProviderError" }),
      }),
    ];
    for (const e of expired) {
      const [status, message] = explain(e, LOCAL);
      expect(status).toBe(503);
      expect(message).toMatch(/^AWS sign-in needed\. Run: aws sso login --profile \S+/);
      const [deployedStatus, words, ref] = explain(e, DEPLOYED);
      expect(deployedStatus).toBe(500);
      expect(words).not.toMatch(/sso|profile|security token/i);
      expect(ref).toMatch(/^[0-9a-f]{8}$/);
      expect(words).toContain(ref);
    }
  });

  test("anything else: AWS's own message locally; deployed, none of it, and a reference", () => {
    const denied = Object.assign(new Error("User: arn:aws:sts::123456789012:assumed-role/Fn/x is not authorized to perform: dynamodb:Query"), { name: "AccessDeniedException" });
    expect(explain(denied, LOCAL)).toEqual([500, denied.message]);
    const [status, words, ref] = explain(denied, DEPLOYED);
    expect(status).toBe(500);
    expect(words).not.toMatch(/123456789012|assumed-role|dynamodb/);
    expect(words).toContain(`reference: ${ref}`);
    expect(explain(denied, DEPLOYED)[2]).not.toBe(ref); // one per failure

    const noTable = new ResourceNotFoundException({ message: "Requested resource not found", $metadata: {} });
    expect(explain(noTable, LOCAL)[1]).toMatch(/^The catalog table isn't there yet\. Run: npm run setup/);
    expect(explain(noTable, DEPLOYED)[1]).toMatch(/^Something went wrong on the server/);
  });

  test("the app's own words pass through as they are", () => {
    for (const local of [LOCAL, DEPLOYED]) expect(explain(new Unauthorized("Sign in first."), local)).toEqual([401, "Sign in first."]);
  });
});
