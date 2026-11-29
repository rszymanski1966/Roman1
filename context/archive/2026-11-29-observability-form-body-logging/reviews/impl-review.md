<!-- IMPL-REVIEW-REPORT -->
# Implementation Review: Log ciała, które nie jest formularzem, i odrzuconych pól w endpointach POST

- **Plan**: context/changes/observability-form-body-logging/plan.md
- **Scope**: Full plan
- **Reviewed phases**: 1, 2
- **Date**: 2026-11-29
- **Verdict**: APPROVED
- **Findings**: 0 critical, 1 warning, 3 observations

## Verdicts

| Dimension | Verdict |
|-----------|---------|
| Plan Adherence | PASS |
| Scope Discipline | PASS |
| Safety & Quality | WARNING |
| Architecture | PASS |
| Pattern Consistency | WARNING |
| Success Criteria | PASS |

Evidence:

- **Plan drift**: every planned change was checked against `41708fa..HEAD` and is a MATCH.
  - Redirects and messages in all 8 endpoints are byte-identical, and the step order is unchanged.
  - Each `ROUTE` equals the file path.
  - `invalidListViewFields` applies the same rules as the old condition.
  - The only addition is one extra sentence in `CLAUDE.md` (`logInvalidFields` for other hidden fields). It is accurate and benign.
- **Out of scope respected**: endpoint `isUuid` (W4), add/edit field validation, GET pages and statuses are all untouched.
- **Success criteria**:
  - Re-run on `HEAD`: `npm run test:unit` 216/216, `npm run lint`, `lint:db-access` and `npm run test:http` 68/68.
  - Rule break-check (2.2): 2 `no-restricted-syntax` errors, green after revert.
  - Smoke (2.5): the first run had 61 FAIL caused by `PGRST303 "JWT issued at future"` at sign-in, which is environmental; the rerun was all green. Source code is unchanged since `f9ab52e`.
  - Manual 2.6: the dev log has exactly 27 `[form]` lines (8 routes × 3 bodies, 2 × `invalid field ingredient`, 1 × `invalid field is_best`) and no values.
  - Manual 2.7: confirmed by the user, with no new `[form]` lines.

## Findings

### F1 — The lint guard misses an aliased or namespaced `parseListView` and indirect `formData` access

- **Severity**: ⚠️ WARNING
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: eslint.config.js:82, :86
- **Detail**:
  - `CallExpression[callee.name='parseListView']` misses `import { parseListView as plv }` with `plv(form)`, and `import * as lv` with `lv.parseListView(form)`. A stdin probe through the real config confirmed both.
  - `request["formData"]()` and a destructured or `Reflect.apply` call are missed by this rule. They are caught only by `dot-notation` and `unbound-method`, which an `eslint-disable` line can silence.
  - An import "tidy-up" could bring back the silent path without lint noticing.
- **Fix**: Change the selectors to `ImportSpecifier[imported.name='parseListView']`, `MemberExpression[property.name='parseListView']` and `MemberExpression[property.name='formData']`, `MemberExpression[property.value='formData']`. Rerun the break-check.
- **Decision**: FIXED — selectors now match any access (MemberExpression name/value formData, destructured formData, ImportSpecifier and MemberExpression parseListView); stdin break-check: 7/7 bypass forms flagged, readForm/readListView clean; npm run lint green

### F2 — The client-controlled Content-Type goes into the log line verbatim, at any length

- **Severity**: 💡 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: src/lib/form-body.ts:13 → src/lib/log.ts:125-126
- **Detail**:
  - The `Content-Type` header is free client text up to the header size limit.
  - Line injection is not possible (Headers rejects CR and LF, and the prefix is fixed). Still, a client can put arbitrary text such as an e-mail or a fake `[db] …` string into the line.
  - This already held for sign-in and sign-up. The change spreads it from 2 routes to 8.
- **Fix**: In `logBadForm`, log only the media type: the part before `;`, trimmed, lowercased and cut to about 64 characters. The `application/json` literal in the tests stays as it is.
- **Decision**: FIXED — logBadForm logs only the bare media type (before ";", trimmed, lowercased; RFC 9110 token characters, at most 64, else "other"; null header → "none"), a refinement over the report: truncation alone would still let an e-mail through. readForm passes the raw header (or null). Test-first: 3 cases in tests/unit/form-body-logging.test.ts red, then green; test:unit 219/219

### F3 — Stale source-line references in the new test's comments

- **Severity**: 💡 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Pattern Consistency
- **Location**: tests/unit/form-body-logging.test.ts:55, :103
- **Detail**:
  - `log.ts:119-120` should now be `log.ts:121-126`, because the header grew by 2 lines.
  - `list-view.ts:34` should now be `list-view.ts:30-32`, because the condition moved into `invalidListViewFields`.
  - The sibling tests cite exact lines as their oracle source.
- **Fix**: Point the comments at `logBadForm` (log.ts:121-126) and `invalidListViewFields` (list-view.ts:28-34).
- **Decision**: FIXED — comments now cite logBadForm and mediaType (log.ts:121-141, after the F2 and F4 changes) and invalidListViewFields (list-view.ts:28-34)

### F4 — A body consumed by our own code would be logged as client noise

- **Severity**: 💡 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: src/lib/form-body.ts:10-14
- **Detail**:
  - Every `formData()` rejection becomes a `warn` with "body is not form data", including `bodyUsed`, which raises TypeError "body unusable".
  - Today nothing reads the body before `readForm`: the middleware touches only headers and cookies.
  - A future server bug that reads it earlier (a middleware change, a missed `clone()`) would show up as client warnings, with a correct form Content-Type in the line.
- **Fix**: When `request.bodyUsed` is already true, log through `logInvariant("readForm", "body already read")` (console.error) instead of `logBadForm`. Add one unit case.
- **Decision**: FIXED (differently) — not logInvariant (it writes "[db] … broken invariant" with no route): new logBodyAlreadyRead(route) in log.ts, console.error "[form] POST <route>: body already read before readForm"; readForm checks request.bodyUsed before formData(). Test-first: 1 case red (it produced the misleading "body is not form data" warning), then green

## Triage summary (2026-11-29)

- **Fixed**: F1, F2, F3, F4 (4). F2 refined (token-charset check, not only truncation); F4 fixed differently ([form] helper instead of logInvariant).
- **Skipped / accepted / rules**: none.
- **Verification after the fixes**: `npm run test:unit` 220/220 (216 + 4 new cases), `npm run lint` and `lint:db-access` green, `npm run test:http` 68/68 against the running dev server; F1 stdin break-check 7/7 bypass forms flagged, readForm/readListView clean.
