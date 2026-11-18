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

export interface Claims {
  email?: unknown;
  email_verified?: unknown;
  "cognito:groups"?: unknown;
}

// Who a checked token says is calling. The email names them everywhere (who saved a version, who
// published), so it has to be one Cognito has verified. The pool already keeps people from
// changing their own email (infra/); this refuses a token that carries an unverified one anyway.
// Builder or not comes from the groups, which belong to the account, never from the email.
export function whoOf(claims: Claims): Who {
  const email = typeof claims.email === "string" ? claims.email : "";
  if (!email) throw new Unauthorized("The sign-in has no email address.");
  // A boolean in the ID tokens Cognito issues; the string form is taken too, as some sign-ins send it.
  if (claims.email_verified !== true && claims.email_verified !== "true") {
    throw new Unauthorized("This sign-in's email address isn't verified, so it can't be used here. Ask a builder to check your account.");
  }
  const groups = Array.isArray(claims["cognito:groups"]) ? claims["cognito:groups"] : [];
  return { email, builder: groups.includes(BUILDERS) };
}

// One pool, one app client. The ID token carries the email, whether it's verified, and the groups.
export function cognitoVerifier(userPoolId: string, clientId: string): Verifier {
  const verifier = CognitoJwtVerifier.create({ userPoolId, tokenUse: "id", clientId });
  return {
    async verify(token) {
      let claims: Claims;
      try {
        claims = await verifier.verify(token);
      } catch {
        throw new Unauthorized("The sign-in didn't verify. Sign in again.");
      }
      return whoOf(claims);
    },
  };
}

// For the browser checks only (ADMIN_ASSISTANT_AUTH=fake): the token's payload, taken at its word,
// then the same rules as a real one.
export function fakeVerifier(): Verifier {
  return {
    async verify(token) {
      let claims: Claims;
      try {
        claims = JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8")) as Claims;
        if (!claims || typeof claims !== "object") throw new Error("not an object");
      } catch {
        throw new Unauthorized("Not a usable token");
      }
      return whoOf(claims);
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
