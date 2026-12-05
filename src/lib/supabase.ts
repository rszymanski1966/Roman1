// The request's Supabase client. The middleware is the only caller: it passes SUPABASE_URL and SUPABASE_KEY from
// astro:env/server and stores the result in `locals`, so pages and endpoints use the same client that resolved the user
// (context/archive/2026-12-05-observability-single-client/plan.md). No Astro imports, so the unit project can test it
// with the real @supabase/ssr and supabase-js (tests/unit/request-client.test.ts).
import { type CookieOptions, createServerClient, parseCookieHeader } from "@supabase/ssr";
import type { SupabaseClient, User } from "@supabase/supabase-js";
import { authCookieName, readUser } from "@/lib/auth";
import { logAuthInvariant, logMissingSupabaseConfig } from "@/lib/log";

/** What the client needs from the response cookies (AstroCookies satisfies it). */
export interface CookieWriter {
  set(name: string, value: string, options: CookieOptions): void;
}

/** The request's client and its user; `outage` is true only when GoTrue was unreachable (src/lib/auth.ts readUser). */
export interface RequestAuth {
  supabase: SupabaseClient | null;
  user: User | null;
  outage: boolean;
}

// The guard of one request's client: armed once readUser resolved a user, `logged` after its one [auth] line.
interface SessionGuard {
  armed: boolean;
  logged: boolean;
}

// What PostgREST would answer, so postgrest-js turns it into a PostgrestError with this code and the services take
// their usual error path (logDbError + fail()).
const SESSION_LOST = { code: "session_lost", message: "query without session", details: null, hint: null };

/**
 * The client's transport. On a request whose user is resolved, a PostgREST call that would go without the session
 * (no Authorization, or the API key as the bearer: what supabase-js sends when getSession() returns none) never goes
 * out: RLS would answer it as anon with 0 rows, a false empty state with 200. It gets a PostgREST-shaped 401 instead,
 * and the request logs one [auth] line. GoTrue calls and unarmed requests (anonymous, GoTrue outage) pass unchanged.
 */
function guardedFetch(key: string, pathname: string, guard: SessionGuard): typeof fetch {
  return (input, init) => {
    if (guard.armed && isRestCall(input) && !carriesSession(input, init, key)) {
      if (!guard.logged) {
        guard.logged = true;
        logAuthInvariant("getSession", "query without session", pathname);
      }
      return Promise.resolve(
        new Response(JSON.stringify(SESSION_LOST), {
          status: 401,
          headers: { "content-type": "application/json" },
        }),
      );
    }
    // The global fetch at call time, not at creation (the unit tests stub it).
    return fetch(input, init);
  };
}

function isRestCall(input: RequestInfo | URL): boolean {
  const href = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  return new URL(href).pathname.startsWith("/rest/v1/");
}

// supabase-js passes its headers in `init` (fetchWithAuth); a bare Request carries its own.
function carriesSession(input: RequestInfo | URL, init: RequestInit | undefined, key: string): boolean {
  const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
  const authorization = headers.get("Authorization");
  return !!authorization && authorization !== `Bearer ${key}`;
}

// Reads the session from the request's Cookie header and writes every change to the response cookies.
function requestClient(url: string, key: string, headers: Headers, cookies: CookieWriter, transport: typeof fetch) {
  return createServerClient(url, key, {
    cookies: {
      getAll() {
        return parseCookieHeader(headers.get("Cookie") ?? "");
      },
      setAll(cookiesToSet) {
        cookiesToSet.forEach(({ name, value, options }) => {
          cookies.set(name, value, options);
        });
      },
    },
    global: { fetch: transport },
  });
}

/**
 * Creates the request's client and resolves the signed-in user with it (readUser logs GoTrue errors under
 * `request.pathname`). Without SUPABASE_URL or SUPABASE_KEY: one `[config]` line per isolate and no client.
 */
export async function authenticateRequest(
  config: { url?: string; key?: string },
  request: { headers: Headers; pathname: string },
  cookies: CookieWriter,
): Promise<RequestAuth> {
  const { url, key } = config;
  if (!url || !key) {
    // Names only, never values; logged once per isolate (src/lib/log.ts).
    const missing: string[] = [];
    if (!url) missing.push("SUPABASE_URL");
    if (!key) missing.push("SUPABASE_KEY");
    logMissingSupabaseConfig(missing);
    return { supabase: null, user: null, outage: false };
  }
  const guard: SessionGuard = { armed: false, logged: false };
  const client = requestClient(url, key, request.headers, cookies, guardedFetch(key, request.pathname, guard));
  const { user, outage } = await readUser(client, {
    pathname: request.pathname,
    cookieHeader: request.headers.get("Cookie"),
    sessionCookieName: authCookieName(url),
  });
  // From here on every query of this request must carry the session the middleware resolved the user with.
  guard.armed = user !== null;
  // The same client for the page or endpoint: after a refresh in getUser() its storage already holds the new session
  // (ssr/dist/module/cookies.js:344-346), so the queries go with it and nothing refreshes a second time.
  return { supabase: client, user, outage };
}
