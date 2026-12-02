// Unit (audit context/audits/observability/2026-11-26_auth-writes-lookup.md, L1; plan observability-failure-status,
// phase 1): the status a page answers with when its data load failed. A page passes Astro.response and its load
// errors (loadError, substitutesError); any error makes it 503 Service Unavailable, none leaves the response alone.
import { describe, expect, it } from "vitest";
import { markLoadFailure, type ResponseStatus } from "@/lib/load-status";

describe("markLoadFailure", () => {
  it.each<[string, ResponseStatus, (string | null)[], ResponseStatus]>([
    // Plan phase 1, change 3: any load error → 503 Service Unavailable.
    ["one error", {}, ["Nie udało się"], { status: 503, statusText: "Service Unavailable" }],
    [
      "no error, then an error (index.astro: loadError, substitutesError)",
      {},
      [null, "Nie udało się"],
      {
        status: 503,
        statusText: "Service Unavailable",
      },
    ],
    [
      "an error over a 200 response",
      { status: 200, statusText: "OK" },
      ["Nie udało się"],
      {
        status: 503,
        statusText: "Service Unavailable",
      },
    ],
    // No error: the response is not touched.
    ["no errors at all", {}, [], {}],
    ["two nulls", {}, [null, null], {}],
    ["a 200 response without errors", { status: 200, statusText: "OK" }, [null], { status: 200, statusText: "OK" }],
  ])("%s", (_name, response, errors, expected) => {
    markLoadFailure(response, ...errors);
    expect(response).toEqual(expected);
  });
});
