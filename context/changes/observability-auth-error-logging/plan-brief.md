# Logowanie błędów auth — Plan Brief

> Full plan: `context/changes/observability-auth-error-logging/plan.md`
> Audyt (zamiast research): `context/audits/observability/2026-11-26_auth-writes-lookup.md` (§5 Auth, §6 fix nr 2)

## What & Why

Middleware i endpointy auth czytają z GoTrue tylko `data`, więc awaria logowania wygląda w Workers Logs jak zwykły ruch anonimowy: zalogowany użytkownik jest bez słowa odsyłany na stronę logowania, a tam widzi „TypeError: fetch failed” jako własny błąd. Ten change sprawia, że każdy błąd GoTrue jest sklasyfikowany, zalogowany na właściwym poziomie (bez e-maila i hasła) i pokazany po polsku. To fix nr 2 z audytu (A1, A2, A3, A4, A5, A7) plus follow-up F7.

## Starting Point

`src/middleware.ts:10-13` ignoruje `error` z `getUser()`; `signin.ts`/`signup.ts` wstawiają `error.message` (angielski albo tekst awarii) do `?error=`; `signout.ts` ignoruje wynik `signOut()`. Jedyne logi w auth to ostrzeżenia o ciele, które nie jest formularzem. `src/lib/log.ts` z fixu nr 1 daje wzorzec linii (`[db]`, pola w tekście, `cut()`).

## Desired End State

Awaria GoTrue zostawia jedną linię `console.error` `[auth] <krok> failed: name=… status=… code=… path=…`, a zalogowany użytkownik na chronionej trasie widzi „Usługa logowania jest chwilowo niedostępna. Spróbuj za chwilę.”. 429 i martwa sesja dają jeden `console.warn`; ruch anonimowy i złe hasło nic. Formularze logowania i rejestracji mówią po polsku („Nieprawidłowy e-mail lub hasło.”, „Konto z tym adresem e-mail już istnieje.” …).

## Key Decisions Made

| Decision                                    | Choice                                                                                                                                    | Why (1 sentence)                                                                               | Source         |
| ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- | -------------- |
| Middleware przy awarii na chronionej trasie | Przekierowanie na `/auth/signin?error=<komunikat awarii>`, anonimowi bez zmian                                                            | Kontrakt `?error=` z CLAUDE.md; użytkownik wie, że to nie jego wina; 503 zostaje dla fixu nr 5 | Plan           |
| Komunikaty sign-in/sign-up                  | Awaria + 429 + tabela częstych kodów 4xx po polsku, reszta ogólny polski                                                                  | Ani angielskiego, ani surowej awarii w polskim UI; jedno miejsce mapowania                     | Plan           |
| Co dostaje warn                             | 429 i martwa sesja w middleware (kody refreshu, `bad_jwt`, brak sesji przy ciasteczku sesji)                                              | Oddziela „losowe wylogowania” (A5) i limity (A3) od awarii; reszta 4xx nic (noise guard)       | Plan / Audyt   |
| Sign-out z błędem                           | Log (`console.error`) i dalej `/`                                                                                                         | `/` nie pokazuje `?error=`, smoke bez zmian, najmniejszy diff                                  | Plan           |
| Testy                                       | Unit z prawdziwym supabase-js i podstawionym `fetch` (wyjątek §6.1 rozszerzony na auth) + services na prawdziwym GoTrue + jeden test http | Prawdziwe kształty auth-js (status 0, brak `code`), a szum potwierdzony na stosie              | Plan           |
| Co trafia do linii                          | `name`, `status`, `code`, ścieżka bez query; `message` tylko przy awarii, obcięty                                                         | GoTrue potrafi zacytować e-mail w `message` błędu 4xx                                          | Plan (auth-js) |
| Gdzie żyje logika                           | `src/lib/auth.ts` (`readUser`, `reportAuthError`, `classifyAuthError`) + `logAuthError`/`logAuthExpected`/`logBadForm` w `src/lib/log.ts` | Testy unit nie importują handlerów (§6.1); jedno miejsce zamiany błędu na log i komunikat      | Plan           |

## Scope

**In scope:** middleware (`readUser`, przekierowanie przy awarii), sign-in, sign-up, sign-out, polskie komunikaty, `logBadForm` dla ciał nie-formularzy (F7), testy unit/services/http, `test-plan.md` §6.1/§6.2, `CLAUDE.md` Auth flow, notatka w `change.md`.

**Out of scope:** 503 i status odpowiedzi (fix nr 5), czas ponawiania refreshu (~25 s), A6 confirm-email, P1 pusty klient (fix nr 4), L3 jeden klient przez `locals`, puste `catch {}` w endpointach danych (fix nr 3), logowanie oczekiwanych błędów 4xx, komunikat o nieudanym wylogowaniu, widoki i kitchen-sink.

## Architecture / Approach

Jedna klasyfikacja dla kroków `getUser`/`signIn`/`signUp`/`signOut`: `outage` (status 0, ≥ 500, brak statusu) → error; `rate_limited` (429) → warn; `session_dead` (getUser: każdy inny błąd albo brak sesji przy ciasteczku `sb-…-auth-token`) → warn; `anonymous` (brak sesji bez ciasteczka) → nic; `rejected` (sign-in/sign-up: inne 4xx → nic; sign-out: inny błąd → error). Middleware woła `readUser`, endpointy `reportAuthError`, który zwraca komunikat do `?error=`.

## Phases at a Glance

| Phase                         | What it delivers                                                                             | Key risk                                                                              |
| ----------------------------- | -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| 1. Moduł auth i middleware    | `readUser` + logi `[auth]`, przekierowanie z komunikatem przy awarii, warn dla martwej sesji | Fake sesji i refresh z ponowieniami na fake timers bardziej złożone niż dla PostgREST |
| 2. Sign-in, sign-up, sign-out | `reportAuthError` z tabelą polskich komunikatów, log sign-out, `logBadForm` (F7)             | Kod GoTrue, którego tabela nie zna, dostaje komunikat ogólny                          |
| 3. Dowód na stosie i docs     | Prawdziwe `bad_jwt` i `invalid_credentials`, test http, §6.1/§6.2, CLAUDE.md, change.md      | Lokalny GoTrue może odpowiedzieć na popsuty JWT innym kodem niż `bad_jwt`             |

**Prerequisites:** lokalny stos (`npx supabase start`), `npm run dev` do testów http i smoke, gałąź z `main` przed pierwszym commitem.
**Estimated effort:** ~1–2 sesje, 3 fazy.

## Open Risks & Assumptions

- Kształty awarii (status 0, 5xx, 429, `AuthUnknownError`) są potwierdzone tylko ze źródła auth-js 2.116, nie na stosie — jak w fixie nr 1.
- Lokalny limit `sign_in_sign_ups = 30`/5 min: nowe testy dodają 2 zapytania do GoTrue (z ~27); wolno bez `createTestUser`.
- Warn `session_dead` pojawi się raz przy każdym naturalnym wygaśnięciu długo nieużywanej sesji — to świadomy koszt.
- Przy awarii i wygasłym tokenie żądanie w middleware może czekać do ~25 s (ponowienia auth-js) — poza zakresem.

## Success Criteria (Summary)

- Przy wyłączonym GoTrue zalogowany użytkownik widzi polski komunikat o niedostępności, a konsola ma jedną linię `[auth] … failed` bez e-maila.
- Złe hasło daje „Nieprawidłowy e-mail lub hasło.” i żadnej linii logu; anonimowy ruch nie loguje nic.
- Testy unit, services i http są zielone, a test-plan i CLAUDE.md opisują nowy kontrakt.
