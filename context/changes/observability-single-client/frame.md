# Frame Brief: L3 — tożsamość między middleware a zapytaniem strony

> Framing step before /10x-plan. This document captures what is *actually*
> at issue, separated from what was initially assumed.

## Reported Observation

Audyt (statycznie, bez uruchomienia; `context/audits/observability/2026-11-26_auth-writes-lookup.md:109`) opisuje
możliwy objaw: zalogowany użytkownik na `/ingredients` widzi „Nie masz jeszcze żadnych składników”, a przy dodawaniu
„Wybrana kategoria jest nieprawidłowa.”; w logach nic. Objaw nigdy nie został zaobserwowany (audyt: „plausible, not
confirmed”, `:142`).

## Initial Framing (preserved)

- **User's stated cause or approach** (za audytem): middleware odświeża sesję i zapisuje nowe ciasteczka tylko do
  odpowiedzi; klient strony/endpointu, zbudowany z nagłówka `Cookie` żądania, odświeża drugi raz starym refresh
  tokenem w oknie reuse 10 s; gdy to drugie odświeżenie padnie, supabase-js wysyła klucz anon, RLS zwraca 0 wierszy.
- **User's proposed direction**: jeden klient Supabase na żądanie przez `locals`; na chronionej trasie bez sesji
  w kliencie strony log `auth_session_lost` zamiast pustych danych.
- **Pre-dispatch narrowing**: objawu „nigdy nie widziałem” (czysto teoretyczny); zakres to obie części razem —
  (a) utrata tożsamości między middleware a stroną i (b) cicha pusta lista bez śladu w logach.

## Dimension Map

1. **Drugie odświeżenie w kliencie strony pada** → zapytanie z kluczem anon → RLS 0 wierszy ← initial framing
2. **PostgREST odrzuca JWT zalogowanego** (wygasły, PGRST303 „issued at future”) → tożsamość jest, zapytanie nie
3. **Dwa klienty piszą ciasteczka sesji do jednej odpowiedzi** → nieudane drugie odświeżenie kasuje świeże
   ciasteczka middleware → ciche wylogowanie przy następnym żądaniu
4. **Wykrywanie**: nic nie sprawdza, że zapytanie na chronionej trasie poszło jako zalogowany — niezależnie od przyczyny

## Hypothesis Investigation

| Hypothesis | Evidence | Verdict |
| --- | --- | --- |
| 1. Drugie odświeżenie pada (L3) | Łańcuch istnieje: `getUser()` odświeża przy < 90 s do wygaśnięcia (`GoTrueClient.js:2537-2565`); klient strony czyta stary `Cookie` (`src/lib/supabase.ts:18`) i odświeża znowu przez `getSession()` przed każdym zapytaniem; błąd `getSession()` jest wyrzucany i idzie `supabaseKey` jako Bearer (`supabase-js/dist/index.mjs:297-302, 832-838`). Ale: oba wywołania dzieli kilka ms, w oknie reuse 10 s (`supabase/config.toml:164-167`); 5xx/0 jest ponawiane z backoffem do ~30 s (`GoTrueClient.js:4022-4038`). Awaria wymaga wygasłego access tokenu (powrót po > 1 h, `config.toml:158`) **i** 5xx/timeoutu/429 dokładnie na drugim wywołaniu. Podwójne odświeżenie dzieje się przy każdym powrocie użytkownika — gdyby padało systematycznie, byłoby widać. | WEAK |
| 2. PostgREST odrzuca JWT | 401 to zawsze `error`, nigdy `data: []` (`postgrest-js/dist/index.mjs:510-527`); serwisy → `logDbError` + `fail()` (`src/lib/services/substitutes.ts:90-101, 138-140, 258, 294`); strona → alert + 503 (`index.astro:86-89, 131, 211-219`). Inny objaw, już logowany. | NONE |
| 3. Nadpisanie ciasteczek | Astro: jedna mapa ciasteczek na żądanie, ostatni zapis wygrywa (`astro/dist/core/cookies/cookies.js:134, 170-174`); błąd nieponawialny (429, `refresh_token_already_used`) przy naprawdę wygasłym tokenie → `_removeSession` → `setAll` z `maxAge: 0` (`GoTrueClient.js:4289-4309`; `ssr/dist/module/cookies.js:456-460`); następne żądanie = „anonymous”, bez logu, redirect (`src/lib/auth.ts:80`, `src/middleware.ts:35-40`). Ten sam rzadki wyzwalacz co 1. | WEAK |
| 4. Brak wykrywania zapytania jako anon | Żadna strona nie czyta `locals.user` ani sesji swojego klienta (`index.astro:75`, `new.astro:39`, `edit-*.astro`, `delete-*.astro`); endpointy sprawdzają tylko `locals.user` (`api/ingredients.ts:61` i 5 innych); wszystkie polityki SELECT są `to authenticated` (`20261004120000_substitute_database.sql:17-20, 41-44, 65-68, 101-104`), anon dostaje 0 wierszy bez błędu (`supabase/tests/rls-isolation.sql:83-89`); `listCategories`/`listIngredients` → `ok([])`, 200, pusty stan; brak testu z klientem bez sesji przy ustawionym `locals.user`. | STRONG |

## Narrowing Signals

- Objaw nigdy nie był widziany (odpowiedź użytkownika) — zgodne z WEAK dla 1 i 3: mechanizm rzadki, nie systematyczny.
- Teza „No log” z audytu jest nieaktualna/nieścisła:
  - auth-js sam wypisuje nieudane odświeżenie (`console.warn(err)` / `console.error(err)`) z `_emitInitialSession`,
    które w kliencie `@supabase/ssr` rusza przy tworzeniu klienta (`GoTrueClient.js:3640-3686`; potwierdzone w
    runtime przy fixie nr 2: `context/archive/2026-11-27-observability-auth-error-logging/plan.md:21`) — surowa
    linia biblioteki, bez ścieżki i bez związku z pustym widokiem;
  - dodawanie loguje `[db] addSubstitute.categoryLookup: invalid_category` (`substitutes.ts:143`, fix nr 1) —
    jako błąd wejścia, nie utrata sesji;
  - lista `/ingredients` nie loguje nic na poziomie aplikacji.
- Hipotezy 3 i 4 (agenty niezależne) wskazały tę samą przyczynę strukturalną: dwa klienty na żądanie, z których
  tylko klient middleware jest obserwowany (`readUser`).

## Cross-System Convention

Wzorzec `@supabase/ssr` dla frameworków z middleware: sesję ustala się raz na żądanie, a dalszy kod używa tego samego
klienta. W tym repo `@supabase/ssr` w obrębie jednego klienta czyta własne zapisy (`ssr/dist/module/cookies.js:344-347`),
więc jeden klient nie odświeżałby drugi raz. Kierunek z audytu jest zgodny z konwencją; dziś repo robi 16 klientów
w 16 miejscach (`createClient(` w middleware, 9 endpointach, 6 stronach).

## Reframed (or Confirmed) Problem Statement

> **The actual problem to plan around is**: na chronionej trasie zapytania o dane idą innym klientem niż ten, którym
> middleware ustalił tożsamość, i nic nie sprawdza, że to ta sama tożsamość — więc każda utrata sesji w kliencie
> strony kończy się pustym stanem z 200 (lub skasowaniem świeżych ciasteczek), a jedynym śladem jest surowa linia
> biblioteki bez ścieżki.

Ujęcie z audytu w głównej linii się trzyma (mechanizm istnieje, kierunek jest właściwy), z trzema korektami:
(1) wyzwalacz jest rzadki — wymaga wygasłego tokenu i awarii/429 tylko na drugim odświeżeniu, objaw nie był widziany;
(2) „no log” jest nieścisłe — jest linia biblioteki i ostrzeżenie `invalid_category`, ale nic, co łączy je z pustym
widokiem; (3) jest drugi skutek tego samego wyzwalacza: ciche wylogowanie przy następnym żądaniu (hipoteza 3).
Właściwym celem jest usunięcie rozjazdu dwóch klientów i wykrywalność, nie „naprawa częstego błędu”.

## Confidence

**MEDIUM** — dowody w kodzie bibliotek są mocne i zgodne z konwencją, ale łańcuch 1/3 nie był odtworzony ani
zaobserwowany, a zachowanie GoTrue w oknie reuse (i ustawienia produkcji) nie jest weryfikowalne w repo.

Kroki weryfikacji przed / na początku planu:
- Test odtwarzający (czerwony): prawdziwy supabase-js z podstawionym `fetch` (wzorzec
  `tests/unit/db-error-logging.test.ts`), ciasteczko z wygasłym access tokenem; pierwszy `/token` OK (middleware),
  drugi 503/429 (klient strony) → zapytanie listy idzie z kluczem anon, wynik `ok([])`, brak linii aplikacji.
- Opcjonalnie: przejrzeć Workers Logs produkcji pod kątem surowych linii `AuthRetryableFetchError` /
  `refresh_token_already_used` bez prefiksu `[auth]` (ślad, że hipoteza 1/3 zdarza się naprawdę).

## What Changes for /10x-plan

Plan ma być o jednej tożsamości na żądanie (klient ustalony raz i używany przez strony i endpointy) oraz o wykrywaniu
rozjazdu „`locals.user` jest, a zapytanie nie ma sesji” — zaczynając od powyższego czerwonego testu. Research musi
potwierdzić, że jeden klient `@supabase/ssr` nie odświeża drugi raz i nie nadpisuje ciasteczek (`cookies.js:344-347`),
oraz zdecydować, czy przy jednym kliencie `auth_session_lost` to jeszcze realny przypadek, czy log niezmiennika.

## References

- Source files: `src/lib/supabase.ts:6-27`, `src/middleware.ts:18-44`, `src/lib/auth.ts:80, 88-104`,
  `src/pages/ingredients/index.astro:75-131, 211-219`, `src/lib/services/substitutes.ts:85-103, 133-144`,
  `node_modules/@supabase/auth-js/dist/module/GoTrueClient.js:2537-2585, 3640-3686, 4022-4038, 4289-4309`,
  `node_modules/@supabase/supabase-js/dist/index.mjs:297-302, 832-838`,
  `node_modules/@supabase/ssr/dist/module/cookies.js:344-347, 456-460`, `supabase/config.toml:158-188`
- Audyt: `context/audits/observability/2026-11-26_auth-writes-lookup.md:109, 131, 142`
- Archiwum: `context/archive/2026-11-27-observability-auth-error-logging/plan.md:19-21, 44`
- Related research: brak (jeszcze nie ma `research.md`)
- Investigation tasks: 4 agenty hipotez (1–4), bez TaskCreate
