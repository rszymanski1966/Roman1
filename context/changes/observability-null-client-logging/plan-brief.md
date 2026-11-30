# Log pustego klienta Supabase (P1) — Plan Brief

> Full plan: `context/changes/observability-null-client-logging/plan.md`
> Research: `context/changes/observability-null-client-logging/research.md`

## What & Why

Deploy bez sekretów Supabase w Workers wygląda dziś jak normalny ruch: wszyscy są anonimowi, chronione strony przekierowują na logowanie, a w Workers Logs nie ma ani jednej linii (audyt P1, high). Dodajemy jedną linię `console.error` z prefiksem `[config]`, raz na izolat, żeby taka awaria była widoczna i dała się złapać alertem.

## Starting Point

`createClient` w `src/lib/supabase.ts:6-8` zwraca po cichu `null`, gdy brakuje `SUPABASE_URL` lub `SUPABASE_KEY` (zmienne `optional: true`). Woła go 16 miejsc, w tym middleware przy każdym żądaniu. `src/lib/log.ts` to jedyny moduł logu, dziś bez stanu.

## Desired End State

Pierwsze wywołanie `createClient` w izolacie bez sekretów wypisuje dokładnie `[config] Supabase client not created: missing SUPABASE_URL, SUPABASE_KEY` (albo samą brakującą nazwę). Kolejne wywołania w tym izolacie nic nie wypisują. Aplikacja zachowuje się jak dziś (`null`, baner, przekierowania).

## Key Decisions Made

| Decision | Choice | Why (1 sentence) | Source |
| --- | --- | --- | --- |
| Droga zamknięcia P1 | Log, bez `optional: false` | Build nie waliduje sekretów, a sprawdzałby sekrety GitHub zamiast Workers; wymagane sekrety dawałyby 500 na każdej stronie i łamały kontrakt `null`. | Research |
| Miejsce wpięcia | `createClient` w `src/lib/supabase.ts` | Jedno miejsce obejmuje wszystkie 16 wywołań, także niechronione `/api/*`. | Research |
| Miejsce flagi „raz na izolat” | Funkcja `logMissingSupabaseConfig` w `log.ts` | Flaga i literał w module bez `astro:env`, więc test unit sprawdza oba. | Plan |
| Treść linii | Tylko nazwy brakujących zmiennych, `console.error`, prefiks `[config]` | To awaria całego deployu; ścieżka pierwszego żądania byłaby przypadkowa i wymagałaby zmiany 16 wywołań. | Plan |
| Sprawdzenie wpięcia | Test unit funkcji + ręczny przebieg dev | Bez nowego wzorca (alias `astro:env` w Vitest); zgodne z test-plan §6.1. | Plan |

## Scope

**In scope:**
- `logMissingSupabaseConfig` z flagą modułową i wpis `[config]` w nagłówku `src/lib/log.ts`
- Wywołanie w gałęzi `null` w `src/lib/supabase.ts`
- `tests/unit/config-logging.test.ts`
- Dopisek w CLAUDE.md („Auth flow”) i w `test-plan.md` §6.1

**Out of scope:**
- Zmiana `optional`/`validateSecrets` w `astro.config.mjs`
- Ścieżka żądania w linii, zmiana sygnatury `createClient`
- Alias `astro:env` w Vitest
- Ginący komunikat na 6 endpointach danych, cichy sign-out (fix nr 5 albo osobny change)
- Smoke na produkcji po deployu, `dist/server/.dev.vars`

## Architecture / Approach

`createClient` → przy braku zmiennych układa listę nazw (URL, KEY) → `logMissingSupabaseConfig(names)` w `log.ts` sprawdza flagę modułową; za pierwszym razem wypisuje `console.error(new Error("[config] …"))` i ustawia flagę → `createClient` zwraca `null` jak dotąd. Moduł jest ewaluowany raz na izolat, więc flaga = „raz na izolat”; każdy nowy izolat zapisze linię ponownie.

## Phases at a Glance

| Phase | What it delivers | Key risk |
| --- | --- | --- |
| 1. Linia `[config]` w log.ts (test-first) | Test unit (czerwony → zielony), funkcja z flagą, nagłówek `log.ts` | Flaga przecieka między testami bez `vi.resetModules()` |
| 2. Wpięcie w createClient i dokumentacja | Wywołanie w gałęzi `null`, CLAUDE.md, test-plan §6.1, ręczny dev | Ręczny test bez pełnego restartu dev i bez zmiany nazwy `.env` pokaże fałszywy wynik |

**Prerequisites:** lokalny `main` = `origin/main` (`615ba6e`); dev uruchamia użytkownik.
**Estimated effort:** jedna krótka sesja, 2 fazy.

## Open Risks & Assumptions

- Że izolat Workers obsługuje wiele żądań i bywa usuwany, to wiedza z dokumentacji Cloudflare, nie ze źródła. Przy wielu izolatach linia pojawi się raz w każdym, czyli tak, jak ma być.
- Jak Workers Logs wyświetla `Error` (bez dowodu z runtime); linia ma wszystko w tekście, bez `cause`.
- Usunięcie wywołania z `createClient` nie zaczerwieni CI (decyzja: brak aliasu `astro:env`).

## Success Criteria (Summary)

- Deploy bez sekretów zostawia w Workers Logs linię `[config] Supabase client not created: missing …` przy pierwszym żądaniu każdego izolatu.
- Deploy z sekretami nie zostawia żadnej linii `[config]` i działa jak dotąd.
- `npm run test:unit`, `npm run lint` i `npm run lint:db-access` są zielone.
