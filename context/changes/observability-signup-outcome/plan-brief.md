# Wynik rejestracji z odpowiedzi `signUp` (A6) — Plan Brief

> Full plan: `context/changes/observability-signup-outcome/plan.md`
> Research: `context/changes/observability-signup-outcome/research.md`

## What & Why

Strona po rejestracji wybiera treść według `import.meta.env.DEV`, a nie według tego, co zwrócił `signUp`. Na produkcji „Confirm email” jest wyłączone, więc każda udana rejestracja kończy się komunikatem „📧 Sprawdź swoją skrzynkę… wysłaliśmy link”, choć żaden mail nie wychodzi, a użytkownik jest już zalogowany. Nic się przy tym nie loguje (audyt observability A6).

## Starting Point

`src/pages/api/auth/signup.ts:28` odrzuca `data` z `signUp` i zawsze przekierowuje na `/auth/confirm-email`. `confirm-email.astro:4` ma dwie treści przełączane przez `DEV`. Smoke przytrzymuje tylko to przekierowanie (prefiksem); żaden test nie sprawdza udanej rejestracji ani treści strony.

## Desired End State

Rejestracja z sesją kończy się na `/`, z użytkownikiem zalogowanym. Rejestracja bez sesji (gdy kiedyś włączymy potwierdzenia) kończy się na `/auth/confirm-email` z jedną neutralną treścią, która nie zdradza, czy konto już istnieje. Odpowiedź bez usera i bez sesji zostawia jedną linię `[auth] … broken invariant` i wraca na formularz z polskim komunikatem.

## Key Decisions Made

| Decision | Choice | Why (1 sentence) | Source |
| --- | --- | --- | --- |
| Cel przy sesji | `302 /`, jak po logowaniu | Użytkownik jest już zalogowany; strona nie musi zgadywać stanu | Plan |
| Wynik bez sesji | Jedna neutralna treść dla nowego i istniejącego adresu | Zgodne z obfuskacją GoTrue i niezależne od niepotwierdzonego `identities: []` | Plan |
| Log | Tylko anomalia (brak usera i sesji) → `console.error` | Reguła fixu nr 2: oczekiwane wyniki nie logują | Plan |
| Zakres | Tylko endpoint, strona i log; `/auth/callback`, SMTP i włączenie potwierdzeń osobno | Naprawia to, co dziś jest błędne na produkcji, bez dużego przepływu PKCE | Plan |
| Gdzie klasyfikacja | Czysta `signUpOutcome` w `src/lib/auth.ts` | `auth.ts` to jedyne miejsce mapowania wyników GoTrue; testowalne w `unit` | Research |
| Kształt sesji po `signUp` | Ciasteczka ustawiane przed powrotem z `signUp` | `GoTrueClient.ts:1091-1094`, `ssr/createServerClient.ts:187-210` | Research |
| Testy a limit logowań | Bez nowej rejestracji w testach; przekierowanie przytrzymuje smoke | Pełny przebieg ma ok. 29 z 30 rejestracji i logowań na 5 min | Plan |

## Scope

**In scope:**
- `signUpOutcome` + `logAuthInvariant` z testem unit (4 kształty odpowiedzi)
- `signup.ts` według wyniku; `confirm-email.astro` bez `DEV`, jedna treść
- Test HTTP treści strony; smoke: rejestracja → `/` (z `locationExcludes: "/auth/"`), `/dashboard` 200 zaraz po rejestracji
- test-plan §6.1 (wyjątek testowy) i jedno zdanie w CLAUDE.md „Auth flow”

**Out of scope:**
- `/auth/callback` (PKCE), SMTP, włączenie „Confirm email”
- Rozróżnianie istniejącego adresu po `identities`; log zwykłych sukcesów
- Restyl stron `/auth/*`, przekierowanie zalogowanych z `/auth/*`
- L3 i pozostałe pozycje §6 pkt 6 audytu

## Architecture / Approach

`signup.ts` → `supabase.auth.signUp` → przy błędzie `reportAuthError` (bez zmian), bez błędu `signUpOutcome(data, ROUTE)` → `{ location }` albo `{ error }` (po `logAuthInvariant`) → przekierowanie. Strona `/auth/confirm-email` jest statyczna i ma jedną treść.

## Phases at a Glance

| Phase | What it delivers | Key risk |
| --- | --- | --- |
| 1. Wynik `signUp` w `auth.ts` i log anomalii | `signUpOutcome`, `logAuthInvariant`, test unit (najpierw czerwony) | Kształty „bez sesji” z dokumentacji auth-js, bez potwierdzenia na stosie |
| 2. Endpoint, strona i kontrakty | `signup.ts`, `confirm-email.astro`, test HTTP (najpierw czerwony), smoke, docs | Smoke prefiksem: bez `locationExcludes` krok `"/"` przepuści wszystko |

**Prerequisites:** lokalny stos Supabase (`npx supabase start`) i `npm run dev` dla fazy 2.
**Estimated effort:** ~1 sesja, 2 fazy.

## Open Risks & Assumptions

- Gałęzie „bez sesji” są dziś martwe na produkcji (potwierdzenia wyłączone); ich kształt odpowiedzi przypina tylko test unit z dokumentacji auth-js.
- Po włączeniu „Confirm email” link z maila nadal nie zadziała bez trasy wymiany kodu PKCE — to osobny change.

## Success Criteria (Summary)

- Nowy użytkownik na produkcji po rejestracji ląduje w aplikacji zalogowany, bez fałszywego „sprawdź skrzynkę”.
- Odpowiedź GoTrue bez usera i sesji jest widoczna w Workers Logs jedną linią `[auth]`, bez e-maila.
- Smoke w CI dowodzi przekierowania na `/` i sesji zaraz po rejestracji.
