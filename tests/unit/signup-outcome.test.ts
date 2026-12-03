// Contract of the sign-up outcome (src/lib/auth.ts signUpOutcome, logged through src/lib/log.ts logAuthInvariant).
// Risk: the page after sign-up was chosen by import.meta.env.DEV, not by what signUp returned, so in production
// (DEV false, "Confirm email" off) every new user read "check your inbox" while already signed in and no mail was sent,
// with no trace (audit context/audits/observability/2026-11-26_auth-writes-lookup.md §5 Auth A6).
// Oracle: context/archive/2026-12-03-observability-signup-outcome/plan.md ("plan" below), Desired End State and
// Phase 1: a session → "/", a user without a session → "/auth/confirm-email" (a new and an existing address alike, no
// log), neither → one console.error line and the Polish fallback message. Expected values are literals, never built by
// the code under test.
// The response shapes follow the auth-js 2.116.0 source and its signUp documentation
// (node_modules/@supabase/auth-js/src/GoTrueClient.ts:874-881, :1083-1096; lib/fetch.ts:253-267). Only the "session"
// shape is confirmed against the real stack (scripts/smoke.mjs signs up with "Confirm email" off); the two shapes
// without a session (confirmations on: a new address, and the obfuscated user GoTrue returns for an existing one) are
// not.
// Exception to test-plan §6.1 ("never a Supabase client"), as in tests/unit/auth-error-logging.test.ts: the real
// supabase-js createClient, with only the transport (global.fetch) and the session storage (in memory) replaced, so
// auth-js parses the sign-up response exactly as in production. Stack-free: nothing here imports tests/harness/.
import { createClient } from "@supabase/supabase-js";
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from "vitest";
import { signUpOutcome } from "@/lib/auth";

// User data and credentials from the fixture: must never appear in any console call, the library's included.
const EMAIL = "ola.nowak@example.test";
const PASSWORD = "Fixture-Haslo-5582";
const ACCESS_TOKEN = "fixture-access-token-61d0e3";
const REFRESH_TOKEN = "fixture-refresh-token-c4a97f";
const USER_ID = "88888888-8888-4888-8888-888888888888";

const ENDPOINT = "/api/auth/signup";

function user(identities: object[]) {
  return {
    id: USER_ID,
    aud: "authenticated",
    role: "authenticated",
    email: EMAIL,
    app_metadata: { provider: "email", providers: ["email"] },
    user_metadata: { email: EMAIL },
    identities,
    created_at: "2026-12-03T10:00:00Z",
  };
}

const IDENTITY = {
  identity_id: "77777777-7777-4777-8777-777777777777",
  id: USER_ID,
  user_id: USER_ID,
  provider: "email",
  identity_data: { email: EMAIL, sub: USER_ID },
};

// What POST /auth/v1/signup answers in each case (plan, Current State Analysis).
const SHAPES = {
  // "Confirm email" off: a session with the user (GoTrueClient.ts:877).
  session: {
    access_token: ACCESS_TOKEN,
    refresh_token: REFRESH_TOKEN,
    token_type: "bearer",
    expires_in: 3600,
    expires_at: Math.floor(Date.now() / 1000) + 3600,
    user: user([IDENTITY]),
  },
  // "Confirm email" on, a new address: the bare user, no tokens (GoTrueClient.ts:876).
  pending: user([IDENTITY]),
  // "Confirm email" on, an address that already has a confirmed account: an obfuscated user without identities
  // (GoTrueClient.ts:879; the empty list is not confirmed on a real stack).
  obfuscated: user([]),
  // A 200 with neither a user nor tokens: auth-js gives user null and session null without an error (fetch.ts:253-267).
  empty: {},
};

let requests: string[] = [];

function clientReplying(body: object) {
  const items = new Map<string, string>();
  const fakeFetch: typeof fetch = (input, init) => {
    const href = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    requests.push(`${init?.method ?? "GET"} ${new URL(href).pathname}`);
    return Promise.resolve(
      new Response(JSON.stringify(body), {
        status: 200,
        headers: { "content-type": "application/json", "X-Supabase-Api-Version": "2024-01-01" },
      }),
    );
  };
  return createClient("http://127.0.0.1:54321", "sb_publishable_unit-test-key", {
    global: { fetch: fakeFetch },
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

// signUp through a real client, then the outcome under the endpoint path, as the endpoint does it.
async function outcomeOf(body: object) {
  const { data, error } = await clientReplying(body).auth.signUp({ email: EMAIL, password: PASSWORD });
  expect(error).toBeNull();
  // Let the client settle, so a late library line would still be caught.
  await new Promise((resolve) => setImmediate(resolve));
  expect(requests).toEqual(["POST /auth/v1/signup"]);
  return signUpOutcome(data, ENDPOINT);
}

const LEVELS = ["error", "warn", "info", "log"] as const;
let spies: Record<(typeof LEVELS)[number], MockInstance>;

beforeEach(() => {
  requests = [];
  spies = {
    error: vi.spyOn(console, "error").mockImplementation(() => undefined),
    warn: vi.spyOn(console, "warn").mockImplementation(() => undefined),
    info: vi.spyOn(console, "info").mockImplementation(() => undefined),
    log: vi.spyOn(console, "log").mockImplementation(() => undefined),
  };
});

afterEach(() => {
  try {
    // No fixture e-mail, password or token in any console call, ours or the library's.
    const everything = LEVELS.flatMap((level) => spies[level].mock.calls)
      .flat()
      .map((arg) =>
        arg instanceof Error ? `${arg.message} ${JSON.stringify(arg.cause ?? null)}` : JSON.stringify(arg),
      )
      .join("\n");
    for (const secret of [EMAIL, PASSWORD, ACCESS_TOKEN, REFRESH_TOKEN]) expect(everything).not.toContain(secret);
  } finally {
    vi.restoreAllMocks();
  }
});

function consoleCallCount(): number {
  return LEVELS.reduce((sum, level) => sum + spies[level].mock.calls.length, 0);
}

describe("a sign-up without an error goes where the response says, without a log", () => {
  it("a session (Confirm email off): home, the user is signed in", async () => {
    expect(await outcomeOf(SHAPES.session)).toEqual({ location: "/" });
    expect(consoleCallCount()).toBe(0);
  });

  it("a user without a session (Confirm email on, new address): the check-your-inbox page", async () => {
    expect(await outcomeOf(SHAPES.pending)).toEqual({ location: "/auth/confirm-email" });
    expect(consoleCallCount()).toBe(0);
  });

  it("the obfuscated user of an existing address: the same page, nothing that tells it apart", async () => {
    expect(await outcomeOf(SHAPES.obfuscated)).toEqual({ location: "/auth/confirm-email" });
    expect(consoleCallCount()).toBe(0);
  });
});

describe("a response with neither a user nor a session is a broken invariant", () => {
  it("one console.error line with the endpoint path, and the Polish fallback message", async () => {
    expect(await outcomeOf(SHAPES.empty)).toEqual({ error: "Nie udało się utworzyć konta. Spróbuj ponownie." });

    expect(spies.error.mock.calls).toHaveLength(1);
    const [only] = spies.error.mock.calls[0] as unknown[];
    expect(only).toBeInstanceOf(Error);
    expect((only as Error).message).toBe(
      "[auth] signUp broken invariant: no user and no session path=/api/auth/signup",
    );
    expect(consoleCallCount()).toBe(1);
  });
});
