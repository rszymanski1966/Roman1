---
date: 2026-11-30T18:05:30+01:00
researcher: rszymanski1966 (z Claude Code)
git_commit: 615ba6e
branch: main
repository: 10x-astro-starter
topic: "Jak zamknąć P1 z audytu observability: pusty klient Supabase przy braku sekretów nie zostawia logu"
tags: [research, observability, supabase, astro-env, cloudflare-workers, middleware, log]
status: complete
last_updated: 2026-11-30
last_updated_by: rszymanski1966 (z Claude Code)
---

# Research: pusty klient Supabase bez logu (P1, fix nr 4)

**Date**: 2026-11-30T18:05:30+01:00
**Researcher**: rszymanski1966 (z Claude Code)
**Git Commit**: 615ba6e
**Branch**: main
**Repository**: 10x-astro-starter

## Research Question

Audyt `context/audits/observability/2026-11-26_auth-writes-lookup.md` (P1 :118, §6 pkt 4 :129) proponuje dwie drogi: „`console.error` once per isolate when the client is null, or make the vars required in production builds (keep `null` for the local template case)”. Która z nich działa w tym stosie (Astro 7.3.2 + `@astrojs/cloudflare` 14.3.1 na Workers), gdzie ją wpiąć i jak ją przetestować?

## Summary

1. **Log „raz na izolat” jest wykonalny.** W produkcji adapter wywołuje `setGetEnv(createGetEnv(globalEnv))` raz, na poziomie modułu Workera (`node_modules/@astrojs/cloudflare/dist/utils/handler.js:1,31`), a sekrety z `astro:env/server` są czytane w runtime przez `_getEnv`, nie wklejane przy buildzie (`node_modules/astro/dist/env/vite-plugin-env.js:152-156`). Moduły importowane przez middleware są ewaluowane raz na izolat, więc flaga modułowa (`let logged = false`) przetrwa między żądaniami tego izolatu (źródło: `core/middleware/load.js:5-21`; to, że izolat obsługuje wiele żądań i bywa usuwany, to wiedza z dokumentacji Cloudflare, nie z kodu). W `astro dev` flaga też przetrwa między żądaniami (jeden `ModuleRunner` w singletonie Durable Object, `@cloudflare/vite-plugin/dist/workers/runner-worker/index.js:104-149`), a zeruje ją HMR modułu lub restart serwera.
2. **„Wymagane sekrety” nie łapie tej awarii, którą opisuje P1.**
   - Przy buildzie Astro domyślnie nie waliduje sekretów: `validateSecrets: false` (`astro/dist/core/config/schemas/defaults.js:52`), pętla pomija pola `access: "secret"` (`vite-plugin-env.js:106-108`). `optional: false` sam nie zatrzyma `astro build` w CI.
   - Nawet z `validateSecrets: true` build sprawdzałby sekrety z GitHub Actions, a scenariusz z pre-mortem to właśnie „sekrety tylko w GitHub, brak w Workers” (`context/foundation/infrastructure.md:67`, rejestr ryzyk :95, H/H). Walidacja przy buildzie sprawdza złe środowisko.
   - W runtime `optional: false` przy braku sekretu rzuca `EnvInvalidVariables` przy ewaluacji modułu `astro:env/server` (`astro/templates/env.mjs:24-35`). Middleware Astro łapie to, loguje `err.stack` i oddaje 500 (`astro/dist/core/middleware/astro-middleware.js:61-66`). Dostajemy głośną awarię, ale też 500 na każdej stronie, w tym publicznych, oraz ten sam wyjątek lokalnie przy starcie bez `.dev.vars` (w dev sekret pochodzi z wklejonego `loadedEnv`, `vite-plugin-env.js:82-83,152-153`). To łamie kontrakt „klient zwraca `null`, wywołujący obsługuje `null`” (`CLAUDE.md` „Auth flow”, `context/foundation/lessons.md:5-10`) i decyzję szablonu z commita `fbf1c8b` („fresh clone boots without hard-failing”).
   - Astro nie ma mechanizmu „wymagane tylko w produkcji” w `astro:env`; `import.meta.env.PROD/DEV` są podmieniane statycznie przy buildzie (`vite/dist/node/chunks/node.js:37149-37155`, potwierdzone w zbudowanym `kitchen-sink`), ale `optional` w schemacie to stała z configu.
3. **Rekomendacja badawcza: droga 1 (log), bez zmiany schematu.** Jedno miejsce wpięcia, `createClient` w `src/lib/supabase.ts:5-8`, pokrywa wszystkie 16 wywołań (middleware + 8 endpointów + 6 stron, tabela niżej). Bez flagi linia powtarzałaby się co najmniej raz na żądanie (middleware `src/middleware.ts:9`) i dwa razy na żądanie do `/api/*`.
4. **Test.** Żaden test nie dotyka ścieżki pustego klienta, a `vitest.config.ts` nie ma aliasu dla `astro:env/server` (jedyny alias to `@`, `vitest.config.ts:10-12`). `src/lib/supabase.ts` nie da się więc dziś zaimportować w teście unit. Logika „raz na izolat” musi siedzieć w module bez `astro:env` (np. funkcja w `src/lib/log.ts` albo czysta funkcja przyjmująca URL i klucz jako argumenty), żeby test unit mógł ją sprawdzić szpiegiem `console.error` (wzorzec z `test-plan.md` §6.1–6.2).

## Detailed Findings

### Skąd bierze się `null` i kto go dostaje

- `astro.config.mjs:23-24`: oba sekrety `envField.string({ context: "server", access: "secret", optional: true })`.
- `src/lib/supabase.ts:6-8`: `if (!SUPABASE_URL || !SUPABASE_KEY) return null;`. Brak logu.
- Wywołania `createClient` w `src/` (16, grep `createClient` w `src/`; wszystkie zwracają przy `null` ten sam tekst „Baza danych nie jest skonfigurowana.”, poza middleware i sign-out):

| # | Wywołanie | Gałąź `null` | Co robi | Osiągalna? |
|---|---|---|---|---|
| 1 | `src/middleware.ts:9` | `:14`, else `:22-24` | `locals.user = null`; trasa chroniona → `redirect("/auth/signin")` bez `?error=` (`:26-31`) | tak, każde żądanie |
| 2 | `src/pages/api/auth/signin.ts:23` | `:24-25` | `/auth/signin?error=…`, widoczne w formularzu | tak |
| 3 | `src/pages/api/auth/signup.ts:24` | `:25-26` | `/auth/signup?error=…` | tak |
| 4 | `src/pages/api/auth/signout.ts:6` | `:7` (bez else) | nic, potem `redirect("/")` `:12` | tak, po cichu |
| 5 | `src/pages/api/ingredients.ts:56` | `:57-58` | `/ingredients/new?error=…` | tak, ale cel jest chroniony → middleware przekierowuje na `/auth/signin`, komunikat ginie |
| 6–10 | `api/ingredients/delete.ts:31`, `rename.ts:31`, `api/substitutes/best.ts:19`, `delete.ts:28`, `update.ts:56` | linia niżej | `/ingredients?error=…` | jak #5, komunikat ginie |
| 11–16 | `src/pages/ingredients/{index:74,new:38,edit-ingredient:24,edit-substitute:27,delete-ingredient:32,delete-substitute:23}.astro` | linia niżej | `loadError` | **nie**: middleware przekierowuje `/ingredients*` wcześniej |

- `PROTECTED_ROUTES = ["/dashboard", "/ingredients"]` z `startsWith` (`src/middleware.ts:6,26`); `/api/*` nie jest chronione.
- Baner: `src/lib/config-status.ts:14,21` liczy `configured`/`missingConfigs` na poziomie modułu; `src/layouts/Layout.astro:4,23-36` renderuje go na każdej stronie z layoutem. Przy pustym kliencie użytkownik widzi go tylko na stronach publicznych (`/`, `/auth/*`), bo chronione przekierowują.
- Tylko trzy pliki importują `astro:env/server`: `src/lib/supabase.ts:3`, `src/lib/config-status.ts:1`, `src/middleware.ts:2`.

### Jak `astro:env` rozwiązuje sekrety (Astro 7.3.2, adapter 14.3.1)

- **Build (produkcja):** sekret to `export let KEY = _internalGetSecret("KEY")` z `getEnv` → `_getEnv(key)` (`vite-plugin-env.js:142-156`). `_getEnv` domyślnie czyta `process.env` (`astro/dist/env/runtime.js:4`), a `setGetEnv` podmienia go i przelicza eksporty (`runtime.js:5-8`, `templates/env.mjs:37-39`). Adapter woła `setGetEnv` raz przy starcie izolatu z `env` z `cloudflare:workers` (`@astrojs/cloudflare/dist/utils/handler.js:1,31`), nie per żądanie.
- **Dev:** `getEnv` dostaje wklejony JSON z `loadedEnv` (komentarz „In dev, we inline process.env”, `vite-plugin-env.js:82-83,152-153`); `.dev.vars` trafia do `process.env` przez `loadWranglerEnv` adaptera (`@astrojs/cloudflare/dist/utils/wrangler-config.js:23-39`, według raportu agenta, niesprawdzone przeze mnie).
- **Odczyt na poziomie modułu** (`config-status.ts`) widzi sekrety Workers w obecnym grafie chunków, bo Layout i middleware są importowane leniwie, już po `setGetEnv`. Dowód pochodzi z **nieaktualnego** `dist/` z 28.10 (raport agenta: `dist/server/entry.mjs:110`, `chunks/Layout_*.mjs:14-20`); układ chunków zależy od bundlera.
- **`optional: false` w runtime:** `_internalGetSecret` rzuca `createInvalidVariablesError` (`templates/env.mjs:24-35`, pusty string = brak `:26`); middleware Astro loguje `err.stack` i renderuje 500 (`astro-middleware.js:61-66`). Że każde kolejne żądanie w izolacie też dostaje 500 (moduł w stanie błędu), to wniosek z semantyki ES, niesprawdzony w workerd.

### Flaga modułowa w izolacie

- Produkcja: middleware i strony ładowane raz przez memo (`astro/dist/core/middleware/load.js:5-21`), `app` tworzony raz (`handler.js:32`). Flaga = „raz na izolat”, nie „raz na deploy”: przy wielu izolatach (lokacje, eviction) linia pojawi się raz w każdym. Dla alertu to wystarczy, bo każdy nowy izolat zostawi ślad.
- Dev: flagę zeruje HMR zmienionego modułu albo jego importera, zdarzenie `astro:middleware-updated` (`astro/dist/core/app/entrypoints/virtual/dev.js:37-39`) i restart Vite po zmianie `.dev.vars`/wranglera (raport agenta, `@cloudflare/vite-plugin/dist/index.mjs:80333-80357`).

### Konwencje logu, które zmiana musi zachować

- `src/lib/log.ts:1-15`: jedyne miejsce w `src/lib/` z `console.*`; prefiksy `[db]`, `[auth]`, `[form]`; nowy prefiks trzeba dopisać do nagłówka (tak zrobił fix nr 3, `context/archive/2026-11-29-observability-form-body-logging/plan.md:108`).
- Poziomy: `console.error` = system/infrastruktura zepsuta (brak sekretów w deployu to ta kategoria; audyt też mówi `console.error`, :118). Fałszywe error-y psują zaufanie do alertu (`context/archive/2026-11-27-observability-auth-error-logging/reviews/impl-review.md:34-54`).
- Wszystkie pola w tekście `Error`, `cause` jako kopia (`context/archive/2026-11-26-observability-db-error-logging/plan.md:60`). Nie logować wartości sekretów, tylko nazwy brakujących zmiennych.
- Żaden plik w `src/` nie ma dziś wzorca „raz na izolat” (grep `isolate|once per|warned|let logged` w `src/`: brak trafień). To nowy wzorzec.

### Testy

- `vitest.config.ts`: brak `setupFiles`, brak aliasu `astro:env`; projekty unit `:20-27`, services `:41-50`, http `:52-65`.
- Brak w `tests/` i `scripts/` jakiegokolwiek `vi.mock`, importu `@/lib/supabase`, `config-status` czy tekstu „nie jest skonfigurowana” (grep).
- Projekty http i smoke biegną na skonfigurowanym serwerze (`vitest.config.ts:62`, `scripts/smoke.mjs:3,5`; CI zawsze daje zmienne `ci.yml`), więc nie mogą sprawdzić pustego klienta bez osobnego serwera.
- Wcześniejsza decyzja: handlerów nie woła się w Vitest z powodu `astro:env` (`context/archive/2026-11-21-testing-validation-and-gates/research.md:121`); testy unit nie importują handlerów (`context/foundation/test-plan.md:138`).
- Wniosek: test unit może sprawdzić czystą funkcję (decyzja + flaga + linia logu) w module bez `astro:env`; samo wpięcie w `createClient` zostaje sprawdzone przeglądem i ręcznie (dev bez `.dev.vars`) albo przez alias `astro:env/server` w Vitest, co byłoby nowym wzorcem w projekcie.

## Code References

- `astro.config.mjs:23-24` — sekrety `optional: true`
- `src/lib/supabase.ts:5-8` — `createClient`, gałąź `null` bez logu (miejsce wpięcia)
- `src/middleware.ts:9,14-24,26-31` — każde żądanie woła `createClient`; `null` → anonim → przekierowanie bez `?error=`
- `src/lib/config-status.ts:14,21`, `src/layouts/Layout.astro:4,23-36` — baner „nie skonfigurowany”
- `src/lib/log.ts:1-15` — nagłówek: prefiksy, poziomy, zakaz danych użytkownika
- `vitest.config.ts:10-12` — jedyny alias `@`
- `node_modules/@astrojs/cloudflare/dist/utils/handler.js:1,31` — `setGetEnv` raz na izolat
- `node_modules/astro/dist/env/vite-plugin-env.js:82-83,106-108,142-156` — dev wkleja env; build nie waliduje sekretów; getter sekretów
- `node_modules/astro/templates/env.mjs:24-39` — `_internalGetSecret` rzuca przy wymaganym braku
- `node_modules/astro/dist/core/middleware/astro-middleware.js:61-66` — wyjątek → `logger.error(err.stack)` + 500
- `node_modules/astro/dist/core/config/schemas/defaults.js:52` — `validateSecrets: false`

## Architecture Insights

- `null` z `createClient` to kontrakt szablonu (commit `fbf1c8b`, `CLAUDE.md`, `lessons.md:5-10`, `test-plan.md:189`). Fix nr 2 celowo zostawił gałąź `supabase === null` bez zmian (`context/archive/2026-11-27-observability-auth-error-logging/plan.md:143`). Log dodany w `createClient` zachowuje ten kontrakt; `optional: false` by go zerwał.
- Wzorzec z fixów 1–3: logika „przeczytaj, zaloguj, zwróć” w `src/lib/`, linia budowana tylko w `log.ts`, test unit ze szpiegiem na `console.*` i dokładnym literałem linii.
- Wpięcie w `createClient` (a nie w middleware) pokrywa też endpointy `/api/*`, których middleware nie chroni.

## Historical Context (from prior changes)

- `context/audits/observability/2026-11-26_auth-writes-lookup.md:24,59,69,118,129` — P1 (high, `config`), przyczyna 4, propozycja dwóch dróg bez wyboru; `runtime_proof: not-run` (:10).
- `context/foundation/infrastructure.md:67,74,95` — pre-mortem przewidział dokładnie tę awarię; `wrangler-action` nie ustawia sekretów runtime. Uwaga: `infrastructure.md:61,91` mówi, że observability jest wyłączone, a `wrangler.jsonc` ma dziś `observability.enabled: true`, więc ten fragment jest nieaktualny (pozostała część pre-mortem nadal trafna).
- `context/archive/2026-11-27-observability-auth-error-logging/plan.md:53`, `plan-brief.md:34`, `change.md:29` — P1 odłożony jawnie do fixu nr 4.
- `context/archive/2026-11-29-observability-form-body-logging/plan.md:57` — fixy 4–6 poza zakresem.
- Żaden dokument nie wybrał drogi ani prefiksu/poziomu dla nowej linii.

## Related Research

- `context/archive/2026-11-29-observability-form-body-logging/research.md` — kolejność kroków w endpointach (klient `null` przed `locals.user`, :34).
- `context/archive/2026-11-21-testing-validation-and-gates/research.md:113,121` — `astro:env` poza buildem i dlaczego handlerów nie testuje się w Vitest.

## Open Questions

Do rozstrzygnięcia w `/10x-plan` (wybory, nie brak dowodów):

1. **Gdzie żyje flaga i linia:** funkcja w `log.ts` (np. `logMissingConfig(names)` z flagą modułową) czy czysta funkcja w nowym module wołana przez `createClient`. Jak test zeruje flagę między testami (`vi.resetModules()` + dynamiczny import albo eksportowany reset tylko do testów).
2. **Prefiks i treść:** np. `[config] Supabase client not created: missing SUPABASE_URL, SUPABASE_KEY`. Czy dodać ścieżkę pierwszego żądania (sam pathname, bez query, jak `[auth]`)? `createClient` dziś nie dostaje ścieżki.
3. **Czy test wpięcia przez alias `astro:env/server` w Vitest** jest wart nowego wzorca, czy wystarczy test czystej funkcji + ręczny przebieg dev bez `.dev.vars`.
4. **Poza zakresem, do odnotowania:** komunikat ginie na 6 endpointach danych (#5–10) i sign-out jest cichy; to fix nr 5 (statusy) albo osobny change. Kontrola po deployu (smoke na produkcji, `infrastructure.md:95`) też jest poza tym change'em.

Luki:
- Brak dowodu runtime z Workers Logs (jak wyświetla `Error`/`cause`); konwencja „pola w tekście” zostaje.
- Układ chunków (`config-status` po `setGetEnv`) potwierdzony tylko na nieaktualnym `dist/` z 28.10. Nie wpływa na rekomendację: `createClient` czyta `SUPABASE_URL`/`SUPABASE_KEY` przy każdym wywołaniu, a to żywe wiązania `let`, które `setGetEnv` przelicza (`templates/env.mjs:37-39`). Nie kopiuje ich do stałej modułu jak `config-status.ts`.
- Przy buildzie lokalny `.dev.vars` jest kopiowany do `dist/server/.dev.vars` (raport agenta, `@cloudflare/vite-plugin/dist/index.mjs:90195-90201`); nie sprawdzono, czy `wrangler deploy` go wysyła. Poza zakresem, warto sprawdzić osobno.
