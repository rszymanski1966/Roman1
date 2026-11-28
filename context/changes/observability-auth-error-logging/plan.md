# Logowanie błędów auth (middleware, sign-in, sign-up, sign-out): plan implementacji

## Overview

Fix nr 2 z audytu observability (`context/audits/observability/2026-11-26_auth-writes-lookup.md` §6). Middleware i trzy endpointy auth czytają `error` z GoTrue zamiast samego `data`. Wspólny moduł `src/lib/auth.ts` klasyfikuje błąd (awaria, limit, martwa sesja, oczekiwany błąd użytkownika), loguje przez `src/lib/log.ts` z przedrostkiem `[auth]` i zwraca polski komunikat. Awaria GoTrue przestaje wyglądać jak ruch anonimowy: zostawia linię `console.error`, a zalogowany użytkownik na chronionej trasie widzi „Usługa logowania jest chwilowo niedostępna”. Zamyka A1, A2, A3, A4, A5, A7 i follow-up F7 (`context/archive/2026-11-26-observability-db-error-logging/follow-ups/review-fixes.md`).

## Current State Analysis

Podstawa: audyt (§2, §4 przyczyna 2, §5 Auth), kod i auth-js 2.116.0 / `@supabase/ssr` 0.12.7 w `node_modules` (sprawdzone 2026-11-27).

- `src/middleware.ts:10-13` bierze z `getUser()` tylko `data.user`. Awaria (status 0, 5xx), martwa sesja i brak sesji dają to samo `user = null`, a chroniona trasa przekierowuje bez słowa na `/auth/signin` (`:18-21`).
- `src/pages/api/auth/signin.ts:30-32` i `signup.ts:30-32` wstawiają `error.message` z GoTrue prosto do `?error=`: angielski tekst („Invalid login credentials”), przy awarii „HTTP 503” albo „TypeError: fetch failed”. `signout.ts:7` ignoruje wynik `signOut()`. Żadna z tych ścieżek nic nie loguje.
- Jedyne `console.*` w auth to `console.warn` dla ciała, które nie jest formularzem (`signin.ts:15-16`, `signup.ts:15-16`), z komentarzem „no logger in the app yet” — nieaktualnym od `src/lib/log.ts` (F7).
- Taksonomia auth-js (`node_modules/@supabase/auth-js/dist/module/lib/fetch.js`, `lib/errors.js`, `GoTrueClient.js`):
  - odrzucony `fetch` → `AuthRetryableFetchError`, `status` 0 (`fetch.js:112-121`); 500–504 i 520–530 → `AuthRetryableFetchError` z tym statusem i **bez `code`** (`fetch.js:22-44`); ciało nie-JSON przy innym statusie → `AuthUnknownError` bez statusu (`fetch.js:39`);
  - 4xx z JSON → `AuthApiError(status, code)` (`fetch.js:46-78`), w tym 429 `over_request_rate_limit` / `over_email_send_rate_limit` i 400 `invalid_credentials`; `weak_password` → `AuthWeakPasswordError`; `session_not_found` → `AuthSessionMissingError` ze statusem 400;
  - `getUser()` bez sesji zwraca `AuthSessionMissingError` (status 400) bez zapytania do GoTrue (`GoTrueClient.js:2706`) — każde anonimowe żądanie;
  - martwa sesja przy odświeżeniu (`refresh_token_not_found`, `refresh_token_already_used`, `session_expired`) → `AuthApiError` z kodem, ciasteczka czyszczone; 403 `bad_jwt`/`user_not_found` z `/user` → `AuthApiError` bez czyszczenia (`GoTrueClient.js:2715-2722`);
  - odświeżenie tokenu jest ponawiane z backoffem 200, 400 … ms, łącznie do ok. 30 s (`GoTrueClient.js:4022-4037`); `/user`, sign-in, sign-up i `/logout` nie są ponawiane;
  - `signOut()`: awaria przy wczytaniu sesji → błąd i **ciasteczka zostają** (`:3426-3428`); `/logout` z 5xx/0 → ciasteczka usunięte lokalnie, błąd zwrócony (`:3434-3441`); 401/403/404 → sukces;
  - auth-js i `@supabase/ssr` nie piszą do konsoli przy `/user`, sign-in, sign-up, `/logout` i anonimowym braku sesji (poza zepsutym ciasteczkiem chunkowanym, A7). **Wyjątek (korekta z implementacji fazy 1, 2026-11-27):** przy nieudanym odświeżeniu sesji `_emitInitialSession` (`GoTrueClient.js:3654-3689`; podpinany zawsze przez `_listenForAuthEvents` w `supabase-js/dist/index.mjs:869`, także w `createServerClient`) sam wypisuje surowy błąd — `console.warn(err)` dla `AuthRetryableFetchError` i `refresh_token_not_found`/`refresh_token_already_used`/`session_expired`, `console.error(err)` dla innych błędów API, w tym 429. Opcji wyłączenia nie ma; ta linia biblioteki (bez ścieżki) jest znanym duplikatem obok naszej linii `[auth]` (decyzja A użytkownika).
- `message` błędu 4xx może zawierać e-mail (GoTrue cytuje adres w `email_address_invalid`); ciało żądania (e-mail, hasło) nigdy nie trafia do błędu. `AuthUnknownError.originalError` to dowolny obiekt.
- `@supabase/ssr` zapisuje sesję w ciasteczku `sb-<pierwsza etykieta hosta>-auth-token`, przy dużej sesji w kawałkach `.0`, `.1`… (`supabase-js/dist/index.mjs:651`); `-auth-token-code-verifier` to osobne ciasteczko PKCE.
- Strony `/auth/signin` i `/auth/signup` pokazują `?error=` (`src/pages/auth/signin.astro:5`, `signup.astro:5`); `/` nie pokazuje. Smoke sprawdza tylko prefiks `/auth/signin?error=` przy złym haśle i `signout → 302 /` (`scripts/smoke.mjs:161-165, 906`); żaden test nie sprawdza angielskiego tekstu GoTrue.
- Lokalny limit `sign_in_sign_ups = 30` na 5 min (`supabase/config.toml:190`), a pełny przebieg testów robi ok. 27 zapytań (CLAUDE.md, Commands). GoTrue: `minimum_password_length = 6` (`config.toml:175`), potwierdzenia e-mail wyłączone lokalnie (`:209`).

## Desired End State

- `src/lib/auth.ts` jest jedynym miejscem, które zamienia błąd GoTrue na rodzaj wyniku, linię logu i komunikat dla użytkownika. Endpointy i middleware nie czytają `error.message`.
- Awaria GoTrue (status 0, ≥ 500, brak statusu) w każdym kroku daje jedną linię `console.error` `[auth] <step> failed: …` z nazwą klasy, statusem, kodem (`none`, gdy brak), obciętym `message` i ścieżką bez query. W middleware zalogowany użytkownik na chronionej trasie trafia na `/auth/signin?error=Usługa logowania jest chwilowo niedostępna. Spróbuj za chwilę.`
- 429 daje jeden `console.warn` `[auth] <step>: rate_limited …` i komunikat „Zbyt wiele prób…”. Martwa sesja w middleware (każdy błąd `getUser` poza awarią, 429 i anonimowym brakiem sesji, oraz `AuthSessionMissingError` przy obecnym ciasteczku sesji) daje jeden `console.warn` `[auth] getUser: session_dead …`.
- Liczby linii wyżej dotyczą linii `[auth]`. Przy nieudanym refreshu w `getUser` biblioteka dokłada jedną własną surową linię (Current State Analysis, wyjątek): warn przy awarii i martwym tokenie, **error przy 429** (znany fałszywy poziom error dla oczekiwanego wyniku, poza naszą kontrolą). Test unit przypina tę linię (klasa i poziom), żeby zmiana w auth-js była widoczna.
- Anonimowe żądanie, złe hasło i pozostałe błędy 4xx sign-in/sign-up nie logują nic. Żadna linia nie zawiera e-maila, hasła ani `message` błędu 4xx.
- Sign-in i sign-up pokazują polskie komunikaty z tabeli (Phase 2); `signOut()` z błędem loguje i dalej przekierowuje na `/`.
- Ostrzeżenie o ciele, które nie jest formularzem, idzie przez `logBadForm` w `src/lib/log.ts` (F7).
- `tests/unit/auth-error-logging.test.ts` (prawdziwy supabase-js, podstawiony `fetch`), `tests/services/auth-error-logging.test.ts` (prawdziwe `bad_jwt` i `invalid_credentials` na lokalnym stosie) i `tests/http/auth-errors.test.ts` są zielone; `test-plan.md` §6.1 obejmuje wyjątek dla kontraktu logowania auth, `CLAUDE.md` nazywa `src/lib/auth.ts`.

Weryfikacja: `npm run test:unit`, `npm test`, `npm run test:http` przy działającym `npm run dev`, `npm run lint`, `npm run lint:db-access`, `npm run smoke`, ręczna awaria GoTrue (`docker stop supabase_auth_10x-astro-starter`).

### Key Discoveries:

- `node_modules/@supabase/auth-js/dist/module/lib/fetch.js:22-44` — awaria to `AuthRetryableFetchError` bez `code`; o rodzaju decyduje `status`, nie kod.
- `GoTrueClient.js:2706` — anonimowy `getUser()` nie dotyka sieci; jego błąd to szum, który trzeba pominąć.
- `GoTrueClient.js:4022-4037` — refresh ponawiany do ok. 30 s: test unit potrzebuje fake timers, a w produkcji awaria przy wygasłym tokenie trzyma żądanie do ok. 25 s (poza zakresem, niżej).
- `src/lib/log.ts:21-34` — wzorzec linii (`[db]`, pola w tekście, `cause` jako kopia, `cut()` do 300 znaków), który `[auth]` powtarza.
- `tests/unit/db-error-logging.test.ts` — wzorzec testu z podstawionym `fetch` pod prawdziwym klientem (§6.1, wyjątek).

## What We're NOT Doing

- 503 zamiast przekierowania (ani dla middleware, ani dla stron) — fix nr 5. Status odpowiedzi przy awarii zostaje 302.
- Skracanie czasu ponawiania refreshu w middleware (do ok. 25 s przy awarii i wygasłym tokenie) — osobna decyzja.
- A6 (`confirm-email.astro` z `import.meta.env.DEV` zamiast odpowiedzi `signUp`) — decyzja produktowa, fix nr 6.
- P1 (log pustego klienta przy braku sekretów) — fix nr 4; L3 (jeden klient na żądanie przez `locals`) — fix nr 6.
- Puste `catch {}` wokół `formData()` w endpointach danych (W6) — fix nr 3; tu powstaje tylko `logBadForm`, którego użyją.
- Logowanie oczekiwanych błędów użytkownika (`invalid_credentials`, `user_already_exists`, `weak_password`, `validation_failed`, `signup_disabled` i inne 4xx poza 429) ani anonimowego braku sesji.
- Logowanie e-maila, hasła, query, `message` błędów 4xx, `originalError`.
- Komunikat o nieudanym wylogowaniu dla użytkownika — sign-out dalej kończy się na `/`.
- Zmiany widoków i `src/pages/dev/kitchen-sink.astro` — strony logowania już pokazują `?error=`.

## Implementation Approach

Ten sam rytm co fix nr 1: najpierw moduł i najbardziej ślepy punkt (middleware, A1 — każde żądanie), potem endpointy z komunikatami, na końcu dowód na prawdziwym GoTrue i dokumentacja. Każda faza zaczyna się od czerwonego testu.

Klasyfikacja jest jedna dla wszystkich kroków (`getUser`, `signIn`, `signUp`, `signOut`):

| Rodzaj         | Warunek                                                                                          | Log                                    | Komunikat                                                        |
| -------------- | ------------------------------------------------------------------------------------------------ | -------------------------------------- | ---------------------------------------------------------------- |
| `outage`       | `status` 0, ≥ 500 albo brak statusu (`AuthUnknownError`)                                         | `console.error` przez `logAuthError`   | „Usługa logowania jest chwilowo niedostępna. Spróbuj za chwilę.” |
| `rate_limited` | `status` 429                                                                                     | `console.warn` przez `logAuthExpected` | tabela 429 (Phase 2)                                             |
| `session_dead` | tylko `getUser`: każdy inny błąd, oraz `AuthSessionMissingError` przy ciasteczku sesji w żądaniu | `console.warn`                         | — (anonimowy dalej)                                              |
| `anonymous`    | tylko `getUser`: `AuthSessionMissingError` bez ciasteczka sesji                                  | nic                                    | —                                                                |
| `rejected`     | `signIn`/`signUp`: każdy inny błąd                                                               | nic                                    | tabela kodów (Phase 2)                                           |
| `rejected`     | `signOut`: każdy inny błąd (auth-js już pomija 401/403/404 i brak sesji)                         | `console.error` przez `logAuthError`   | —                                                                |

Testy unit: prawdziwy `createClient` z `@supabase/supabase-js` z `global.fetch` podstawionym przez test; sesja dla `getUser`/`signOut` przez `auth.storage` w pamięci z JSON-em sesji (`persistSession: true`, `autoRefreshToken: false`). Odpowiedzi GoTrue jako prawdziwe `Response` z nagłówkiem `X-Supabase-Api-Version: 2024-01-01` i ciałem `{ code, message }`. Wyrocznia: literały z tego planu (krok, rodzaj, `status=0`, `code=none`, kod, ścieżka, komunikat) i brak e-maila oraz hasła z fixture'a w każdej linii — nigdy wartości liczone funkcjami pod testem.

## Critical Implementation Details

**Format linii.** Jak w `logDbError`: wszystkie pola diagnostyczne w tekście komunikatu (Workers Logs najpewniej nie rozwija `cause`), `cause` niesie tylko ich obiektową kopię. `message` trafia do linii wyłącznie dla rodzaju `outage` (tekst serwera albo `statusText`, bez danych użytkownika) i jest obcinany tym samym `cut()` co w `logDbError`; dla 4xx nigdy, bo GoTrue potrafi w nim zacytować e-mail.

**Ścieżka, nie URL.** Do linii idzie `context.url.pathname` (middleware) albo stała trasa endpointu (`/api/auth/signin` itd.), nigdy query ani nagłówki.

## Phase 1: Moduł auth i middleware

### Overview

`logAuthError`/`logAuthExpected` w `src/lib/log.ts`, `src/lib/auth.ts` z klasyfikacją i `readUser`, middleware na nowym module, test-first. Zamyka A1, A5 i A7 (ścieżka w linii).

### Changes Required:

#### 1. Test kontraktu logowania auth (czerwony przed zmianą)

**File**: `tests/unit/auth-error-logging.test.ts`

**Intent**: Dowieść na prawdziwym supabase-js, że wynik `getUser()` daje właściwy rodzaj, poziom i liczbę linii, bez danych użytkownika. Nagłówek nazywa ryzyko (audyt A1, A5, A7; follow-up F6 część 2 z `context/archive/2026-11-21-testing-validation-and-gates/follow-ups/review-fixes.md`), źródła wyroczni (ten plan: tabela w Implementation Approach; audyt §5 Auth) i wyjątek od §6.1. Plik nie importuje `tests/harness/`.

**Contract**: Przypadki (`it`/`it.each`, komentarz źródła w każdym wierszu), dla `readUser(client, { pathname, cookieHeader })`:

- brak sesji, brak ciasteczka `sb-…-auth-token` → `{ user: null, outage: false }`, zero wywołań `fetch`, zero `console.error`/`console.warn`;
- sesja ważna, `GET /auth/v1/user` → 200 → użytkownik, zero logów;
- sesja ważna, `fetch` odrzuca jak przy awarii sieci → `outage: true`, jedna linia `console.error` z `[auth] getUser failed`, `name=AuthRetryableFetchError`, `status=0`, `code=none`, `path=/ingredients`;
- sesja ważna, `/user` → 503 → to samo ze `status=503`;
- sesja wygasła, `POST /auth/v1/token` stale 503 → po fake timers jedna linia `console.error` (jedna, mimo ponowień), `outage: true`;
- sesja wygasła, `/token` → 400 `refresh_token_not_found` (i `refresh_token_already_used`, `session_expired` w tabeli) → `outage: false`, jeden `console.warn` `[auth] getUser: session_dead` z kodem i ścieżką;
- `/user` → 403 `bad_jwt` → jeden warn `session_dead`, `code=bad_jwt`;
- `AuthSessionMissingError` przy nagłówku `Cookie` z `sb-127-auth-token=…` (i z kawałkiem `sb-127-auth-token.0=…`) → warn `session_dead`; z samym `sb-127-auth-token-code-verifier=…` → nic;
- 429 na `/token` → jeden warn `[auth] getUser: rate_limited`;
- każda linia: brak e-maila z fixture'a sesji i tokenów.

`console.error`/`console.warn` przez `vi.spyOn(...).mockImplementation(() => undefined)`, przywracane po każdym teście; fake timers tylko w przypadkach z refreshem.

#### 2. Moduł logu

**File**: `src/lib/log.ts`

**Intent**: Dwie funkcje obok `logDbError` w tym samym stylu, z przedrostkiem `[auth]`; komentarz na górze pliku wymienia przedrostki.

**Contract**:

- `logAuthError(step: AuthStep, error: AuthError, path: string): void` → `console.error(new Error("[auth] <step> failed: name=<name> status=<status | none> code=<code | none>[ message=<JSON.stringify(cut(message))>] path=<path>", { cause: { step, name, status, code, path } }))`. `message` tylko dla rodzaju `outage` (wywołujący przekazuje to jawnie, np. trzecim polem opcji) — w `cause` też.
- `logAuthExpected(step: AuthStep, outcome: "rate_limited" | "session_dead", error: AuthError, path: string): void` → `console.warn("[auth] <step>: <outcome> name=<name> status=<status> code=<code | none> path=<path>")`; nigdy `message`.
- `AuthStep = "getUser" | "signIn" | "signUp" | "signOut"`.

#### 3. Moduł auth

**File**: `src/lib/auth.ts` (nowy)

**Intent**: Klasyfikacja błędu GoTrue i odczyt użytkownika dla middleware, bez importów z Astro (testowalny w projekcie `unit`). Komentarz na górze: jedyne miejsce, które zamienia błąd GoTrue na log i komunikat.

**Contract**:

- `classifyAuthError(step: AuthStep, error: AuthError, hasSessionCookie: boolean): "outage" | "rate_limited" | "session_dead" | "anonymous" | "rejected"` — reguły z tabeli w Implementation Approach.
- `hasSessionCookie(cookieHeader: string | null): boolean` — czy nagłówek ma ciasteczko o nazwie `sb-<coś>-auth-token` albo `sb-<coś>-auth-token.<cyfry>` (nie `-code-verifier`).
- `readUser(client: SupabaseClient, request: { pathname: string; cookieHeader: string | null }): Promise<{ user: User | null; outage: boolean }>` — woła `getUser()`, przy błędzie klasyfikuje i loguje (`outage` → `logAuthError` z `message`; `rate_limited`/`session_dead` → `logAuthExpected`; `anonymous` → nic).
- `AUTH_OUTAGE_MESSAGE = "Usługa logowania jest chwilowo niedostępna. Spróbuj za chwilę."`.

#### 4. Middleware

**File**: `src/middleware.ts`

**Intent**: Użytkownik przez `readUser` (pathname z `context.url`, `Cookie` z żądania). Na chronionej trasie: `outage` → przekierowanie na `/auth/signin?error=<encodeURIComponent(AUTH_OUTAGE_MESSAGE)>`, brak użytkownika bez awarii → `/auth/signin` jak dziś. Poza chronionymi trasami awaria tylko loguje, `locals.user = null`.

**Contract**: `PROTECTED_ROUTES` i gałąź `supabase === null` bez zmian; `context.locals.user` jak dziś.

### Success Criteria:

#### Automated Verification:

- Nowe przypadki w `tests/unit/auth-error-logging.test.ts` są czerwone przed zmianą w kodzie: `npx vitest run --project unit tests/unit/auth-error-logging.test.ts`
- Te same przypadki zielone po zmianie: `npm run test:unit`
- `npm run lint` (bez nowych ostrzeżeń `no-console` poza `src/lib/log.ts`)
- `npm run lint:db-access` (klient dalej tylko z `src/lib/supabase.ts`)
- Istniejące testy zielone na lokalnym stosie: `npm test`
- Testy HTTP zielone przy działającym `npm run dev` (anonimowe przekierowania bez zmian): `npm run test:http`

#### Manual Verification:

- Przy `npm run dev`, zalogowany: `docker stop supabase_auth_10x-astro-starter`, otwórz `/ingredients` → strona logowania z „Usługa logowania jest chwilowo niedostępna. Spróbuj za chwilę.”, w konsoli dev jedna linia `[auth] getUser failed: name=AuthRetryableFetchError status=… path=/ingredients` bez e-maila; potem `docker start supabase_auth_10x-astro-starter`

**Implementation Note**: Po fazie i zielonej automatyce zatrzymaj się na ręczne potwierdzenie przed fazą 2.

---

## Phase 2: Sign-in, sign-up, sign-out

### Overview

`reportAuthError` z tabelą polskich komunikatów, trzy endpointy na nowym module, `logBadForm` (F7). Zamyka A2, A3, A4 i F7.

### Changes Required:

#### 1. Test (czerwony przed zmianą)

**File**: `tests/unit/auth-error-logging.test.ts`

**Intent**: Dopisać przypadki dla `signInWithPassword`, `signUp` i `signOut` przez `reportAuthError`, z tym samym podstawionym `fetch`.

**Contract**:

- `signIn`: odrzucony `fetch` (`status=0`), 503 (`status=503`) i 418 z ciałem HTML (`AuthUnknownError`, `status=none`) → w każdym jedna linia `console.error` `[auth] signIn failed` z `path=/api/auth/signin` i komunikat awarii;
- `signIn` 400 `invalid_credentials` → zero logów, „Nieprawidłowy e-mail lub hasło.”;
- `signIn` 429 `over_request_rate_limit` → jeden warn `[auth] signIn: rate_limited`, „Zbyt wiele prób. Spróbuj ponownie za kilka minut.”;
- `signUp`: 500 z `{ code: "unexpected_failure", message: "Error sending confirmation email" }` → error + komunikat awarii; 422 `user_already_exists`, 422 `weak_password`, 400 `email_address_invalid` z e-mailem fixture'a w `message`, 400 `email_not_confirmed` (sign-in), 429 `over_email_send_rate_limit`, nieznany 4xx `signup_disabled` → komunikaty z tabeli niżej, logi zgodnie z tabelą rodzajów; e-mail z `message` nie trafia nigdzie;
- `signOut` z zapisaną sesją: `/logout` → 503 → jedna linia `console.error` `[auth] signOut failed`; `/logout` → 401 → zero logów (auth-js traktuje jako sukces);
- strażnik: żadna linia w pliku nie zawiera e-maila ani hasła z fixture'a.

#### 2. Moduł auth

**File**: `src/lib/auth.ts`

**Intent**: Jedna funkcja dla endpointów: loguje według rodzaju i zwraca komunikat.

**Contract**: `reportAuthError(step: "signIn" | "signUp" | "signOut", error: AuthError, path: string): string`. Komunikaty (literały decyzji planu):

| Warunek                               | Komunikat                                                                |
| ------------------------------------- | ------------------------------------------------------------------------ |
| `outage`                              | „Usługa logowania jest chwilowo niedostępna. Spróbuj za chwilę.”         |
| `over_request_rate_limit`             | „Zbyt wiele prób. Spróbuj ponownie za kilka minut.”                      |
| `over_email_send_rate_limit`          | „Wysłano zbyt wiele wiadomości e-mail. Spróbuj ponownie za kilka minut.” |
| 429 z innym kodem albo bez kodu       | „Zbyt wiele prób. Spróbuj ponownie za kilka minut.”                      |
| `invalid_credentials`                 | „Nieprawidłowy e-mail lub hasło.”                                        |
| `email_not_confirmed`                 | „Adres e-mail nie jest jeszcze potwierdzony. Kliknij link z wiadomości.” |
| `user_already_exists`, `email_exists` | „Konto z tym adresem e-mail już istnieje.”                               |
| `weak_password`                       | „Hasło jest za słabe. Wybierz dłuższe albo trudniejsze hasło.”           |
| `email_address_invalid`               | „Podaj poprawny adres e-mail.”                                           |
| inny kod, `signIn`                    | „Nie udało się zalogować. Spróbuj ponownie.”                             |
| inny kod, `signUp`                    | „Nie udało się utworzyć konta. Spróbuj ponownie.”                        |
| `signOut`                             | zwracany tekst nieużywany (endpoint przekierowuje na `/`)                |

#### 3. Moduł logu (F7)

**File**: `src/lib/log.ts`

**Intent**: Ostrzeżenie o ciele, które nie jest formularzem, w jednym miejscu, gotowe dla fixu nr 3 (W6).

**Contract**: `logBadForm(route: string, contentType: string, cause: unknown): void` → `console.warn(new Error("[form] POST <route>: body is not form data (Content-Type: <contentType>)", { cause }))`.

#### 4. Endpointy

**Files**: `src/pages/api/auth/signin.ts`, `src/pages/api/auth/signup.ts`, `src/pages/api/auth/signout.ts`

**Intent**: Sign-in i sign-up przy błędzie przekierowują z `?error=<encodeURIComponent(reportAuthError(...))>` zamiast `error.message`; ścieżki w logu `/api/auth/signin`, `/api/auth/signup`. Sign-out sprawdza `error` z `signOut()`, przy błędzie woła `reportAuthError("signOut", error, "/api/auth/signout")` i dalej przekierowuje na `/`. Blok `catch` przy `formData()` woła `logBadForm`; znikają `eslint-disable no-console` i komentarz „no logger in the app yet”.

**Contract**: Statusy, docelowe strony i walidacja `readCredentials` bez zmian; sukces jak dziś (`/`, `/auth/confirm-email`).

### Success Criteria:

#### Automated Verification:

- Nowe przypadki czerwone przed zmianą: `npx vitest run --project unit tests/unit/auth-error-logging.test.ts`
- Zielone po zmianie: `npm run test:unit`
- `npm run lint` (w `src/pages/api/auth/` nie ma już `console.*` ani `eslint-disable no-console`)
- `npm test`
- Testy HTTP zielone przy działającym `npm run dev` (w tym `tests/http/validation.test.ts` z ciałami nie-formularzami): `npm run test:http`
- Smoke zielony przy działającym `npm run dev`: `BASE_URL=http://localhost:4321 npm run smoke`

#### Manual Verification:

- Przy `npm run dev`: złe hasło w formularzu → „Nieprawidłowy e-mail lub hasło.” i nic w konsoli dev; przy `docker stop supabase_auth_10x-astro-starter` logowanie → komunikat awarii i jedna linia `[auth] signIn failed: … path=/api/auth/signin` bez e-maila; potem `docker start supabase_auth_10x-astro-starter`

**Implementation Note**: Po fazie i zielonej automatyce zatrzymaj się na ręczne potwierdzenie przed fazą 3.

---

## Phase 3: Dowód na prawdziwym stosie i dokumentacja

### Overview

Test services, który potwierdza na prawdziwym GoTrue kształt błędów 4xx użytych w teście unit i to, że oczekiwane wyniki nie logują jako błąd; test http na polski komunikat; cookbook i reguły projektu.

### Changes Required:

#### 1. Test na lokalnym stosie

**File**: `tests/services/auth-error-logging.test.ts`

**Intent**: Wyrocznia niezależna od fixture'ów z faz 1–2: odpowiedzi prawdziwego GoTrue i reguły tego planu. Nagłówek nazywa ryzyko i to, które kształty potwierdza (400 `invalid_credentials`, 4xx z JSON-em i kodem przy popsutym JWT), a których nie (awaria, 429, 5xx — tylko ze źródła auth-js).

**Contract**:

- klient `createClient(harnessEnv().apiUrl, harnessEnv().publishableKey, { global: { headers: { Authorization: "Bearer not-a-jwt" } }, auth: { persistSession: false } })` → `readUser(client, { pathname: "/ingredients", cookieHeader: null })` → `outage: false`, jeden `console.warn` `[auth] getUser: session_dead` ze statusem 4xx (nie 0) i kodem `bad_jwt`, zero `console.error` (jeśli lokalny GoTrue odpowie innym kodem, zatrzymaj się i ustal z użytkownikiem — nie przepisuj kodu z odpowiedzi);
- klient anonimowy, `signInWithPassword` z e-mailem we wzorcu sweepa (`vitest-<runId>-auth-wrong@example.test`, konto niezakładane) i dowolnym hasłem → `reportAuthError("signIn", …)` zwraca „Nieprawidłowy e-mail lub hasło.”, zero logów; żadna linia w pliku nie zawiera tego e-maila.
- Dwa zapytania do GoTrue w pliku (limit `sign_in_sign_ups`, §6.6); bez `createTestUser`.

#### 2. Test HTTP

**File**: `tests/http/auth-errors.test.ts`

**Intent**: Endpoint naprawdę używa nowego komunikatu: `POST /api/auth/signin` (sesja `HttpSession` z `tests/http/client.ts`) z niezałożonym e-mailem we wzorcu sweepa → 302, `location` = `/auth/signin?error=` + `encodeURIComponent("Nieprawidłowy e-mail lub hasło.")`.

**Contract**: Jedno zapytanie do GoTrue; literał komunikatu z tabeli Phase 2.

#### 3. Cookbook testów

**File**: `context/foundation/test-plan.md`

**Intent**: Wyjątek z §6.1 („Wyjątek — kontrakt logowania błędów bazy”) obejmuje też kontrakt logowania auth (`src/lib/auth.ts`, plik referencyjny `tests/unit/auth-error-logging.test.ts`, sesja przez `auth.storage` w pamięci, fake timers dla refreshu), z tym samym warunkiem potwierdzenia na stosie i nazwaniem kształtów potwierdzonych (`invalid_credentials`, `bad_jwt`) i niepotwierdzonych (awaria, 429, 5xx). §6.2 dostaje zdanie przy „Logowanie błędów bazy”: test auth szpieguje konsolę tak samo, plik referencyjny `tests/services/auth-error-logging.test.ts`, liczy zapytania do GoTrue.

**Contract**: §6.1 „Wyjątek” i §6.2 „Logowanie błędów bazy”; reszta dokumentu bez zmian.

#### 4. Reguły projektu

**File**: `CLAUDE.md`

**Intent**: W `## Auth flow` przy middleware i endpointach: użytkownik przez `readUser`, błąd GoTrue przez `reportAuthError` z `src/lib/auth.ts` (log przez `src/lib/log.ts`, polski komunikat); nigdy `error.message` z GoTrue w `?error=`, nigdy e-mail ani hasło w logu. Commit tylko tych hunków (blok 10x-cli zostaje poza commitem).

**Contract**: Punkty `src/middleware.ts` i „API endpoints” w `## Auth flow`.

#### 5. Notatka w change

**File**: `context/changes/observability-auth-error-logging/change.md`

**Intent**: W `## Notes` lista zamkniętych znalezisk (A1, A2, A3, A4, A5, A7, F7) z jednym zdaniem dowodu każde i lista otwartych (A6, P1, 503, czas refreshu) jako punkt odniesienia dla `/10x-observability-audit --verify`.

**Contract**: Sekcja `## Notes`.

### Success Criteria:

#### Automated Verification:

- Nowy test services zielony: `npx vitest run --project services tests/services/auth-error-logging.test.ts`
- Pełny przebieg na lokalnym stosie: `npm test`
- Nowy test HTTP zielony przy działającym `npm run dev`: `npm run test:http`
- `npm run test:unit`
- `npm run lint`
- `npx prettier --check context/foundation/test-plan.md`

#### Manual Verification:

- Przegląd §6.1 i §6.2 w `test-plan.md`: wyjątek dalej wąski (tylko kontrakty logowania) i wskazuje pliki referencyjne obu kontraktów
- Linie w `CLAUDE.md` (Auth flow) są jedyną zmianą tego pliku w commicie

**Implementation Note**: Po fazie i zielonej automatyce zatrzymaj się na ręczne potwierdzenie; potem `/10x-impl-review observability-auth-error-logging`.

---

## Testing Strategy

### Unit Tests:

- `tests/unit/auth-error-logging.test.ts`: prawdziwy supabase-js, podstawiony `fetch`, sesja w pamięci; `getUser` (anonimowy bez sieci, awaria 0/5xx, refresh z ponowieniami na fake timers, martwa sesja po kodach, ciasteczko sesji vs code-verifier, 429), `signIn`/`signUp` (awaria, SMTP 500, 429, kody z tabeli, nieznany kod), `signOut` (503 vs 401).
- Każda linia sprawdzana na literały (krok, rodzaj, nazwa klasy, status, kod, ścieżka) i brak e-maila, hasła oraz `message` dla 4xx.

### Integration Tests:

- `tests/services/auth-error-logging.test.ts`: prawdziwe `bad_jwt` (warn, bez error) i `invalid_credentials` (bez logu, polski komunikat).
- `tests/http/auth-errors.test.ts`: polski komunikat w `location` po złym logowaniu przez endpoint.
- Istniejące `tests/http/*`, smoke: anonimowe przekierowania, walidacja i ciała nie-formularze bez zmian.

### Manual Testing Steps:

1. Awaria GoTrue przy otwartej chronionej stronie: komunikat na stronie logowania i jedna linia `[auth] getUser failed` (faza 1).
2. Złe hasło bez logu; logowanie przy awarii z linią `[auth] signIn failed` (faza 2).
3. Przegląd wyjątku w §6.1 i linii w `CLAUDE.md` (faza 3).

## Performance Considerations

Ścieżka sukcesu bez zmian (to samo jedno `getUser()` na żądanie). Jedna linia konsoli na nieudane wywołanie auth; anonimowy ruch nie loguje. Znany koszt poza zakresem: przy awarii i wygasłym tokenie auth-js ponawia refresh do ok. 25 s w jednym żądaniu.

## Migration Notes

Brak migracji. Po deployu linie pojawiają się w Workers Logs pod przedrostkami `[auth]` i `[form]`.

## References

- Audyt: `context/audits/observability/2026-11-26_auth-writes-lookup.md` (§4 przyczyna 2, §5 A1–A7, §6 fix nr 2)
- Follow-up F7: `context/archive/2026-11-26-observability-db-error-logging/follow-ups/review-fixes.md`
- Wzorzec logu i testu: `src/lib/log.ts`, `tests/unit/db-error-logging.test.ts`, `tests/services/db-error-logging.test.ts`
- Poprzedni fix: `context/archive/2026-11-26-observability-db-error-logging/plan.md`
- Cookbook: `context/foundation/test-plan.md` §6.1, §6.2, §6.6 (limit `sign_in_sign_ups`)

## Review addendum (2026-11-28)

- **F1** (`reviews/impl-review.md`): row `signOut` → `rejected` (Implementation Approach, :73) missed one path. `signOut()` first refreshes an expired session. When GoTrue rejects that refresh (`refresh_token_not_found`, `refresh_token_already_used`, `session_expired`), auth-js removes the session and returns the refresh error (`GoTrueClient.js:3425-3427`). The user is signed out, so `reportAuthError` classifies it as `session_dead` → `console.warn` `[auth] signOut: session_dead …`, not `console.error`. Every other sign-out error stays `console.error`. Test: `tests/unit/auth-error-logging.test.ts`, `sign-out` block, `it.each` over the three codes.
- **F2** (user decision during triage, this changes the decisions at :55 and :72): a sign-in or sign-up error whose code is not in the message table (Phase 2, :201-205), or that has no code, can be a configuration fault (`signup_disabled`, `email_provider_disabled`, `captcha_failed`), not a user error. It now gives one `console.warn` `[auth] <step>: rejected_unknown name=… status=… code=<code | none> path=…`, never `message`, and the user still sees the fallback (:206-207). Codes from the table still log nothing. Test: the `unknown sign-in and sign-up errors are a warning` block (`validation_failed`, `signup_disabled`, a 4xx without a code whose `message` quotes the e-mail); these rows moved out of `expected sign-in and sign-up errors log nothing`.
- **F4**: `hasSessionCookie` (:133) no longer accepts any `sb-<anything>-auth-token`. It matches only this project's name (`authCookieName(SUPABASE_URL)`, the same rule as `supabase-js/dist/index.mjs:651`), whole or as a `.N` chunk. `readUser` gets `sessionCookieName` in `request`, and the middleware builds it from `SUPABASE_URL`. Another project's cookie on the same host counts as anonymous, so nothing is logged.
- **F5**: a unit case for `logBadForm` (the exact `[form]` line, `cause` as the parse error, no body).
- **F6**: `reportAuthError("signOut", …)` returns `""` (the endpoint shows nothing). The sign-out fallback text, which the plan did not contain, is gone.

## Progress

> Convention: `- [ ]` pending, `- [x]` done. Append ` — <commit sha>` when a step lands. Do not rename step titles. See `references/progress-format.md`.

### Phase 1: Moduł auth i middleware

#### Automated

- [x] 1.1 Nowe przypadki w `tests/unit/auth-error-logging.test.ts` są czerwone przed zmianą w kodzie — 5d76e90
- [x] 1.2 Te same przypadki zielone po zmianie: `npm run test:unit` — 5d76e90
- [x] 1.3 `npm run lint` (bez nowych ostrzeżeń `no-console` poza `src/lib/log.ts`) — 5d76e90
- [x] 1.4 `npm run lint:db-access` — 5d76e90
- [x] 1.5 Istniejące testy zielone na lokalnym stosie: `npm test` — 5d76e90
- [x] 1.6 Testy HTTP zielone przy działającym `npm run dev`: `npm run test:http` — 5d76e90

#### Manual

- [x] 1.7 Awaria GoTrue przy `/ingredients`: komunikat na stronie logowania i jedna linia `[auth] getUser failed` bez e-maila — 5d76e90

### Phase 2: Sign-in, sign-up, sign-out

#### Automated

- [x] 2.1 Nowe przypadki czerwone przed zmianą — 6af3eff
- [x] 2.2 Zielone po zmianie: `npm run test:unit` — 6af3eff
- [x] 2.3 `npm run lint` (bez `console.*` i `eslint-disable no-console` w `src/pages/api/auth/`) — 6af3eff
- [x] 2.4 `npm test` — 6af3eff
- [x] 2.5 Testy HTTP zielone przy działającym `npm run dev`: `npm run test:http` — 6af3eff
- [x] 2.6 Smoke zielony przy działającym `npm run dev` — 6af3eff

#### Manual

- [x] 2.7 Złe hasło: polski komunikat bez logu; logowanie przy awarii: komunikat awarii i jedna linia `[auth] signIn failed` bez e-maila — 6af3eff

### Phase 3: Dowód na prawdziwym stosie i dokumentacja

#### Automated

- [x] 3.1 Nowy test services zielony: `npx vitest run --project services tests/services/auth-error-logging.test.ts` — 821f53b
- [x] 3.2 Pełny przebieg na lokalnym stosie: `npm test` — 821f53b
- [x] 3.3 Nowy test HTTP zielony przy działającym `npm run dev`: `npm run test:http` — 821f53b
- [x] 3.4 `npm run test:unit` — 821f53b
- [x] 3.5 `npm run lint` — 821f53b
- [x] 3.6 `npx prettier --check context/foundation/test-plan.md` — 821f53b

#### Manual

- [x] 3.7 Wyjątek w §6.1 jest wąski i wskazuje pliki referencyjne obu kontraktów — 821f53b
- [x] 3.8 Linie w `CLAUDE.md` (Auth flow) są jedyną zmianą tego pliku w commicie — 821f53b
