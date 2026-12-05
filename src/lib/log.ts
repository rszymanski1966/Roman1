// The app's log: console output, which Cloudflare Workers Logs collects. There is no other logger or error tracker in
// the app, so this module is the one place in src/lib/ that calls console.* and the one that knows the line format.
// Every field a responder needs is in the message text: Workers Logs shows an Error's name, message and stack, and
// probably does not expand a nested `cause`, which only carries the same fields as an object.
// Prefixes: "[db]" for database calls in the services, "[auth]" for GoTrue calls (src/lib/auth.ts decides which
// GoTrue errors reach these functions), "[form]" for a POST body that is not form data or a hidden field the endpoint
// rejects (the list view, is_best), "[config]" for a Supabase client authenticateRequest could not create because a
// secret is missing (logMissingSupabaseConfig, once per isolate), "[route]" for an exception thrown in a route or in
// the middleware (logRouteError, through src/lib/route-errors.ts).
// Levels: unexpected database errors (logDbError) and broken invariants (logInvariant) are console.error; expected
// outcomes such as "not found" (logExpected) are console.warn; duplicates (23505) log nothing. GoTrue outages and
// failed sign-outs (logAuthError) are console.error, and so is a GoTrue response the code assumes cannot happen
// (logAuthInvariant, e.g. a sign-up with neither a user nor a session, a query without the session on a signed-in
// request); rate limits, dead sessions and sign-in/sign-up codes outside the message table (logAuthExpected) are
// console.warn. A body that is not form data (logBadForm) and rejected form fields (logInvalidFields, the field names
// only) are console.warn; a body server code read before readForm (logBodyAlreadyRead) is console.error. Missing
// Supabase secrets (logMissingSupabaseConfig) are console.error, once per isolate: a module-level flag, so every new
// Workers isolate logs the line again, then stays quiet. An exception thrown in a route (logRouteError) is
// console.error.
// Never log user data: PostgREST `details` (it quotes the failing row or key), names, notes, search text, e-mails,
// passwords, tokens, the GoTrue `message` of a 4xx (it can quote the e-mail), query strings.
/* eslint-disable no-console -- console is the app's only log sink (Workers Logs); see the comment above. */
import type { AuthError, PostgrestError } from "@supabase/supabase-js";

/** Uuids of the entities an operation was about (ingredientId, categoryId, substituteId…). Never names or text. */
export type LogIds = Record<string, string>;

function idsText(ids: LogIds): string {
  return Object.entries(ids)
    .map(([key, value]) => ` ${key}=${value}`)
    .join("");
}

// Longest PostgREST `message` kept in a line. A non-JSON error body (a gateway's or Cloudflare's HTML page) becomes
// the whole message, so it is cut here; a real PostgREST message is far shorter.
const MAX_MESSAGE_LENGTH = 300;

function cut(message: string | undefined): string | undefined {
  return message !== undefined && message.length > MAX_MESSAGE_LENGTH
    ? `${message.slice(0, MAX_MESSAGE_LENGTH)}…`
    : message;
}

/**
 * One error line for a failed PostgREST call: `[db] <op> failed: code=… status=… message=…[ hint=…][ <id>=…]`.
 * The code is "network" only for status 0 (postgrest-js turns a fetch rejection into status 0 with no code); a
 * response with no code, e.g. an HTML error page from a gateway, is shown as "none" with its real status.
 * `details` is never logged, neither in the message nor in the cause.
 */
export function logDbError(op: string, failure: { error: PostgrestError; status: number }, ids: LogIds = {}): void {
  const { code, hint } = failure.error;
  const status = failure.status;
  const message = cut(failure.error.message);
  const codeText = code || (status === 0 ? "network" : "none");
  const text =
    `[db] ${op} failed: code=${codeText} status=${status} message=${JSON.stringify(message)}` +
    (hint ? ` hint=${JSON.stringify(hint)}` : "") +
    idsText(ids);
  console.error(new Error(text, { cause: { op, code, status, message, hint, ...ids } }));
}

/**
 * One error line for a state the code assumes cannot happen (an empty result right after a successful write, a
 * row without the relation its foreign key guarantees): `[db] <op> broken invariant: <reason>[ <id>=…]`.
 * `reason` is a fixed text from the code, never data.
 */
export function logInvariant(op: string, reason: string, ids: LogIds = {}): void {
  console.error(new Error(`[db] ${op} broken invariant: ${reason}${idsText(ids)}`));
}

// Set by the first logMissingSupabaseConfig line. The module is evaluated once per Workers isolate, so the line
// shows up once per isolate, not on every request (the middleware calls authenticateRequest on each one).
let missingSupabaseConfigLogged = false;

/**
 * One error line, once per isolate, for a Supabase client authenticateRequest did not create:
 * `[config] Supabase client not created: missing <name>[, <name>]`. `missing` holds the names of the missing
 * variables (SUPABASE_URL, SUPABASE_KEY), never their values.
 */
export function logMissingSupabaseConfig(missing: readonly string[]): void {
  if (missingSupabaseConfigLogged) return;
  missingSupabaseConfigLogged = true;
  console.error(new Error(`[config] Supabase client not created: missing ${missing.join(", ")}`));
}

/**
 * One error line for an exception thrown in a route or in the middleware:
 * `[route] <method> <path> threw: name=<name> message=<message> route=<route>`, the thrown value as `cause`.
 * `path` is the pathname without the query string, `route` the matched route pattern. A thrown value that is not
 * an Error is shown as `name=non-error` with its string form.
 */
export function logRouteError(method: string, path: string, route: string, error: unknown): void {
  const name = error instanceof Error ? error.name : "non-error";
  const message = cut(error instanceof Error ? error.message : String(error));
  const text = `[route] ${method} ${path} threw: name=${name} message=${JSON.stringify(message)} route=${route}`;
  console.error(new Error(text, { cause: error }));
}

/**
 * An outcome the service expects and returns to the caller, which is still worth a trace:
 * - not_found: a missing or foreign row (RLS hides it), e.g. a delete in a second tab;
 * - invalid_category: a category id that names no category;
 * - saved_without_best_mark: addSubstitute saved the substitute, but marking it as the best one failed (the cause is
 *   already logged by setBestSubstitute).
 */
export type ExpectedOutcome = "not_found" | "invalid_category" | "saved_without_best_mark";

/** One warning line for an expected outcome: `[db] <op>: <outcome>[ <id>=…]`. */
export function logExpected(op: string, outcome: ExpectedOutcome, ids: LogIds = {}): void {
  console.warn(`[db] ${op}: ${outcome}${idsText(ids)}`);
}

/**
 * The GoTrue call a line is about: the middleware's user lookup, the three auth endpoints, and the session a query of
 * a signed-in request is sent with (getSession; src/lib/supabase.ts blocks a query without it).
 */
export type AuthStep = "getUser" | "getSession" | "signIn" | "signUp" | "signOut";

/** An expected GoTrue outcome that is still worth a trace (src/lib/auth.ts classifyAuthError). */
export type AuthExpectedOutcome = "rate_limited" | "session_dead" | "rejected_unknown";

/**
 * One error line for a failed GoTrue call:
 * `[auth] <step> failed: name=… status=… code=…[ message=…] path=…`.
 * `status` is "none" when auth-js gives none (AuthUnknownError), `code` is "none" when GoTrue sent none (every
 * 5xx and status 0). `message` is added only when the caller asks for it (`withMessage`, for outages: the server's
 * text or the status text, no user data); a 4xx message can quote the e-mail, so it is never logged by default.
 * `path` is a pathname or a fixed route, never a query string.
 */
export function logAuthError(
  step: AuthStep,
  error: AuthError,
  path: string,
  options: { withMessage?: boolean } = {},
): void {
  const { name, status, code } = error;
  const message = options.withMessage ? cut(error.message) : undefined;
  const text =
    `[auth] ${step} failed: name=${name} status=${status ?? "none"} code=${code ?? "none"}` +
    (message !== undefined ? ` message=${JSON.stringify(message)}` : "") +
    ` path=${path}`;
  const cause =
    message !== undefined ? { step, name, status, code, message, path } : { step, name, status, code, path };
  console.error(new Error(text, { cause }));
}

/**
 * One error line for a GoTrue state the code assumes cannot happen, without an AuthError (e.g. a sign-up that
 * returned neither a user nor a session, a query without the session on a signed-in request):
 * `[auth] <step> broken invariant: <reason> path=…`. `reason` is a fixed text from the code, never data; `path` is
 * the endpoint's fixed route or the request's pathname, never a query string.
 */
export function logAuthInvariant(step: AuthStep, reason: string, path: string): void {
  console.error(new Error(`[auth] ${step} broken invariant: ${reason} path=${path}`));
}

/**
 * One warning line for an expected GoTrue outcome:
 * `[auth] <step>: <outcome> name=… status=… code=… path=…`. Never the message.
 */
export function logAuthExpected(step: AuthStep, outcome: AuthExpectedOutcome, error: AuthError, path: string): void {
  const { name, status, code } = error;
  console.warn(
    `[auth] ${step}: ${outcome} name=${name} status=${status ?? "none"} code=${code ?? "none"} path=${path}`,
  );
}

// type/subtype of RFC 9110 token characters (lowercased); a client can put any text into the header.
const MEDIA_TYPE = /^[a-z0-9!#$%&'*+.^_`|~-]+\/[a-z0-9!#$%&'*+.^_`|~-]+$/;

/** The bare media type of a Content-Type header: "none" without one, "other" when it is not a media type of ≤64. */
function mediaType(contentType: string | null): string {
  if (contentType === null) return "none";
  const type = contentType.split(";", 1)[0].trim().toLowerCase();
  return type.length <= 64 && MEDIA_TYPE.test(type) ? type : "other";
}

/**
 * One warning line for a POST whose body is not form data (JSON, empty, no Content-Type):
 * `[form] POST <route>: body is not form data (Content-Type: …)`. `route` is the API route the form posts to.
 * Only the bare media type is logged (no parameters; "none" without the header, "other" for any other client text),
 * never the body: it may carry a password or other user data.
 */
export function logBadForm(route: string, contentType: string | null, cause: unknown): void {
  console.warn(
    new Error(`[form] POST ${route}: body is not form data (Content-Type: ${mediaType(contentType)})`, { cause }),
  );
}

/**
 * One error line for a POST body that server code read before readForm (a middleware, a missed clone()): a bug, not
 * the client. `[form] POST <route>: body already read before readForm`.
 */
export function logBodyAlreadyRead(route: string): void {
  console.error(new Error(`[form] POST ${route}: body already read before readForm`));
}

/**
 * One warning line for form fields an endpoint rejects although the page fills them itself (hidden fields such as
 * the list view or is_best): `[form] POST <route>: invalid field <name>[, <name>]`. `fields` are fixed field names
 * from the code, never their values: a broken field may carry any text the client sent.
 */
export function logInvalidFields(route: string, fields: readonly string[]): void {
  console.warn(`[form] POST ${route}: invalid field ${fields.join(", ")}`);
}
