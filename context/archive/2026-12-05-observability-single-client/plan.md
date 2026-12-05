# Jeden klient Supabase na żądanie — Implementation Plan

## Overview

Każde żądanie dostaje jednego klienta Supabase: tworzy go middleware, ustala nim tożsamość (`readUser`) i przekazuje
przez `locals` do stron i endpointów. Dziś strony i endpointy tworzą drugiego klienta ze starego nagłówka `Cookie`,
który przy wygasłym tokenie odświeża sesję drugi raz, a gdy to się nie uda, cicho pyta jako anon (pusty stan z 200,
możliwe skasowanie świeżych ciasteczek). Do tego guard w `lint:db-access` (drugi klient nie wróci) i blokada zapytania
bez sesji na żądaniu zalogowanego użytkownika (zamiast fałszywie pustych danych: błąd, 503/`?error=` i jedna linia
`[auth]`). Źródło: L3 z audytu, przeformułowany w `frame.md`.

## Current State Analysis

Z `frame.md` (Hypothesis Investigation, Narrowing Signals) — nie badane ponownie:

- Mechanizm L3 (drugi refresh pada → anon → RLS 0 wierszy) istnieje w kodzie bibliotek, ale jest rzadki (WEAK);
  nadpisanie ciasteczek przez nieudany drugi refresh → ciche wylogowanie (WEAK, ten sam wyzwalacz); odrzucony JWT
  daje inny, już logowany objaw (NONE); brak wykrywania zapytania jako anon na chronionej trasie (STRONG).
- „No log” z audytu jest nieścisłe: auth-js sam wypisuje nieudany refresh (`GoTrueClient.js:3640-3686`), bez ścieżki;
  dodawanie loguje `invalid_category` (`src/lib/services/substitutes.ts:143`).

Z researchu tego planu:

- 16 miejsc tworzy klienta przez `createClient(headers, cookies)` z `src/lib/supabase.ts:6`: `src/middleware.ts:18`,
  endpointy `src/pages/api/auth/{signin:23,signup:24,signout:6}.ts`, `src/pages/api/ingredients.ts:56`,
  `src/pages/api/ingredients/{delete:31,rename:31}.ts`, `src/pages/api/substitutes/{best:19,delete:28,update:56}.ts`,
  strony `src/pages/ingredients/{index:75,new:39,edit-ingredient:25,edit-substitute:28,delete-ingredient:33,delete-substitute:24}.astro`.
- `getAll` czyta zawsze oryginalny nagłówek `Cookie` (`src/lib/supabase.ts:18`), więc klient strony nie widzi zapisu
  middleware. W obrębie **jednego** klienta `@supabase/ssr` czyta własny zapis (`node_modules/@supabase/ssr/dist/module/cookies.js:344-346, 384`), więc
  po refreshu w `getUser()` kolejne `getSession()` (przed każdym zapytaniem PostgREST, `supabase-js/dist/index.mjs:829-838`) nie odświeża drugi raz.
- Astro: middleware i strona dzielą jedną instancję ciasteczek, `Set-Cookie` składane po całym łańcuchu
  (`astro/dist/core/middleware/…astro-middleware.js:42`, `prepare-response.js:3-6`), ostatni zapis wygrywa (`cookies.js:134`).
- `signInWithPassword`/`signUp`/`signOut` działają na kliencie, który już wywołał `getUser()` (anonimowe `getUser` nie
  czyści storage; `SIGNED_IN` zapisuje sesję; `signOut` używa sesji z pamięci).
- Brak klienta (brak `SUPABASE_URL`/`SUPABASE_KEY`): `src/lib/supabase.ts:7-14` loguje `[config]` i zwraca `null`.
  Każde miejsce ma własną reakcję, którą zachowujemy: auth `?error=Baza danych nie jest skonfigurowana.` (signin/signup
  po walidacji pól), signout pomija `signOut` i idzie na `/`, endpointy danych `errorRedirect`/`listRedirect` z tym
  komunikatem **przed** sprawdzeniem `locals.user`, strony `loadError` + `markLoadFailure` (503).
- Unit testy nie mogą importować modułów z `astro:*` (`vitest.config.ts:10-12`; `tests/unit/config-logging.test.ts:11`,
  `tests/unit/route-errors.test.ts:8`); wzorzec repo to logika w modułach bez importów Astro (`src/lib/auth.ts:3`, `src/lib/route-errors.ts:4`).
- `lint:db-access` reguła (b) pozwala na `createServerClient` tylko w `src/lib/supabase.ts` (`scripts/db-access.mjs:19, 26-29, 64-87`);
  test reguł w `tests/scripts/db-access.test.ts` (projekt `services`), dziś `:73` traktuje import `createClient` z
  `@/lib/supabase` w `src/pages/api/example.ts` jako dozwolony.
- Harness do testu: `tests/unit/auth-error-logging.test.ts` (`session()`, `EXPIRED`, `gotrue()`, `USER_OK`, `fakeFetch`
  z logiem żądań, `libraryLines()`, `expectNoUserDataInAnyCall`; `:53-157, 187-283`); 429 nie jest ponawiane (bez fake timers, `:486-504`).
  Ciasteczko `@supabase/ssr`: `sb-127-auth-token=base64-<base64url(JSON sesji)>` (`ssr/dist/module/cookies.js:3, 444-445`).
  `createServerClient` woła globalny `fetch` leniwie, więc `vi.stubGlobal("fetch", …)` łapie `/auth/v1` i `/rest/v1`.
- `fetchWithAuth` przekazuje do `global.fetch` klienta gotowe nagłówki (`supabase-js/dist/index.mjs:290-313`). Bez sesji:
  `Authorization: Bearer <klucz>`, a przy kluczu `sb_publishable_…` z `omitApiKeyAsBearer` bez `Authorization` w ogóle
  (dla REST opcja nie jest ustawiona, `:673` dotyczy `functions`).
- `log.ts`: `AuthStep = "getUser" | "signIn" | "signUp" | "signOut"` (`:113`), `logAuthInvariant(step, reason, path)`
  → `console.error(Error)` z `[auth] <step> broken invariant: <reason> path=…` (`:148-150`).

## Desired End State

- W `src/` jest dokładnie jedno miejsce, które tworzy klienta żądania (`src/lib/supabase.ts`), i jedno, które je woła
  (`src/middleware.ts`); strony i endpointy biorą `locals.supabase`. `npm run lint:db-access` pada na każdą próbę
  zrobienia tego inaczej.
- Żądanie z wygasłym access tokenem robi jedno `POST /auth/v1/token`, zapytania danych idą z nowym tokenem, odpowiedź
  ustawia jedno ważne ciasteczko sesji.
- Gdy middleware ustalił użytkownika, a zapytanie do `/rest/v1` miałoby wyjść bez sesji, nie wychodzi: serwis dostaje
  błąd (strona: alert + 503, endpoint: `?error=`), w logach jedna linia `[auth] getSession broken invariant: query without session path=<ścieżka>`.
  Żądania anonimowe i z ważną sesją nie dają tej linii.
- Weryfikacja: unit test odtwarzający L3 (czerwony przed poprawką, zielony po), test guardu, reguła (d) w teście
  skryptu, przypadek HTTP z wygasłą sesją, pełne `npm test`, `test:http`, smoke.

### Key Discoveries:

- Jeden klient to cała poprawka mechanizmu: `cookies.js:344-346` (storage czyta własny zapis) — nie trzeba dodatkowej synchronizacji ciasteczek.
- 429 przy refreshu to `AuthApiError` bez ponowień, a przy naprawdę wygasłym tokenie auth-js robi `_removeSession` (`GoTrueClient.js:4289-4309`) — to daje deterministyczny czerwony test bez timerów.
- Sesja w ciasteczku musi mieć `expires_at` w przeszłości; przy tokenie tylko w marginesie 90 s auth-js zachowuje starą sesję (`GoTrueClient.js:2573-2581`) i błąd się nie pokazuje.
- Warunek „bez sesji” w wrapperze: brak `Authorization` **albo** `Bearer <klucz publiczny>`, tylko dla ścieżek `/rest/v1/`.

## What We're NOT Doing

- Zmiany w `config.toml` (reuse interval, limity) i ustawieniach produkcji.
- Skracanie ~30 s ponowień refreshu przy awarii GoTrue (osobna decyzja z fixu nr 2).
- Wyciszanie linii biblioteki z `_emitInitialSession` (znany duplikat, decyzja z fixu nr 2).
- Pozostałe pozycje §6 pkt 6 audytu: W2, L4, L2, W4; `/auth/callback` + SMTP.
- Sprawdzanie `locals.user` w stronach (chroni je middleware) i zmiana kolejności sprawdzeń w endpointach.
- Edge case chunków ciasteczka przy wylogowaniu po refreshu (zmiana układu chunków) — istniał też przy dwóch klientach; nie naprawiamy, nie pogarszamy.
- Testy Playwright/E2E.

## Implementation Approach

Test-first. Najpierw czysta funkcja `authenticateRequest` w `src/lib/supabase.ts` (bez importów Astro), której
pierwsza wersja wiernie odtwarza dzisiejsze zachowanie (zwraca drugiego klienta zbudowanego z tego samego nagłówka,
jak robią strony) — unit test z prawdziwym `@supabase/ssr` i podstawionym `fetch` pada na asercjach. Potem funkcja
zwraca klienta, którym ustaliła tożsamość — test zielony. Middleware zapisuje wynik w `locals`, 15 miejsc przechodzi na
`locals.supabase` z zachowaniem dzisiejszych komunikatów. Faza 2 zamyka drogę powrotu (reguła lint) i wykrywa każdą
pozostałą przyczynę zapytania bez sesji w jednym miejscu (wrapper `fetch` klienta żądania), tak że kończy się ona
istniejącą ścieżką błędu serwisów (`logDbError` + `fail()` → 503 / `?error=`). Faza 3 aktualizuje kontrakty w CLAUDE.md i test-plan.

## Critical Implementation Details

- **Kolejność czerwony → zielony w fazie 1** — commit z czerwonym testem używa wersji `authenticateRequest`, która zwraca
  świeżego drugiego klienta; dopiero następny krok zwraca tego samego. Test pada na asercjach (nie na braku eksportu),
  co jest dowodem z reguły „The bug becomes a failing test first”. Hook per-edit zgłosi czerwień — to planowany krok TDD.
- **Edycja `src/pages/` przy działającym `npm run dev`** — Edit przez plik tymczasowy zabija dev (ENOENT `*.tmp.*`);
  przy działającym dev zapisywać w miejscu. `npm run build` tylko przy zatrzymanym dev.
- **Limit logowań w testach** — pełny przebieg to ok. 29 sign-up/sign-in przy lokalnym limicie 30/5 min. Przypadek
  HTTP fazy 1 nie może dodać logowania: używa kopii istniejącej sesji.

## Faza 1: Jeden klient na żądanie

### Overview

Czerwony test odtwarzający L3, poprawka przez jednego klienta, przekazanie przez `locals`, przejście 15 miejsc,
przypadek HTTP na prawdziwym GoTrue.

### Changes Required:

#### 1. Klient żądania bez importów Astro

**File**: `src/lib/supabase.ts`

**Intent**: Moduł przestaje czytać `astro:env` i eksportuje jedną funkcję, która tworzy klienta żądania i ustala nim
użytkownika (przez `readUser`), żeby logika była testowalna w projekcie `unit` i żeby tożsamość i dane szły jednym klientem.

**Contract**: `authenticateRequest(config: { url?: string; key?: string }, request: { headers: Headers; pathname: string }, cookies: <minimalny zapisywacz ciasteczek, który spełnia AstroCookies>) → Promise<{ supabase: SupabaseClient | null; user: User | null; outage: boolean }>`.
Brak `url` lub `key` → `logMissingSupabaseConfig` z nazwami (jak dziś) i `{ supabase: null, user: null, outage: false }`.
`readUser` dostaje `pathname`, nagłówek `Cookie` i `authCookieName(url)`. Wersja czerwona: zwraca drugiego klienta
z tych samych nagłówków; wersja zielona: zwraca klienta użytego w `readUser`. `createServerClient` zostaje tylko tutaj
(reguła (b)); fabryka klienta nie jest eksportowana.

#### 2. Test odtwarzający L3

**File**: `tests/unit/request-client.test.ts` (nowy; wspólne helpery z `tests/unit/auth-error-logging.test.ts` wolno wydzielić do modułu w `tests/unit/`)

**Intent**: Dowód błędu i poprawki na prawdziwym `@supabase/ssr` + supabase-js, z `fetch` podstawionym przez `vi.stubGlobal`.

**Contract**: ciasteczko `sb-127-auth-token` z naprawdę wygasłą sesją (`EXPIRED`); stub: pierwszy `POST /auth/v1/token`
→ 200 ze świeżą sesją (`FRESH`), każdy kolejny → `gotrue(429, "over_request_rate_limit", …)`; `GET /auth/v1/user` →
`USER_OK`; `GET /rest/v1/ingredients` → wiersz tylko przy `Authorization: Bearer FRESH`, inaczej `[]` (jak RLS).
Asercje po `authenticateRequest` + `listIngredients(supabase)`: `user.id` zgodny; wynik `ok([wiersz])`; każde żądanie
`/rest/v1` z `Bearer FRESH`, nigdy z kluczem; dokładnie jeden `POST /auth/v1/token`; ostatni zapis `sb-127-auth-token`
ma `maxAge > 0`; `libraryLines()` puste. Drugi przypadek: brak konfiguracji → `supabase: null`, jedna linia `[config]`.

#### 3. Middleware i `locals`

**File**: `src/middleware.ts`, `src/env.d.ts`

**Intent**: Middleware woła `authenticateRequest` z `SUPABASE_URL`/`SUPABASE_KEY` z `astro:env/server` i zapisuje
`locals.supabase` i `locals.user`; gałąź renderu strony błędu ustawia oba na `null`.

**Contract**: `App.Locals` dostaje `supabase: import("@supabase/supabase-js").SupabaseClient | null`. Redirect chronionych
tras i komunikat awarii (`outage`) bez zmian. `withRouteErrorLog` bez zmian.

#### 4. Strony i endpointy na `locals.supabase`

**File**: 6 stron `src/pages/ingredients/*.astro`, 6 endpointów danych `src/pages/api/{ingredients,ingredients/delete,ingredients/rename,substitutes/best,substitutes/delete,substitutes/update}.ts`, 3 endpointy `src/pages/api/auth/{signin,signup,signout}.ts`

**Intent**: Każde miejsce bierze klienta z `locals` zamiast go tworzyć; reakcja na `null` i kolejność sprawdzeń zostają jak dziś.

**Contract**: żadnego importu z `@/lib/supabase` w `src/pages/`; `null` → ten sam komunikat/redirect/503 co dziś (lista w Current State Analysis).

#### 5. Przypadek HTTP: wygasła sesja na prawdziwym stosie

**File**: `tests/http/client.ts`, istniejąca suita z zalogowanym właścicielem danych (np. `tests/http/search.test.ts`)

**Intent**: Strażnik ścieżki szczęśliwej: refresh przez wspólnego klienta działa z prawdziwym GoTrue i ciasteczkami Astro.
Dziś też przechodzi — to nie jest test czerwony.

**Contract**: `HttpSession` dostaje kopię sesji (bez nowego logowania) i metodę ustawiającą `expires_at` sesji w
ciasteczku `sb-…-auth-token` (obsługuje wartość `base64-` i chunki `.0`, `.1`; zapisuje z powrotem jedną postać).
Test: kopia z `expires_at` w przeszłości → `GET /ingredients` 200 z nazwą składnika właściciela, odpowiedź ustawia
ciasteczko sesji z `expires_at` w przyszłości, kolejny `GET /ingredients` tą sesją → 200 z danymi (bez redirectu).

### Success Criteria:

#### Automated Verification:

- Nowy test `tests/unit/request-client.test.ts` pada na asercjach przy wersji z drugim klientem (wynik zapisany w opisie commita)
- Ten sam test przechodzi po zwróceniu jednego klienta: `npm run test:unit`
- `npm run lint` i `npm run lint:db-access` przechodzą
- `npm test` przechodzi (services + migrations)
- `npm run test:http` przechodzi, w tym nowy przypadek z wygasłą sesją
- `BASE_URL=http://localhost:4321 npm run smoke` przechodzi
- `npm run build` przechodzi (przy zatrzymanym dev)

#### Manual Verification:

- W `npm run dev`, zalogowany: lista, wyszukiwanie, dodanie, edycja, oznaczenie najlepszego, usunięcie, wylogowanie, logowanie i rejestracja działają jak przed zmianą
- Przy normalnej pracy konsola dev nie pokazuje nowych linii `[auth]`/`[db]`

**Implementation Note**: After completing this phase and all automated verification passes, pause here for manual confirmation from the human that the manual testing was successful before proceeding to the next phase.

---

## Faza 2: Guard i wykrywanie

### Overview

Reguła lint, która nie pozwala wrócić do drugiego klienta, i blokada zapytania bez sesji na żądaniu zalogowanego użytkownika.

### Changes Required:

#### 1. Reguła (d) w `lint:db-access`

**File**: `scripts/db-access.mjs`, `tests/scripts/db-access.test.ts`

**Intent**: Import wartości z `src/lib/supabase.ts` (`@/lib/supabase`, ścieżki względne) poza `src/middleware.ts` psuje
`npm run lint:db-access` z komunikatem wskazującym `locals.supabase`.

**Contract**: `import type` i wyrażenia typów dozwolone wszędzie (jak w regule (b)). Test: import w
`src/pages/api/example.ts` i w `src/pages/x.astro` → błąd; w `src/middleware.ts` → OK; `import type` → OK; dotychczasowy
przypadek z `:73` zmienia oczekiwanie na błąd. Komentarz nagłówka skryptu wymienia regułę (d).

#### 2. Blokada zapytania bez sesji

**File**: `src/lib/supabase.ts`, `src/lib/log.ts`

**Intent**: Gdy `authenticateRequest` ustalił użytkownika, klient żądania nie wysyła do `/rest/v1/` zapytania bez
sesji: zwraca błąd w kształcie PostgREST, który serwisy już obsługują (`logDbError` + `fail()`), i loguje jedną linię `[auth]` na żądanie.

**Contract**: `global.fetch` klienta żądania owinięty; warunek: żądanie uzbrojone (użytkownik ustalony), ścieżka
`/rest/v1/`, brak `Authorization` lub `Authorization === "Bearer " + key`. Odpowiedź: status 401, JSON
`{ code: "session_lost", message: "query without session", details: null, hint: null }`. Log: `AuthStep` dostaje
`"getSession"`; `logAuthInvariant("getSession", "query without session", pathname)` najwyżej raz na żądanie; bez
e-maila, tokenów i nazw. Żądania `/auth/v1` i żądania nieuzbrojone (anonimowe, awaria GoTrue) przechodzą bez zmian.

#### 3. Testy blokady

**File**: `tests/unit/request-client.test.ts`

**Intent**: Dowód, że blokada działa i nie daje fałszywych alarmów.

**Contract**: (a) uzbrojone żądanie, sesja utracona w trakcie (np. świeża sesja z refreshu ma `expires_at` w przeszłości
— przesunięcie zegarów — kolejny refresh 429): żadne żądanie `/rest/v1` nie wychodzi, `listIngredients` zwraca błąd,
jedna linia `[auth] getSession broken invariant: query without session path=/ingredients`, bez danych użytkownika
(`expectNoUserDataInAnyCall`); (b) żądanie anonimowe → zapytanie wychodzi z kluczem, brak linii `[auth]`; (c) ważna
sesja → zapytanie z tokenem, brak linii `[auth]`; (d) klucz `sb_publishable_…` bez `Authorization` też jest blokowany.

### Success Criteria:

#### Automated Verification:

- Nowe przypadki w `tests/scripts/db-access.test.ts` przechodzą, a `npm run lint:db-access` przechodzi na repo: `npm test`
- Testy blokady (a)–(d) przechodzą: `npm run test:unit`
- `npm run lint` przechodzi
- `npm run test:http` i smoke przechodzą bez zmian

#### Manual Verification:

- Tymczasowe `await Astro.locals.supabase?.auth.signOut({ scope: "local" })` na początku frontmattera `index.astro` (cofnięte po sprawdzeniu): zalogowany widzi alert z ogólnym błędem i status 503, a nie „Nie masz jeszcze żadnych składników”; w konsoli dev jedna linia `[auth] getSession broken invariant: query without session path=/ingredients` i linie `[db] … code=session_lost`
- Tymczasowy import `@/lib/supabase` w jednej stronie: `npm run lint:db-access` pada z komunikatem o `locals.supabase` (cofnięte)

**Implementation Note**: After completing this phase and all automated verification passes, pause here for manual confirmation from the human that the manual testing was successful before proceeding to the next phase.

---

## Faza 3: Dokumentacja

### Overview

Kontrakty w CLAUDE.md i przepisy w test-plan opisują jednego klienta i nowe reguły.

### Changes Required:

#### 1. CLAUDE.md

**File**: `CLAUDE.md`

**Intent**: Akapity „Auth flow” o `src/lib/supabase.ts` (bez `astro:env`, `authenticateRequest`, blokada zapytania bez
sesji), o `src/middleware.ts` (`locals.supabase` + `locals.user`) i o renderze strony błędu (`locals.supabase = null`);
w „Key conventions” jedno zdanie: strony i endpointy biorą `locals.supabase`, `lint:db-access` reguła (d); w „Commands”
opis `lint:db-access` o nową regułę.

**Contract**: tylko hunki tej zmiany; blok toolkitu 10x-cli w CLAUDE.md zostaje niecommitowany (wybór hunków).

#### 2. Test plan

**File**: `context/foundation/test-plan.md`

**Intent**: §6.4 (nowy endpoint) i §6.2 mówią, że endpoint/strona bierze `locals.supabase`, a test serwisu nie potrzebuje
`src/lib/supabase.ts`; §6.1 wskazuje `tests/unit/request-client.test.ts` jako wzór testu klienta żądania z podstawionym `fetch`.

**Contract**: sekcje §6.1, §6.2, §6.4; wpis w Freshness Ledger (§8), jeśli sekcja tego wymaga.

### Success Criteria:

#### Automated Verification:

- `npx prettier --check CLAUDE.md context/foundation/test-plan.md` przechodzi
- `npm run test:unit` i `npm run lint` przechodzą

#### Manual Verification:

- Opis w CLAUDE.md zgadza się z kodem (`src/lib/supabase.ts`, `src/middleware.ts`, `scripts/db-access.mjs`)

**Implementation Note**: After completing this phase and all automated verification passes, pause here for manual confirmation from the human that the manual testing was successful before proceeding to the next phase.

---

## Testing Strategy

### Unit Tests:

- `tests/unit/request-client.test.ts`: odtworzenie L3 (czerwony → zielony), brak konfiguracji, blokada (a)–(d).
- `tests/scripts/db-access.test.ts` (projekt `services`): reguła (d).

### Integration Tests:

- `test:http`: nowy przypadek z wygasłą sesją; istniejące suity (isolation, search, delete-confirmation, validation, auth-errors, confirm-email, load-failure, route-error) bez zmian jako regresja 15 miejsc.
- Smoke: rejestracja, logowanie, wylogowanie na wspólnym kliencie.

### Manual Testing Steps:

1. Zalogowany przejść pełny CRUD i wylogowanie w `npm run dev`.
2. Tymczasowy `signOut({ scope: "local" })` w `index.astro` → alert + 503 + jedna linia `[auth]` (cofnąć).
3. Tymczasowy import `@/lib/supabase` w stronie → `lint:db-access` pada (cofnąć).

## Performance Considerations

Mniej pracy na żądanie: jeden klient zamiast dwóch, jeden refresh zamiast dwóch przy wygasłym tokenie (połowa zużycia
limitu `token_refresh`). Wrapper `fetch` to porównanie nagłówka.

## Migration Notes

Brak zmian w bazie. Deploy samego Workera; ciasteczka użytkowników bez zmian formatu.

## References

- Frame: `context/changes/observability-single-client/frame.md`
- Audyt: `context/audits/observability/2026-11-26_auth-writes-lookup.md:109`
- Wzorzec testu z podstawionym fetch: `tests/unit/auth-error-logging.test.ts`, `tests/unit/db-error-logging.test.ts`
- Wzorzec modułu bez Astro: `src/lib/route-errors.ts`, `src/lib/auth.ts`
- Reguła (b) i jej test: `scripts/db-access.mjs:19-87`, `tests/scripts/db-access.test.ts:72-79`

## Progress

> Convention: `- [ ]` pending, `- [x]` done. Append ` — <commit sha>` when a step lands. Do not rename step titles. See `references/progress-format.md`.

### Phase 1: Jeden klient na żądanie

#### Automated

- [x] 1.1 Nowy test `tests/unit/request-client.test.ts` pada na asercjach przy wersji z drugim klientem (wynik zapisany w opisie commita) — f3ac3fb
- [x] 1.2 Ten sam test przechodzi po zwróceniu jednego klienta: `npm run test:unit` — f3ac3fb
- [x] 1.3 `npm run lint` i `npm run lint:db-access` przechodzą — f3ac3fb
- [x] 1.4 `npm test` przechodzi (services + migrations) — f3ac3fb
- [x] 1.5 `npm run test:http` przechodzi, w tym nowy przypadek z wygasłą sesją — f3ac3fb
- [x] 1.6 `BASE_URL=http://localhost:4321 npm run smoke` przechodzi — f3ac3fb
- [x] 1.7 `npm run build` przechodzi (przy zatrzymanym dev) — f3ac3fb

#### Manual

- [x] 1.8 W `npm run dev`, zalogowany: lista, wyszukiwanie, dodanie, edycja, oznaczenie najlepszego, usunięcie, wylogowanie, logowanie i rejestracja działają jak przed zmianą — f3ac3fb
- [x] 1.9 Przy normalnej pracy konsola dev nie pokazuje nowych linii `[auth]`/`[db]` — f3ac3fb

### Phase 2: Guard i wykrywanie

#### Automated

- [x] 2.1 Nowe przypadki w `tests/scripts/db-access.test.ts` przechodzą, a `npm run lint:db-access` przechodzi na repo: `npm test` — 04b09e6
- [x] 2.2 Testy blokady (a)–(d) przechodzą: `npm run test:unit` — 04b09e6
- [x] 2.3 `npm run lint` przechodzi — 04b09e6
- [x] 2.4 `npm run test:http` i smoke przechodzą bez zmian — 04b09e6

#### Manual

- [x] 2.5 Tymczasowe `await Astro.locals.supabase?.auth.signOut({ scope: "local" })` na początku frontmattera `index.astro` (cofnięte po sprawdzeniu): zalogowany widzi alert z ogólnym błędem i status 503, a nie „Nie masz jeszcze żadnych składników”; w konsoli dev jedna linia `[auth] getSession broken invariant: query without session path=/ingredients` i linie `[db] … code=session_lost` — 04b09e6
- [x] 2.6 Tymczasowy import `@/lib/supabase` w jednej stronie: `npm run lint:db-access` pada z komunikatem o `locals.supabase` (cofnięte) — 04b09e6

### Phase 3: Dokumentacja

#### Automated

- [x] 3.1 `npx prettier --check CLAUDE.md context/foundation/test-plan.md` przechodzi — 560f089
- [x] 3.2 `npm run test:unit` i `npm run lint` przechodzą — 560f089

#### Manual

- [x] 3.3 Opis w CLAUDE.md zgadza się z kodem (`src/lib/supabase.ts`, `src/middleware.ts`, `scripts/db-access.mjs`) — 560f089
