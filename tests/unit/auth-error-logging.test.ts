// Log contract for GoTrue errors in the middleware and the auth endpoints (src/lib/auth.ts readUser and
// reportAuthError through src/lib/log.ts).
// Risk, middleware: an outage (status 0, 5xx), a dead session and an anonymous request all end as `user = null` with
// no log, so a signed-in user is sent to /auth/signin without a word and the responder sees only 302s (audit
// context/audits/observability/2026-11-26_auth-writes-lookup.md §5 Auth A1, A5, A7; follow-up F6 part 2 in
// context/archive/2026-11-21-testing-validation-and-gates/follow-ups/review-fixes.md).
// Risk, endpoints: sign-in and sign-up put GoTrue's English `error.message` ("Invalid login credentials", "HTTP 503",
// "fetch failed") into ?error= and log nothing, so an outage looks like a typo to the user and like nothing to the
// responder; sign-out ignores the result of signOut() (audit §5 Auth A2, A3, A4).
// Oracle: the decisions of context/archive/2026-11-27-observability-auth-error-logging/plan.md ("plan" below; kinds table :68-73,
// line format :79 and :120-121, path only :81, Phase 1 cases :99-108, Phase 2 cases :180-185, the message table
// :197-208, the endpoint paths :222) and the audit's §5 Auth (anonymous traffic is noise, never log it). Every row
// names its source. Expected values are literals (step, kind, class name, status, code, path, the Polish message),
// never built by the code under test.
// Lines are counted per level among our "[auth]" lines only. auth-js writes its own raw line when a session refresh
// fails (GoTrueClient.js:3654-3689, _emitInitialSession, wired by supabase-js _listenForAuthEvents in every client,
// createServerClient included); there is no option to turn it off. Plan "Current State Analysis" (:21) was corrected
// on 2026-11-27 (the user's decision A): that line is a known duplicate. The refresh cases pin it exactly, and any
// other console call that is not ours fails the test.
// Exception to test-plan §6.1 ("never a Supabase client"): this file uses the real supabase-js createClient, and only
// the transport (global.fetch) and the session storage (an in-memory auth.storage) are replaced, so auth-js parses
// the responses and runs its refresh exactly as in production. The GoTrue error shapes here follow the auth-js 2.116.0
// source (node_modules/@supabase/auth-js/dist/module/lib/fetch.js, lib/errors.js, GoTrueClient.js); they are not
// confirmed against the real stack by this file.
// Stack-free: nothing here imports tests/harness/.
import { type AuthError, createClient, type SupabaseClient } from "@supabase/supabase-js";
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from "vitest";
import { authCookieName, readUser, reportAuthError } from "@/lib/auth";
import { logBadForm } from "@/lib/log";

const USER_ID = "99999999-9999-4999-8999-999999999999";
const PATH = "/ingredients";

// User data and credentials from the fixture: must never appear in any console call, the library's included
// (plan :33, :56, :108, :185). The sign-in and sign-up requests send EMAIL and PASSWORD in their body.
const EMAIL = "ala.kowalska@example.test";
const PASSWORD = "Fixture-Haslo-7319";
const ACCESS_TOKEN = "fixture-access-token-4f1c9a";
const REFRESH_TOKEN = "fixture-refresh-token-8d27be";

const USER = {
  id: USER_ID,
  aud: "authenticated",
  role: "authenticated",
  email: EMAIL,
  app_metadata: { provider: "email", providers: ["email"] },
  user_metadata: { email: EMAIL },
  created_at: "2026-11-27T10:00:00Z",
};

// The default storage key of createClient for http://127.0.0.1:54321 (supabase-js dist/index.mjs:651), the same name
// @supabase/ssr gives the session cookie.
const STORAGE_KEY = "sb-127-auth-token";

function session(expiresInSeconds: number) {
  return {
    access_token: ACCESS_TOKEN,
    refresh_token: REFRESH_TOKEN,
    token_type: "bearer",
    expires_in: 3600,
    expires_at: Math.floor(Date.now() / 1000) + expiresInSeconds,
    user: USER,
  };
}

// An access token valid for an hour, and one that expired an hour ago: getUser() refreshes the latter first through
// POST /auth/v1/token (GoTrueClient.js __loadSession, EXPIRY_MARGIN_MS).
const VALID = () => session(3600);
const EXPIRED = () => session(-3600);

// One reply per request; a fresh Response each time, because a body can be read only once.
type Reply = () => Promise<Response>;
type Routes = Partial<Record<string, Reply>>;

// A GoTrue error body as GoTrue sends it since API version 2024-01-01: auth-js reads `code` only with this header
// (fetch.js:46-56). `code: null` leaves the code out of the body.
function gotrue(status: number, code: string | null, message: string): Reply {
  return () =>
    Promise.resolve(
      new Response(JSON.stringify(code === null ? { message } : { code, message }), {
        status,
        headers: { "content-type": "application/json", "X-Supabase-Api-Version": "2024-01-01" },
      }),
    );
}

const USER_OK: Reply = () =>
  Promise.resolve(
    new Response(JSON.stringify(USER), {
      status: 200,
      headers: { "content-type": "application/json", "X-Supabase-Api-Version": "2024-01-01" },
    }),
  );

// What undici does when the host is unreachable: TypeError("fetch failed") with the socket error as cause.
const networkDown: Reply = () =>
  Promise.reject(
    new TypeError("fetch failed", {
      cause: Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:54321"), { code: "ECONNREFUSED" }),
    }),
  );

// Requests the routes did not expect; any entry fails the test (afterEach).
let unrouted: string[] = [];
// Every request the client sent, as "METHOD /path".
let requests: string[] = [];

function fakeFetch(routes: Routes): typeof fetch {
  return (input, init) => {
    const href = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const key = `${init?.method ?? "GET"} ${new URL(href).pathname}`;
    requests.push(key);
    const reply = routes[key];
    if (!reply) {
      unrouted.push(key);
      return Promise.resolve(new Response("unrouted", { status: 418 }));
    }
    return reply();
  };
}

// The session lives in an in-memory auth.storage, as @supabase/ssr keeps it in cookies (plan :75).
function clientWith(stored: object | null, routes: Routes = {}) {
  const items = new Map<string, string>();
  if (stored) items.set(STORAGE_KEY, JSON.stringify(stored));
  return createClient("http://127.0.0.1:54321", "sb_publishable_unit-test-key", {
    global: { fetch: fakeFetch(routes) },
    auth: {
      persistSession: true,
      autoRefreshToken: false,
      detectSessionInUrl: false,
      storage: {
        getItem: (key) => items.get(key) ?? null,
        setItem: (key, value) => {
          items.set(key, value);
        },
        removeItem: (key) => {
          items.delete(key);
        },
      },
    },
  });
}

// The Cookie header of a signed-in browser (the value is opaque here; it must not reach the log either).
const SESSION_COOKIE = `theme=light; ${STORAGE_KEY}=base64-${ACCESS_TOKEN}`;

// readUser, then let the client settle: the library's INITIAL_SESSION listener shares the refresh with getUser() and
// may write its line after getUser() returns. With fake timers (refresh retries) the waits are skipped.
async function read(client: SupabaseClient, cookieHeader: string | null) {
  const pending = readUser(client, { pathname: PATH, cookieHeader, sessionCookieName: STORAGE_KEY });
  if (vi.isFakeTimers()) await vi.runAllTimersAsync();
  const result = await pending;
  if (vi.isFakeTimers()) await vi.runAllTimersAsync();
  else await new Promise((resolve) => setImmediate(resolve));
  return result;
}

let errorSpy: MockInstance<typeof console.error>;
let warnSpy: MockInstance<typeof console.warn>;

beforeEach(() => {
  unrouted = [];
  requests = [];
  errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
  warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

afterEach(() => {
  // plan :108 and :33: no fixture e-mail or token in any console call, ours or the library's.
  try {
    expectNoUserDataInAnyCall();
  } finally {
    vi.useRealTimers();
    vi.restoreAllMocks();
  }
  expect(unrouted).toEqual([]);
});

type Level = "error" | "warn";

function calls(level: Level): unknown[][] {
  return (level === "error" ? errorSpy : warnSpy).mock.calls as unknown[][];
}

// Ours: console.error(Error("[auth] …")) and console.warn("[auth] …") (plan :120-121).
function isOurs(level: Level, args: unknown[]): boolean {
  const [first] = args;
  return level === "error"
    ? first instanceof Error && first.message.startsWith("[auth]")
    : typeof first === "string" && first.startsWith("[auth]");
}

interface Line {
  // The Error message (or the warn string): the part Workers Logs is sure to show (plan :79).
  message: string;
}

// Our console.error lines: exactly one argument, an Error, fields in its message (plan :120).
function errorLines(): Line[] {
  return calls("error")
    .filter((args) => isOurs("error", args))
    .map((args) => {
      expect(args).toHaveLength(1);
      return { message: (args[0] as Error).message };
    });
}

// Our console.warn lines: exactly one argument, a plain string, never `message` (plan :121).
function warnLines(): Line[] {
  return calls("warn")
    .filter((args) => isOurs("warn", args))
    .map((args) => {
      expect(args).toHaveLength(1);
      expect(typeof args[0]).toBe("string");
      return { message: args[0] as string };
    });
}

function onlyErrorLine(): Line {
  const lines = errorLines();
  expect(lines).toHaveLength(1);
  expect(warnLines()).toEqual([]);
  return lines[0];
}

function onlyWarnLine(): Line {
  const lines = warnLines();
  expect(lines).toHaveLength(1);
  expect(errorLines()).toEqual([]);
  return lines[0];
}

interface LibraryLine {
  level: Level;
  argCount: number;
  name: string;
  status?: number;
  code?: string;
}

// Every console call that is not ours, described by level, argument count and the class of its first argument.
function libraryLines(): LibraryLine[] {
  return (["error", "warn"] as const).flatMap((level) =>
    calls(level)
      .filter((args) => !isOurs(level, args))
      .map((args) => {
        const [first] = args;
        if (!(first instanceof Error)) return { level, argCount: args.length, name: typeof first };
        const { status, code } = first as Error & { status?: number; code?: string };
        return { level, argCount: args.length, name: first.name, status, code };
      }),
  );
}

// Everything a console call could put in a log: for an Error its message, stack, JSON form (AuthError.toJSON),
// own properties and cause; for anything else its JSON form.
function everything(args: unknown[]): string {
  return args
    .map((arg) => {
      if (!(arg instanceof Error)) return typeof arg === "string" ? arg : JSON.stringify(arg);
      return [
        arg.message,
        arg.stack ?? "",
        JSON.stringify(arg),
        JSON.stringify(Object.fromEntries(Object.entries(arg))),
        JSON.stringify(arg.cause),
      ].join("\n");
    })
    .join("\n")
    .toLowerCase();
}

function expectNoUserDataInAnyCall(): void {
  // plan :108 and :185 (no e-mail, password or token from the fixture) and :81 (path only, never a header such as the
  // Cookie).
  for (const args of [...calls("error"), ...calls("warn")]) {
    const text = everything(args);
    for (const secret of [EMAIL, PASSWORD, ACCESS_TOKEN, REFRESH_TOKEN, "theme=light"]) {
      expect(text).not.toContain(secret.toLowerCase());
    }
  }
}

describe("no log", () => {
  // plan :99 and :71 (anonymous: AuthSessionMissingError without a session cookie, GoTrueClient.js:2707 without a
  // request) and audit §5 A1 ("skip it, it is noise").
  it("anonymous request: no user, no outage, no request, no log", async () => {
    const result = await read(clientWith(null), null);

    expect(result).toEqual({ user: null, outage: false });
    expect(requests).toEqual([]);
    expect(errorSpy).not.toHaveBeenCalled();
    expect(warnSpy).not.toHaveBeenCalled();
  });

  // plan :100 (valid session, GET /auth/v1/user → 200: the user, no log).
  it("valid session: the user from GET /auth/v1/user, no log", async () => {
    const result = await read(clientWith(VALID(), { "GET /auth/v1/user": USER_OK }), SESSION_COOKIE);

    expect(result.outage).toBe(false);
    expect(result.user?.id).toBe(USER_ID);
    expect(requests).toEqual(["GET /auth/v1/user"]);
    expect(errorSpy).not.toHaveBeenCalled();
    expect(warnSpy).not.toHaveBeenCalled();
  });

  // plan :106 (only the PKCE cookie `-auth-token-code-verifier` is not a session cookie: anonymous, nothing).
  it("anonymous request with only the PKCE code-verifier cookie: no log", async () => {
    const result = await read(clientWith(null), `${STORAGE_KEY}-code-verifier=pkce-verifier-value`);

    expect(result).toEqual({ user: null, outage: false });
    expect(errorSpy).not.toHaveBeenCalled();
    expect(warnSpy).not.toHaveBeenCalled();
  });

  // impl-review F4: a session cookie of another Supabase project on the same host (e.g. after SUPABASE_URL changed) is
  // one this client never reads nor removes; it is not this project's session, so anonymous, nothing.
  it.each<[label: string, cookieHeader: string]>([
    ["another project's session cookie", `sb-otherproject-auth-token=base64-${ACCESS_TOKEN}`],
    ["a chunk of another project's session cookie", `theme=light; sb-otherproject-auth-token.0=base64-${ACCESS_TOKEN}`],
  ])("anonymous request with %s: no log", async (_label, cookieHeader) => {
    const result = await read(clientWith(null), cookieHeader);

    expect(result).toEqual({ user: null, outage: false });
    expect(errorSpy).not.toHaveBeenCalled();
    expect(warnSpy).not.toHaveBeenCalled();
  });
});

describe("session cookie name", () => {
  // impl-review F4: the name supabase-js gives the session (its default storageKey, which @supabase/ssr uses as the
  // cookie name when no cookieOptions.name is set: node_modules/@supabase/supabase-js/dist/index.mjs:651,
  // `sb-${hostname.split(".")[0]}-auth-token`; src/lib/supabase.ts sets none).
  it.each<[url: string, name: string]>([
    // the local stack (this file's STORAGE_KEY)
    ["http://127.0.0.1:54321", "sb-127-auth-token"],
    // a hosted project
    ["https://abcdefghijklmnop.supabase.co", "sb-abcdefghijklmnop-auth-token"],
  ])("%s → %s", (url, name) => {
    expect(authCookieName(url)).toBe(name);
  });
});

describe("a body that is not form data is a warning", () => {
  // impl-review F5 and plan :216 (F7): one console.warn with an Error, the API route and the Content-Type in its
  // message, the parse error as its cause; never the body.
  it("logBadForm: one [form] warning with the route and the Content-Type, not the body", () => {
    const body = JSON.stringify({ email: EMAIL, password: PASSWORD });
    const parseError = new TypeError("Could not parse content as FormData.");

    logBadForm("/api/auth/signin", "application/json", parseError);

    expect(errorSpy).not.toHaveBeenCalled();
    expect(warnSpy).toHaveBeenCalledTimes(1);
    const [args] = warnSpy.mock.calls as unknown[][];
    expect(args).toHaveLength(1);
    expect(args[0]).toBeInstanceOf(Error);
    const warning = args[0] as Error;
    expect(warning.message).toBe(
      "[form] POST /api/auth/signin: body is not form data (Content-Type: application/json)",
    );
    expect(warning.cause).toBe(parseError);
    expect(everything(args)).not.toContain(body);
  });
});

describe("outage is an error line", () => {
  it.each<[label: string, reply: Reply, status: string]>([
    // plan :101 and :68 (fetch rejects → AuthRetryableFetchError status 0, fetch.js:120)
    ["fetch rejects", networkDown, "status=0"],
    // plan :102 and :68 (503 → AuthRetryableFetchError with that status and no code, fetch.js:43)
    ["GET /auth/v1/user answers 503", gotrue(503, "unexpected_failure", "upstream unavailable"), "status=503"],
  ])("valid session, %s: outage, one console.error", async (_label, reply, status) => {
    const result = await read(clientWith(VALID(), { "GET /auth/v1/user": reply }), SESSION_COOKIE);

    expect(result).toEqual({ user: null, outage: true });
    const line = onlyErrorLine();
    expect(line.message.startsWith("[auth] getUser failed:")).toBe(true);
    expect(line.message).toContain("name=AuthRetryableFetchError");
    expect(line.message).toContain(status);
    expect(line.message).toContain("code=none");
    expect(line.message).toContain("path=/ingredients");
    // plan :79 and :120 (an outage line carries the cut message).
    expect(line.message).toContain("message=");
    // The socket error is the TypeError's cause, never its message: not in the line.
    expect(everything(errorSpy.mock.calls[0] as unknown[])).not.toContain("econnrefused");
    // No refresh, so no line from the library (GoTrueClient.js:3654-3689 logs only a failed session load).
    expect(libraryLines()).toEqual([]);
  });

  // plan :103 and :19 (refresh is retried with backoff, GoTrueClient.js:4022-4037; still one line of ours).
  it("expired session, POST /auth/v1/token keeps answering 503: one console.error despite the retries", async () => {
    vi.useFakeTimers();
    const client = clientWith(EXPIRED(), {
      "POST /auth/v1/token": gotrue(503, "unexpected_failure", "upstream unavailable"),
    });

    const result = await read(client, SESSION_COOKIE);

    expect(result).toEqual({ user: null, outage: true });
    // The retries really happened (GoTrueClient.js:4022-4037), and /user was never reached.
    expect(requests.length).toBeGreaterThan(1);
    expect(new Set(requests)).toEqual(new Set(["POST /auth/v1/token"]));
    const line = onlyErrorLine();
    expect(line.message.startsWith("[auth] getUser failed:")).toBe(true);
    expect(line.message).toContain("name=AuthRetryableFetchError");
    expect(line.message).toContain("status=503");
    expect(line.message).toContain("code=none");
    expect(line.message).toContain("path=/ingredients");
    // Known duplicate (plan :21, decision A): _emitInitialSession, GoTrueClient.js:3654-3689, writes
    // console.warn(err) for an AuthRetryableFetchError.
    expect(libraryLines()).toEqual([{ level: "warn", argCount: 1, name: "AuthRetryableFetchError", status: 503 }]);
  });
});

describe("dead session is a warning", () => {
  // plan :104 and :70 (refresh rejected with a code → AuthApiError, fetch.js:78; GoTrueClient.js:4022-4037 does not
  // retry it); audit §5 A5.
  it.each<[code: string, warn: string]>([
    // plan :104 refresh_token_not_found
    [
      "refresh_token_not_found",
      "[auth] getUser: session_dead name=AuthApiError status=400 code=refresh_token_not_found path=/ingredients",
    ],
    // plan :104 refresh_token_already_used
    [
      "refresh_token_already_used",
      "[auth] getUser: session_dead name=AuthApiError status=400 code=refresh_token_already_used path=/ingredients",
    ],
    // plan :104 session_expired
    [
      "session_expired",
      "[auth] getUser: session_dead name=AuthApiError status=400 code=session_expired path=/ingredients",
    ],
  ])("expired session, POST /auth/v1/token answers 400 %s", async (code, warn) => {
    const client = clientWith(EXPIRED(), { "POST /auth/v1/token": gotrue(400, code, "Invalid Refresh Token") });

    const result = await read(client, SESSION_COOKIE);

    expect(result).toEqual({ user: null, outage: false });
    const line = onlyWarnLine();
    expect(line.message).toBe(warn);
    // Known duplicate (plan :21, decision A): _emitInitialSession, GoTrueClient.js:3654-3689, writes
    // console.warn(err) for these three refresh codes.
    expect(libraryLines()).toEqual([{ level: "warn", argCount: 1, name: "AuthApiError", status: 400, code }]);
  });

  // plan :105 and :70 (403 bad_jwt from /user → AuthApiError with that code, fetch.js:78).
  it("valid session, GET /auth/v1/user answers 403 bad_jwt", async () => {
    const client = clientWith(VALID(), {
      "GET /auth/v1/user": gotrue(403, "bad_jwt", "invalid JWT: unable to parse or verify signature"),
    });

    const result = await read(client, SESSION_COOKIE);

    expect(result).toEqual({ user: null, outage: false });
    const line = onlyWarnLine();
    expect(line.message).toBe(
      "[auth] getUser: session_dead name=AuthApiError status=403 code=bad_jwt path=/ingredients",
    );
    expect(libraryLines()).toEqual([]);
  });

  // plan :106 and :70 (AuthSessionMissingError while the request carries a session cookie, whole or chunked; status
  // 400 and no code, errors.js:100-103), audit §5 A7 (a cookie auth-js cannot read).
  it.each<[label: string, cookieHeader: string]>([
    // plan :106 sb-127-auth-token=…
    ["a session cookie", `${STORAGE_KEY}=base64-${ACCESS_TOKEN}`],
    // plan :106 sb-127-auth-token.0=… (a chunk, plan :23)
    ["a chunk of the session cookie", `theme=light; ${STORAGE_KEY}.0=base64-${ACCESS_TOKEN}`],
  ])("no readable session but %s in the request", async (_label, cookieHeader) => {
    const result = await read(clientWith(null), cookieHeader);

    expect(result).toEqual({ user: null, outage: false });
    const line = onlyWarnLine();
    expect(line.message).toBe(
      "[auth] getUser: session_dead name=AuthSessionMissingError status=400 code=none path=/ingredients",
    );
    expect(libraryLines()).toEqual([]);
  });
});

describe("rate limit is a warning", () => {
  // plan :107 and :69 (429 on /token → AuthApiError 429, fetch.js:78; not retried, GoTrueClient.js:4033).
  it("expired session, POST /auth/v1/token answers 429", async () => {
    const client = clientWith(EXPIRED(), {
      "POST /auth/v1/token": gotrue(429, "over_request_rate_limit", "Request rate limit reached"),
    });

    const result = await read(client, SESSION_COOKIE);

    expect(result).toEqual({ user: null, outage: false });
    const line = onlyWarnLine();
    expect(line.message).toBe(
      "[auth] getUser: rate_limited name=AuthApiError status=429 code=over_request_rate_limit path=/ingredients",
    );
    // Known duplicate (plan :21, decision A) at a known false error level: _emitInitialSession,
    // GoTrueClient.js:3654-3689, writes console.error(err) for every API error outside its warn list, 429 included.
    // That level comes from the library and is outside our control; our own line for it is the warn above.
    expect(libraryLines()).toEqual([
      { level: "error", argCount: 1, name: "AuthApiError", status: 429, code: "over_request_rate_limit" },
    ]);
  });
});

// --- Phase 2: sign-in, sign-up and sign-out through reportAuthError (plan :180-185, :193-208) ---

// The messages of the plan's table, copied as literals (plan :197-207).
const OUTAGE_MESSAGE = "Usługa logowania jest chwilowo niedostępna. Spróbuj za chwilę.";
const TOO_MANY_ATTEMPTS = "Zbyt wiele prób. Spróbuj ponownie za kilka minut.";

type FormStep = "signIn" | "signUp";

// The GoTrue route of each step (GoTrueClient.js:931 POST /token?grant_type=password, :742 POST /signup; the fake
// fetch keys by pathname) and the endpoint path that goes to the line (plan :81, :222).
const ROUTE: Record<FormStep, string> = { signIn: "POST /auth/v1/token", signUp: "POST /auth/v1/signup" };
const ENDPOINT: Record<FormStep, string> = { signIn: "/api/auth/signin", signUp: "/api/auth/signup" };

// A non-JSON error body with a status outside fetch.js NETWORK_ERROR_CODES (a proxy's page): auth-js cannot parse it
// and throws AuthUnknownError without a status (fetch.js:31-39, errors.js:66-71).
const htmlPage =
  (status: number): Reply =>
  () =>
    Promise.resolve(
      new Response("<html><body>I'm a teapot</body></html>", { status, headers: { "content-type": "text/html" } }),
    );

// The error a call returned; a call that unexpectedly succeeded fails the test here.
function gotError(error: AuthError | null): AuthError {
  if (!error) throw new Error("expected a GoTrue error, the call succeeded");
  return error;
}

// Let the client settle after the call, as read() does, so a late library line would still be caught.
function settle(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

// An anonymous client (as on the sign-in and sign-up pages) sends the fixture credentials to GoTrue; the error goes
// through reportAuthError under the endpoint path, as the endpoint will do it. No session, no refresh.
async function attempt(step: FormStep, reply: Reply): Promise<string> {
  const client = clientWith(null, { [ROUTE[step]]: reply });
  const credentials = { email: EMAIL, password: PASSWORD };
  const { error } =
    step === "signIn" ? await client.auth.signInWithPassword(credentials) : await client.auth.signUp(credentials);
  await settle();
  // One request: sign-in and sign-up are not retried (plan :19).
  expect(requests).toEqual([ROUTE[step]]);
  return reportAuthError(step, gotError(error), ENDPOINT[step]);
}

describe("sign-in and sign-up outage is an error line", () => {
  // plan :180, :183 and :68 (status 0, >= 500 or no status → one console.error with the cut message, plan :79 and
  // :120), :197 (the outage message).
  it.each<[label: string, step: FormStep, reply: Reply, start: string, end: string]>([
    // plan :180 fetch rejects → AuthRetryableFetchError status 0 (fetch.js:120)
    [
      "sign-in, fetch rejects",
      "signIn",
      networkDown,
      '[auth] signIn failed: name=AuthRetryableFetchError status=0 code=none message="fetch failed"',
      " path=/api/auth/signin",
    ],
    // plan :180 503 → AuthRetryableFetchError with that status and no code (fetch.js:41-43)
    [
      "sign-in, POST /auth/v1/token answers 503",
      "signIn",
      gotrue(503, "unexpected_failure", "upstream unavailable"),
      '[auth] signIn failed: name=AuthRetryableFetchError status=503 code=none message="upstream unavailable"',
      " path=/api/auth/signin",
    ],
    // plan :180 418 with an HTML body → AuthUnknownError, status=none (fetch.js:39); the message is the JSON parser's
    // own text, so only its start is fixed here
    [
      "sign-in, POST /auth/v1/token answers 418 with an HTML body",
      "signIn",
      htmlPage(418),
      "[auth] signIn failed: name=AuthUnknownError status=none code=none message=",
      " path=/api/auth/signin",
    ],
    // plan :183 500 from a failed confirmation e-mail: the code is dropped for every 5xx (fetch.js:41-43)
    [
      "sign-up, POST /auth/v1/signup answers 500 unexpected_failure",
      "signUp",
      gotrue(500, "unexpected_failure", "Error sending confirmation email"),
      '[auth] signUp failed: name=AuthRetryableFetchError status=500 code=none message="Error sending confirmation email"',
      " path=/api/auth/signup",
    ],
  ])("%s: the outage message, one console.error", async (_label, step, reply, start, end) => {
    const message = await attempt(step, reply);

    expect(message).toBe(OUTAGE_MESSAGE);
    const line = onlyErrorLine();
    expect(line.message.startsWith(start)).toBe(true);
    expect(line.message.endsWith(end)).toBe(true);
    // The socket error is the TypeError's cause, never its message: not in the line.
    expect(everything(errorSpy.mock.calls[0] as unknown[])).not.toContain("econnrefused");
    // No refresh, so no line from the library.
    expect(libraryLines()).toEqual([]);
  });
});

describe("sign-in and sign-up rate limit is a warning", () => {
  // plan :182, :183 and :69 (429 → one console.warn "[auth] <step>: rate_limited …", never the message).
  it.each<[label: string, step: FormStep, reply: Reply, text: string, warn: string]>([
    // plan :182 and :198 over_request_rate_limit
    [
      "sign-in, 429 over_request_rate_limit",
      "signIn",
      gotrue(429, "over_request_rate_limit", "Request rate limit reached"),
      "Zbyt wiele prób. Spróbuj ponownie za kilka minut.",
      "[auth] signIn: rate_limited name=AuthApiError status=429 code=over_request_rate_limit path=/api/auth/signin",
    ],
    // plan :183 and :199 over_email_send_rate_limit
    [
      "sign-up, 429 over_email_send_rate_limit",
      "signUp",
      gotrue(429, "over_email_send_rate_limit", `Email rate limit exceeded for ${EMAIL}`),
      "Wysłano zbyt wiele wiadomości e-mail. Spróbuj ponownie za kilka minut.",
      "[auth] signUp: rate_limited name=AuthApiError status=429 code=over_email_send_rate_limit path=/api/auth/signup",
    ],
    // plan :200 429 without a code
    [
      "sign-in, 429 without a code",
      "signIn",
      gotrue(429, null, "Too many requests"),
      TOO_MANY_ATTEMPTS,
      "[auth] signIn: rate_limited name=AuthApiError status=429 code=none path=/api/auth/signin",
    ],
  ])("%s: the rate-limit message, one console.warn", async (_label, step, reply, text, warn) => {
    const message = await attempt(step, reply);

    expect(message).toBe(text);
    const line = onlyWarnLine();
    expect(line.message).toBe(warn);
    expect(libraryLines()).toEqual([]);
  });
});

describe("expected sign-in and sign-up errors log nothing", () => {
  // plan :181, :183 and :72 (rejected: any other error of signIn/signUp logs nothing), :55 (expected user errors are
  // not logged); the message is the table's (plan :201-207).
  it.each<[label: string, step: FormStep, reply: Reply, text: string]>([
    // plan :181 and :201 invalid_credentials
    [
      "sign-in, 400 invalid_credentials",
      "signIn",
      gotrue(400, "invalid_credentials", "Invalid login credentials"),
      "Nieprawidłowy e-mail lub hasło.",
    ],
    // plan :183 and :202 email_not_confirmed (sign-in)
    [
      "sign-in, 400 email_not_confirmed",
      "signIn",
      gotrue(400, "email_not_confirmed", "Email not confirmed"),
      "Adres e-mail nie jest jeszcze potwierdzony. Kliknij link z wiadomości.",
    ],
    // plan :183 and :203 user_already_exists
    [
      "sign-up, 422 user_already_exists",
      "signUp",
      gotrue(422, "user_already_exists", "User already registered"),
      "Konto z tym adresem e-mail już istnieje.",
    ],
    // plan :203 email_exists
    [
      "sign-up, 422 email_exists",
      "signUp",
      gotrue(422, "email_exists", `A user with the e-mail ${EMAIL} has already been registered`),
      "Konto z tym adresem e-mail już istnieje.",
    ],
    // plan :183 and :204 weak_password (AuthWeakPasswordError, fetch.js:69-70)
    [
      "sign-up, 422 weak_password",
      "signUp",
      gotrue(422, "weak_password", "Password should be at least 6 characters."),
      "Hasło jest za słabe. Wybierz dłuższe albo trudniejsze hasło.",
    ],
    // plan :183 and :205 email_address_invalid, GoTrue quotes the e-mail in the message (plan :22)
    [
      "sign-up, 400 email_address_invalid",
      "signUp",
      gotrue(400, "email_address_invalid", `Email address "${EMAIL}" is invalid`),
      "Podaj poprawny adres e-mail.",
    ],
  ])("%s: the table's message, no log", async (_label, step, reply, text) => {
    const message = await attempt(step, reply);

    expect(message).toBe(text);
    expect(errorSpy).not.toHaveBeenCalled();
    expect(warnSpy).not.toHaveBeenCalled();
  });
});

describe("unknown sign-in and sign-up errors are a warning", () => {
  // impl-review F2 (context/archive/2026-11-27-observability-auth-error-logging/reviews/impl-review.md, plan addendum): a 4xx
  // whose code is not in the message table (plan :201-205) can be a configuration fault (sign-ups switched off,
  // provider disabled), not a user error. The user gets the fallback (plan :206-207); the operator gets one warning
  // with name, status, code and path, never the message (it can quote the e-mail, plan :22).
  it.each<[label: string, step: FormStep, reply: Reply, text: string, warn: string]>([
    // plan :206 another code, sign-in
    [
      "sign-in, 400 validation_failed",
      "signIn",
      gotrue(400, "validation_failed", "Unsupported grant type"),
      "Nie udało się zalogować. Spróbuj ponownie.",
      "[auth] signIn: rejected_unknown name=AuthApiError status=400 code=validation_failed path=/api/auth/signin",
    ],
    // plan :207 an unknown 4xx code, sign-up
    [
      "sign-up, 403 signup_disabled",
      "signUp",
      gotrue(403, "signup_disabled", "Signups not allowed for this instance"),
      "Nie udało się utworzyć konta. Spróbuj ponownie.",
      "[auth] signUp: rejected_unknown name=AuthApiError status=403 code=signup_disabled path=/api/auth/signup",
    ],
    // plan :206 a 4xx without a code (code=none), the message quotes the e-mail (plan :22)
    [
      "sign-in, 400 without a code",
      "signIn",
      gotrue(400, null, `Unable to validate ${EMAIL}`),
      "Nie udało się zalogować. Spróbuj ponownie.",
      "[auth] signIn: rejected_unknown name=AuthApiError status=400 code=none path=/api/auth/signin",
    ],
  ])("%s: the fallback message, one rejected_unknown warning", async (_label, step, reply, text, warn) => {
    const message = await attempt(step, reply);

    expect(message).toBe(text);
    const line = onlyWarnLine();
    expect(line.message).toBe(warn);
    expect(libraryLines()).toEqual([]);
  });
});

describe("sign-out", () => {
  // A stored valid session (no refresh): signOut() POSTs /auth/v1/logout?scope=global with its access token
  // (GoTrueAdminApi.js:70; the fake fetch keys by pathname).
  async function signOut(reply: Reply): Promise<AuthError | null> {
    const client = clientWith(VALID(), { "POST /auth/v1/logout": reply });
    const { error } = await client.auth.signOut();
    await settle();
    expect(requests).toEqual(["POST /auth/v1/logout"]);
    return error;
  }

  // plan :184 and :68 (503 from /logout → the error is returned, GoTrueClient.js:3431-3441; an outage in any step is
  // one console.error with the message).
  it("POST /auth/v1/logout answers 503: one console.error", async () => {
    const error = await signOut(gotrue(503, "unexpected_failure", "upstream unavailable"));

    // plan :208: the returned text is not used by the endpoint, so it is not checked here.
    reportAuthError("signOut", gotError(error), "/api/auth/signout");
    const line = onlyErrorLine();
    expect(line.message).toBe(
      '[auth] signOut failed: name=AuthRetryableFetchError status=503 code=none message="upstream unavailable" path=/api/auth/signout',
    );
    expect(libraryLines()).toEqual([]);
  });

  // plan :73 (rejected sign-out: one console.error without the message, which can quote the e-mail).
  it("POST /auth/v1/logout answers 400: one console.error without the message", async () => {
    const error = await signOut(gotrue(400, "validation_failed", `Cannot sign out ${EMAIL}`));

    reportAuthError("signOut", gotError(error), "/api/auth/signout");
    const line = onlyErrorLine();
    expect(line.message).toBe(
      "[auth] signOut failed: name=AuthApiError status=400 code=validation_failed path=/api/auth/signout",
    );
    expect(libraryLines()).toEqual([]);
  });

  // impl-review F1 (context/archive/2026-11-27-observability-auth-error-logging/reviews/impl-review.md) and plan :70: an expired
  // session whose refresh GoTrue rejects. signOut() refreshes first; auth-js drops the session and returns the refresh
  // error (GoTrueClient.js:3425-3427), so the user is signed out: a dead session, one warning, not an error line.
  it.each([
    // plan :104 refresh_token_not_found
    "refresh_token_not_found",
    // plan :104 refresh_token_already_used
    "refresh_token_already_used",
    // plan :104 session_expired
    "session_expired",
  ])("expired session, POST /auth/v1/token answers 400 %s: signed out, one session_dead warning", async (code) => {
    const client = clientWith(EXPIRED(), { "POST /auth/v1/token": gotrue(400, code, "Invalid Refresh Token") });

    const { error } = await client.auth.signOut();
    await settle();

    // No /logout: there is no access token left to revoke.
    expect(requests).toEqual(["POST /auth/v1/token"]);
    expect((await client.auth.getSession()).data.session).toBeNull();
    reportAuthError("signOut", gotError(error), "/api/auth/signout");
    const line = onlyWarnLine();
    expect(line.message).toBe(
      `[auth] signOut: session_dead name=AuthApiError status=400 code=${code} path=/api/auth/signout`,
    );
    // Known duplicate (plan :21, decision A): _emitInitialSession writes console.warn(err) for these refresh codes.
    expect(libraryLines()).toEqual([{ level: "warn", argCount: 1, name: "AuthApiError", status: 400, code }]);
  });

  // plan :184 and :73 (auth-js treats 401/403/404 from /logout as success, GoTrueClient.js:3433-3437: no error, so
  // the endpoint has nothing to report and nothing is logged).
  it("POST /auth/v1/logout answers 401: no error, no log", async () => {
    const error = await signOut(gotrue(401, "bad_jwt", "invalid JWT: unable to parse or verify signature"));

    expect(error).toBeNull();
    expect(errorSpy).not.toHaveBeenCalled();
    expect(warnSpy).not.toHaveBeenCalled();
  });
});
