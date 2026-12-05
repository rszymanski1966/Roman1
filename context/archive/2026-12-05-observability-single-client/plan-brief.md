# Jeden klient Supabase na żądanie — Plan Brief

> Full plan: `context/changes/observability-single-client/plan.md`
> Frame brief: `context/changes/observability-single-client/frame.md`

## What & Why

> **The actual problem to plan around is**: na chronionej trasie zapytania o dane idą innym klientem niż ten, którym
> middleware ustalił tożsamość, i nic nie sprawdza, że to ta sama tożsamość — więc każda utrata sesji w kliencie
> strony kończy się pustym stanem z 200 (lub skasowaniem świeżych ciasteczek), a jedynym śladem jest surowa linia
> biblioteki bez ścieżki.

Plan usuwa drugiego klienta (przyczyna znanych ścieżek) i zamienia każdą pozostałą utratę sesji w widoczny błąd z logiem.

## Starting Point

16 miejsc tworzy klienta Supabase z nagłówka `Cookie` żądania: middleware (tożsamość) oraz 6 stron, 6 endpointów
danych i 3 endpointy auth (drugi klient). Przy wygasłym tokenie sesja jest odświeżana dwa razy; gdy drugi raz się nie
uda, zapytanie idzie jako anon i RLS zwraca 0 wierszy. Frame: mechanizm WEAK (rzadki), brak wykrywania STRONG.

## Desired End State

Klienta tworzy tylko `src/lib/supabase.ts`, woła go tylko middleware; strony i endpointy biorą `locals.supabase`, a
`lint:db-access` pilnuje tego w CI. Wygasły token = jeden refresh i jedno ważne ciasteczko. Gdy zalogowane żądanie
miałoby zapytać bez sesji, użytkownik widzi błąd (503 / `?error=`) zamiast fałszywie pustej listy, a w logach jest jedna
linia `[auth] getSession broken invariant: query without session path=…`.

## Key Decisions Made

| Decision | Choice | Why (1 sentence) | Source |
| --- | --- | --- | --- |
| Problem do rozwiązania | Rozjazd dwóch klientów + brak wykrywania, nie „częsty błąd” | Mechanizm rzadki i niewidziany, luka wykrywania pewna | Frame |
| Zapytanie bez sesji po ustaleniu użytkownika | Zablokuj i zaloguj (błąd PostgREST → `fail()` → 503/`?error=`, jedna linia `[auth]`) | Pusta lista z 200 przestaje być możliwa niezależnie od przyczyny | Plan |
| Ochrona przed regresją | Reguła (d) w `lint:db-access`: import z `@/lib/supabase` tylko w middleware | Drugi klient psuje CI zamiast cicho wrócić | Plan |
| Endpointy auth | Wszystkie 15 miejsc na `locals.supabase` | Jedna reguła bez wyjątków; signout bez podwójnego refreshu | Plan |
| Test HTTP | Przypadek z wygasłym `expires_at` na kopii istniejącej sesji | Jedyny dowód na prawdziwym GoTrue; bez nowego logowania (limit 30/5 min) | Plan |
| Miejsce testu błędu | Unit z prawdziwym `@supabase/ssr` i podstawionym `fetch` | GoTrue nie da się podstawić w HTTP; 429 daje deterministyczny czerwony test | Research |
| Kształt modułu | `authenticateRequest` w `supabase.ts` bez importów Astro | Testowalne w `unit`, reguła (b) zostaje | Research |

## Scope

**In scope:**
- `authenticateRequest` w `src/lib/supabase.ts`, `locals.supabase`, middleware, 15 miejsc
- Czerwony → zielony unit test L3, przypadek HTTP z wygasłą sesją
- Reguła (d) w `scripts/db-access.mjs` + test; blokada zapytania bez sesji + `AuthStep "getSession"`
- CLAUDE.md (Auth flow, Key conventions, Commands), test-plan §6.1/§6.2/§6.4

**Out of scope:**
- `config.toml`, ustawienia produkcji, czas ponowień refreshu, linia biblioteki `_emitInitialSession`
- W2, L4, L2, W4, `/auth/callback` + SMTP; Playwright
- Edge case chunków ciasteczka przy wylogowaniu po refreshu

## Architecture / Approach

Middleware → `authenticateRequest(config z astro:env, { headers, pathname }, cookies)` → jeden klient `@supabase/ssr`
→ `readUser` → `{ supabase, user, outage }` → `locals`. Strony/endpointy → `locals.supabase` → serwisy. Klient ma
owinięty `fetch`: po ustaleniu użytkownika żądanie `/rest/v1/` bez sesji nie wychodzi, wraca 401 `session_lost`, które
serwisy już obsługują (`logDbError` + `fail()` → `markLoadFailure` 503 / `?error=`).

## Phases at a Glance

| Phase | What it delivers | Key risk |
| --- | --- | --- |
| 1. Jeden klient na żądanie | Czerwony→zielony test L3, `locals.supabase`, 15 miejsc, przypadek HTTP | Ścieżki auth na wspólnym kliencie; edycja stron przy działającym dev |
| 2. Guard i wykrywanie | Reguła (d), blokada zapytania bez sesji + log | Fałszywe alarmy (anon, klucz `sb_publishable_`) — pokryte testami (b)–(d) |
| 3. Dokumentacja | CLAUDE.md, test-plan §6 | Commit hunków obok niecommitowanego bloku toolkitu |

**Prerequisites:** lokalny stos Supabase (`npx supabase start`), `npm run dev` dla `test:http` i smoke.
**Estimated effort:** ~2 sesje, 3 fazy.

## Open Risks & Assumptions

- Pewność frame'a MEDIUM: łańcuch L3 odtwarzany tylko stubem; zachowanie GoTrue w oknie reuse i ustawienia produkcji nieweryfikowalne w repo.
- Blokada zależy od kształtu nagłówka `Authorization` w supabase-js 2.116 (przypięte testem (b)–(d)); aktualizacja biblioteki może go zmienić.
- Przypadek HTTP przechodzi też dziś — chroni ścieżkę szczęśliwą, nie jest dowodem błędu.

## Success Criteria (Summary)

- Test L3 był czerwony przy dwóch klientach i jest zielony przy jednym; pełne `npm test`, `test:http`, smoke zielone.
- Zalogowany użytkownik nigdy nie dostaje fałszywie pustej listy z 200: dostaje błąd i zostaje linia `[auth]` ze ścieżką.
- Nowa strona z własnym klientem nie przejdzie `lint:db-access` w CI.
