// GoTrue errors for the middleware and the auth endpoints. This module is the one place that turns a GoTrue error
// into a kind of outcome, a log line (through src/lib/log.ts) and a message for the user; callers never read
// `error.message`. No Astro imports, so the unit project can test it with a real supabase-js client.
// Kinds (context/changes/observability-auth-error-logging/plan.md, Implementation Approach):
// - outage: status 0 (fetch rejected), >= 500, or no status at all (AuthUnknownError) → console.error;
// - rate_limited: status 429 → console.warn;
// - session_dead (getUser only): any other error, and a missing session while the request carries a session
//   cookie → console.warn;
// - anonymous (getUser only): a missing session without a session cookie, i.e. every anonymous request → no log;
// - rejected (signIn, signUp, signOut): any other error.
import type { AuthError, SupabaseClient, User } from "@supabase/supabase-js";
import { type AuthStep, logAuthError, logAuthExpected } from "@/lib/log";

export const AUTH_OUTAGE_MESSAGE = "Usługa logowania jest chwilowo niedostępna. Spróbuj za chwilę.";

export type AuthErrorKind = "outage" | "rate_limited" | "session_dead" | "anonymous" | "rejected";

// The session cookie of @supabase/ssr, `sb-<project>-auth-token`, or one of its chunks `.0`, `.1`… A separate
// `sb-<project>-auth-token-code-verifier` (PKCE) is not a session.
const SESSION_COOKIE_NAME = /^sb-.+-auth-token(?:\.\d+)?$/;

/** Whether a Cookie header carries a session cookie (whole or chunked); the values are never read. */
export function hasSessionCookie(cookieHeader: string | null): boolean {
  if (!cookieHeader) return false;
  return cookieHeader.split(";").some((pair) => {
    const separator = pair.indexOf("=");
    const name = (separator === -1 ? pair : pair.slice(0, separator)).trim();
    return SESSION_COOKIE_NAME.test(name);
  });
}

/** The kind of a GoTrue error; the rules are in the comment at the top of this file. */
export function classifyAuthError(step: AuthStep, error: AuthError, hasSessionCookie: boolean): AuthErrorKind {
  const { status } = error;
  if (!status || status >= 500) return "outage";
  if (status === 429) return "rate_limited";
  if (step !== "getUser") return "rejected";
  if (error.name === "AuthSessionMissingError" && !hasSessionCookie) return "anonymous";
  return "session_dead";
}

/**
 * The signed-in user for the middleware. A GoTrue error is classified and logged under `request.pathname`; the
 * caller gets `outage: true` only for an outage, so it can tell "GoTrue is down" from "not signed in".
 */
export async function readUser(
  client: SupabaseClient,
  request: { pathname: string; cookieHeader: string | null },
): Promise<{ user: User | null; outage: boolean }> {
  const { data, error } = await client.auth.getUser();
  if (!error) return { user: data.user, outage: false };

  const kind = classifyAuthError("getUser", error, hasSessionCookie(request.cookieHeader));
  if (kind === "outage") {
    logAuthError("getUser", error, request.pathname, { withMessage: true });
    return { user: null, outage: true };
  }
  if (kind === "rate_limited" || kind === "session_dead") {
    logAuthExpected("getUser", kind, error, request.pathname);
  }
  return { user: null, outage: false };
}
