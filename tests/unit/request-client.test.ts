// One Supabase client per request (src/lib/supabase.ts authenticateRequest, used by src/middleware.ts).
// Risk (L3, context/archive/2026-12-05-observability-single-client/frame.md): the middleware resolves the user with one
// client and the page queries with a second one built from the request's old Cookie header. With an expired access
// token the second client refreshes again with the refresh token the first one already used; when that second refresh
// fails (429 here), supabase-js sends the publishable key instead of a session, RLS returns 0 rows, the signed-in user
// sees an empty list with 200, and the failed refresh writes the session cookie with maxAge 0 (a silent sign-out next
// time).
// Oracle: context/archive/2026-12-05-observability-single-client/plan.md ("plan" below), Phase 1 change 2 (the stub and
// the assertions); the single-client behaviour of @supabase/ssr (cookies.js:344-346, the storage reads its own write)
// and auth-js (_removeSession on a non-retryable refresh error, GoTrueClient.js:4289-4309) from the plan's Key
// Discoveries. Expected values are literals (user id, row, tokens, cookie name, the [config] line), never built by the
// code under test.
// Exception to test-plan §6.1 ("never a Supabase client"): this file runs the real @supabase/ssr createServerClient
// and supabase-js; only the transport (global.fetch, through vi.stubGlobal) and the response cookies (a recorder) are
// replaced, so auth-js refreshes and postgrest-js queries exactly as in production. The GoTrue and PostgREST shapes
// follow tests/unit/auth-error-logging.test.ts and tests/unit/db-error-logging.test.ts.
// Stack-free: nothing here imports tests/harness/.
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from "vitest";
import { listIngredients } from "@/lib/services/substitutes";
import { authenticateRequest } from "@/lib/supabase";

const SUPABASE_URL = "http://127.0.0.1:54321";
const SUPABASE_KEY = "sb_publishable_unit-test-key";
// The session cookie of SUPABASE_URL (src/lib/auth.ts authCookieName).
const SESSION_COOKIE_NAME = "sb-127-auth-token";
const PATH = "/ingredients";

const USER_ID = "99999999-9999-4999-8999-999999999999";
const EMAIL = "ala.kowalska@example.test";
// The tokens of the session in the request's cookie (expired) and of the one the first refresh returns.
const EXPIRED_ACCESS_TOKEN = "fixture-expired-access-token-31c7d2";
const EXPIRED_REFRESH_TOKEN = "fixture-expired-refresh-token-a90e44";
const FRESH_ACCESS_TOKEN = "fixture-fresh-access-token-6b18f0";
const FRESH_REFRESH_TOKEN = "fixture-fresh-refresh-token-5d3a72";

const USER = {
  id: USER_ID,
  aud: "authenticated",
  role: "authenticated",
  email: EMAIL,
  app_metadata: { provider: "email", providers: ["email"] },
  user_metadata: { email: EMAIL },
  created_at: "2026-11-27T10:00:00Z",
};

// The owner's row: PostgREST returns it only to a request with the fresh access token (RLS `to authenticated`).
const ROW = { id: "11111111-1111-4111-8111-111111111111", name: "Mąka tortowa" };

// A session whose access token expired an hour ago: getUser() refreshes it first (GoTrueClient.js __loadSession).
function expiredSession() {
  return {
    access_token: EXPIRED_ACCESS_TOKEN,
    refresh_token: EXPIRED_REFRESH_TOKEN,
    token_type: "bearer",
    expires_in: 3600,
    expires_at: Math.floor(Date.now() / 1000) - 3600,
    user: USER,
  };
}

// A session whose access token is valid for another hour: getUser() sends it as it is, nothing refreshes.
function validSession() {
  return {
    access_token: FRESH_ACCESS_TOKEN,
    refresh_token: FRESH_REFRESH_TOKEN,
    token_type: "bearer",
    expires_in: 3600,
    expires_at: Math.floor(Date.now() / 1000) + 3600,
    user: USER,
  };
}

// GoTrue's answer to a successful refresh: auth-js computes expires_at from expires_in.
function freshSession() {
  return {
    access_token: FRESH_ACCESS_TOKEN,
    refresh_token: FRESH_REFRESH_TOKEN,
    token_type: "bearer",
    expires_in: 3600,
    user: USER,
  };
}

// The Cookie header of a browser that comes back after more than an hour (by default): @supabase/ssr's encoding
// `base64-<base64url(JSON)>` (ssr/dist/module/cookies.js:444-445), one chunk, plus a cookie of another kind.
function requestHeaders(session: object = expiredSession()): Headers {
  const value = `base64-${Buffer.from(JSON.stringify(session)).toString("base64url")}`;
  return new Headers({ Cookie: `theme=light; ${SESSION_COOKIE_NAME}=${value}` });
}

type Reply = (headers: Headers) => Promise<Response>;
type Routes = Partial<Record<string, Reply>>;

function json(status: number, body: unknown, headers: Record<string, string> = {}): Promise<Response> {
  return Promise.resolve(
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json", ...headers },
    }),
  );
}

// GoTrue sends its API version header; auth-js reads `code` only with it (fetch.js:46-56).
const GOTRUE_HEADERS = { "X-Supabase-Api-Version": "2024-01-01" };

interface SentRequest {
  // "METHOD /path"
  key: string;
  authorization: string | null;
}

// Every request the clients sent, and those the routes did not expect (any entry fails the test, afterEach).
let requests: SentRequest[] = [];
let unrouted: string[] = [];

function fakeFetch(routes: Routes): typeof fetch {
  return (input, init) => {
    const href = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const key = `${init?.method ?? "GET"} ${new URL(href).pathname}`;
    const headers = new Headers(init?.headers);
    requests.push({ key, authorization: headers.get("Authorization") });
    const reply = routes[key];
    if (!reply) {
      unrouted.push(key);
      return Promise.resolve(new Response("unrouted", { status: 418 }));
    }
    return reply(headers);
  };
}

// plan, Phase 1 change 2: the first refresh succeeds, every later one is rate limited (a 429 is not retried and, for a
// really expired token, makes auth-js drop the session); /user answers with the user; the list answers like RLS.
function l3Routes(): Routes {
  let refreshes = 0;
  return {
    "POST /auth/v1/token": () => {
      refreshes += 1;
      return refreshes === 1
        ? json(200, freshSession(), GOTRUE_HEADERS)
        : json(429, { code: "over_request_rate_limit", message: "Request rate limit reached" }, GOTRUE_HEADERS);
    },
    "GET /auth/v1/user": () => json(200, USER, GOTRUE_HEADERS),
    "GET /rest/v1/ingredients": (headers) =>
      json(200, headers.get("Authorization") === `Bearer ${FRESH_ACCESS_TOKEN}` ? [ROW] : []),
  };
}

interface CookieWrite {
  name: string;
  value: string;
  options: { maxAge?: number };
}

// The response cookies: every write, in order (the last one per name is what the browser keeps).
function cookieRecorder() {
  const writes: CookieWrite[] = [];
  return {
    writes,
    set(name: string, value: string, options: { maxAge?: number }) {
      writes.push({ name, value, options });
    },
  };
}

let errorSpy: MockInstance<typeof console.error>;
let warnSpy: MockInstance<typeof console.warn>;

beforeEach(() => {
  requests = [];
  unrouted = [];
  errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
  warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

afterEach(() => {
  try {
    expectNoUserDataInAnyCall();
  } finally {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  }
  expect(unrouted).toEqual([]);
});

type Level = "error" | "warn";

function calls(level: Level): unknown[][] {
  return (level === "error" ? errorSpy : warnSpy).mock.calls as unknown[][];
}

// Ours: console.error(Error("[auth] …" / "[config] …" / "[db] …")) or console.warn("[auth] …" / "[db] …").
function isOurs(args: unknown[]): boolean {
  const [first] = args;
  const text = first instanceof Error ? first.message : typeof first === "string" ? first : "";
  return /^\[(auth|config|db)\]/.test(text);
}

function ourLines(level: Level): string[] {
  return calls(level)
    .filter(isOurs)
    .map(([first]) => (first instanceof Error ? first.message : (first as string)));
}

interface LibraryLine {
  level: Level;
  name: string;
  status?: number;
  code?: string;
}

// Every console call that is not ours (auth-js writes a failed refresh itself, GoTrueClient.js:3640-3686).
function libraryLines(): LibraryLine[] {
  return (["error", "warn"] as const).flatMap((level) =>
    calls(level)
      .filter((args) => !isOurs(args))
      .map(([first]) => {
        if (!(first instanceof Error)) return { level, name: typeof first };
        const { status, code } = first as Error & { status?: number; code?: string };
        return { level, name: first.name, status, code };
      }),
  );
}

// Message, stack, JSON form, own properties and cause of every console argument, lower-cased.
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

// No e-mail, token, name or other cookie in any console call, ours or the library's.
function expectNoUserDataInAnyCall(): void {
  const secrets = [
    EMAIL,
    EXPIRED_ACCESS_TOKEN,
    EXPIRED_REFRESH_TOKEN,
    FRESH_ACCESS_TOKEN,
    FRESH_REFRESH_TOKEN,
    ROW.name,
    "theme=light",
  ];
  for (const args of [...calls("error"), ...calls("warn")]) {
    const text = everything(args);
    for (const secret of secrets) expect(text).not.toContain(secret.toLowerCase());
  }
}

// Let the clients settle: the library's INITIAL_SESSION listener may write its line after the call returned.
function settle(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

describe("one client per request (L3)", () => {
  // plan, Phase 1 change 2: an expired session in the cookie, the first refresh succeeds and every later one is
  // rate limited. The list must come back with the owner's row, queried with the fresh token, after one refresh.
  it("expired session: one refresh, the list queried with the fresh token, the session cookie kept", async () => {
    vi.stubGlobal("fetch", fakeFetch(l3Routes()));
    const cookies = cookieRecorder();

    const auth = await authenticateRequest(
      { url: SUPABASE_URL, key: SUPABASE_KEY },
      { headers: requestHeaders(), pathname: PATH },
      cookies,
    );
    if (!auth.supabase) throw new Error("expected a client: the configuration is complete");
    const list = await listIngredients(auth.supabase);
    await settle();

    // Soft: a red run shows every broken expectation at once.
    expect.soft(auth.user?.id).toBe(USER_ID);
    expect.soft(auth.outage).toBe(false);
    expect.soft(list).toEqual({ data: [ROW], error: null });

    const rest = requests.filter(({ key }) => key.startsWith("GET /rest/v1/"));
    expect.soft(rest.length).toBeGreaterThan(0);
    // Every query with the fresh session, never with the publishable key (supabase-js sends the key without one).
    expect.soft(rest.map(({ authorization }) => authorization)).toEqual(rest.map(() => `Bearer ${FRESH_ACCESS_TOKEN}`));
    expect.soft(rest.some(({ authorization }) => authorization === `Bearer ${SUPABASE_KEY}`)).toBe(false);

    expect.soft(requests.filter(({ key }) => key === "POST /auth/v1/token")).toHaveLength(1);

    // The browser keeps the last write: it must still carry a session (maxAge 0 deletes the cookie).
    const sessionWrites = cookies.writes.filter(({ name }) => name === SESSION_COOKIE_NAME);
    expect.soft(sessionWrites.length).toBeGreaterThan(0);
    expect.soft(sessionWrites.at(-1)?.options.maxAge ?? 0).toBeGreaterThan(0);

    expect.soft(libraryLines()).toEqual([]);
    expect.soft(ourLines("error")).toEqual([]);
    expect.soft(ourLines("warn")).toEqual([]);
  });
});

describe("no configuration", () => {
  // plan, Phase 1 change 2 (second case) and the [config] contract of tests/unit/config-logging.test.ts: no client,
  // no user, one line naming the missing variables. A fresh module instance per case (a fresh "once per isolate").
  it.each<[label: string, config: { url?: string; key?: string }, line: string]>([
    ["both missing", {}, "[config] Supabase client not created: missing SUPABASE_URL, SUPABASE_KEY"],
    ["only the key missing", { url: SUPABASE_URL }, "[config] Supabase client not created: missing SUPABASE_KEY"],
  ])("%s: no client, no request, one [config] line", async (_label, config, line) => {
    vi.resetModules();
    const fresh = await import("@/lib/supabase");
    vi.stubGlobal("fetch", fakeFetch({}));
    const cookies = cookieRecorder();

    const auth = await fresh.authenticateRequest(config, { headers: requestHeaders(), pathname: PATH }, cookies);

    expect(auth).toEqual({ supabase: null, user: null, outage: false });
    expect(requests).toEqual([]);
    expect(cookies.writes).toEqual([]);
    expect(ourLines("error")).toEqual([line]);
    expect(ourLines("warn")).toEqual([]);
    expect(libraryLines()).toEqual([]);
  });
});

// plan, Phase 2 change 2: the request client's transport never sends a PostgREST query without the session once the
// middleware resolved a user; the query gets a PostgREST-shaped 401 (code session_lost), the service its usual error
// path, and the request one [auth] line. Anonymous requests and a valid session are not touched (changes 2 and 3).
// The condition has two branches: no Authorization, or the API key as the bearer. supabase-js 2.116 sends
// `Bearer <key>` on a PostgREST call without a session, also for an sb_publishable_ key (fetchWithAuth sets
// omitApiKeyAsBearer only for functions, supabase-js dist/index.mjs:672-673), so (a) covers that branch; (d) covers a
// key-only request without Authorization by sending one through the client's own transport.
describe("query without session on a signed-in request (Phase 2)", () => {
  const AUTH_LINE = "[auth] getSession broken invariant: query without session path=/ingredients";
  const DB_LINE = '[db] listIngredients failed: code=session_lost status=401 message="query without session"';
  const SESSION_LOST = { code: "session_lost", message: "query without session", details: null, hint: null };

  // plan, Phase 2 change 3 (a): the session the first refresh returns has already expired (the clocks of GoTrue and
  // the Worker apart), so the query's getSession() refreshes again, the 429 makes auth-js drop the session, and
  // supabase-js would send the query with the key.
  function sessionLostRoutes(): Routes {
    let refreshes = 0;
    return {
      "POST /auth/v1/token": () => {
        refreshes += 1;
        return refreshes === 1
          ? json(200, { ...freshSession(), expires_at: Math.floor(Date.now() / 1000) - 60 }, GOTRUE_HEADERS)
          : json(429, { code: "over_request_rate_limit", message: "Request rate limit reached" }, GOTRUE_HEADERS);
      },
      "GET /auth/v1/user": () => json(200, USER, GOTRUE_HEADERS),
      "GET /rest/v1/ingredients": (headers) =>
        json(200, headers.get("Authorization") === `Bearer ${FRESH_ACCESS_TOKEN}` ? [ROW] : []),
    };
  }

  it("(a) session lost after the user was resolved: no query goes out, an error, one [auth] line", async () => {
    vi.stubGlobal("fetch", fakeFetch(sessionLostRoutes()));

    const auth = await authenticateRequest(
      { url: SUPABASE_URL, key: SUPABASE_KEY },
      { headers: requestHeaders(), pathname: PATH },
      cookieRecorder(),
    );
    if (!auth.supabase) throw new Error("expected a client: the configuration is complete");
    // Two queries of one request: the [auth] line is logged once per request, each failed query keeps its [db] line.
    const first = await listIngredients(auth.supabase);
    const second = await listIngredients(auth.supabase);
    await settle();

    expect.soft(auth.user?.id).toBe(USER_ID);
    expect.soft(first).toEqual({ data: null, error: "Nie udało się wykonać operacji na bazie danych." });
    expect.soft(second).toEqual({ data: null, error: "Nie udało się wykonać operacji na bazie danych." });
    expect.soft(requests.filter(({ key }) => key.startsWith("GET /rest/v1/"))).toEqual([]);
    expect.soft(ourLines("error")).toEqual([AUTH_LINE, DB_LINE, DB_LINE]);
    expect.soft(ourLines("warn")).toEqual([]);
  });

  it("(b) anonymous request: the query goes out with the key, no [auth] line", async () => {
    vi.stubGlobal("fetch", fakeFetch({ "GET /rest/v1/ingredients": () => json(200, []) }));

    const auth = await authenticateRequest(
      { url: SUPABASE_URL, key: SUPABASE_KEY },
      { headers: new Headers({ Cookie: "theme=light" }), pathname: PATH },
      cookieRecorder(),
    );
    if (!auth.supabase) throw new Error("expected a client: the configuration is complete");
    const list = await listIngredients(auth.supabase);
    await settle();

    expect.soft(auth.user).toBeNull();
    expect.soft(list).toEqual({ data: [], error: null });
    expect.soft(requests).toEqual([{ key: "GET /rest/v1/ingredients", authorization: `Bearer ${SUPABASE_KEY}` }]);
    expect.soft(ourLines("error")).toEqual([]);
    expect.soft(ourLines("warn")).toEqual([]);
  });

  it("(c) valid session: the query goes out with the session's token, no [auth] line", async () => {
    vi.stubGlobal("fetch", fakeFetch(l3Routes()));

    const auth = await authenticateRequest(
      { url: SUPABASE_URL, key: SUPABASE_KEY },
      { headers: requestHeaders(validSession()), pathname: PATH },
      cookieRecorder(),
    );
    if (!auth.supabase) throw new Error("expected a client: the configuration is complete");
    const list = await listIngredients(auth.supabase);
    await settle();

    expect.soft(auth.user?.id).toBe(USER_ID);
    expect.soft(list).toEqual({ data: [ROW], error: null });
    expect.soft(requests).toEqual([
      { key: "GET /auth/v1/user", authorization: `Bearer ${FRESH_ACCESS_TOKEN}` },
      { key: "GET /rest/v1/ingredients", authorization: `Bearer ${FRESH_ACCESS_TOKEN}` },
    ]);
    expect.soft(ourLines("error")).toEqual([]);
    expect.soft(ourLines("warn")).toEqual([]);
  });

  it("(d) sb_publishable_ key without Authorization on a signed-in request: blocked too", async () => {
    vi.stubGlobal("fetch", fakeFetch(l3Routes()));

    const auth = await authenticateRequest(
      { url: SUPABASE_URL, key: SUPABASE_KEY },
      { headers: requestHeaders(validSession()), pathname: PATH },
      cookieRecorder(),
    );
    if (!auth.supabase) throw new Error("expected a client: the configuration is complete");
    // The transport supabase-js got as global.fetch (createServerClient passes it on; `settings` is protected).
    const transport = (auth.supabase as unknown as { settings: { global: { fetch: typeof fetch } } }).settings.global
      .fetch;
    // A key-only PostgREST call the way fetchWithAuth sends it with omitApiKeyAsBearer: the key in apikey only.
    const response = await transport(`${SUPABASE_URL}/rest/v1/ingredients?select=id,name`, {
      method: "GET",
      headers: new Headers({ apikey: SUPABASE_KEY }),
    });
    await settle();

    expect.soft(auth.user?.id).toBe(USER_ID);
    expect.soft(response.status).toBe(401);
    expect.soft(response.headers.get("content-type")).toBe("application/json");
    expect.soft(await response.json()).toEqual(SESSION_LOST);
    expect.soft(requests).toEqual([{ key: "GET /auth/v1/user", authorization: `Bearer ${FRESH_ACCESS_TOKEN}` }]);
    expect.soft(ourLines("error")).toEqual([AUTH_LINE]);
    expect.soft(ourLines("warn")).toEqual([]);
  });
});
