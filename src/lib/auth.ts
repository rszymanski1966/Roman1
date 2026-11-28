// GoTrue errors for the middleware and the auth endpoints. This module is the one place that turns a GoTrue error
// into a kind of outcome, a log line (through src/lib/log.ts) and a message for the user; callers never read
// `error.message`. No Astro imports, so the unit project can test it with a real supabase-js client.
// Kinds (context/changes/observability-auth-error-logging/plan.md, Implementation Approach):
// - outage: status 0 (fetch rejected), >= 500, or no status at all (AuthUnknownError) → console.error;
// - rate_limited: status 429 → console.warn;
// - session_dead (getUser only): any other error, and a missing session while the request carries a session
//   cookie → console.warn;
// - anonymous (getUser only): a missing session without a session cookie, i.e. every anonymous request → no log;
// - rejected (signIn, signUp, signOut): any other error; logs nothing for signIn/signUp (expected user errors) and
//   console.error without the message for signOut (auth-js already treats 401/403/404 as success).
import type { AuthError, SupabaseClient, User } from "@supabase/supabase-js";
import { type AuthStep, logAuthError, logAuthExpected } from "@/lib/log";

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

// The message for any other code. The sign-out endpoint redirects to / and shows no message.
const FALLBACK_MESSAGES: Record<FormAuthStep, string> = {
  signIn: "Nie udało się zalogować. Spróbuj ponownie.",
  signUp: "Nie udało się utworzyć konta. Spróbuj ponownie.",
  signOut: "Nie udało się wylogować. Spróbuj ponownie.",
};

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
  if (step === "signOut") logAuthError(step, error, path);
  return (error.code === undefined ? undefined : REJECTED_MESSAGES[error.code]) ?? FALLBACK_MESSAGES[step];
}
