// Integration over HTTP (audit context/audits/observability/2026-11-26_auth-writes-lookup.md, P3; plan
// observability-failure-status, phase 2): an exception thrown in a route ends in the middleware's wrapper, which logs
// one [route] line and answers an empty 500; Astro then renders src/pages/500.astro in its place. The user sees the
// error page, never the error's message or stack.
// The route is real: /dev/throw throws in dev on every request (and answers 404 in production). No sign-in.
import { beforeAll, describe, expect, it } from "vitest";
import { assertServerReachable, HttpSession } from "./client.ts";

beforeAll(async () => {
  await assertServerReachable();
});

describe("route error page", () => {
  it("a thrown route answers 500 with the error page and without the error's text or stack", async () => {
    const response = await new HttpSession().get("/dev/throw");

    expect(response.status).toBe(500);
    expect(response.body).toContain('data-error-page="500"');
    expect(response.body).not.toContain("intentional route error");
    expect(response.body).not.toMatch(/\bat \S+ \(/);
  });
});
