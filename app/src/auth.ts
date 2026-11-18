// Sign-in, the way Minute Maker does it: the page talks to Cognito itself with
// amazon-cognito-identity-js (email and password over SRP, a new password on first sign-in, a code
// by email for a forgotten one), and keeps the session in this browser. Everything the page knows
// about the deployment comes from /config.json, written at deploy; locally there is none, so
// there's no sign-in and the server treats everyone as its one local builder.

import { AuthenticationDetails, CognitoUser, CognitoUserPool, type CognitoUserSession } from "amazon-cognito-identity-js";

export interface Config {
  region: string;
  userPoolId: string;
  clientId: string;
  fake?: boolean; // the browser checks: any email and password sign in, nothing leaves the page
}

export interface Me {
  email: string;
  builder: boolean;
}

export type SignIn = { kind: "ok" } | { kind: "newPassword"; complete(password: string): Promise<void> };

export interface Auth {
  on: boolean; // false locally: no sign-in
  me(): Promise<Me | null>; // who's signed in, if anyone
  token(): Promise<string | null>; // a current ID token, refreshed when needed
  signIn(email: string, password: string): Promise<SignIn>;
  forgot(email: string): Promise<void>; // Cognito emails a code
  confirmForgot(email: string, code: string, password: string): Promise<void>;
  signOut(): void;
}

const BUILDERS = "builders";

export async function loadConfig(): Promise<Config | null> {
  try {
    const res = await fetch("/config.json", { cache: "no-store" });
    if (!res.ok) return null;
    const c = (await res.json()) as Partial<Config>;
    return c.userPoolId && c.clientId ? (c as Config) : null;
  } catch {
    return null;
  }
}

export function authFor(config: Config | null): Auth {
  if (!config) return off();
  if (config.fake) return fake();
  return cognito(config);
}

function off(): Auth {
  return {
    on: false,
    me: async () => null,
    token: async () => null,
    signIn: async () => ({ kind: "ok" }),
    forgot: async () => {},
    confirmForgot: async () => {},
    signOut: () => {},
  };
}

const meOf = (payload: Record<string, unknown>): Me => ({
  email: typeof payload.email === "string" ? payload.email : "",
  builder: Array.isArray(payload["cognito:groups"]) && payload["cognito:groups"].includes(BUILDERS),
});

function cognito(config: Config): Auth {
  const pool = new CognitoUserPool({ UserPoolId: config.userPoolId, ClientId: config.clientId });
  const user = (email: string) => new CognitoUser({ Username: email.trim().toLowerCase(), Pool: pool });
  // The session the library kept, refreshed by it when the token has run out.
  const session = (): Promise<CognitoUserSession | null> =>
    new Promise((resolve) => {
      const current = pool.getCurrentUser();
      if (!current) return resolve(null);
      current.getSession((err: Error | null, s: CognitoUserSession | null) => resolve(err || !s?.isValid() ? null : s));
    });
  return {
    on: true,
    me: async () => {
      const s = await session();
      return s ? meOf(s.getIdToken().payload) : null;
    },
    token: async () => (await session())?.getIdToken().getJwtToken() ?? null,
    signIn: (email, password) =>
      new Promise((resolve, reject) => {
        const u = user(email);
        u.authenticateUser(new AuthenticationDetails({ Username: email.trim().toLowerCase(), Password: password }), {
          onSuccess: () => resolve({ kind: "ok" }),
          onFailure: (e: Error) => reject(plain(e)),
          newPasswordRequired: () =>
            resolve({
              kind: "newPassword",
              complete: (next) =>
                new Promise<void>((done, fail) => {
                  // No attributes back: the challenge's include ones that can't be written.
                  u.completeNewPasswordChallenge(next, {}, { onSuccess: () => done(), onFailure: (e: Error) => fail(plain(e)) });
                }),
            }),
        });
      }),
    forgot: (email) =>
      new Promise((resolve, reject) => {
        user(email).forgotPassword({ onSuccess: () => resolve(), onFailure: (e: Error) => reject(plain(e)), inputVerificationCode: () => resolve() });
      }),
    confirmForgot: (email, code, password) =>
      new Promise((resolve, reject) => {
        user(email).confirmPassword(code.trim(), password, { onSuccess: () => resolve(), onFailure: (e: Error) => reject(plain(e)) });
      }),
    signOut: () => pool.getCurrentUser()?.signOut(),
  };
}

// Cognito's errors in plain words.
function plain(e: Error): Error {
  const name = (e as { code?: string; name?: string }).code ?? e.name;
  const words: Record<string, string> = {
    NotAuthorizedException: "That email or password isn't right.",
    UserNotFoundException: "There's no sign-in for that email. A builder can invite you.",
    PasswordResetRequiredException: "Your password needs resetting. Use Forgot password.",
    InvalidPasswordException: "That password doesn't meet the rules: 12 characters or more, with upper and lower case, a number and a symbol.",
    CodeMismatchException: "That code isn't right.",
    ExpiredCodeException: "That code has expired. Ask for a new one.",
    LimitExceededException: "Too many tries. Wait a little and try again.",
    UserNotConfirmedException: "That sign-in isn't confirmed yet.",
  };
  return new Error(words[name] ?? e.message);
}

// For the browser checks only. Any email signs in, except with the password "wrong"; one with
// "builder" in it is a builder; the password "temporary" asks for a new one; the code "000000"
// resets. The token is unsigned.
function fake(): Auth {
  const KEY = "blocks-fake-session";
  const make = (email: string) => {
    const payload = { email, email_verified: true, "cognito:groups": email.includes("builder") ? [BUILDERS] : [], exp: Math.floor(Date.now() / 1000) + 3600 };
    return `fake.${btoa(JSON.stringify(payload)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")}.sig`;
  };
  const get = () => localStorage.getItem(KEY);
  const payloadOf = (token: string) => JSON.parse(atob(token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))) as Record<string, unknown>;
  return {
    on: true,
    me: async () => (get() ? meOf(payloadOf(get()!)) : null),
    token: async () => get(),
    signIn: async (email, password) => {
      if (!email.includes("@") || password === "wrong") throw new Error("That email or password isn't right.");
      if (password === "temporary") return { kind: "newPassword", complete: async () => localStorage.setItem(KEY, make(email)) };
      localStorage.setItem(KEY, make(email));
      return { kind: "ok" };
    },
    forgot: async () => {},
    confirmForgot: async (email, code) => {
      if (code !== "000000") throw new Error("That code isn't right.");
      localStorage.setItem(KEY, make(email));
    },
    signOut: () => localStorage.removeItem(KEY),
  };
}
