// Integration over HTTP (audit context/audits/observability/2026-11-26_auth-writes-lookup.md, L1; plan
// observability-failure-status, phase 1): a page whose data load fails still renders its alert, but answers
// 503 Service Unavailable instead of 200, so a failed request is told apart from a successful one in the logs.
// The failure is real: one of the viewer's substitutes has its pair moved to another account (one admin-key update
// after a fixture built on the user's path, test-plan §6.2), so RLS hides the pair and getSubstituteForEdit fails
// on a broken invariant. Controls: a healthy substitute and a random uuid ("not found" is not a failure) stay 200.
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { adminClient, createBareTestUser, createTestUser, runId, type TestUser } from "../harness/accounts.ts";
import { add, oneId, pairOf, substituteOf } from "../harness/fixtures.ts";
import { assertServerReachable, signIn, type HttpSession } from "./client.ts";

let viewer: TestUser;
let session: HttpSession;
let broken: string;
let healthy: string;

const PAGES = ["/ingredients/edit-substitute", "/ingredients/delete-substitute"] as const;

function pageFor(path: string, substituteId: string): string {
  return `${path}?${new URLSearchParams({ substitute: substituteId }).toString()}`;
}

beforeAll(async () => {
  await assertServerReachable();
  // Two sign-ins in this file (createTestUser + signIn): the local sign_in_sign_ups limit is 30 per 5 minutes.
  viewer = await createTestUser("load-viewer");
  const owner = await createBareTestUser("load-owner");

  const ingredientName = `Mleko-${runId}`;
  await add(viewer, ingredientName, "ciasta", `Zepsuty-${runId}`);
  await add(viewer, ingredientName, "dania-miesne", `Zdrowy-${runId}`);
  const ingredientId = await oneId("ingredients", { user_id: viewer.id, name: ingredientName });
  const brokenPair = await pairOf(ingredientId, "ciasta");
  broken = await substituteOf(brokenPair, `Zepsuty-${runId}`);
  healthy = await substituteOf(await pairOf(ingredientId, "dania-miesne"), `Zdrowy-${runId}`);

  // The only admin-key write: the pair now belongs to the owner, so the viewer's substitute points at a pair RLS hides.
  const moved = await adminClient()
    .from("ingredient_categories")
    .update({ user_id: owner.id })
    .eq("id", brokenPair)
    .select("id");
  if (moved.error || moved.data.length !== 1) {
    throw new Error(`Fixture: nie udało się przenieść pary ${brokenPair}: ${moved.error?.message ?? "0 wierszy"}`);
  }

  session = await signIn(viewer);
});

describe("page load failure status", () => {
  it.each(PAGES)("%s answers 503 with the page and its alert when the load fails", async (path) => {
    const response = await session.get(pageFor(path, broken));
    expect(response.status).toBe(503);
    expect(response.body).toContain("<html");
    expect(response.body).toContain('role="alert"');
  });

  it.each(PAGES)("%s stays 200 for a healthy substitute", async (path) => {
    const response = await session.get(pageFor(path, healthy));
    expect(response.status).toBe(200);
  });

  it.each(PAGES)("%s stays 200 for a random uuid (not found is not a failure)", async (path) => {
    const response = await session.get(pageFor(path, randomUUID()));
    expect(response.status).toBe(200);
  });
});
