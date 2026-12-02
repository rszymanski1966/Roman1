// Log contract for an exception thrown in a route or in the middleware (src/lib/route-errors.ts withRouteErrorLog,
// src/lib/log.ts logRouteError).
// Risk: without it a thrown route leaves only Astro's own unprefixed stack string and an empty 500, so Workers Logs
// shows no method, path or route pattern for the failure (audit
// context/audits/observability/2026-11-26_auth-writes-lookup.md P3 :120, fix order §6 item 5 :130).
// Oracle: context/archive/2026-12-02-observability-failure-status/plan.md ("plan" below), Phase 2, Changes Required 1 and 2.
// Every row names its source. Expected values are literals, never built by the code under test.
// The wiring in src/middleware.ts has no unit test (Vitest does not resolve astro:*); tests/http/route-error.test.ts
// checks the whole chain over HTTP.
// Stack-free: nothing here imports tests/harness/.
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from "vitest";
import { isErrorRender, withRouteErrorLog } from "@/lib/route-errors";

let errorSpy: MockInstance<typeof console.error>;
let warnSpy: MockInstance<typeof console.warn>;

beforeEach(() => {
  errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
  warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

/** The context the middleware passes: a request, its URL and the matched route pattern. */
function ctx(method: string, href: string, routePattern: string) {
  const url = new URL(href);
  return { request: new Request(url, { method }), url, routePattern };
}

/** The Errors passed to console.error, in call order. */
function loggedErrors(): Error[] {
  return errorSpy.mock.calls.map(([arg]) => {
    if (!(arg instanceof Error)) throw new Error(`console.error got a non-Error: ${String(arg)}`);
    return arg;
  });
}

describe("withRouteErrorLog: one [route] error line per thrown route", () => {
  it("a route that answers → the same response, no line", async () => {
    // plan, Phase 2 Changes 2: "zwraca wynik run()"; case "sukces"
    const response = new Response("ok", { status: 201 });

    const result = await withRouteErrorLog(ctx("GET", "http://localhost/ingredients", "/ingredients"), () =>
      Promise.resolve(response),
    );

    expect(result).toBe(response);
    expect(errorSpy).not.toHaveBeenCalled();
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it("a route that rejects with a TypeError → one line with method, path, route; the error as cause; empty 500", async () => {
    // plan, Phase 2 Changes 1 (line format) and 2 (case "odrzucenie z TypeError")
    const thrown = new TypeError("boom");

    const result = await withRouteErrorLog(ctx("POST", "http://localhost/api/ingredients", "/api/ingredients"), () =>
      Promise.reject(thrown),
    );

    const [line, ...rest] = loggedErrors();
    expect(rest).toEqual([]);
    expect(line.message).toBe(
      '[route] POST /api/ingredients threw: name=TypeError message="boom" route=/api/ingredients',
    );
    expect(line.cause).toBe(thrown);
    expect(result.status).toBe(500);
    expect(await result.text()).toBe("");
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it("a URL with a query string → the line has the pathname only", async () => {
    // plan, Phase 2 Changes 1: "path to pathname bez query stringu"; log.ts: never log query strings
    await withRouteErrorLog(ctx("GET", "http://localhost/ingredients?q=M%C4%85ka", "/ingredients"), () =>
      Promise.reject(new Error("db down")),
    );

    expect(loggedErrors().map((error) => error.message)).toEqual([
      '[route] GET /ingredients threw: name=Error message="db down" route=/ingredients',
    ]);
  });

  it("a thrown value that is not an Error → name=non-error and its string form", async () => {
    // plan, Phase 2 Changes 1: "name=non-error, message = String(value)"
    const result = await withRouteErrorLog(ctx("GET", "http://localhost/dev/throw", "/dev/throw"), () =>
      // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- the case under test
      Promise.reject("plain string"),
    );

    const [line] = loggedErrors();
    expect(line.message).toBe('[route] GET /dev/throw threw: name=non-error message="plain string" route=/dev/throw');
    expect(line.cause).toBe("plain string");
    expect(result.status).toBe(500);
  });

  it("a message longer than 300 characters → cut to 300 and an ellipsis", async () => {
    // plan, Phase 2 Changes 1: "przycinany przez istniejące cut() (300 znaków)"
    const long = "x".repeat(301);

    await withRouteErrorLog(ctx("GET", "http://localhost/", "/"), () => Promise.reject(new Error(long)));

    expect(loggedErrors().map((error) => error.message)).toEqual([
      `[route] GET / threw: name=Error message="${"x".repeat(300)}…" route=/`,
    ]);
  });
});

describe("isErrorRender: the render of the error page", () => {
  it.each([
    // plan, Phase 2 Changes 2: "prawda tylko dla /500"
    ["/500", true],
    ["/ingredients", false],
    ["/", false],
  ])("%s → %s", (routePattern, expected) => {
    expect(isErrorRender(routePattern)).toBe(expected);
  });
});
