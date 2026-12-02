# Statusy błędów stron i log wyjątków trasy (fix nr 5) — Plan Brief

> Full plan: `context/changes/observability-failure-status/plan.md`
> Research: `context/changes/observability-failure-status/research.md`

## What & Why

Fix nr 5 z audytu observability (L1, P3). Dziś nieudane ładowanie danych na stronach `ingredients/*` odpowiada 200, więc w Workers Logs awaria wygląda jak zwykłe wejście. Wyjątek w trasie zostawia tylko string ze stosem, bez metody, ścieżki i `cause`, a użytkownik dostaje puste 500. Po zmianie status mówi prawdę, a wyjątek ma jedną pełną linię logu i czytelną stronę błędu.

## Starting Point

- 6 stron ustawia `loadError`/`substitutesError` w 16 miejscach. Przyczyna jest już zalogowana w serwisie (fix nr 1), ale strona renderuje 200.
- Middleware nie ma try/catch.
- Brak `500.astro`.
- Żaden test nie potrafi wywołać błędu bazy na stronie renderowanej przez `npm run dev`.

## Desired End State

- Strona z błędem ładowania wygląda tak samo, ale odpowiada `503 Service Unavailable`. „Nie znaleziono” zostaje przy 200.
- Wyjątek w trasie albo w middleware daje dokładnie jedną linię `[route] <METHOD> <path> threw: name=… message=… route=…` z błędem jako `cause`.
- Użytkownik widzi polską stronę `500.astro` bez treści błędu, także na chronionej trasie, bez przekierowania do logowania.

## Key Decisions Made

| Decision                        | Choice                                                                               | Why (1 sentence)                                                                         | Source   |
| ------------------------------- | ------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------- | -------- |
| Status porażki ładowania        | 503 dla każdej, także złamanego niezmiennika                                         | Rodzaj błędu jest już w linii `[db]`, a `ServiceResult` zostaje bez zmian                | Plan     |
| Miejsce ustawienia statusu      | Frontmatter strony przez `markLoadFailure(Astro.response, …)`                        | We frontmatterze `Layout` status nie zadziała przez streaming                            | Research |
| Catch w middleware              | Loguje i zwraca pustą 500, Astro podstawia `500.astro`                               | Jedna linia na wyjątek zamiast dwóch (Astro przy rethrow loguje sam stos)                | Plan     |
| Middleware przy renderze `/500` | Pomija `readUser` i przekierowanie, log zostaje                                      | Strona błędu zawsze się pokazuje; log łapie wyjątek samego `500.astro`, który dziś ginie | Plan     |
| Test 503                        | Unit helpera + HTTP: zepsuty wiersz w koncie testowym (para B przepisana na konto A) | Prawdziwa strona w dev, stan lokalny dla kont testowych, 2 logowania                     | Plan     |
| Test 500                        | Unit wrappera + HTTP na `/dev/throw` (404 w produkcji)                               | CI pilnuje całego łańcucha: wyjątek, wrapper, reroute, `500.astro`                       | Plan     |

## Scope

**In scope:**

- `src/lib/load-status.ts` i podpięcie w 6 stronach;
- `logRouteError` w `src/lib/log.ts`;
- `src/lib/route-errors.ts` i wrapper w `src/middleware.ts`;
- `src/pages/500.astro`, `src/pages/dev/throw.astro`;
- `createBareTestUser`;
- 2 testy unit i 2 testy HTTP;
- `test-plan.md` §6 i `CLAUDE.md`.

**Out of scope:**

- 500 zamiast 503 dla złych danych;
- 302 w endpointach POST i przy awarii GoTrue;
- komunikat przy braku sekretów;
- błąd po starcie streamingu (P4);
- `404.astro` i L4;
- treść błędu w `500.astro`;
- sekcja w kitchen sink.

## Architecture / Approach

Logika siedzi w modułach `src/lib/` bez `astro:*` i ma testy unit ze szpiegiem konsoli, jak w fixach 1–4. Strony wołają `markLoadFailure` po ostatnim przypisaniu błędu. Middleware owija całą swoją logikę w `withRouteErrorLog`, czyli `try { return await run() }`. Wyjątek daje `logRouteError` i pustą 500, którą Astro zamienia na `500.astro`. Przy `routePattern === "/500"` middleware ustawia `user = null` i od razu woła `next()`.

## Phases at a Glance

| Phase                             | What it delivers                                                        | Key risk                                                        |
| --------------------------------- | ----------------------------------------------------------------------- | --------------------------------------------------------------- |
| 1. 503 dla błędów ładowania       | Status 503 na 6 stronach, czerwony test HTTP na zepsutym wierszu        | Fixture omija RLS jedną aktualizacją; limit 30 logowań lokalnie |
| 2. Log wyjątków trasy i 500.astro | Linia `[route]`, `500.astro`, `/dev/throw`, pominięcie auth przy `/500` | `return next()` zamiast `return await` w `try` gubi wyjątek     |
| 3. Dokumentacja                   | Wzorce testów w `test-plan.md`, opis w `CLAUDE.md`                      | Commit hunków `CLAUDE.md` obok zmian toolkitu                   |

**Prerequisites:** lokalny stos Supabase (`npx supabase start`), `npm run dev` dla testów HTTP, fixy 1–4 na `main`.
**Estimated effort:** około 1–2 sesji na 3 fazy.

## Open Risks & Assumptions

- Nie sprawdzono, czy Cloudflare przepuszcza body odpowiedzi 503/500 z Workera bez podmiany. Do sprawdzenia po wdrożeniu.
- Workers Logs mogą nie rozwijać `cause`. Nazwa i komunikat są w tekście linii, ale stos oryginału jest tylko w `cause` (to samo założenie co w fixie nr 1).
- Komunikat rzuconego błędu trafia do logu (przycięty do 300 znaków). Wyjątki to błędy kodu, nie dane użytkownika, ale biblioteka może zacytować więcej.
- Test HTTP 503 pokrywa gałąź niezmiennika na 2 stronach. Pozostałe 4 strony wołają ten sam helper, sprawdzony testem unit.

## Success Criteria (Summary)

- Odpowiedź z błędem ładowania ma 503 i ten sam widok. Testy izolacji i smoke zostają zielone.
- Jeden wyjątek daje jedną linię `[route]` i stronę `500.astro`, bez stosu w treści odpowiedzi.
- CI pilnuje obu zachowań (`test:http`, `test:unit`).
