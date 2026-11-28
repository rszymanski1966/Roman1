// Integration: the log contract for GoTrue errors (src/lib/auth.ts readUser and reportAuthError through
// src/lib/log.ts) against real GoTrue answers on the local stack. Risk: the unit test
// (tests/unit/auth-error-logging.test.ts) proves the kinds, levels and lines against hand-written responses; if real
// GoTrue errors carry another shape (no code, status 0, a non-JSON body), an expected outcome is logged as an error
// or a dead session reads as an outage, although every unit case is green (audit
// context/audits/observability/2026-11-26_auth-writes-lookup.md §5 Auth A1, A2, A5; noise guard: expected user errors
// and anonymous traffic never log as an error). This file confirms two 4xx shapes the unit fixtures use: 400
// `invalid_credentials` on a sign-in, and a 4xx with a JSON body and a code (`bad_jwt`) for a broken JWT on
// GET /auth/v1/user. It does not confirm an outage (status 0), a 429 or a 5xx: those unit cases rest on the auth-js
// source only (node_modules/@supabase/auth-js/dist/module/lib/fetch.js).
// Oracle, independent of the unit fixtures: GoTrue's own answers and the decisions of
// context/archive/2026-11-27-observability-auth-error-logging/plan.md ("plan" below: kinds table :68-73, `bad_jwt` from /user is
// an AuthApiError :18, the line format :121, the message table :201, no e-mail in any line :33, this file's contract
// :261-263). Expected values are literals, never built by the code under test.
// GoTrue requests: two (plan :263; `sign_in_sign_ups` limit, test-plan §6.6 Phase 2). Only the sign-in counts against
// that limit; no account is created (no createTestUser), the sign-in e-mail follows the sweep's pattern anyway.
import { createClient } from "@supabase/supabase-js";
import { afterEach, beforeAll, beforeEach, describe, expect, it, type MockInstance, vi } from "vitest";
import { authCookieName, readUser, reportAuthError } from "@/lib/auth";
import { runId } from "../harness/accounts.ts";
import { harnessEnv } from "../harness/env.ts";

// An account that does not exist, in the sweep's pattern (tests/harness/accounts.ts), so it could never outlive the
// run even if GoTrue created it.
const EMAIL = `vitest-${runId}-auth-wrong@example.test`;
const PASSWORD = `Zle-Haslo-${runId}-Aa1!`;

const clientOptions = { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false };

let errorSpy: MockInstance<typeof console.error>;
let warnSpy: MockInstance<typeof console.warn>;

// The first harnessEnv() in a process runs `npx supabase status` (up to 60 s under load, tests/harness/env.ts): in a
// hook with the services hookTimeout (vitest.config.ts), not inside an `it` with the 15 s testTimeout. The other
// services files warm it through createTestUser in their beforeAll; this file creates no account.
beforeAll(() => {
  harnessEnv();
});

beforeEach(() => {
  errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
  warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

afterEach(() => {
  try {
    // plan :33 and :262: no line in this file carries the e-mail or the password, ours or the library's.
    const logged = everythingLogged();
    for (const secret of [EMAIL, PASSWORD]) expect(logged).not.toContain(secret.toLowerCase());
  } finally {
    vi.restoreAllMocks();
  }
});

/** Everything any console.error or console.warn call got (messages, stacks, causes, further arguments), lower-cased. */
function everythingLogged(): string {
  return [...errorSpy.mock.calls, ...warnSpy.mock.calls]
    .flatMap((args) =>
      (args as unknown[]).map((arg) =>
        arg instanceof Error
          ? `${arg.message}\n${arg.stack ?? ""}\n${JSON.stringify(arg)}\n${JSON.stringify(arg.cause)}`
          : typeof arg === "string"
            ? arg
            : JSON.stringify(arg),
      ),
    )
    .join("\n")
    .toLowerCase();
}

describe("GoTrue error logging on the real stack", () => {
  it("logs a real broken JWT on GET /auth/v1/user as one session_dead warning with a 4xx and bad_jwt, no error", async () => {
    // A custom Authorization header makes getUser() call /user without a stored session (GoTrueClient.js:2706).
    const { apiUrl, publishableKey } = harnessEnv();
    const client = createClient(apiUrl, publishableKey, {
      global: { headers: { Authorization: "Bearer not-a-jwt" } },
      auth: clientOptions,
    });

    const result = await readUser(client, {
      pathname: "/ingredients",
      cookieHeader: null,
      sessionCookieName: authCookieName(apiUrl),
    });

    // plan :70 and :261: any getUser error other than an outage, a 429 or the anonymous one is a dead session.
    expect(result).toEqual({ user: null, outage: false });
    expect(errorSpy).not.toHaveBeenCalled();
    expect(warnSpy).toHaveBeenCalledTimes(1);
    const [args] = warnSpy.mock.calls as unknown[][];
    expect(args).toHaveLength(1);
    expect(typeof args[0]).toBe("string");
    const line = args[0] as string;
    // plan :121 (line format) and :18 (403 bad_jwt from /user is an AuthApiError).
    expect(line.startsWith("[auth] getUser: session_dead ")).toBe(true);
    expect(line).toContain("name=AuthApiError");
    // The status comes from GoTrue's answer: a 4xx, never the network's 0.
    expect(line).toMatch(/ status=4\d\d /);
    expect(line).not.toContain("status=0 ");
    expect(line).toContain(" code=bad_jwt ");
    expect(line).toContain(" path=/ingredients");
    expect(line).not.toContain("message=");
  });

  it("logs nothing for a real wrong sign-in and returns the Polish invalid-credentials message", async () => {
    const { apiUrl, publishableKey } = harnessEnv();
    const anon = createClient(apiUrl, publishableKey, { auth: clientOptions });

    const { error } = await anon.auth.signInWithPassword({ email: EMAIL, password: PASSWORD });

    // plan :16: the shape the unit fixture uses for a wrong password (an AuthApiError, 400, invalid_credentials).
    expect(error).toMatchObject({ name: "AuthApiError", status: 400, code: "invalid_credentials" });
    if (!error) return;
    // plan :72 and :201: a rejected sign-in logs nothing; invalid_credentials gets this message.
    expect(reportAuthError("signIn", error, "/api/auth/signin")).toBe("Nieprawidłowy e-mail lub hasło.");
    expect(errorSpy).not.toHaveBeenCalled();
    expect(warnSpy).not.toHaveBeenCalled();
  });
});
