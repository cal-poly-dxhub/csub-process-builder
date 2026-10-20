// Who's calling. Deployed, every request carries the signed-in person's Cognito ID token on a
// header of our own (CloudFront's signing takes over the usual Authorization header), and the
// token is verified here with AWS's aws-jwt-verify: nothing sits in front of the Lambda to do it.
// Locally there's no sign-in, and everyone is the one local builder.

import type { IncomingMessage } from "node:http";
import { CognitoJwtVerifier } from "aws-jwt-verify";

export const TOKEN_HEADER = "x-admin-token";
export const BUILDERS = "builders"; // the Cognito group

export interface Who {
  email: string;
  builder: boolean;
}

export interface Verifier {
  verify(token: string): Promise<Who>;
}

export class Unauthorized extends Error {}

// One pool, one app client. The ID token carries the email and the groups.
export function cognitoVerifier(userPoolId: string, clientId: string): Verifier {
  const verifier = CognitoJwtVerifier.create({ userPoolId, tokenUse: "id", clientId });
  return {
    async verify(token) {
      let payload: { email?: unknown; "cognito:groups"?: unknown };
      try {
        payload = await verifier.verify(token);
      } catch {
        throw new Unauthorized("The sign-in didn't verify. Sign in again.");
      }
      const email = typeof payload.email === "string" ? payload.email : "";
      if (!email) throw new Unauthorized("The sign-in has no email address.");
      const groups = Array.isArray(payload["cognito:groups"]) ? payload["cognito:groups"] : [];
      return { email, builder: groups.includes(BUILDERS) };
    },
  };
}

// For the browser checks only (ADMIN_ASSISTANT_AUTH=fake): the token's payload, taken at its word.
export function fakeVerifier(): Verifier {
  return {
    async verify(token) {
      try {
        const payload = JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8")) as { email?: unknown; "cognito:groups"?: unknown };
        if (typeof payload.email !== "string") throw new Error("no email");
        const groups = Array.isArray(payload["cognito:groups"]) ? payload["cognito:groups"] : [];
        return { email: payload.email, builder: groups.includes(BUILDERS) };
      } catch {
        throw new Unauthorized("Not a usable token");
      }
    },
  };
}

// The caller, from the request's header. No header, or a bad token: Unauthorized.
export async function whoFrom(req: IncomingMessage, verifier: Verifier): Promise<Who> {
  const raw = req.headers[TOKEN_HEADER];
  const token = (Array.isArray(raw) ? raw[0] : raw ?? "").replace(/^bearer\s+/i, "").trim();
  if (!token) throw new Unauthorized("Sign in first.");
  return verifier.verify(token);
}
