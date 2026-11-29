// Log contract for a POST body that is not form data and for rejected hidden fields (src/lib/form-body.ts readForm,
// src/lib/list-view.ts invalidListViewFields and readListView, src/lib/log.ts logInvalidFields).
// Risk: the six data endpoints swallow a body that is not form data in an empty `catch {}` and reject a broken list
// view (parseListView → null) without a word, so broken page markup (a hidden `ingredient` field dropped) would greet
// every user with "Nieprawidłowe dane formularza." and leave nothing in Workers Logs (audit
// context/audits/observability/2026-11-26_auth-writes-lookup.md §5 Writes W6, fix order §6 item 3).
// Oracle: the decisions of context/archive/2026-11-29-observability-form-body-logging/plan.md ("plan" below; cases
// :83-102, line formats :110 and :118, field order and rules :127-128, the "none" Content-Type case :48) and of its
// reviews/impl-review.md ("impl-review" below, F2 and F4). Every row names its source.
// Expected values are literals (route, Content-Type, field names, lines), never built by the code under test.
// Requests are real Node 22 Request objects, so formData() fails exactly as it does for a real non-form body.
// Stack-free: nothing here imports tests/harness/.
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from "vitest";
import { readForm } from "@/lib/form-body";
import { invalidListViewFields, parseListView, readListView } from "@/lib/list-view";
import { logInvalidFields } from "@/lib/log";

const INGREDIENT_ID = "11111111-1111-4111-8111-111111111111";
const CATEGORY_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
// User-supplied values that must never reach the console.
const MARKER = "ZNACZNIK-7f3c";

let errorSpy: MockInstance<typeof console.error>;
let warnSpy: MockInstance<typeof console.warn>;

beforeEach(() => {
  errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
  warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

/** Everything a console call carried, as text: strings as they are, errors with message, stack and own props. */
function everything(calls: unknown[][]): string {
  return calls
    .flat()
    .map((arg) =>
      arg instanceof Error
        ? [arg.message, arg.stack ?? "", JSON.stringify(Object.fromEntries(Object.entries(arg)))].join("\n")
        : typeof arg === "string"
          ? arg
          : JSON.stringify(arg),
    )
    .join("\n");
}

function post(init: { body?: string; contentType?: string }): Request {
  const headers = init.contentType ? { "content-type": init.contentType } : undefined;
  return new Request("http://localhost/api/substitutes/best", { method: "POST", body: init.body, headers });
}

describe("readForm: a body that is not form data is one warning", () => {
  it("JSON → null and one [form] warning with the route and the Content-Type, the parse error as cause", async () => {
    // plan :84 (JSON case), line format :118 via logBadForm and mediaType (log.ts:121-141)
    const body = JSON.stringify({ name: MARKER });

    const form = await readForm(post({ body, contentType: "application/json" }), "/api/substitutes/best");

    expect(form).toBeNull();
    expect(errorSpy).not.toHaveBeenCalled();
    expect(warnSpy).toHaveBeenCalledTimes(1);
    const [args] = warnSpy.mock.calls as unknown[][];
    expect(args).toHaveLength(1);
    expect(args[0]).toBeInstanceOf(Error);
    const warning = args[0] as Error;
    expect(warning.message).toBe(
      "[form] POST /api/substitutes/best: body is not form data (Content-Type: application/json)",
    );
    expect(warning.cause).toBeInstanceOf(TypeError);
    expect(everything(warnSpy.mock.calls)).not.toContain(MARKER);
  });

  it("no body and no Content-Type → null and the line says Content-Type: none", async () => {
    // plan :85 and :48 (a text body gets text/plain, so "none" is a request without a body)
    const form = await readForm(post({}), "/api/ingredients");

    expect(form).toBeNull();
    expect(errorSpy).not.toHaveBeenCalled();
    expect(warnSpy).toHaveBeenCalledTimes(1);
    const [[warning]] = warnSpy.mock.calls as unknown[][];
    expect((warning as Error).message).toBe("[form] POST /api/ingredients: body is not form data (Content-Type: none)");
  });

  it.each<[label: string, contentType: string, logged: string]>([
    // impl-review F2: the header is client text, so only a bare media type of token characters, at most
    // 64 long, reaches the line; parameters are dropped and anything else is "other"
    ["parameters dropped, lowercased", "Application/JSON; charset=UTF-8", "application/json"],
    ["not a media type", "jan@example.com [db] fake", "other"],
    ["longer than 64", `application/${"x".repeat(100)}`, "other"],
  ])("Content-Type %s (%j) → the line says %j", async (_label, contentType, logged) => {
    const form = await readForm(post({ body: "{}", contentType }), "/api/ingredients");

    expect(form).toBeNull();
    expect(warnSpy).toHaveBeenCalledTimes(1);
    const [[warning]] = warnSpy.mock.calls as unknown[][];
    expect((warning as Error).message).toBe(
      `[form] POST /api/ingredients: body is not form data (Content-Type: ${logged})`,
    );
    expect((warning as Error).message).not.toContain("example.com");
    expect((warning as Error).message).not.toContain("xxxxx");
  });

  it("a body our own code already read → null and one [form] error, not a client warning", async () => {
    // impl-review F4: a used body is a server bug (a middleware or a missed clone()), so it is an error
    // with the route, and the client's correct form Content-Type does not turn it into "body is not form data"
    const request = post({ body: `name=${MARKER}`, contentType: "application/x-www-form-urlencoded" });
    await request.text();

    const form = await readForm(request, "/api/ingredients/rename");

    expect(form).toBeNull();
    expect(warnSpy).not.toHaveBeenCalled();
    expect(errorSpy).toHaveBeenCalledTimes(1);
    const [[error]] = errorSpy.mock.calls as unknown[][];
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe("[form] POST /api/ingredients/rename: body already read before readForm");
    expect(everything(errorSpy.mock.calls)).not.toContain(MARKER);
  });

  it("a real form → its fields and no console call", async () => {
    // plan :86
    const request = post({
      body: "ingredient=m%C4%85ka&is_best=1",
      contentType: "application/x-www-form-urlencoded",
    });

    const form = await readForm(request, "/api/substitutes/best");

    expect(form?.get("ingredient")).toBe("mąka");
    expect(form?.get("is_best")).toBe("1");
    expect(errorSpy).not.toHaveBeenCalled();
    expect(warnSpy).not.toHaveBeenCalled();
  });
});

describe("invalidListViewFields names the rejected view fields, in the order ingredient, category", () => {
  it.each<[label: string, fields: Record<string, string>, expected: string[]]>([
    // plan :87-97, rules of invalidListViewFields (list-view.ts:28-34): ingredient must be a uuid; category empty or
    // a uuid
    ["ingredient missing", { category: CATEGORY_ID }, ["ingredient"]],
    ["ingredient not a uuid", { ingredient: "nie-uuid", category: CATEGORY_ID }, ["ingredient"]],
    ["category not a uuid", { ingredient: INGREDIENT_ID, category: "nie-uuid" }, ["category"]],
    ["both not a uuid", { ingredient: "nie-uuid", category: "nie-uuid" }, ["ingredient", "category"]],
    ["empty category = all categories", { ingredient: INGREDIENT_ID, category: "" }, []],
    ["both uuids", { ingredient: INGREDIENT_ID, category: CATEGORY_ID }, []],
  ])("%s → %j", (_label, fields, expected) => {
    const source = new URLSearchParams(fields);

    expect(invalidListViewFields(source)).toEqual(expected);
    // plan :97: parseListView gives null exactly when a field is rejected
    expect(parseListView(source) === null).toBe(expected.length > 0);
  });
});

describe("readListView: a rejected view is one warning with the field names, never the values", () => {
  it("both fields broken → null and one [form] line naming ingredient, category", () => {
    // plan :100 (exact line), :110 (warn, names only)
    const form = new FormData();
    form.set("ingredient", `zepsute-${MARKER}`);
    form.set("category", `zepsuta-${MARKER}`);
    form.set("q", `szukane-${MARKER}`);

    const view = readListView(form, "/api/ingredients/rename");

    expect(view).toBeNull();
    expect(errorSpy).not.toHaveBeenCalled();
    expect(warnSpy.mock.calls).toEqual([["[form] POST /api/ingredients/rename: invalid field ingredient, category"]]);
    expect(everything(warnSpy.mock.calls)).not.toContain(MARKER);
  });

  it("a valid view → the same view as parseListView and no console call", () => {
    // plan :101
    const form = new FormData();
    form.set("ingredient", INGREDIENT_ID);
    form.set("category", "");
    form.set("q", "  mąka ");
    form.set("match", "prefix");

    expect(readListView(form, "/api/ingredients/rename")).toEqual({
      ingredient: INGREDIENT_ID,
      category: "",
      q: "mąka",
      match: "prefix",
    });
    expect(errorSpy).not.toHaveBeenCalled();
    expect(warnSpy).not.toHaveBeenCalled();
  });
});

describe("logInvalidFields", () => {
  it("one [form] warning naming the field", () => {
    // plan :102 (the is_best branch of best.ts), :110
    logInvalidFields("/api/substitutes/best", ["is_best"]);

    expect(errorSpy).not.toHaveBeenCalled();
    expect(warnSpy.mock.calls).toEqual([["[form] POST /api/substitutes/best: invalid field is_best"]]);
  });
});
