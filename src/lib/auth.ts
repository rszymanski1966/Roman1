// GoTrue errors for the middleware and the auth endpoints. This module is the one place that turns a GoTrue error
// into a kind of outcome, a log line (through src/lib/log.ts) and a message for the user; callers never read
// `error.message`. No Astro imports, so the unit project can test it with a real supabase-js client.
// Kinds (context/archive/2026-11-27-observability-auth-error-logging/plan.md, Implementation Approach):
// - outage: status 0 (fetch rejected), >= 500, or no status at all (AuthUnknownError) → console.error;
// - rate_limited: status 429 → console.warn;
// - session_dead (getUser only): any other error, and a missing session while the request carries a session
//   cookie → console.warn;
// - anonymous (getUser only): a missing session without a session cookie, i.e. every anonymous request → no log;
// - rejected (signIn, signUp, signOut): any other error; for signIn/signUp a code from the message table (expected
//   user errors) logs nothing, any other code or none is rejected_unknown → console.warn (impl-review F2); for signOut
//   console.error without the message for signOut (auth-js already treats 401/403/404 as success), except a
//   rejected refresh of an expired session (DEAD_REFRESH_CODES): the user is signed out, so session_dead → console.warn.
// A sign-up without an error (signUpOutcome) logs nothing, except a response with neither a user nor a session
// (logAuthInvariant → console.error); context/archive/2026-12-03-observability-signup-outcome/plan.md.
import type { AuthError, Session, SupabaseClient, User } from "@supabase/supabase-js";
import { type AuthStep, logAuthError, logAuthExpected, logAuthInvariant } from "@/lib/log";

export const AUTH_OUTAGE_MESSAGE = "Usługa logowania jest chwilowo niedostępna. Spróbuj za chwilę.";

const TOO_MANY_ATTEMPTS_MESSAGE = "Zbyt wiele prób. Spróbuj ponownie za kilka minut.";
const TOO_MANY_EMAILS_MESSAGE = "Wysłano zbyt wiele wiadomości e-mail. Spróbuj ponownie za kilka minut.";

// The message for a rejected sign-in or sign-up, by GoTrue error code.
const REJECTED_MESSAGES: Partial<Record<string, string>> = {
  invalid_credentials: "Nieprawidłowy e-mail lub hasło.",
  email_not_confirmed: "Adres e-mail nie jest jeszcze potwierdzony. Kliknij link z wiadomości.",
  user_already_exists: "Konto z tym adresem e-mail już istnieje.",
  email_exists: "Konto z tym adresem e-mail już istnieje.",
  weak_password: "Hasło jest za słabe. Wybierz dłuższe albo trudniejsze hasło.",
  email_address_invalid: "Podaj poprawny adres e-mail.",
};

/** The endpoint steps; getUser goes through readUser. */
export type FormAuthStep = "signIn" | "signUp" | "signOut";

// The message for any other code. Sign-out has none: its endpoint redirects to / and shows no message.
const FALLBACK_MESSAGES: Record<Exclude<FormAuthStep, "signOut">, string> = {
  signIn: "Nie udało się zalogować. Spróbuj ponownie.",
  signUp: "Nie udało się utworzyć konta. Spróbuj ponownie.",
};

export type AuthErrorKind = "outage" | "rate_limited" | "session_dead" | "anonymous" | "rejected";

// A refresh GoTrue rejected because the session is gone. signOut() refreshes an expired session first; on these codes
// auth-js drops the session and returns the refresh error (GoTrueClient.js:3425-3427), so the user is signed out:
// a dead session, not a failed sign-out (impl-review F1).
const DEAD_REFRESH_CODES = new Set(["refresh_token_not_found", "refresh_token_already_used", "session_expired"]);

/**
 * The name of this project's session cookie: supabase-js's default storageKey, which @supabase/ssr uses as the cookie
 * name when no cookieOptions.name is set (supabase-js dist/index.mjs:651; src/lib/supabase.ts sets none).
 */
export function authCookieName(supabaseUrl: string): string {
  return `sb-${new URL(supabaseUrl).hostname.split(".")[0]}-auth-token`;
}

/**
 * Whether a Cookie header carries this project's session cookie `sessionCookieName`, whole or as one of its chunks
 * `.0`, `.1`… A separate `<name>-code-verifier` (PKCE) is not a session, and neither is another project's
 * `sb-<other>-auth-token`, which this client never reads (impl-review F4). The values are never read.
 */
export function hasSessionCookie(cookieHeader: string | null, sessionCookieName: string): boolean {
  if (!cookieHeader) return false;
  return cookieHeader.split(";").some((pair) => {
    const separator = pair.indexOf("=");
    const name = (separator === -1 ? pair : pair.slice(0, separator)).trim();
    if (name === sessionCookieName) return true;
    const chunk = name.startsWith(`${sessionCookieName}.`) ? name.slice(sessionCookieName.length + 1) : "";
    return /^\d+$/.test(chunk);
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
  request: { pathname: string; cookieHeader: string | null; sessionCookieName: string },
): Promise<{ user: User | null; outage: boolean }> {
  const { data, error } = await client.auth.getUser();
  if (!error) return { user: data.user, outage: false };

  const kind = classifyAuthError("getUser", error, hasSessionCookie(request.cookieHeader, request.sessionCookieName));
  if (kind === "outage") {
    logAuthError("getUser", error, request.pathname, { withMessage: true });
    return { user: null, outage: true };
  }
  if (kind === "rate_limited" || kind === "session_dead") {
    logAuthExpected("getUser", kind, error, request.pathname);
  }
  return { user: null, outage: false };
}

/**
 * The GoTrue error of an auth endpoint: logged by kind under `path` (the endpoint's fixed route), and turned into
 * the Polish message the endpoint puts in `?error=`. Never `error.message`, which is English and can quote the e-mail.
 */
export function reportAuthError(step: FormAuthStep, error: AuthError, path: string): string {
  const kind = classifyAuthError(step, error, false);
  if (kind === "outage") {
    logAuthError(step, error, path, { withMessage: true });
    return AUTH_OUTAGE_MESSAGE;
  }
  if (kind === "rate_limited") {
    logAuthExpected(step, "rate_limited", error, path);
    return error.code === "over_email_send_rate_limit" ? TOO_MANY_EMAILS_MESSAGE : TOO_MANY_ATTEMPTS_MESSAGE;
  }
  if (step === "signOut") {
    if (error.code !== undefined && DEAD_REFRESH_CODES.has(error.code))
      logAuthExpected(step, "session_dead", error, path);
    else logAuthError(step, error, path);
    // Not shown: the sign-out endpoint redirects to / (plan :57, :208).
    return "";
  }
  const known = error.code === undefined ? undefined : REJECTED_MESSAGES[error.code];
  if (known !== undefined) return known;
  // A code outside the table can be a configuration fault (sign-ups off, provider disabled), not a user error.
  logAuthExpected(step, "rejected_unknown", error, path);
  return FALLBACK_MESSAGES[step];
}

/** Where a sign-up without a GoTrue error sends the user, or the Polish message for the form's `?error=`. */
export type SignUpOutcome = { location: "/" | "/auth/confirm-email" } | { error: string };

/**
 * The outcome of a sign-up that returned no error, from what GoTrue returned (never from the build mode):
 * - a session ("Confirm email" off): the user is already signed in (@supabase/ssr set the cookies inside signUp) → "/";
 * - a user without a session ("Confirm email" on): a new address, or an existing one GoTrue hides behind an obfuscated
 *   user; both go to the same neutral page, so the page never tells whether an account exists → "/auth/confirm-email";
 * - neither: a response the code assumes cannot happen → one console.error under `path` and the sign-up fallback.
 * Expected outcomes log nothing.
 */
export function signUpOutcome(data: { user: User | null; session: Session | null }, path: string): SignUpOutcome {
  if (data.session) return { location: "/" };
  if (data.user) return { location: "/auth/confirm-email" };
  logAuthInvariant("signUp", "no user and no session", path);
  return { error: FALLBACK_MESSAGES.signUp };
}
