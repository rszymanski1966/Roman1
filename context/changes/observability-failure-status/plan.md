# Statusy błędów stron i log wyjątków trasy (fix nr 5) — Implementation Plan

## Overview

Zamykamy L1 i P3 z audytu `context/audits/observability/2026-11-26_auth-writes-lookup.md` (§6 pkt 5, :130):

- strony `src/pages/ingredients/*.astro` przy nieudanym ładowaniu odpowiadają **503** zamiast 200, z tym samym widokiem i alertem;
- wyjątek rzucony w trasie zostawia **jedną** linię `[route]` z metodą, ścieżką i błędem jako `cause`;
- użytkownik widzi stronę `src/pages/500.astro` zamiast pustej odpowiedzi.

## Current State Analysis

Pełne ustalenia: `context/changes/observability-failure-status/research.md`.

- **Strony.** 6 stron ustawia `loadError`/`substitutesError` w 16 miejscach (research, tabela „Gałęzie błędu ładowania”).
  - 10 z tych miejsc to porażki serwisu, już zalogowane (`src/lib/services/substitutes.ts:22-28`).
  - 6 to nieosiągalna gałąź „Baza danych nie jest skonfigurowana.”: middleware wcześniej przekierowuje, `src/middleware.ts:26-31`.
  - Każda z tych gałęzi renderuje dziś 200.
- **Middleware.** `src/middleware.ts:8-36` nie ma try/catch i kończy się `return next()`. Wyjątek z trasy łapie tylko Astro (`node_modules/astro/dist/core/routing/handler.js:101-108`). Loguje wtedy sam `err.stack` jako string i oddaje puste 500 (`core/errors/default-handler.js:105`).
- **Strony błędów.** W repo nie ma `src/pages/500.astro` ani żadnej trasy, która rzuca.
- **Testy.** Żaden test nie renderuje strony ani nie importuje middleware (`context/foundation/test-plan.md:136,140`). Żadnym z istniejących sposobów nie da się wywołać błędu bazy na stronie z `npm run dev`.
- **Limit logowań.** Lokalnie `sign_in_sign_ups = 30` na 5 min, a pełny przebieg robi około 29 logowań (`test-plan.md:119,238`).

## Desired End State

- Każda strona z ustawionym `loadError` albo `substitutesError` odpowiada `503 Service Unavailable`, a treść strony się nie zmienia.
- „Nie znaleziono” (cudze lub losowe id, `ok(null)`) zostaje przy 200.
- `new.astro` bez podpowiedzi nazw (nieudane `listIngredients`) zostaje przy 200.
- Wyjątek w trasie albo w middleware daje dokładnie jedną linię `console.error` z prefiksem `[route]`, wysłaną przez `src/lib/log.ts`. Odpowiedź ma status 500 i treść `500.astro`, bez komunikatu i stosu błędu.
- Render `500.astro` przechodzi przez middleware bez `readUser` i bez przekierowania chronionej trasy.
- W dev `/dev/throw` rzuca wyjątek, w produkcji odpowiada 404.
- Weryfikacja:
  - `npm run test:unit`;
  - `npm run test:http`: nowe pliki `load-failure` i `route-error`;
  - `npm test`, `npm run lint`, `npm run lint:ui`;
  - ręcznie: terminal z `npm run dev`.

### Key Discoveries:

- `Astro.response.status` i `statusText` ustawione we frontmatterze **strony**, także po `await`, trafiają do końcowej odpowiedzi (`node_modules/astro/dist/runtime/server/render/page.js:59-82`). We frontmatterze `Layout` nie, bo działa już w trakcie streamingu (`render.js:37-79`). Bez `statusText` linia statusu brzmi „503 OK”.
- 503 z treścią nie jest przekierowywane na stronę błędu. Dotyczy to tylko 404/500 z pustym body (`core/routing/handler.js:126-128`, `core/constants.js:6`).
- Wyjątek z frontmattera strony wychodzi z `await next()` (`core/pages/handler.js:31-43`, `core/middleware/callMiddleware.js:5-8`). Pusta 500 zwrócona z middleware jest przekierowywana na `500.astro` z `props.error = null` (`handler.js:126-137`). Astro nie loguje jej wtedy drugi raz. W dev też nie, bo `dev-handler.js:54` loguje tylko przy niepustym `error`.
- `500.astro` przechodzi przez middleware z `context.routePattern === "/500"` i oryginalnym `context.url` (`default-handler.js:66-76`, `fetch-state.js:866`). Domyślnie jest renderowane na serwerze, bo `output: "server"` (`prerender/utils.js:2-3`).
- Wzorzec trasy tylko w dev: `src/pages/dev/kitchen-sink.astro:26-31` (top-level `return new Response(null, { status: 404 })` i wyłączona reguła eslint).
- `getSubstituteForEdit` zwraca `fail()` po `logInvariant("substitute has no pair")`, gdy RLS ukrywa parę zamiennika (`substitutes.ts:414-419`). Schemat nie ma triggera ani klucza, który wiązałby `substitutes.user_id` z `ingredient_categories.user_id` (`supabase/migrations/20261004120000_substitute_database.sql:52-115`). Wystarczy więc zmienić `user_id` pary.
- `createTestUser` loguje się do GoTrue (`tests/harness/accounts.ts:61-75`). Samo `admin.createUser` nie loguje się, więc nie liczy się do limitu logowań.

## What We're NOT Doing

- **Rozróżnienie 503 i 500 dla złamanego niezmiennika.** Każda porażka ładowania daje 503. Rodzaj błędu widać w linii `[db]` z serwisu, więc `ServiceResult` zostaje bez zmian.
- **Przekierowania 302 w endpointach POST** i 302 przy awarii GoTrue w middleware (`src/middleware.ts:28-29`, decyzja z `context/archive/2026-11-27-observability-auth-error-logging/plan.md:50`).
- **Utracony komunikat na 6 endpointach danych** przy braku sekretów (`context/archive/2026-11-30-observability-null-client-logging/plan.md:37`).
- **Wyjątek w komponencie potomnym po starcie streamingu** (audyt P4).
- **Pokazywanie treści błędu w `500.astro`.** Strona nie czyta `Astro.props.error`.
- **`404.astro`, `not-found` z 404** (audyt L4) i pozostałe punkty fixu nr 6.
- **Sekcja w kitchen sink.** `500.astro` składa się z istniejących komponentów (`Card`, `Alert`, `buttonVariants`), a podgląd w dev daje `/dev/throw`.
- **Test HTTP gałęzi „pomiń auth przy `/500`”.** `/dev/throw` nie jest trasą chronioną. Gałąź sprawdza test unit `isErrorRender` i ręczna próba.

## Implementation Approach

Logika trafia do modułów w `src/lib/` bez `astro:*`, tak jak w fixach 1–4. Testy unit sprawdzają ją szpiegiem konsoli, a strony i middleware tylko ją wywołują.

Każda faza zaczyna się od czerwonego testu:

- **Faza 1:** test HTTP na zepsutym wierszu w koncie testowym. Ten test jest dowodem L1.
- **Faza 2:** test unit wrappera i test HTTP na `/dev/throw`. Te testy są dowodem P3.

## Critical Implementation Details

- **`return await` w wrapperze.** `try` musi zawierać `return await run()`. Przy samym `return run()` odrzucona obietnica wychodzi poza `try` i nic nie zostaje zalogowane.
- **Wrapper obejmuje całe middleware.** Wyjątek z `readUser` albo `createClient` też ma dać linię `[route]`.
- **Gałąź `/500` stoi na początku handlera**, przed `createClient`/`readUser`, i ustawia `context.locals.user = null`.
- **Log przy `/500` zostaje.** Przy renderze strony błędu wrapper nadal loguje. Druga linia pojawi się więc tylko wtedy, gdy rzuci sam `500.astro`, czyli w przypadku, który dziś w produkcji ginie bez śladu (`default-handler.js:90`).
- **Kolejność fixture'a w teście HTTP.** Najpierw konto B dodaje zamienniki normalną ścieżką. Dopiero potem jedna aktualizacja kluczem admina przepisuje `user_id` pary B na konto A. Logowanie HTTP konta B robimy po tej aktualizacji, ale ona nie zależy od sesji.

## Phase 1: 503 dla błędów ładowania

### Overview

Strony z porażką ładowania odpowiadają 503 z tym samym widokiem. Najpierw powstaje czerwony test HTTP na prawdziwej stronie w dev, potem helper i podpięcie w 6 stronach.

### Changes Required:

#### 1. Konto bez logowania w harnessie

**File**: `tests/harness/accounts.ts`

**Intent**: Konto A, właściciel „cudzej” pary, ma istnieć w `auth.users` bez logowania do GoTrue, żeby test nie zjadał limitu `sign_in_sign_ups`.

**Contract**: nowa funkcja `createBareTestUser(label: string): Promise<{ id: string; email: string }>`. Działa przez `adminClient().auth.admin.createUser`, z e-mailem we wzorcu sweepa (`vitest-<runId>-<label>@example.test`) i tą samą walidacją etykiety co `createTestUser`.

#### 2. Czerwony test HTTP

**File**: `tests/http/load-failure.test.ts` (nowy)

**Intent**: dowodzi L1 na prawdziwej stronie. Gdy `getSubstituteForEdit` zwraca porażkę, `edit-substitute` i `delete-substitute` mają odpowiadać 503 i nadal renderować stronę z alertem. Kontrola: zdrowy zamiennik i losowy uuid zostają przy 200.

**Contract**:

- Nagłówek pliku nazywa ryzyko i audyt (L1).
- `beforeAll`:
  - `createTestUser("load-viewer")`, czyli konto B;
  - `createBareTestUser("load-owner")`, czyli konto A;
  - B dodaje dwa zamienniki w dwóch różnych parach przez `add`/`addSubstitute`;
  - `adminClient()` ustawia `user_id = A` dla jednej pary B (jedyny krok z kluczem admina);
  - `signIn(B)`.
- Łącznie 2 logowania.
- Asercje dla obu stron GET, z parametrem id jak w wierszach GET `tests/http/isolation.test.ts`:
  - zepsuty zamiennik: `status === 503`, body zawiera `role="alert"` i dokument strony (`<html`);
  - zdrowy zamiennik: 200;
  - losowy uuid: 200.
- Bez kopiowania tekstu błędu z kodu.
- Przed zmianą stron test jest czerwony (200 zamiast 503).

#### 3. Helper statusu

**File**: `src/lib/load-status.ts` (nowy), test `tests/unit/load-status.test.ts` (nowy)

**Intent**: jedno miejsce, które zamienia „strona ma błąd ładowania” na status odpowiedzi. Test unit powstaje przed helperem.

**Contract**: `markLoadFailure(response: { status?: number; statusText?: string }, ...errors: (string | null)[]): void`.

- Gdy którykolwiek błąd jest różny od `null`, ustawia `status = 503` i `statusText = "Service Unavailable"`.
- Gdy wszystkie są `null`, nie zmienia obiektu.
- Tabela `it.each` w teście:
  - brak błędów;
  - jeden błąd;
  - `null` + błąd;
  - dwa `null`;
  - obiekt z istniejącym `status: 200` zostaje 200 bez błędu.

#### 4. Podpięcie w stronach

**File**: `src/pages/ingredients/index.astro`, `new.astro`, `edit-ingredient.astro`, `edit-substitute.astro`, `delete-substitute.astro`, `delete-ingredient.astro`

**Intent**: każda strona woła helper we własnym frontmatterze, po ostatnim przypisaniu błędu. Widok się nie zmienia.

**Contract**:

- `markLoadFailure(Astro.response, loadError)`. W `index.astro`: `markLoadFailure(Astro.response, loadError, substitutesError)`.
- W `new.astro` tylko `loadError`: porażka podpowiedzi (`new.astro:52-59`) zostaje przy 200.
- Gałąź „nie skonfigurowana” dostaje 503 automatycznie, bo ustawia `loadError`.

### Success Criteria:

#### Automated Verification:

- Nowy test HTTP jest czerwony przed zmianą stron (503 oczekiwane, 200 otrzymane): `npx vitest run --project http tests/http/load-failure.test.ts`
- Test unit helpera przechodzi: `npx vitest run --project unit tests/unit/load-status.test.ts`
- Nowy test HTTP przechodzi po zmianie stron: `npx vitest run --project http tests/http/load-failure.test.ts`
- Pełne testy HTTP przechodzą (w tym `isolation.test.ts` z `status < 500` dla cudzych id): `npm run test:http`
- Unit i services przechodzą bez zmian: `npm test`
- Lint i UI lint przechodzą: `npm run lint` i `npm run lint:ui`

#### Manual Verification:

- Strona `edit-substitute` z zepsutym wierszem w przeglądarce wygląda tak samo jak przed zmianą: alert, formularz ukryty, stopka. W DevTools widać status 503.
- W terminalu z `npm run dev` przy tym żądaniu jest jedna linia `[db] getSubstituteForEdit broken invariant…`, bez nowych linii ze strony.

**Implementation Note**: Po fazie i zielonej automatycznej weryfikacji zatrzymaj się na ręczne potwierdzenie przed fazą 2.

---

## Phase 2: Log wyjątków trasy i 500.astro

### Overview

Middleware łapie każdy wyjątek trasy i zapisuje jedną linię `[route]`. Potem zwraca pustą 500, a Astro podstawia `500.astro`. Render strony błędu pomija auth. Najpierw powstają czerwone testy: unit wrappera i HTTP na `/dev/throw`.

### Changes Required:

#### 1. Funkcja logu

**File**: `src/lib/log.ts`

**Intent**: jedna linia błędu dla wyjątku trasy, w formacie pozostałych funkcji modułu. Nagłówek modułu dostaje prefiks `[route]` i jego poziom.

**Contract**: `logRouteError(method: string, path: string, route: string, error: unknown): void`.

- Wywołuje `console.error(new Error(text, { cause: error }))`, gdzie `text` to `[route] <method> <path> threw: name=<name> message=<JSON(cut(message))> route=<route>`.
- `path` to pathname bez query stringu.
- `route` to `routePattern`.
- Dla wartości, która nie jest `Error`: `name=non-error`, `message` = `String(value)`.
- Komunikat jest przycinany przez istniejące `cut()` (300 znaków).

#### 2. Wrapper i rozpoznanie renderu strony błędu

**File**: `src/lib/route-errors.ts` (nowy), test `tests/unit/route-errors.test.ts` (nowy, przed modułem)

**Intent**: logika wrappera bez `astro:*`, testowalna w unit (wzorzec `tests/unit/config-logging.test.ts`, szpieg `console.error`).

**Contract**:

- `isErrorRender(routePattern: string): boolean`: prawda tylko dla `"/500"`.
- `withRouteErrorLog(ctx: { request: Request; url: URL; routePattern: string }, run: () => Promise<Response>): Promise<Response>`:
  - zwraca wynik `run()`;
  - przy wyjątku woła `logRouteError(request.method, url.pathname, routePattern, err)` i zwraca `new Response(null, { status: 500 })`.
- Przypadki testu:
  - sukces: ta sama odpowiedź, zero linii;
  - odrzucenie z `TypeError`: jedna linia z dokładnym tekstem z planu, `cause` to rzucony obiekt, status 500, puste body;
  - URL z `?q=Mąka`: linia bez query;
  - rzucony string: `name=non-error`;
  - komunikat dłuższy niż 300 znaków: przycięty;
  - `isErrorRender`: `"/500"` daje prawdę, `"/ingredients"` i `"/"` fałsz.

#### 3. Middleware

**File**: `src/middleware.ts`

**Intent**: całe middleware działa wewnątrz wrappera. Przy renderze strony błędu nie wołamy GoTrue i nie przekierowujemy.

**Contract**:

- `onRequest` przekazuje kontekst i obecną logikę (wydzieloną do funkcji w tym pliku) do `withRouteErrorLog`.
- Na początku logiki: gdy `isErrorRender(context.routePattern)`, ustaw `context.locals.user = null` i zwróć `next()`.
- Reszta zachowania (`readUser`, `PROTECTED_ROUTES`, przekierowanie przy awarii GoTrue) bez zmian.

#### 4. Strona błędu

**File**: `src/pages/500.astro` (nowy), `scripts/ui-literals.mjs`

**Intent**: zamiast pustej odpowiedzi użytkownik widzi polską stronę z linkiem powrotu, zbudowaną z tokenów i istniejących komponentów. Bez bazy, bez użytkownika i bez treści błędu, żeby sama nie rzucała.

**Contract**:

- `Layout` z tytułem „Błąd serwera”.
- `Card` z nagłówkiem „Coś poszło nie tak” i zdaniem „Nie udało się wyświetlić tej strony. Spróbuj ponownie za chwilę.”.
- Link „Wróć na stronę główną” do `/`, zrobiony przez `buttonVariants()` + `focusRing` przez `cn()`.
- Znacznik `data-error-page="500"` dla testu.
- Strona nie czyta `Astro.props`.
- Plik dopisany do listy w `scripts/ui-literals.mjs`.

#### 5. Trasa testowa i czerwony test HTTP

**File**: `src/pages/dev/throw.astro` (nowy), `tests/http/route-error.test.ts` (nowy, przed zmianami 1–4)

**Intent**: trasa, która w dev zawsze rzuca, żeby CI sprawdzał cały łańcuch: wyjątek, wrapper, pusta 500, `500.astro`. W produkcji odpowiada 404.

**Contract**:

- Bramka jak w `kitchen-sink.astro:26-31` (`if (!import.meta.env.DEV) return new Response(null, { status: 404 })`, ten sam komentarz eslint).
- Potem `throw new Error("dev/throw: intentional route error")`.
- Test HTTP bez logowania, `GET /dev/throw`:
  - `status === 500`;
  - body zawiera `data-error-page="500"`;
  - body nie zawiera „intentional route error” ani `at ` ze stosu.
- Przed zmianami test jest czerwony: bez trasy dev odpowiada 404, a z samą trasą (bez wrappera i `500.astro`) stroną błędu miniflare.

### Success Criteria:

#### Automated Verification:

- Nowe testy są czerwone przed implementacją: `npx vitest run --project unit tests/unit/route-errors.test.ts` (brak modułu) i `npx vitest run --project http tests/http/route-error.test.ts`
- Test unit wrappera przechodzi: `npx vitest run --project unit tests/unit/route-errors.test.ts`
- Test HTTP strony błędu przechodzi: `npx vitest run --project http tests/http/route-error.test.ts`
- Pełne testy HTTP przechodzą: `npm run test:http`
- Unit i services przechodzą: `npm test`
- Lint, UI lint i strażnik dostępu przechodzą: `npm run lint`, `npm run lint:ui`, `npm run lint:db-access`
- Build przechodzi (przy zatrzymanym `npm run dev`): `npm run build`

#### Manual Verification:

- `GET /dev/throw` w przeglądarce pokazuje `500.astro` w jasnym i ciemnym motywie. Focus na linku jest widoczny.
- W terminalu z `npm run dev` na jedno `GET /dev/throw` przypada dokładnie jedna linia `[route] GET /dev/throw threw: name=Error message="dev/throw: intentional route error" route=/dev/throw`. Bez drugiej linii `[ERROR]`/`[router]` ze stosem.
- Zalogowany użytkownik, tymczasowy `throw` w `src/pages/ingredients/index.astro` (cofnięty po próbie): widać `500.astro`, nie przekierowanie do logowania, i jedną linię `[route] GET /ingredients …`.
- Smoke przechodzi przy działającym dev: `BASE_URL=http://localhost:4321 npm run smoke`.

**Implementation Note**: Po fazie i zielonej automatycznej weryfikacji zatrzymaj się na ręczne potwierdzenie przed fazą 3.

---

## Phase 3: Dokumentacja

### Overview

Nowe wzorce testów i zachowanie middleware trafiają do dokumentów, które czyta następny agent.

### Changes Required:

#### 1. Plan testów

**File**: `context/foundation/test-plan.md`

**Intent**: opisać dwa nowe wzorce, żeby nie wyglądały na złamanie reguł §6.2.

**Contract**:

- W §6.2 (reguła „`adminClient()` … nigdy do budowania fixture'ów”, :152) wyjątek „zepsuty wiersz”: jedna aktualizacja kluczem admina po fixture'ach zrobionych normalną ścieżką, tylko po to, żeby wywołać złamany niezmiennik w teście statusu strony. Właściciel „cudzej” pary powstaje przez `createBareTestUser`, bez logowania.
- W sekcji testów HTTP wzorzec trasy tylko w dev (`/dev/throw`, 404 w produkcji) do sprawdzania strony błędu.
- Oba wpisy wskazują pliki referencyjne `tests/http/load-failure.test.ts` i `tests/http/route-error.test.ts`.

#### 2. Reguły dla AI

**File**: `CLAUDE.md`

**Intent**: następny agent wie, że strona z błędem ładowania woła `markLoadFailure`, a middleware loguje wyjątki i pomija auth przy `/500`.

**Contract**:

- „Key conventions”: strona `.astro` z `loadError` woła `markLoadFailure(Astro.response, …)` we własnym frontmatterze.
- „Auth flow”, punkt `src/middleware.ts`: wrapper `withRouteErrorLog` (`src/lib/route-errors.ts`) loguje `[route]` i zwraca pustą 500, którą Astro zamienia na `src/pages/500.astro`. Przy renderze `/500` middleware nie woła `readUser` i nie przekierowuje.
- „Commands”, opis `npm run test:http`: dopisane statusy stron i strona błędu.
- Commitowane tylko hunki tej fazy, bo `CLAUDE.md` ma w drzewie niecommitowane zmiany toolkitu 10x-cli.

### Success Criteria:

#### Automated Verification:

- Formatowanie dokumentów: `npx prettier --check context/foundation/test-plan.md CLAUDE.md`

#### Manual Verification:

- Wpisy w `test-plan.md` i `CLAUDE.md` zgadzają się z kodem po fazach 1–2: nazwy funkcji, ścieżki i zachowanie przy `/500`.

---

## Testing Strategy

### Unit Tests:

- `tests/unit/load-status.test.ts`: helper statusu, tabela przypadków `null`/błąd.
- `tests/unit/route-errors.test.ts`: linia `[route]` (dokładny tekst, `cause`, brak query, `non-error`, przycięcie), pusta 500, przepuszczenie sukcesu bez logu, `isErrorRender`.

### Integration Tests:

- `tests/http/load-failure.test.ts`: 503 na `edit-substitute` i `delete-substitute` przy złamanym niezmienniku; 200 dla zdrowego zamiennika i losowego uuid. 2 logowania.
- `tests/http/route-error.test.ts`: 500 z treścią `500.astro` na `/dev/throw`, bez treści błędu. Bez logowania.
- Istniejące `isolation.test.ts:273,275` i `scripts/smoke.mjs:275` zostają zielone bez zmian.

### Manual Testing Steps:

1. Wygląd strony z błędem ładowania i status 503 w DevTools (faza 1).
2. `/dev/throw` w obu motywach, jedna linia `[route]` w terminalu dev (faza 2).
3. Tymczasowy `throw` na chronionej stronie przy zalogowanym użytkowniku: `500.astro`, bez przekierowania (faza 2).
4. Po wdrożeniu: `GET /dev/throw` na produkcji daje 404.

## Performance Considerations

Brak istotnych. Wrapper to jedno `try/await`. Pominięcie `readUser` przy `/500` usuwa drugie wywołanie GoTrue na każdy wyjątek.

## Migration Notes

Nie dotyczy: bez migracji i bez zmian danych.

## References

- Research: `context/changes/observability-failure-status/research.md`
- Audyt: `context/audits/observability/2026-11-26_auth-writes-lookup.md` (L1 :107, P2 :119, P3 :120, §6 pkt 5 :130)
- Wzorzec logu i testu z flagą: `src/lib/log.ts`, `tests/unit/config-logging.test.ts`
- Wzorzec trasy tylko w dev: `src/pages/dev/kitchen-sink.astro:26-31`
- Wzorzec testu HTTP z fixture'ami: `tests/http/isolation.test.ts`, `tests/harness/fixtures.ts`

## Progress

> Convention: `- [ ]` pending, `- [x]` done. Append ` — <commit sha>` when a step lands. Do not rename step titles. See `references/progress-format.md`.

### Phase 1: 503 dla błędów ładowania

#### Automated

- [x] 1.1 Nowy test HTTP jest czerwony przed zmianą stron (503 oczekiwane, 200 otrzymane) — 3143f38
- [x] 1.2 Test unit helpera przechodzi — 3143f38
- [x] 1.3 Nowy test HTTP przechodzi po zmianie stron — 3143f38
- [x] 1.4 Pełne testy HTTP przechodzą (w tym isolation.test.ts z status < 500 dla cudzych id) — 3143f38
- [x] 1.5 Unit i services przechodzą bez zmian — 3143f38
- [x] 1.6 Lint i UI lint przechodzą — 3143f38

#### Manual

- [x] 1.7 Strona edit-substitute z zepsutym wierszem wygląda tak samo, w DevTools status 503 — 3143f38
- [x] 1.8 W terminalu dev jedna linia [db] getSubstituteForEdit broken invariant, bez nowych linii ze strony — 3143f38

### Phase 2: Log wyjątków trasy i 500.astro

#### Automated

- [x] 2.1 Nowe testy są czerwone przed implementacją — 00c753c
- [x] 2.2 Test unit wrappera przechodzi — 00c753c
- [x] 2.3 Test HTTP strony błędu przechodzi — 00c753c
- [x] 2.4 Pełne testy HTTP przechodzą — 00c753c
- [x] 2.5 Unit i services przechodzą — 00c753c
- [x] 2.6 Lint, UI lint i strażnik dostępu przechodzą — 00c753c
- [x] 2.7 Build przechodzi (przy zatrzymanym npm run dev) — 00c753c

#### Manual

- [x] 2.8 GET /dev/throw pokazuje 500.astro w jasnym i ciemnym motywie, focus na linku widoczny — 00c753c
- [x] 2.9 W terminalu dev dokładnie jedna linia [route] na jedno GET /dev/throw — 00c753c
- [x] 2.10 Tymczasowy throw na chronionej stronie: 500.astro bez przekierowania, jedna linia [route] — 00c753c
- [x] 2.11 Smoke przechodzi przy działającym dev — 00c753c

### Phase 3: Dokumentacja

#### Automated

- [x] 3.1 Formatowanie dokumentów — eaaf99f

#### Manual

- [x] 3.2 Wpisy w test-plan.md i CLAUDE.md zgadzają się z kodem po fazach 1–2 — eaaf99f
