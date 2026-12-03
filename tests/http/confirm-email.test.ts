// Integration over HTTP: the page after sign-up without a session (/auth/confirm-email) shows one neutral text,
// whatever the build mode, against the running dev server (npm run dev).
// Risk: the page chose its text from import.meta.env.DEV, so in dev it said "Rejestracja zakończona" and in production
// "Sprawdź swoją skrzynkę… Wysłaliśmy link" even when no mail was sent (audit
// context/audits/observability/2026-11-26_auth-writes-lookup.md §5 Auth A6).
// Oracle: context/archive/2026-12-03-observability-signup-outcome/plan.md, Desired End State (the page text, literal)
// and Phase 2.
// The endpoint's redirect after sign-up is pinned by scripts/smoke.mjs, which signs up anyway; this file sends no
// request to GoTrue for a sign-up or a sign-in (an anonymous GET; `sign_in_sign_ups` limit, test-plan §6.6 Phase 2).
import { beforeAll, describe, expect, it } from "vitest";
import { HttpSession, assertServerReachable, decodeHtml, links } from "./client.ts";

beforeAll(async () => {
  await assertServerReachable();
});

describe("the page after sign-up without a session", () => {
  it("shows the neutral check-your-inbox text with a link to sign-in, never 'Rejestracja zakończona'", async () => {
    const response = await new HttpSession().get("/auth/confirm-email");

    expect(response.status).toBe(200);
    const text = decodeHtml(response.body);
    expect(text).toContain("Sprawdź swoją skrzynkę");
    expect(text).toContain("Jeśli konto z tym adresem już istnieje, nowego linku nie wyślemy");
    expect(text).not.toContain("Rejestracja zakończona");
    expect(links(response.body)).toContainEqual({ href: "/auth/signin", text: "Przejdź do logowania" });
  });
});
