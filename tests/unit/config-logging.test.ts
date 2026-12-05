// Log contract for a Supabase client that src/lib/supabase.ts authenticateRequest cannot create because SUPABASE_URL
// or SUPABASE_KEY is missing (src/lib/log.ts logMissingSupabaseConfig).
// Risk: a deploy without the Workers secrets gets a null client on every request, so every user is anonymous,
// protected pages bounce to sign-in and Workers Logs shows only 302s and 200s, no line at all (audit
// context/audits/observability/2026-11-26_auth-writes-lookup.md P1 :118, root cause 4 :69, fix order §6 item 4 :129).
// Oracle: the decisions of context/archive/2026-11-30-observability-null-client-logging/plan.md ("plan" below; the
// line in Desired End State, the cases in Phase 1 "Test kontraktu linii"). Every row names its source.
// Expected values are literals, never built by the code under test.
// Once per isolate = once per module instance: every test takes a fresh instance of @/lib/log through
// vi.resetModules() and a dynamic import, the way a new Workers isolate evaluates the module anew.
// The wiring in authenticateRequest is tested in tests/unit/request-client.test.ts ("no configuration"); reading
// astro:env/server in src/middleware.ts has no unit test (Vitest does not resolve astro:env) and is checked by hand.
// Stack-free: nothing here imports tests/harness/.
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from "vitest";

let errorSpy: MockInstance<typeof console.error>;
let warnSpy: MockInstance<typeof console.warn>;

beforeEach(() => {
  vi.resetModules();
  errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
  warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

/** A fresh instance of the log module, i.e. a fresh "once per isolate" flag. */
async function freshLog(): Promise<typeof import("@/lib/log")> {
  return import("@/lib/log");
}

/** The messages of the Errors passed to console.error, in call order. */
function errorMessages(): string[] {
  return errorSpy.mock.calls.map(([arg]) => (arg instanceof Error ? arg.message : `not an Error: ${String(arg)}`));
}

describe("logMissingSupabaseConfig: one [config] error line per isolate", () => {
  it("both variables missing → one console.error with both names, no warning", async () => {
    // plan, Desired End State (line literal) and Phase 1 case 1
    const { logMissingSupabaseConfig } = await freshLog();

    logMissingSupabaseConfig(["SUPABASE_URL", "SUPABASE_KEY"]);

    expect(errorMessages()).toEqual(["[config] Supabase client not created: missing SUPABASE_URL, SUPABASE_KEY"]);
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it("a second call in the same isolate → still one line", async () => {
    // plan, Phase 1 case 2: the middleware calls createClient on every request
    const { logMissingSupabaseConfig } = await freshLog();

    logMissingSupabaseConfig(["SUPABASE_URL", "SUPABASE_KEY"]);
    logMissingSupabaseConfig(["SUPABASE_URL", "SUPABASE_KEY"]);

    expect(errorSpy).toHaveBeenCalledTimes(1);
  });

  it("a later call with other names in the same isolate → no new line", async () => {
    // plan, Phase 1 case 3: once per isolate whatever the names
    const { logMissingSupabaseConfig } = await freshLog();

    logMissingSupabaseConfig(["SUPABASE_URL", "SUPABASE_KEY"]);
    logMissingSupabaseConfig(["SUPABASE_KEY"]);

    expect(errorMessages()).toEqual(["[config] Supabase client not created: missing SUPABASE_URL, SUPABASE_KEY"]);
  });

  it("a fresh isolate with only the key missing → one line naming the key alone", async () => {
    // plan, Desired End State ("albo z samą brakującą nazwą") and Phase 1 case 4
    const { logMissingSupabaseConfig } = await freshLog();

    logMissingSupabaseConfig(["SUPABASE_KEY"]);

    expect(errorMessages()).toEqual(["[config] Supabase client not created: missing SUPABASE_KEY"]);
    expect(warnSpy).not.toHaveBeenCalled();
  });
});
