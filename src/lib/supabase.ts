// The request's Supabase client. The middleware is the only caller: it passes SUPABASE_URL and SUPABASE_KEY from
// astro:env/server and stores the result in `locals`, so pages and endpoints use the same client that resolved the
// user (context/changes/observability-single-client/plan.md). No Astro imports, so the unit project can test it with
// the real @supabase/ssr and supabase-js (tests/unit/request-client.test.ts).
import { type CookieOptions, createServerClient, parseCookieHeader } from "@supabase/ssr";
import type { SupabaseClient, User } from "@supabase/supabase-js";
import { authCookieName, readUser } from "@/lib/auth";
import { logMissingSupabaseConfig } from "@/lib/log";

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

// Reads the session from the request's Cookie header and writes every change to the response cookies.
function requestClient(url: string, key: string, headers: Headers, cookies: CookieWriter) {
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
  const client = requestClient(url, key, request.headers, cookies);
  const { user, outage } = await readUser(client, {
    pathname: request.pathname,
    cookieHeader: request.headers.get("Cookie"),
    sessionCookieName: authCookieName(url),
  });
  // The same client for the page or endpoint: after a refresh in getUser() its storage already holds the new session
  // (ssr/dist/module/cookies.js:344-346), so the queries go with it and nothing refreshes a second time.
  return { supabase: client, user, outage };
}
