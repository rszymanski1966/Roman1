<!-- IMPL-REVIEW-REPORT -->

# Implementation Review: Logowanie błędów auth (middleware, sign-in, sign-up, sign-out)

- **Plan**: context/changes/observability-auth-error-logging/plan.md
- **Scope**: Full plan
- **Reviewed phases**: 1, 2, 3
- **Date**: 2026-11-28
- **Verdict**: APPROVED (after triage: all 6 findings fixed)
- **Findings**: 0 critical, 1 warning, 5 observations

## Verdicts

| Dimension           | Verdict |
| ------------------- | ------- |
| Plan Adherence      | PASS    |
| Scope Discipline    | PASS    |
| Safety & Quality    | WARNING |
| Architecture        | PASS    |
| Pattern Consistency | PASS    |
| Success Criteria    | PASS    |

Evidence for the passing dimensions:

- **Plan Adherence and Scope Discipline**: every Contract item in Phases 1–3 is in the code. That covers the message tables, the line formats, `message` only for an outage, the path without a query, and every case listed in the unit, services and HTTP tests. The only additions are trivial: `?? "none"` for status in `logAuthExpected`, an unused sign-out fallback text, and type exports. Nothing on the "What We're NOT Doing" list was touched.
- **Success Criteria**, rerun on 2026-11-28:
  - `test:unit` 195/195, `lint` and `lint:db-access` exit 0, prettier clean.
  - `npm test` (317 + 14), `test:http` (67) and the new services test passed at 821f53b. No code under `src/` or `tests/` changed after that.
  - Smoke passed at 6af3eff. No code under `src/` changed after that.
  - Manual checks 1.7 and 2.7 were confirmed with the log lines they printed (an outage on `/ingredients` and on sign-in). 3.7 and 3.8 were confirmed by the user.

## Findings

### F1 — A dead-session sign-out is logged as `console.error`

- **Severity**: ⚠️ WARNING
- **Impact**: 🔎 MEDIUM — real tradeoff; pause to reason through it
- **Dimension**: Safety & Quality
- **Location**: src/lib/auth.ts:102 (with src/pages/api/auth/signout.ts:10)
- **Detail**:
  - The scenario is an expired access token with a revoked refresh token.
  - `signOut()` first refreshes the session. GoTrue answers 400 `refresh_token_not_found`, `refresh_token_already_used` or `session_expired`, and auth-js removes the session.
  - `_signOut` then returns that refresh error, because it is not `AuthSessionMissingError` (`node_modules/@supabase/auth-js/dist/module/GoTrueClient.js:3425-3427`).
  - `reportAuthError("signOut", …)` logs every non-outage, non-429 error as `console.error` `[auth] signOut failed … code=refresh_token_not_found`, although the user ends up signed out.
  - On the same request the middleware has already printed a `session_dead` warn.
  - The plan's table row (`plan.md:73`) assumed auth-js already filters out everything expected, and it missed this refresh path. The unit test covers only `/logout` answering 503, 401 and 400 with a valid session.
- **Fix A ⭐ Recommended**: For `signOut`, treat the dead-session refresh codes (`refresh_token_not_found`, `refresh_token_already_used`, `session_expired`) as `session_dead` and log them with `logAuthExpected` (warn). Add a unit case: expired session, `/token` → 400 `refresh_token_not_found`, then `signOut()`. Keep `console.error` for every other error.
  - Strength: matches the getUser classification, where the same codes are `session_dead` (`plan.md:70`). A real error stays at error level.
  - Tradeoff: a plan addendum, a red unit case, and a small change in `classifyAuthError` or `reportAuthError`.
  - Confidence: HIGH. The auth-js path was checked in the source.
  - Blind spot: `AuthRefreshDiscardedError` (409) on a concurrent refresh was not checked.
- **Fix B**: Record it as a known false-positive error line in change.md and leave the code as it is.
  - Strength: no code change before the PR.
  - Tradeoff: every sign-out with a dead session raises a false error, which erodes trust in the `[auth] … failed` alert.
  - Confidence: MED. How often it happens depends on how long sessions live in production.
  - Blind spot: production frequency is unknown.
- **Decision**: FIXED (Fix A): `DEAD_REFRESH_CODES` in `src/lib/auth.ts` → `logAuthExpected("signOut", "session_dead", …)`; `it.each` over 3 codes in `tests/unit/auth-error-logging.test.ts` red → green; addendum in plan.md

### F2 — Unknown 4xx on sign-in and sign-up leaves no trace

- **Severity**: 💡 OBSERVATION
- **Impact**: 🔎 MEDIUM — real tradeoff; pause to reason through it
- **Dimension**: Safety & Quality
- **Location**: src/lib/auth.ts:102-103; tests/unit/auth-error-logging.test.ts:644-649
- **Detail**:
  - Every sign-in or sign-up 4xx other than 429 logs nothing.
  - That is right for user errors, but it also covers configuration faults: `signup_disabled`, `email_provider_disabled`, `captcha_failed` and any future code. The user sees the generic message, and the operator sees nothing.
  - This was a deliberate plan decision (`plan.md:55`, `:72`), pinned by a test row.
- **Fix**: A follow-up change, not this PR. For a code that is not in `REJECTED_MESSAGES`, log one `console.warn` (`rejected_unknown`, with name, status, code and path, never the message). That changes the plan's decision and the pinned row.
  - Strength: an off switch in production becomes visible, while known user errors stay silent.
  - Tradeoff: needs the user's decision, a plan amendment and a test change.
  - Confidence: MED. GoTrue may add codes that are user errors, and those would warn until they are added to the table.
  - Blind spot: which codes GoTrue really returns in the hosted project.
- **Decision**: FIXED (Fix now, in this PR, not as a follow-up): `rejected_unknown` in `AuthExpectedOutcome` (`src/lib/log.ts`), one warn in `reportAuthError` for a code outside `REJECTED_MESSAGES` or no code; the `validation_failed`/`signup_disabled` rows moved to a new block plus a no-code row with the e-mail in `message`, red → green; addendum in plan.md

### F3 — The documented rate-limit budget ("about 27") is out of date

- **Severity**: 💡 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Success Criteria
- **Location**: README.md:221, .github/workflows/ci.yml:72, context/foundation/test-plan.md:119
- **Detail**: Each of the new files `tests/services/auth-error-logging.test.ts` and `tests/http/auth-errors.test.ts` makes one sign-in. A full local run (`npm test` + `test:http` + smoke) now makes about 29 requests against the limit of 30 per 5 minutes, but three places still say "about 27".
- **Fix**: Change "about 27" (and "ok. 27") to "about 29" in all three places.
- **Decision**: FIXED: 27 → 29 in README.md, .github/workflows/ci.yml, context/foundation/test-plan.md

### F4 — Session-cookie detection matches any project ref

- **Severity**: 💡 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: src/lib/auth.ts:44
- **Detail**: `^sb-.+-auth-token(?:\.\d+)?$` also matches a cookie of a different Supabase project on the same host, for example after `SUPABASE_URL` changed. The client neither reads nor removes such a cookie, so every request would log a `getUser: session_dead … AuthSessionMissingError` warn until the cookie expires. That is noise, not lost evidence.
- **Fix**: Optional. Accept it and note it, or match the exact storage key `sb-<first label of SUPABASE_URL host>-auth-token`.
- **Decision**: FIXED: `authCookieName(supabaseUrl)` and `hasSessionCookie(header, sessionCookieName)` match only this project's cookie (whole or `.N`); `readUser` takes `sessionCookieName`, the middleware builds it from `SUPABASE_URL`; red → green (other project's cookie → no log; name for local and hosted URLs); break-check red

### F5 — The wiring of endpoints and middleware is proven only for sign-in; `logBadForm` has no test

- **Severity**: 💡 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Success Criteria
- **Location**: src/middleware.ts:23-29, src/pages/api/auth/signup.ts:34, src/pages/api/auth/signout.ts:10, src/lib/log.ts:123-125
- **Detail**:
  - The unit and services tests call `readUser` and `reportAuthError` directly, with the path written as a literal.
  - Only the sign-in message is checked over HTTP.
  - The middleware's outage redirect, the sign-up message, the sign-out log and the `[form]` line from `logBadForm` have no automated assertion. They were checked by hand (1.7, 2.7).
  - A `ROUTE` typo, or a dropped `reportAuthError` call in sign-up or sign-out, would stay green.
- **Fix**: Add one unit case for `logBadForm` (the line text, no body in it). Accept the rest given the GoTrue limit.
- **Decision**: FIXED: unit case for `logBadForm` (exact `[form]` line, cause, no body); break-check red (Content-Type dropped). Wiring of the middleware and sign-up/sign-out stays covered by hand (1.7, 2.7), accepted for the GoTrue limit

### F6 — The sign-out fallback text is never used, and a failed sign-out is silent to the user

- **Severity**: 💡 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Scope Discipline
- **Location**: src/lib/auth.ts:37
- **Detail**:
  - `FALLBACK_MESSAGES.signOut` ("Nie udało się wylogować…") is a literal the subagent added and the plan did not have. The endpoint discards it.
  - During an outage at the refresh step, auth-js keeps the session, so the user lands on `/` still signed in, with no message. It is logged, and the plan excluded any user-facing message (`plan.md:57`).
- **Fix**: Leave the behaviour as it is. Optionally drop the `signOut` entry so it does not suggest the text is shown.
- **Decision**: FIXED: the sign-out fallback text was removed; `reportAuthError("signOut", …)` returns `""` (not shown)
