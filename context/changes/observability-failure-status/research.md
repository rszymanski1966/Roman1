---
date: 2026-12-02T18:24:56+01:00
researcher: rszymanski1966 (z Claude Code)
git_commit: 12284f2
branch: main
repository: 10x-astro-starter
topic: "Fix nr 5 z audytu observability: 503 dla nieudanego ładowania strony (L1) i middleware logujący wyjątki + 500.astro (P3)"
tags: [research, observability, astro, middleware, error-page, http-status, cloudflare-workers]
status: complete
last_updated: 2026-12-02
last_updated_by: rszymanski1966 (z Claude Code)
---

# Research: statusy błędów stron i log wyjątków (fix nr 5)

**Date**: 2026-12-02T18:24:56+01:00
**Researcher**: rszymanski1966 (z Claude Code)
**Git Commit**: 12284f2
**Branch**: main
**Repository**: 10x-astro-starter

## Research Question

Audyt `context/audits/observability/2026-11-26_auth-writes-lookup.md` §6 pkt 5 (:130): „503 for page load errors (L1), and a top-level middleware wrapper that logs thrown errors with the error object and path, plus `500.astro` (P3)”. Pytania:

1. Które gałęzie stron `src/pages/ingredients/*.astro` dają dziś 200 z alertem przy błędzie bazy i co je wywołuje?
2. Czy `Astro.response.status = 503` działa w tym stosie (Astro 7.3.2 + `@astrojs/cloudflare` 14.3.1, workerd w dev i w produkcji)?
3. Czy wyjątek ze strony dociera do `await next()` w middleware, jak Astro go dziś loguje i jak zachowuje się `src/pages/500.astro`?
4. Jak test (najpierw czerwony) może to odtworzyć w granicach `context/foundation/test-plan.md` §6?

## Summary

1. **16 przypisań błędu ładowania w 6 stronach** (tabela niżej), zgodnie z liczbą z audytu (P2 :119). 6 z nich to gałąź „Baza danych nie jest skonfigurowana.”, nieosiągalna, bo middleware przekierowuje każdy `/ingredients*` bez użytkownika (`src/middleware.ts:6,26-31`; audyt root cause 4 :69). Pozostałe 10 pochodzi z `fail()` funkcji odczytu, które zwracają porażkę w dwóch rodzajach: błąd PostgREST (`logDbError`) albo złamany niezmiennik (`logInvariant`). „Nie znaleziono” nie jest porażką: `getIngredient` i `getSubstituteForEdit` zwracają `ok(null)` (`src/lib/services/substitutes.ts:495,412`), więc 503 nie dotknie cudzych ani losowych id.
2. **`Astro.response.status = 503` w frontmatterze strony działa** i jest stosowany do końcowej odpowiedzi (`node_modules/astro/dist/runtime/server/render/page.js:59-82`), także po `await` (frontmatter strony jest w całości awaitowany przed utworzeniem strumienia, `runtime/server/render/astro/render.js:192,203,235`). Middleware oddaje odpowiedź `next()` bez zmiany statusu (`core/middleware/astro-middleware.js:40-44`), a Astro przekierowuje na stronę błędu tylko 404/500 z pustym body (`core/routing/handler.js:126-128`, `core/constants.js:6`), więc 503 z treścią przejdzie bez zmian. `statusText` zostaje `"OK"` (`page.js:68-69`), czyli linia statusu „503 OK”, jeśli nie ustawimy go ręcznie.
3. **Wyjątek z frontmattera strony wychodzi z `await next()`** (`core/pages/handler.js:31-43`, `core/middleware/callMiddleware.js:5-8`); `try` musi obejmować `return await next()`, nie gołe `return next()`. Dziś jedyny catch to `core/routing/handler.js:101-108`: `logger.error(null, err.stack || …)`, czyli jeden string bez `cause`, właściwości błędu, metody i ścieżki, potem `renderErrorFromState(… status 500 …)`; bez `500.astro` produkcja oddaje puste body 500 (`core/errors/default-handler.js:105`). Audyt (P3 :120, root cause 5 :70) jest potwierdzony dla produkcji.
4. **`500.astro` zmienia trzy rzeczy, które plan musi uwzględnić:** (a) dostaje błąd jako `Astro.props.error` (`default-handler.js:73`); (b) **przechodzi przez middleware** (`default-handler.js:76`), z `context.routePattern === "/500"` i oryginalnym `context.url`, więc `readUser` (drugie wywołanie GoTrue) i sprawdzenie `PROTECTED_ROUTES` uruchomią się drugi raz, a przy `user = null` wynik to 302 zamiast strony 500; (c) gdy `500.astro` sam rzuci w produkcji, błąd jest połknięty bez logu (`default-handler.js:90` `catch {}`, potem retry bez middleware, potem puste 500 :105).
5. **Test.** Żaden test nie renderuje strony ani nie importuje middleware (Vitest nie zna `astro:*`, `test-plan.md:136,140`; Container API odrzucone w `context/archive/2026-11-04-testing-isolation-and-delete/plan.md:40`). Precedens z fixów 1–4: logika do modułu w `src/lib/` bez `astro:*`, test unit ze szpiegiem `console.*`, okablowanie sprawdzone HTTP-em albo ręcznie. Dla 503 przez HTTP nie ma dziś taniego sposobu na błąd bazy w stronie renderowanej przez dev (szczegóły i koszty w „Test”).

## Detailed Findings

### Gałęzie błędu ładowania (L1)

| Strona                    | Linia przypisania | Źródło                      | Wywołanie, które zawodzi                                                                      |
| ------------------------- | ----------------- | --------------------------- | --------------------------------------------------------------------------------------------- |
| `index.astro`             | :76               | brak klienta (nieosiągalne) | —                                                                                             |
|                           | :86               | `loadError`                 | `listCategories` (`substitutes.ts:85-95`, tylko błąd bazy)                                    |
|                           | :88               | `loadError`                 | `listIngredients` (`:97-104`, tylko błąd bazy)                                                |
|                           | :111              | `substitutesError`          | `listIngredientIdsWithSubstitutes` przez decyzję `filter-error` (`:248-261`, tylko błąd bazy) |
|                           | :121              | `substitutesError`          | `listIngredientSubstitutes` (`:281-321`: błąd bazy :295 albo niezmiennik :305)                |
| `new.astro`               | :40               | brak klienta (nieosiągalne) | —                                                                                             |
|                           | :47               | `loadError`                 | `listCategories`                                                                              |
| `edit-ingredient.astro`   | :26               | brak klienta (nieosiągalne) | —                                                                                             |
|                           | :31               | `loadError`                 | `getIngredient` (`:482-496`, tylko błąd bazy)                                                 |
| `edit-substitute.astro`   | :29               | brak klienta (nieosiągalne) | —                                                                                             |
|                           | :34               | `loadError`                 | `getSubstituteForEdit` (`:397-430`: błąd bazy :410, niezmienniki :419, :424, :429)            |
| `delete-substitute.astro` | :25               | brak klienta (nieosiągalne) | —                                                                                             |
|                           | :30               | `loadError`                 | `getSubstituteForEdit`                                                                        |
| `delete-ingredient.astro` | :34               | brak klienta (nieosiągalne) | —                                                                                             |
|                           | :39               | `loadError`                 | `getIngredient`                                                                               |
|                           | :47               | `loadError`                 | `listIngredientSubstitutes`                                                                   |

- Wszystkie 10 osiągalnych porażek jest już zalogowanych w serwisie (fix nr 1, `src/lib/services/substitutes.ts:22-28`), więc strona nie musi logować drugi raz; brakuje tylko statusu.
- `new.astro:52-59`: porażka `listIngredients` jest celowo ignorowana („The suggestions are a convenience, not a condition for saving”), strona działa bez podpowiedzi. To degradacja, nie awaria strony; logiem zajmuje się serwis.
- `index.astro:69`: `substitutesError` jest oddzielny od `loadError`, „so a failed lookup still shows the forms”. Strona z 503 nadal pokazuje formularze; status nie zmienia treści.
- Serwis nie odróżnia w wyniku błędu bazy od złamanego niezmiennika: oba to `fail()` bez `code` (`substitutes.ts:31-41`). Jeśli plan chce 503 dla awarii i 500 dla złych danych, potrzebny jest nowy `ServiceErrorCode` albo osobne pole; inaczej jeden status dla obu.
- Ograniczenia z istniejących testów: `tests/http/isolation.test.ts:273,275` wymaga `status < 500` i tego samego wyniku dla cudzego i losowego id na stronach GET (spełnione, bo to `ok(null)`); `scripts/smoke.mjs:275` oczekuje 200 z `data-substitute-error`, czyli z `?error=` akcji (`SubstituteCard.astro:106`), nie z `substitutesError`. Status nie może zależeć od `?error=` ani od „nic nie znaleziono”. Żaden test nie przypina dziś 200 przy błędzie ładowania.

### Status 503 w Astro 7.3.2

- `Astro.response` to zwykły mutowalny obiekt `{ status, statusText: "OK", headers }` (`core/fetch/fetch-state.js:278-288`). `renderPage` buduje z niego `Response` (`runtime/server/render/page.js:59-82`); nadpisuje status tylko dla tras `/404` i `/500` (`:70-80`).
- Status trzeba ustawić we frontmatterze **strony**. Frontmatter komponentów potomnych (np. `Layout`) wykonuje się w trakcie streamingu, już po utworzeniu odpowiedzi (`render.js:37-79`); streaming jest domyślnie włączony (`core/app/base.js:73`).
- `return new Response(...)` z frontmattera też działa (`render.js:204-205`, `page.js:58`), ale zastępuje całą stronę (bez `Layout` i `Alert`), więc nie pasuje do celu „ten sam widok, inny status”.
- Adapter Cloudflare zachowuje status przy kopiowaniu odpowiedzi (`@astrojs/cloudflare/dist/utils/response.js:16`). Nie sprawdzono, czy Cloudflare podmienia body odpowiedzi 503 z Workera na własną stronę błędu (zob. Open Questions).

### Wyjątek, middleware i 500.astro (P3)

- Ścieżka żądania (dev i produkcja to ten sam entry Workera; w dev workerd, bez nakładki błędów Vite dla SSR): `@astrojs/cloudflare/dist/utils/handler.js:79` → `core/app/base.js:260-268` → `core/routing/handler.js:80` → middleware → strony.
- Frontmatter strony rzuca → odrzucenie przechodzi przez `handlePages` (`core/pages/handler.js:31-43`) i `next` (`astro-middleware.js:22-33`, `callMiddleware.js:5-8`) do middleware. Wyjątek w komponencie potomnym po starcie streamingu nie dociera do middleware: odpowiedź wyszła już jako 200, strumień jest przerywany później (`render.js:62-73`), bez logu Astro (audyt P4 :121, poza zakresem).
- Wyjątek z middleware (przed albo po `next()`) trafia do jedynego catcha w `core/routing/handler.js:101-108`.
- Co robi catch w naszym middleware (źródła: `routing/handler.js:101-108,126-137`, `default-handler.js:16-108`):

| Catch w middleware                                    | Drugi log Astro (`handler.js:102`) | Renderuje `500.astro`   | `Astro.props.error` |
| ----------------------------------------------------- | ---------------------------------- | ----------------------- | ------------------- |
| loguje i rzuca dalej                                  | tak                                | tak                     | błąd                |
| loguje i zwraca `new Response(null, { status: 500 })` | nie                                | tak (reroute, :126-137) | `null` (:135)       |
| zwraca odpowiedź z body                               | nie                                | nie                     | —                   |

- Linie logu na jeden wyjątek przy „log + rethrow”: produkcja z `500.astro` dwie (nasza + `handler.js:102`); dev z `500.astro` trzy (+ `core/errors/dev-handler.js:54-58`). Poprzez `context.routePattern === "/500"` (`fetch-state.js:866`) middleware może rozpoznać render strony błędu i nie logować drugi raz.
- `context.url`, `context.request.method` i `context.routePattern` są dostępne przed `next()` (`fetch-state.js:212,235,866,890,892`), więc można je logować w catchu.
- `500.astro`: domyślnie SSR (`prerender = output !== "server"`, `prerender/utils.js:2-3`; `astro.config.mjs:12` `output: "server"`), więc nie trzeba `export const prerender = false`. Gdyby był prerenderowany, nie dostałby `props.error` ani middleware (`default-handler.js:36-62`).
- W dev bez `500.astro` błąd jest rzucany dalej do miniflare (`dev-handler.js:85-88`), który pokazuje własną stronę błędu i loguje (wywnioskowane ze źródła miniflare, nie uruchomione). Z `500.astro` dev renderuje tę stronę z middleware (`dev-handler.js:29-39`).
- Kontrakt UI dla nowej strony: `CLAUDE.md` „## UI” (tokeny, `Card`/`Alert`, brak literałów), lista `scripts/ui-literals.mjs:12-27` (strony `ingredients/*` i kitchen sink są na liście, nowa strona nie), kitchen sink `src/pages/dev/kitchen-sink.astro`. W repo nie ma `404.astro` ani `500.astro`.

### Test

Sposoby wywołania błędu bazy, które istnieją (raport z `tests/`):

- Unit: prawdziwy supabase-js z podstawionym `global.fetch` (`tests/unit/db-error-logging.test.ts:66-113`), dozwolony tylko dla kontraktu logowania (`test-plan.md:133-134,140`).
- Services: prawdziwy 42501 przez klienta anon (`tests/services/db-error-logging.test.ts:64-74`), wzorzec w `test-plan.md:151`.
- Ręcznie: `docker stop supabase_auth_…` (fix nr 2, `context/archive/2026-11-27-observability-auth-error-logging/change.md:18`), zmiana nazwy `.dev.vars` (fix nr 4, `context/archive/2026-11-30-observability-null-client-logging/plan.md:46,129`).

Żaden z nich nie sięga strony renderowanej przez `npm run dev`: dev tworzy własnego klienta (`src/lib/supabase.ts`), anon jest przekierowany przez middleware, złe id odpada na `isUuid` (np. `edit-ingredient.astro:27`), a cudze lub losowe id to `ok(null)`. Kandydaci do testu HTTP (wnioskowanie z kodu, nic nie uruchomiono):

1. **Odebranie grantu** `select on public.categories` od `authenticated` przez `pg` (`harnessEnv().dbUrl`, `tests/harness/env.ts:14,79`) i przywrócenie w `finally`. Daje `loadError` na `index.astro:86` i `new.astro:47`. Wada: globalne dla bazy deweloperskiej na czas testu, a strażnik hasha danych liczy tylko wiersze, nie granty (`tests/harness/snapshot.ts:7-8,62-74`).
2. **Wiersz łamiący niezmiennik** w kontach testowych: zamiennik konta B pod parą konta A, wstawiony przez `pg`/admina z ominięciem RLS (`supabase/migrations/20261004120000_substitute_database.sql:106-115`). `getSubstituteForEdit` loguje „substitute has no pair” i zwraca `fail()` (`substitutes.ts:416-419`) → `loadError` na `edit-substitute.astro` i `delete-substitute.astro`. Lokalne dla kont, sprzątane przez sweep, ale łamie regułę „adminClient() … nigdy do budowania fixture'ów” (`test-plan.md:152`) i testuje gałąź niezmiennika, nie awarii.
3. **Zatrzymanie kontenera PostgREST**: globalne, harness robi snapshot przez PostgREST, retry GET do ~7 s (audyt L1 :107) przy `testTimeout` 15 s (`vitest.config.ts:17`); odpowiedź Konga przy martwym PostgREST niesprawdzona.

Dla P3: log wrappera nie jest widoczny w teście HTTP (żaden test nie czyta konsoli dev; `ci.yml:134` zapisuje ją tylko jako artefakt). Realny czerwony test to unit funkcji-wrappera w `src/lib/` (sygnatura w stylu `(ctx: { request, url, routePattern }, next) => Promise<Response>`) ze szpiegiem `console.error`, jak `tests/unit/config-logging.test.ts`. Sprawdzenie `500.astro` przez HTTP wymaga trasy, która rzuca; dziś żadna nie rzuca (audyt :144), a trasa testowa tylko w dev (jak kitchen sink, `kitchen-sink.astro:30` zwraca 404 w produkcji) to nowa decyzja.

## Code References

- `src/middleware.ts:6,8-36` — `PROTECTED_ROUTES`, `readUser`, końcowe `return next()` (bez try/catch)
- `src/pages/ingredients/index.astro:68-123` — `loadError`/`substitutesError`; render alertów :207, :227
- `src/pages/ingredients/new.astro:35-59` — `loadError` z kategorii, ignorowana porażka podpowiedzi
- `src/lib/services/substitutes.ts:22-41` — kontrakt `ServiceResult`, `fail()` bez kodu dla błędu bazy i niezmiennika
- `src/lib/log.ts:1-17` — prefiksy i poziomy logów (brak prefiksu dla wyjątków trasy)
- `node_modules/astro/dist/runtime/server/render/page.js:59-82` — status z `Astro.response`
- `node_modules/astro/dist/core/routing/handler.js:101-108,126-137` — catch i log Astro, reroute 404/500 z pustym body
- `node_modules/astro/dist/core/errors/default-handler.js:66-105` — render `500.astro` przez middleware, ciche retry, puste 500
- `node_modules/astro/dist/core/errors/dev-handler.js:29-88` — zachowanie w dev
- `tests/http/isolation.test.ts:273,275`, `scripts/smoke.mjs:275` — asercje, które status musi zostawić zielone

## Architecture Insights

- Kontrakt „błąd zwracany, nie rzucany” (`substitutes.ts:22-23`) zostaje: 503 dotyczy stron, które już mają `loadError`. Rzucanie pojawi się tylko jako błąd programisty, i to on idzie przez wrapper P3.
- Logika rozdzielona jak w fixach 1–4: czysta funkcja w `src/lib/` (testowalna w unit), cienkie okablowanie w `.astro`/middleware (sprawdzane HTTP-em lub ręcznie).
- Nowy prefiks logu dla wyjątków trasy (np. `[route]`) wymaga dopisania do komentarza nagłówka `src/lib/log.ts:5-17`, gdzie są wymienione wszystkie prefiksy i poziomy.

## Historical Context (from prior changes)

- `context/archive/2026-11-26-observability-db-error-logging/plan.md:42` — „bez zmian statusów (503 dla błędów ładowania strony to fix nr 5)”; `change.md:23` — log L1 zrobiony, status zostaje na fix nr 5.
- `context/archive/2026-11-27-observability-auth-error-logging/plan.md:50` — „503 zamiast przekierowania (ani dla middleware, ani dla stron) — fix nr 5. Status odpowiedzi przy awarii zostaje 302.” Awaria GoTrue w middleware nadal kończy się 302 (`src/middleware.ts:28-29`); audyt w pkt 5 mówi tylko o stronach i wyjątkach, więc 302 dla GoTrue jest poza tym change'em, chyba że plan zdecyduje inaczej.
- `context/archive/2026-11-30-observability-null-client-logging/plan.md:37` — utracony komunikat na 6 endpointach danych i ciche wylogowanie przy braku sekretów odłożone na „fix nr 5 albo osobny change”.
- `context/archive/2026-11-04-testing-isolation-and-delete/plan.md:27,40` — odrzucenie Container API i `getViteConfig()` (adapter uruchamiałby Miniflare).

## Related Research

- `context/archive/2026-11-30-observability-null-client-logging/research.md` — `astro-middleware.js:61-66` (catch wyjątku z ewaluacji modułu)
- `context/audits/observability/2026-11-26_auth-writes-lookup.md` — L1 :107, P2 :119, P3 :120, fix nr 5 :130

## Open Questions

Do decyzji w planie:

1. **Jeden status czy dwa:** 503 dla każdej porażki ładowania, czy 503 dla błędu bazy i 500 dla złamanego niezmiennika (wymaga kodu w `ServiceResult`)?
2. **Rethrow czy pusta 500** w catchu middleware: dwie linie logu z `props.error` w `500.astro`, czy jedna linia bez błędu w props? `500.astro` i tak nie powinien pokazywać treści błędu użytkownikowi.
3. **Middleware przy renderze `/500`:** pominąć `readUser` i sprawdzenie `PROTECTED_ROUTES`, gdy `context.routePattern === "/500"` (unika drugiego wywołania GoTrue i 302 zamiast strony błędu)?
4. **Czerwony test dla 503:** tylko unit czystej funkcji (status z wyników ładowania), czy też test HTTP jedną z dróg z sekcji „Test” (każda ma koszt), czy ręczne sprawdzenie jak w fixach 2 i 4?
5. **Trasa testowa rzucająca wyjątek** (dev-only, 404 w produkcji) dla testu HTTP `500.astro`, czy tylko ręczna próba?
6. **Gałęzie „Baza danych nie jest skonfigurowana.”** w stronach: dać im też 503 dla spójności, czy zostawić (nieosiągalne)?

Niesprawdzone fakty:

- Czy Cloudflare przepuszcza body odpowiedzi 503/500 z Workera bez podmiany na własną stronę błędu (przyjmujemy, że tak; do sprawdzenia po wdrożeniu).
- Jak Workers Logs pokazują wielolinijkowy `console.error` (stack) obok obiektu `Error` z `cause`; fix nr 1 przyjął, że pola muszą być w tekście (`src/lib/log.ts:3-4`).
- Zachowanie dev bez `500.astro` (strona błędu miniflare) wywnioskowane ze źródła, nie uruchomione.
