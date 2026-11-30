# Log pustego klienta Supabase (P1) Implementation Plan

## Overview

Kiedy w deployu brakuje `SUPABASE_URL` albo `SUPABASE_KEY`, `createClient` zwraca `null`, a aplikacja wygląda jak normalny ruch anonimowy: przekierowania na logowanie, odpowiedzi 302 i 200, zero linii w Workers Logs (audyt `context/audits/observability/2026-11-26_auth-writes-lookup.md` P1 :118, §6 pkt 4 :129). Ten change dodaje jedną linię `console.error` z prefiksem `[config]`, wypisywaną raz na izolat Workers. Kontrakt `null`, schemat `astro:env` i odpowiedzi HTTP zostają bez zmian.

## Current State Analysis

- `src/lib/supabase.ts:6-8` zwraca `null` bez logu. Sekrety są `optional: true` (`astro.config.mjs:23-24`).
- `createClient` ma 16 wywołań: middleware (każde żądanie, `src/middleware.ts:9`), 8 endpointów i 6 stron (tabela w `research.md`). Bez flagi linia powtarzałaby się co najmniej raz na żądanie, a przy `/api/*` dwa razy.
- `src/lib/log.ts` to jedyny moduł z `console.*` w `src/lib/` (nagłówek :1-15). Ma prefiksy `[db]`, `[auth]`, `[form]` i nie przechowuje żadnego stanu.
- Vitest nie zna `astro:env/server` (jedyny alias `@`, `vitest.config.ts:10-12`), więc `src/lib/supabase.ts` nie da się zaimportować w teście unit. Żaden test nie dotyka dziś ścieżki pustego klienta.

## Desired End State

- Przy brakujących sekretach pierwsze wywołanie `createClient` w izolacie wypisuje dokładnie jedną linię:
  `console.error(new Error("[config] Supabase client not created: missing SUPABASE_URL, SUPABASE_KEY"))`
  (albo z samą brakującą nazwą, np. `missing SUPABASE_KEY`). Kolejne wywołania w tym samym izolacie nic nie wypisują.
- `createClient` dalej zwraca `null`; wszystkie gałęzie `null` w wywołujących działają jak dziś.
- Test `tests/unit/config-logging.test.ts` pilnuje literału, poziomu i zasady „raz na instancję modułu”.
- Weryfikacja: `npm run test:unit` zielony; ręcznie `npm run dev` bez `.dev.vars` i `.env` pokazuje jedną linię `[config]` w terminalu przy kilku żądaniach.

### Key Discoveries:

- Adapter woła `setGetEnv` raz przy starcie izolatu (`node_modules/@astrojs/cloudflare/dist/utils/handler.js:1,31`), a moduły ładowane przez middleware są ewaluowane raz na izolat (`node_modules/astro/dist/core/middleware/load.js:5-21`), więc flaga modułowa = „raz na izolat”.
- Pusty string w `astro:env` to już brak wartości (`node_modules/astro/templates/env.mjs:26`), więc obecny warunek `!SUPABASE_URL || !SUPABASE_KEY` wystarcza do wyboru nazw.
- `optional: false` odrzucone w researchu: build nie waliduje sekretów (`validateSecrets: false`, `node_modules/astro/dist/core/config/schemas/defaults.js:52`), a w runtime dawałby 500 na każdej stronie, także lokalnie bez `.dev.vars`.
- Wzorzec linii bez `cause` ze stałym tekstem z kodu: `logInvariant` (`src/lib/log.ts`). Wzorzec testu: `tests/unit/form-body-logging.test.ts` (szpiedzy `console.error`/`console.warn`, literały z planu, nagłówek z ryzykiem i źródłami).
- `npm run lint:db-access` szuka `service_role|SERVICE_ROLE|SECRET_KEY|sb_secret_` (`scripts/db-access.mjs:22`); nazwy `SUPABASE_URL`/`SUPABASE_KEY` w tekście linii go nie wyzwalają.

## What We're NOT Doing

- Nie zmieniamy `optional: true` w `astro.config.mjs` ani nie włączamy `validateSecrets` (research: walidacja przy buildzie sprawdza sekrety GitHub, a nie Workers).
- Nie dopisujemy ścieżki żądania do linii i nie zmieniamy sygnatury `createClient` (decyzja planu: ścieżka pierwszego żądania w izolacie jest przypadkowa).
- Nie dodajemy aliasu `astro:env/server` w Vitest; wpięcie w `createClient` sprawdzamy ręcznie (decyzja planu).
- Nie zmieniamy `config-status.ts`, banera ani middleware (`src/middleware.ts` dalej sprawdza `supabase && SUPABASE_URL`).
- Nie naprawiamy ginącego komunikatu „Baza danych nie jest skonfigurowana.” na 6 endpointach danych ani cichego sign-out (fix nr 5 albo osobny change).
- Nie dodajemy smoke'a na produkcji po deployu ani nie sprawdzamy, czy `dist/server/.dev.vars` trafia do `wrangler deploy` (osobny temat, `research.md` Open Questions).

## Implementation Approach

Logika „raz na izolat” i literał linii siedzą w `src/lib/log.ts` (moduł bez `astro:env`), więc test unit sprawdza oba. `createClient` tylko układa listę brakujących nazw i woła nową funkcję w gałęzi `null`. Faza 1 idzie test-first; faza 2 to jednolinijkowe wpięcie, dokumentacja i ręczny przebieg dev.

## Critical Implementation Details

- **Debug & observability**: w `astro dev` sekrety pochodzą z `process.env`, do którego `loadWranglerEnv` kopiuje `.dev.vars`, a Vite dokłada `.env` (`node_modules/@astrojs/cloudflare/dist/utils/wrangler-config.js:17-39`, `node_modules/astro/dist/env/vite-plugin-env.js:82-83`). Ręczny test braku sekretów wymaga tymczasowej zmiany nazwy **obu** plików i pełnego restartu `npm run dev`; HMR nie usuwa klucza z `process.env`.

## Phase 1: Linia `[config]` w log.ts (test-first)

### Overview

Test unit opisuje linię i zasadę „raz na instancję modułu”; jest czerwony, dopóki `log.ts` nie ma funkcji. Potem funkcja z flagą i wpis w nagłówku `log.ts`.

### Changes Required:

#### 1. Test kontraktu linii

**File**: `tests/unit/config-logging.test.ts` (nowy)

**Intent**: Przypiąć linię, poziom i zasadę „raz na izolat” przed implementacją. Nagłówek pliku w stylu `tests/unit/form-body-logging.test.ts`: ryzyko (audyt P1 :118, §6 pkt 4 :129), wyrocznia (ten plan, sekcja Desired End State), wartości oczekiwane jako literały.

**Contract**: Szpiedzy `console.error` i `console.warn` (`vi.spyOn(...).mockImplementation(() => undefined)` w `beforeEach`, `mockRestore` w `afterEach`). Każdy test zaczyna od `vi.resetModules()` i `await import("@/lib/log")`, żeby dostać świeżą flagę (świeża instancja modułu = nowy izolat). Przypadki:
- obie nazwy → jedno `console.error` z `Error`, którego `message` to dokładnie `[config] Supabase client not created: missing SUPABASE_URL, SUPABASE_KEY`; zero `console.warn`;
- drugie wywołanie w tej samej instancji modułu → dalej jedno `console.error` łącznie;
- drugie wywołanie z innymi nazwami w tej samej instancji → nic nowego (raz na izolat niezależnie od nazw);
- świeża instancja z `["SUPABASE_KEY"]` → jedna linia `[config] Supabase client not created: missing SUPABASE_KEY`.

#### 2. Funkcja logu z flagą

**File**: `src/lib/log.ts`

**Intent**: Dodać funkcję, która przy pierwszym wywołaniu w instancji modułu wypisuje linię `[config]`, a przy kolejnych nic. Dopisać do nagłówka pliku prefiks `[config]`, poziom `console.error` i zasadę „raz na izolat (flaga modułowa; każdy nowy izolat zapisze linię ponownie)”.

**Contract**: `export function logMissingSupabaseConfig(missing: readonly string[]): void`. Wywołujący podaje co najmniej jedną nazwę zmiennej, nigdy wartość. Linia: `console.error(new Error(\`[config] Supabase client not created: missing ${missing.join(", ")}\`))`, bez `cause`. Flaga `let` na poziomie modułu, ustawiana przy pierwszym wypisaniu.

### Success Criteria:

#### Automated Verification:

- Nowy plik `tests/unit/config-logging.test.ts` jest czerwony przed zmianą w `src/lib/log.ts`
- Ten sam plik zielony po zmianie, reszta testów unit bez zmian zielona: `npm run test:unit`
- `npm run lint` bez nowych błędów i ostrzeżeń

**Implementation Note**: Czerwony wynik hooka po zapisie testu to planowany krok TDD. Po zielonym `npm run test:unit` i `npm run lint` przejść do fazy 2.

---

## Phase 2: Wpięcie w createClient i dokumentacja

### Overview

`createClient` woła nową funkcję w gałęzi `null`. CLAUDE.md i `test-plan.md` opisują nowe zachowanie i wzorzec testu. Ręczny przebieg dev potwierdza wpięcie.

### Changes Required:

#### 1. Wpięcie

**File**: `src/lib/supabase.ts`

**Intent**: W gałęzi `null` zbudować listę brakujących nazw (kolejność: `SUPABASE_URL`, `SUPABASE_KEY`) i przekazać ją do `logMissingSupabaseConfig` przed `return null`.

**Contract**: Sygnatura i wynik `createClient` bez zmian (`null` przy braku którejkolwiek zmiennej). Do logu trafiają tylko nazwy, nigdy wartości.

#### 2. Dokumentacja dla agentów

**File**: `CLAUDE.md` (sekcja „Auth flow”, punkt o `src/lib/supabase.ts`)

**Intent**: Dopisać, że przy braku zmiennych `createClient` loguje raz na izolat linię `[config]` przez `logMissingSupabaseConfig` z `src/lib/log.ts`, a wywołujący dalej obsługują `null`.

**Contract**: Zmienia się tylko ten punkt. CLAUDE.md ma niezacommitowane zmiany toolkitu 10x-cli (blok `BEGIN/END @przeprogramowani/10x-cli`): do commitu trafia wyłącznie hunk tego punktu.

#### 3. Wzorzec testu

**File**: `context/foundation/test-plan.md` (§6.1)

**Intent**: Dodać punkt „Log konfiguracji (flaga modułowa)”: test funkcji z `src/lib/log.ts` z `vi.resetModules()` i dynamicznym importem w każdym teście; wpięcie w `src/lib/supabase.ts` nie ma testu unit (Vitest nie zna `astro:env`), sprawdza je ręczny przebieg dev. Plik referencyjny: `tests/unit/config-logging.test.ts`.

**Contract**: Nowy punkt w §6.1 obok „Log odczytu formularza”; reszta §6.1 bez zmian.

### Success Criteria:

#### Automated Verification:

- `npm run test:unit` zielony
- `npm run lint` i `npm run lint:db-access` zielone

#### Manual Verification:

- Po zatrzymaniu dev i tymczasowej zmianie nazw `.dev.vars` i `.env` (np. na `*.off`) `npm run dev` startuje; dwa żądania `/` i jedno `/ingredients` zostawiają w terminalu dokładnie jedną linię `[config] Supabase client not created: missing SUPABASE_URL, SUPABASE_KEY`, bez wartości sekretów; na `/` widać baner „Supabase nie jest skonfigurowany…”
- Po przywróceniu `.dev.vars` i `.env` i restarcie dev logowanie i lista składników działają jak przed zmianą, a w terminalu nie ma linii `[config]`

**Implementation Note**: Dev uruchamia użytkownik; agent go nie zatrzymuje bez prośby. Po ręcznym przebiegu plików nie zostawiać pod nazwami `*.off`.

---

## Testing Strategy

### Unit Tests:

- `tests/unit/config-logging.test.ts`: literał linii dla dwóch nazw i dla jednej, poziom (`console.error`, zero `console.warn`), jedna linia przy powtórnych wywołaniach w tej samej instancji modułu, także z innymi nazwami.

### Integration Tests:

- Brak nowych. Projekty `services`, `http` i smoke biegną na skonfigurowanym środowisku, więc ścieżki `null` nie dotykają; CI (`integration`) potwierdza, że skonfigurowana ścieżka działa jak dotąd.

### Manual Testing Steps:

1. Zatrzymać `npm run dev`, zmienić nazwy `.dev.vars` → `.dev.vars.off` i `.env` → `.env.off`.
2. `npm run dev`, otworzyć `/` dwa razy i `/ingredients` raz; w terminalu jedna linia `[config] …missing SUPABASE_URL, SUPABASE_KEY`; na `/` baner.
3. Zatrzymać dev, przywrócić nazwy plików, uruchomić dev; zalogować się, otworzyć listę składników; brak linii `[config]`.

## Performance Considerations

Brak: jedno porównanie flagi w gałęzi, która i tak kończy żądanie bez bazy.

## Migration Notes

Nie dotyczy (bez zmian w bazie i konfiguracji deployu).

## References

- Research: `context/changes/observability-null-client-logging/research.md`
- Audyt: `context/audits/observability/2026-11-26_auth-writes-lookup.md` (P1 :118, przyczyna 4 :69, §6 pkt 4 :129)
- Pre-mortem: `context/foundation/infrastructure.md:67,95`
- Wzorzec linii i nagłówka: `src/lib/log.ts` (`logInvariant`, nagłówek :1-15)
- Wzorzec testu: `tests/unit/form-body-logging.test.ts`; `context/foundation/test-plan.md` §6.1
- Poprzedni fix z tej serii: `context/archive/2026-11-29-observability-form-body-logging/plan.md`

## Progress

> Convention: `- [ ]` pending, `- [x]` done. Append ` — <commit sha>` when a step lands. Do not rename step titles. See `references/progress-format.md`.

### Phase 1: Linia `[config]` w log.ts (test-first)

#### Automated

- [x] 1.1 Nowy plik `tests/unit/config-logging.test.ts` jest czerwony przed zmianą w `src/lib/log.ts` — daa5d2b
- [x] 1.2 Ten sam plik zielony po zmianie, reszta testów unit bez zmian zielona: `npm run test:unit` — daa5d2b
- [x] 1.3 `npm run lint` bez nowych błędów i ostrzeżeń — daa5d2b

### Phase 2: Wpięcie w createClient i dokumentacja

#### Automated

- [x] 2.1 `npm run test:unit` zielony — bd7e393
- [x] 2.2 `npm run lint` i `npm run lint:db-access` zielone — bd7e393

#### Manual

- [x] 2.3 Po zatrzymaniu dev i tymczasowej zmianie nazw `.dev.vars` i `.env` dev pokazuje dokładnie jedną linię `[config]` przy kilku żądaniach, bez wartości sekretów, z banerem na `/` — bd7e393
- [x] 2.4 Po przywróceniu `.dev.vars` i `.env` i restarcie dev logowanie i lista składników działają jak przed zmianą, bez linii `[config]` — bd7e393
