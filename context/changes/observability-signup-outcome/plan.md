# Wynik rejestracji z odpowiedzi `signUp` (A6) Implementation Plan

## Overview

Endpoint rejestracji wybiera cel przekierowania na podstawie odpowiedzi `signUp`, a nie `import.meta.env.DEV`. Gdy jest sesja, kieruje na `/`. Gdy jest user bez sesji, kieruje na `/auth/confirm-email` z jedną neutralną treścią. Gdy nie ma ani usera, ani sesji, zostawia jedną linię `[auth]` (error) i wraca na formularz z `?error=`. Naprawia to audyt `context/audits/observability/2026-11-26_auth-writes-lookup.md` §5 Auth A6 (:83). Dziś na produkcji każda udana rejestracja kończy się komunikatem „Sprawdź swoją skrzynkę”, choć żaden mail nie wychodzi, a użytkownik jest już zalogowany.

## Current State Analysis

Na podstawie `context/changes/observability-signup-outcome/research.md`:

- `src/pages/api/auth/signup.ts:28` czyta z `signUp` tylko `error` i bez błędu zawsze przekierowuje na `/auth/confirm-email` (:35).
- `src/pages/auth/confirm-email.astro:4` ustala `isAutoConfirmed` z `import.meta.env.DEV` i ma dwie treści (:6-18). Na produkcji (`DEV` = false, „Confirm email” wyłączone: `context/deployment/deploy-plan.md:99`, `:125`) pokazuje „📧 Sprawdź swoją skrzynkę… Wysłaliśmy link”.
- `signUp` (auth-js 2.116.0, `node_modules/@supabase/auth-js/src/GoTrueClient.ts:874-881`, `:1083-1096`) bez błędu daje:
  - `data.session` → sesja zapisana, `SIGNED_IN` wyemitowany, a `@supabase/ssr` woła `setAll` przed powrotem (`ssr/src/createServerClient.ts:187-210`), więc ciasteczka sesji trafiają do odpowiedzi 302;
  - user bez sesji → Confirm email włączone, nowy adres;
  - „obfuscated/fake user” bez sesji → Confirm email włączone, istniejący adres (rozróżnienie przez `identities: []` nie jest potwierdzone lokalnie).
- Istniejący e-mail przy wyłączonych potwierdzeniach to błąd. Ta gałąź już działa przez `reportAuthError` (`src/lib/auth.ts:26-27`).
- Na ścieżce sukcesu nic się nie loguje. `log.ts` nie ma helpera `[auth]` bez `AuthError` (`logAuthExpected` :146 wymaga błędu; `logInvariant` :65 ma prefiks `[db]`).
- Testy przytrzymują tylko przekierowanie. Smoke oczekuje `302 /auth/confirm-email` (`scripts/smoke.mjs:156-160`, `:638-647`) i porównuje prefiksem (`:917`). Żaden test nie sprawdza udanej rejestracji ani treści strony.

## Desired End State

- Po `POST /api/auth/signup` bez błędu `signUp`:
  - gdy jest sesja → `302 /` z ciasteczkami sesji (użytkownik od razu zalogowany, `/dashboard` → 200 bez logowania);
  - gdy jest user bez sesji → `302 /auth/confirm-email`;
  - gdy nie ma usera ani sesji → jedna linia `console.error` `[auth] signUp broken invariant: no user and no session path=/api/auth/signup` i `302 /auth/signup?error=` z „Nie udało się utworzyć konta. Spróbuj ponownie.”.
- `/auth/confirm-email` ma jedną treść, niezależną od `DEV`: nagłówek „Sprawdź swoją skrzynkę”, opis „Jeśli to nowe konto, wysłaliśmy link potwierdzający na Twój adres e-mail. Kliknij go, aby aktywować konto. Jeśli konto z tym adresem już istnieje, nowego linku nie wyślemy — zaloguj się.”, link „Przejdź do logowania” na `/auth/signin`.
- Żadna linia logu nie zawiera e-maila ani hasła.
- Weryfikacja: `npm run test:unit` (nowy plik), `npm run test:http` (nowy plik), `npm run smoke` (zmienione kroki rejestracji i nowy krok `/dashboard`).

### Key Discoveries:

- Wzorzec testu: prawdziwy supabase-js `signUp` z podstawionym `global.fetch` i storage w pamięci (`tests/unit/auth-error-logging.test.ts:513-551`, nagłówek :20-24). Test-plan §6.1 (:134) dopuszcza go tylko dla `readUser`/`reportAuthError`, więc trzeba ten wyjątek rozszerzyć.
- `auth.ts` to jedyne miejsce, które zamienia wynik GoTrue na rodzaj, log i komunikat (`src/lib/auth.ts:1-3`). `FALLBACK_MESSAGES.signUp` (:36-39) ma już potrzebny komunikat.
- Limit `sign_in_sign_ups` = 30 na 5 min, a pełny przebieg robi ok. 29 rejestracji i logowań (`context/foundation/test-plan.md:119`, `:241`). Nowe testy nie dokładają żadnej rejestracji ani logowania: test HTTP pobiera stronę anonimowo, a nowy krok smoke to GET `/dashboard` (`getUser`, poza tym limitem).
- Smoke dopasowuje `location` prefiksem (`scripts/smoke.mjs:917`), a sam `"/"` przepuści każdą ścieżkę. Potrzebne `locationExcludes: "/auth/"`, które matcher już obsługuje (:919).

## What We're NOT Doing

- Trasa `/auth/callback` (wymiana kodu PKCE z linku potwierdzającego), SMTP i włączenie „Confirm email” na produkcji to osobny change przed dopuszczeniem obcych użytkowników (`deploy-plan.md:104`).
- Rozróżnianie „fałszywego usera” po `user.identities`. Oba wyniki bez sesji dostają tę samą neutralną treść i nie są logowane (decyzja: bez wyliczania kont, bez niepotwierdzonej heurystyki).
- Log zwykłych sukcesów (sesja, mail wysłany) i ponownych rejestracji, zgodnie z regułą fixu nr 2: oczekiwane wyniki nie logują.
- Restyl `confirm-email.astro` (literały kolorów, `lint:ui`, kitchen-sink). Strony `/auth/*` są poza kontraktem UI i ten change zmienia tylko treść.
- Przekierowanie zalogowanych z `/auth/*` w middleware.
- L3 (jeden klient na żądanie) i pozostałe pozycje §6 pkt 6 audytu.

## Implementation Approach

Klasyfikację wyniku przenosimy do czystej funkcji w `src/lib/auth.ts`, obok `reportAuthError`. Jest testowalna w projekcie `unit` z prawdziwym supabase-js. Endpoint tylko zamienia jej wynik na przekierowanie. Obie fazy idą test-first: faza 1 zaczyna od czerwonego testu unit (funkcji jeszcze nie ma), faza 2 od czerwonego testu HTTP treści strony (w dev dziś widać „Rejestracja zakończona”). Przekierowanie endpointu na stosie przytrzymuje smoke, które i tak rejestruje konta, więc limit logowań się nie zmienia.

## Critical Implementation Details

- **Edycja przy działającym dev**: `Edit` pliku w `src/pages/` przy działającym `npm run dev` potrafi go zabić (ENOENT `*.tmp.*`). Zapis w miejscu, a przed `npm run build` trzeba zatrzymać dev.
- **CLAUDE.md ma niecommitowane zmiany toolkitu**: jeśli faza 2 dotknie CLAUDE.md, do commitu idą tylko jej hunki.

## Phase 1: Wynik `signUp` w `src/lib/auth.ts` i log anomalii

### Overview

Czysta funkcja mapuje `{ user, session }` z `signUp` na cel przekierowania albo polski komunikat. Nowy helper `log.ts` zapisuje jedyną anomalię. Najpierw czerwony test unit.

### Changes Required:

#### 1. Test kontraktu (najpierw, czerwony)

**File**: `tests/unit/signup-outcome.test.ts` (nowy)

**Intent**: Przypina mapowanie wyniku `signUp` i log anomalii na odpowiedziach GoTrue parsowanych przez prawdziwy auth-js, wzorem `tests/unit/auth-error-logging.test.ts` (podstawiony `global.fetch` dla `POST /auth/v1/signup`, `auth.storage` w pamięci, szpiedzy `console.*`). Nagłówek pliku nazywa ryzyko (audyt A6), wyrocznię (ten plan, Desired End State) i to, że kształty odpowiedzi dla „Confirm email włączone” opierają się na dokumentacji auth-js (`GoTrueClient.ts:874-881`), bez potwierdzenia na stosie.

**Contract**: Cztery przypadki. Oczekiwania to literały, nie wartości budowane przez testowany kod:
- 200 z tokenami i `user` → `{ location: "/" }`, zero wywołań konsoli;
- 200 z samym userem (`identities` niepuste) → `{ location: "/auth/confirm-email" }`, zero wywołań konsoli;
- 200 z userem z `identities: []` → `{ location: "/auth/confirm-email" }`, zero wywołań konsoli;
- 200 z `{}` → `{ error: "Nie udało się utworzyć konta. Spróbuj ponownie." }`, dokładnie jedno `console.error` z komunikatem `[auth] signUp broken invariant: no user and no session path=/api/auth/signup`, zero `console.warn`.

We wszystkich przypadkach e-mail i hasło z fixture'a nie występują w żadnym wywołaniu konsoli. Każde inne wywołanie konsoli oblewa test.

#### 2. Helper logu

**File**: `src/lib/log.ts`

**Intent**: Linia błędu dla złamanego niezmiennika odpowiedzi GoTrue, z prefiksem `[auth]` i bez `AuthError`, analogicznie do `logInvariant`. Aktualizacja komentarza nagłówka (Levels).

**Contract**: `logAuthInvariant(step: AuthStep, reason: string, path: string): void` → `console.error(new Error("[auth] <step> broken invariant: <reason> path=<path>"))`. Nigdy dane użytkownika.

#### 3. Klasyfikacja wyniku

**File**: `src/lib/auth.ts`

**Intent**: Funkcja, którą endpoint woła po `signUp` bez błędu. Zamienia wynik na cel przekierowania; anomalię loguje i zamienia na `FALLBACK_MESSAGES.signUp`. Komentarz nagłówka pliku dostaje jedną linię o tym wyniku.

**Contract**: `signUpOutcome(data: { user: User | null; session: Session | null }, path: string): { location: "/" | "/auth/confirm-email" } | { error: string }`. Kolejność: `session` → `/`; `user` → `/auth/confirm-email`; inaczej `logAuthInvariant("signUp", "no user and no session", path)` i `{ error }`.

### Success Criteria:

#### Automated Verification:

- Nowy test unit jest czerwony przed implementacją (brak `signUpOutcome`)
- Nowy test unit zielony: `npx vitest run --project unit tests/unit/signup-outcome.test.ts`
- Cały projekt unit zielony: `npm run test:unit`
- Lint przechodzi: `npm run lint`

**Implementation Note**: Po zielonej automatyce przejdź do fazy 2. Faza nie ma kroków ręcznych.

---

## Phase 2: Endpoint, strona i kontrakty

### Overview

Endpoint używa `signUpOutcome`. Strona traci gałąź `DEV`. Smoke przytrzymuje nowe przekierowanie i to, że po rejestracji jest sesja. Dokumentacja rozszerza wyjątek testowy. Najpierw czerwony test HTTP treści strony.

### Changes Required:

#### 1. Test treści strony (najpierw, czerwony)

**File**: `tests/http/confirm-email.test.ts` (nowy)

**Intent**: Anonimowy GET `/auth/confirm-email` w dev pokazuje neutralną treść, a nie „Rejestracja zakończona”. Dziś w dev (`DEV` = true) test jest czerwony. Nie wysyła żadnego zapytania do GoTrue o rejestrację ani logowanie (nagłówek pliku to mówi, test-plan §6.6).

**Contract**: status 200. Odkodowana treść (`decodeHtml` z `tests/http/client.ts`) zawiera literały „Sprawdź swoją skrzynkę” i „Jeśli konto z tym adresem już istnieje, nowego linku nie wyślemy” oraz link na `/auth/signin`, a nie zawiera „Rejestracja zakończona”.

#### 2. Endpoint

**File**: `src/pages/api/auth/signup.ts`

**Intent**: Bierze `data` z `signUp` i przekierowuje według `signUpOutcome(data, ROUTE)`: `location` albo `FORM_PAGE?error=<encodeURIComponent(error)>`. Gałąź błędu `signUp` bez zmian.

**Contract**: odpowiedzi `302 /`, `302 /auth/confirm-email`, `302 /auth/signup?error=…`.

#### 3. Strona

**File**: `src/pages/auth/confirm-email.astro`

**Intent**: Usunięcie `isAutoConfirmed` i treści „✅ Rejestracja zakończona”. Zostaje jedna treść z Desired End State (emoji 📧). Klasy CSS bez zmian.

**Contract**: brak logiki we frontmatterze poza `Layout`; teksty jak w Desired End State.

#### 4. Smoke

**File**: `scripts/smoke.mjs`

**Intent**: Oba kroki rejestracji (:156-160, :638-647) oczekują `{ status: 302, location: "/", locationExcludes: "/auth/" }`. Po „signup creates account” dochodzi nowy krok „dashboard renders right after signup” (GET `/dashboard` → 200), który dowodzi, że ciasteczka z `signUp` trafiły do odpowiedzi. Pozostałe kroki bez zmian.

**Contract**: liczba rejestracji i logowań smoke bez zmian.

#### 5. Dokumentacja

**File**: `context/foundation/test-plan.md`, `CLAUDE.md`

**Intent**:
- W test-plan §6.1 (:134) wyjątek „kontrakt logowania auth” obejmuje też `signUpOutcome` (wynik `signUp` bez błędu), z plikiem referencyjnym `tests/unit/signup-outcome.test.ts`. Notatka: na stosie kształt „sesja” potwierdza smoke, a kształty „bez sesji” opierają się na dokumentacji auth-js.
- W CLAUDE.md, w „Auth flow”, punkt „API endpoints” dostaje jedno zdanie: rejestracja kieruje według `signUpOutcome` (sesja → `/`, bez sesji → `/auth/confirm-email`).

**Contract**: tylko te dwa miejsca. W CLAUDE.md commitowane są wyłącznie hunki tej fazy.

### Success Criteria:

#### Automated Verification:

- Nowy test HTTP jest czerwony przed zmianą strony (przy działającym `npm run dev`)
- Nowy test HTTP zielony: `npx vitest run --project http tests/http/confirm-email.test.ts`
- Cały projekt http zielony: `npm run test:http`
- Smoke zielony z nowymi krokami: `BASE_URL=http://localhost:4321 npm run smoke`
- Unit i lint: `npm run test:unit`, `npm run lint`, `npm run lint:ui`
- Build przechodzi (przy zatrzymanym dev): `npm run build`

#### Manual Verification:

- Rejestracja nowym kontem w przeglądarce (lokalnie) kończy się na `/` jako zalogowany, bez strony „Sprawdź skrzynkę”
- Ręczne wejście na `/auth/confirm-email` pokazuje neutralną treść z linkiem do logowania

**Implementation Note**: Po zielonej automatyce zatrzymaj się na ręczne potwierdzenie przez człowieka.

---

## Testing Strategy

### Unit Tests:

- `tests/unit/signup-outcome.test.ts`: 4 kształty odpowiedzi GoTrue przez prawdziwy auth-js, poziom i liczba linii logu, brak e-maila i hasła w konsoli.

### Integration Tests:

- `tests/http/confirm-email.test.ts`: treść strony w dev (bez GoTrue).
- `scripts/smoke.mjs`: przekierowanie rejestracji na `/` (z wykluczeniem `/auth/`) dla dwóch kont i `/dashboard` 200 zaraz po rejestracji, w CI na lokalnym stosie.

### Manual Testing Steps:

1. Lokalnie: rejestracja w przeglądarce → `/`, zalogowany.
2. Lokalnie: `/auth/confirm-email` → neutralna treść.
3. Po merge i deployu (poza Progress): smoke na produkcji albo rejestracja testowym adresem → `/`, zalogowany.

## Performance Considerations

Brak. Żadnych nowych zapytań.

## Migration Notes

Brak zmian w bazie. Zmienia się kontrakt endpointu (cel 302), który przytrzymuje smoke.

## References

- Research: `context/changes/observability-signup-outcome/research.md`
- Audyt: `context/audits/observability/2026-11-26_auth-writes-lookup.md` (A6 :83, §6 :131)
- Wzorzec testu: `tests/unit/auth-error-logging.test.ts:513-551`
- Poprzedni change auth: `context/archive/2026-11-27-observability-auth-error-logging/plan.md`

## Progress

> Convention: `- [ ]` pending, `- [x]` done. Append ` — <commit sha>` when a step lands. Do not rename step titles. See `references/progress-format.md`.

### Phase 1: Wynik `signUp` w `src/lib/auth.ts` i log anomalii

#### Automated

- [x] 1.1 Nowy test unit jest czerwony przed implementacją (brak `signUpOutcome`) — d0ae6cd
- [x] 1.2 Nowy test unit zielony: `npx vitest run --project unit tests/unit/signup-outcome.test.ts` — d0ae6cd
- [x] 1.3 Cały projekt unit zielony: `npm run test:unit` — d0ae6cd
- [x] 1.4 Lint przechodzi: `npm run lint` — d0ae6cd

### Phase 2: Endpoint, strona i kontrakty

#### Automated

- [x] 2.1 Nowy test HTTP jest czerwony przed zmianą strony (przy działającym `npm run dev`) — 63361d8
- [x] 2.2 Nowy test HTTP zielony: `npx vitest run --project http tests/http/confirm-email.test.ts` — 63361d8
- [x] 2.3 Cały projekt http zielony: `npm run test:http` — 63361d8
- [x] 2.4 Smoke zielony z nowymi krokami: `BASE_URL=http://localhost:4321 npm run smoke` — 63361d8
- [x] 2.5 Unit i lint: `npm run test:unit`, `npm run lint`, `npm run lint:ui` — 63361d8
- [x] 2.6 Build przechodzi (przy zatrzymanym dev): `npm run build` — 63361d8

#### Manual

- [x] 2.7 Rejestracja nowym kontem w przeglądarce (lokalnie) kończy się na `/` jako zalogowany, bez strony „Sprawdź skrzynkę” — 63361d8
- [x] 2.8 Ręczne wejście na `/auth/confirm-email` pokazuje neutralną treść z linkiem do logowania — 63361d8
