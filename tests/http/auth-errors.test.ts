// Integration over HTTP: the sign-in endpoint really uses the Polish message of src/lib/auth.ts (reportAuthError), not
// GoTrue's English `error.message` (audit context/audits/observability/2026-11-26_auth-writes-lookup.md §5 Auth A2),
// against the running dev server (npm run dev). Oracle: the decisions of
// context/archive/2026-11-27-observability-auth-error-logging/plan.md ("plan" below: the message table :201, this file's contract
// :269-271). The expected Location is a literal path plus the literal message, never text copied from the code.
// GoTrue requests: one sign-in (plan :271; `sign_in_sign_ups` limit, test-plan §6.6 Phase 2). The e-mail follows the
// sweep's pattern (tests/harness/accounts.ts) and names no account.
import { beforeAll, describe, expect, it } from "vitest";
import { runId } from "../harness/accounts.ts";
import { HttpSession, assertServerReachable } from "./client.ts";

beforeAll(async () => {
  await assertServerReachable();
});

describe("auth endpoint errors reach the page in Polish", () => {
  it("a sign-in with an e-mail that has no account redirects to the form with the invalid-credentials message", async () => {
    const response = await new HttpSession().postForm("/api/auth/signin", {
      email: `vitest-${runId}-auth-wrong@example.test`,
      password: `Zle-Haslo-${runId}-Aa1!`,
    });

    expect(response.status).toBe(302);
    // plan :201 and :269.
    expect(response.location).toBe(`/auth/signin?error=${encodeURIComponent("Nieprawidłowy e-mail lub hasło.")}`);
  });
});
