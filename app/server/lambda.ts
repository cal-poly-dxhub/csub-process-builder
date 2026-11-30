// The server on Lambda: a plain Node HTTP server that the Lambda Web Adapter (a layer, set up in
// infra/) forwards each request to, streaming the response back. The same route() as the local
// server; here every call carries a sign-in token, checked first.
//
// Settings come from the environment (infra/ sets them). The user pool and app client ids come
// from one Parameter Store value, read once at start: a direct reference would be a
// CloudFormation cycle (the pool's invite email names the site, the site sends /api to this
// function, and this function would name the pool).

import http from "node:http";
import { GetParameterCommand, SSMClient } from "@aws-sdk/client-ssm";
import { details, explain, route, send } from "./api.ts";
import { Unauthorized, whoFrom, type Who } from "./auth.ts";
import { optionsFrom, start, type Service } from "./service.ts";

const log = (line: string) => console.log(line.trim());

async function authFromParameter(name: string, region: string): Promise<{ userPoolId: string; clientId: string }> {
  const out = await new SSMClient({ region }).send(new GetParameterCommand({ Name: name }));
  const value = JSON.parse(out.Parameter?.Value ?? "{}") as { userPoolId?: string; clientId?: string };
  if (!value.userPoolId || !value.clientId) throw new Error(`${name} doesn't hold userPoolId and clientId`);
  return { userPoolId: value.userPoolId, clientId: value.clientId };
}

async function boot(): Promise<Service> {
  const options = optionsFrom(process.env, process.cwd());
  if (!options.auth && process.env.ADMIN_ASSISTANT_AUTH_PARAMETER) options.auth = await authFromParameter(process.env.ADMIN_ASSISTANT_AUTH_PARAMETER, options.region);
  if (!options.auth) throw new Error("No sign-in configured: set ADMIN_ASSISTANT_AUTH_PARAMETER, or ADMIN_ASSISTANT_USER_POOL_ID and ADMIN_ASSISTANT_CLIENT_ID");
  const service = await start(options);
  log(`admin-assistant: catalog in ${service.where}; documents in ${service.docs.where}; model ${options.model}`);
  return service;
}

const ready = boot();
const port = Number(process.env.PORT ?? 8080);

http
  .createServer(async (req, res) => {
    // The adapter's readiness check, and anything that isn't the API.
    if (!req.url?.startsWith("/api/")) {
      res.statusCode = req.url === "/" ? 200 : 404;
      res.end(req.url === "/" ? "ok" : "Not found");
      return;
    }
    try {
      const service = await ready;
      let who: Who;
      try {
        who = await whoFrom(req, service.verifier!);
      } catch (e) {
        if (e instanceof Unauthorized) return send(res, 401, { error: e.message });
        throw e;
      }
      const handled = await route(service, req, res, log, who);
      if (!handled) send(res, 404, { error: "Not found" });
    } catch (e) {
      // The page gets plain words; the details, and the reference they give for anything
      // unexpected, are here in the log.
      const [status, message, ref] = explain(e);
      if (status >= 500) log(`error${ref ? ` (reference ${ref})` : ""}: ${details(e)}`);
      if (!res.headersSent) send(res, status, { error: message });
      else res.end();
    }
  })
  .listen(port, () => log(`admin-assistant: listening on ${port}`));
