---
date: 2026-12-03T16:54:52+01:00
researcher: rszymanski1966 (z Claude Code)
git_commit: 1f1cb8c
branch: main
repository: 10x-astro-starter
topic: "Fix nr 6 z audytu observability, część A6: strona po rejestracji z odpowiedzi signUp zamiast import.meta.env.DEV"
tags: [research, observability, auth, signup, supabase-auth-js, confirm-email]
status: complete
last_updated: 2026-12-03
last_updated_by: rszymanski1966 (z Claude Code)
---

# Research: wynik rejestracji z odpowiedzi `signUp` (A6)

**Date**: 2026-12-03T16:54:52+01:00
**Researcher**: rszymanski1966 (z Claude Code)
**Git Commit**: 1f1cb8c
**Branch**: main
**Repository**: 10x-astro-starter

## Research Question

Audyt `context/audits/observability/2026-11-26_auth-writes-lookup.md` §5 Auth A6 (:83) i §6 pkt 6 (:131): „confirm-email from `data.session`”. Kierunek z audytu: „Branch on `data.session` / `data.user.identities.length`; log only the outcome kind (no e-mail)”. Pytania:

1. Co dziś decyduje o treści strony po rejestracji i co widzi użytkownik lokalnie, w CI i na produkcji?
2. Co dokładnie zwraca `supabase.auth.signUp` (zainstalowane auth-js 2.116.0, `@supabase/ssr` 0.12.7) w każdym przypadku: potwierdzenia wyłączone/włączone × e-mail nowy/istniejący, i czy po nim użytkownik jest zalogowany (ciasteczka)?
3. Jakie testy i skrypty dotykają rejestracji i `/auth/confirm-email`, i co z nich zależy od obecnego przekierowania?
4. Jakie wcześniejsze decyzje dotyczą A6 i ustawienia „Confirm email” na produkcji?
5. Czym logować „rodzaj wyniku” bez danych użytkownika, w konwencji `src/lib/log.ts`?

## Summary

- **Dziś strona kłamie na produkcji przy każdej udanej rejestracji.** `confirm-email.astro:4` bierze `isAutoConfirmed` z `import.meta.env.DEV`. Na produkcji (`DEV` = false) „Confirm email” jest wyłączone (`context/deployment/deploy-plan.md:99`, `:104`, `:125`), więc `signUp` zwraca sesję i zapisuje ciasteczka, a użytkownik czyta „📧 Sprawdź swoją skrzynkę … Wysłaliśmy link potwierdzający” (`confirm-email.astro:15-16`), choć żaden mail nie wychodzi i jest już zalogowany. Lokalnie i w CI (`npm run dev`, `DEV` = true, `supabase/config.toml:209` `enable_confirmations = false`) treść „✅ Rejestracja zakończona” zgadza się z rzeczywistością przypadkiem.
- **`signUp` daje trzy rozróżnialne wyniki bez błędu** (auth-js `GoTrueClient.ts:874-881` dokumentacja, `:1085-1096` kod): (a) `data.session` != null → potwierdzenia wyłączone, sesja zapisana i `SIGNED_IN` wyemitowany przed powrotem z `signUp`, więc `@supabase/ssr` woła `setAll` z ciasteczkami sesji (`ssr/src/createServerClient.ts:187-210`); (b) `session` null, `user` ustawiony → potwierdzenia włączone, mail wysłany; (c) przy włączonych potwierdzeniach i istniejącym potwierdzonym e-mailu GoTrue zwraca „obfuscated/fake user object” bez błędu (`GoTrueClient.ts:879`), kształtem jak (b). Rozróżnienie (b)/(c) przez `user.identities.length === 0` pochodzi z audytu (:83) i z wiedzy o GoTrue; **lokalne źródła tego nie potwierdzają** (brak kodu GoTrue w repo).
- **Istniejący e-mail przy wyłączonych potwierdzeniach to błąd** „User already registered” (`GoTrueClient.ts:880`). Ta gałąź już idzie przez `reportAuthError`, a oba możliwe kody (`user_already_exists`, `email_exists`) są w tabeli komunikatów (`src/lib/auth.ts:26-27`). Nic do zmiany.
- **Testy nie przytrzymują strony, tylko przekierowanie.** Smoke oczekuje `302` na `/auth/confirm-email` (dopasowanie prefiksem, `scripts/smoke.mjs:156-160`, `:638-647`, matcher `:917`) i zaraz loguje się tym samym kontem (`:166-170`), więc zależy od wyłączonych potwierdzeń. Żaden test HTTP ani unit nie sprawdza udanej rejestracji ani treści strony; unit `tests/unit/auth-error-logging.test.ts` pokrywa tylko gałęzie błędów `signUp` (:553-716). Harness tworzy konta przez admin API z `email_confirm: true` (`tests/harness/accounts.ts:65-89`), nie przez `signUp`.
- **Do logowania wyniku nie ma gotowego helpera.** `logAuthExpected` wymaga `AuthError` (`src/lib/log.ts:146`), `logExpected`/`logInvariant` mają na sztywno prefiks `[db]` (:65, :107). Wynik bez błędu potrzebuje nowej funkcji (albo rozszerzenia typu) z prefiksem `[auth]`.
- **Decyzja produktowa jest otwarta, nie rozstrzygnięta.** A6 odłożono jako „decyzja produktowa, fix nr 6” (`context/archive/2026-11-27-observability-auth-error-logging/change.md:28`). Pytania do planu: patrz Open Questions.

## Detailed Findings

### 1. Co dziś decyduje o stronie po rejestracji

- `src/pages/api/auth/signup.ts:28`: `const { error } = await supabase.auth.signUp(credentials);` — `data` jest odrzucane. Błąd idzie przez `reportAuthError("signUp", error, ROUTE)` (:30-33). Bez błędu zawsze `context.redirect("/auth/confirm-email")` (:35).
- `src/pages/auth/confirm-email.astro:4`: `const isAutoConfirmed = import.meta.env.DEV;`. Dwie treści (:6-18): `true` → „✅ Rejestracja zakończona / Twoje konto zostało utworzone. Możesz się teraz zalogować. / Przejdź do logowania”; `false` → „📧 Sprawdź swoją skrzynkę / Wysłaliśmy link potwierdzający… / Wróć do logowania”. Oba linki prowadzą do `/auth/signin` (:27). Strona nie czyta sesji ani parametrów.
- Po zalogowaniu `signin.ts` przekierowuje na `/` (`src/pages/api/auth/signin.ts:35`).
- Middleware nie chroni `/auth/*` i nie odsyła zalogowanych z `/auth/*` (`src/middleware.ts:8`, `:35-42`), więc zalogowany po rejestracji użytkownik może wejść na `/auth/confirm-email` i `/auth/signin` bez przekierowania.
- Macierz dziś (warunek → co widzi użytkownik):

  | Środowisko | `DEV` | Confirm email | Wynik `signUp` | Treść strony | Zgodna? |
  |---|---|---|---|---|---|
  | lokalnie, CI (`npm run dev`) | true | off (`config.toml:209`) | sesja + ciasteczka | „✅ Rejestracja zakończona… możesz się zalogować” | prawie (jest już zalogowany) |
  | produkcja | false | off (`deploy-plan.md:99`, `:125`) | sesja + ciasteczka | „📧 Sprawdź skrzynkę… wysłaliśmy link” | **nie** |
  | produkcja po włączeniu Confirm email (plan z `deploy-plan.md:104`) | false | on | user bez sesji, mail | „📧 Sprawdź skrzynkę” | tak |
  | jw., e-mail już istnieje | false | on | „fake user” bez błędu, brak maila | „📧 Sprawdź skrzynkę” | **nie** |

- Na żadnej ścieżce sukcesu nie powstaje linia logu (`signup.ts:28-35` nie woła `log.ts`).

### 2. Co zwraca `signUp` (auth-js 2.116.0, `@supabase/ssr` 0.12.7)

Wersje z `node_modules/@supabase/*/package.json`. Ścieżki poniżej względem `node_modules/@supabase/`.

- Kod: `auth-js/src/GoTrueClient.ts:1083-1096`. Przy `error || !data` zwraca `{ user: null, session: null }` + błąd i usuwa weryfikator PKCE (:1085-1087). W przeciwnym razie, gdy `data.session`: `await this._saveSession(data.session)` i `await this._notifyAllSubscribers('SIGNED_IN', session)` (:1091-1094); zwraca `{ data: { user, session }, error: null }` (:1096).
- `session` jest niepusta tylko, gdy odpowiedź ma `access_token`, `refresh_token` i `expires_in` (`auth-js/src/lib/fetch.ts:253-267`, `hasSession` :327-329); `user` = `data.user` albo całe ciało, gdy ma `id`.
- Dokumentacja metody (`GoTrueClient.ts:874-881`), zachowanie serwera GoTrue nie zweryfikowane lokalnie:
  - Confirm email włączone → „a `user` is returned but `session` is null” (:876);
  - wyłączone → „both a `user` and a `session` are returned” (:877);
  - istniejący potwierdzony użytkownik, gdy Confirm email **i** Confirm phone włączone → „an obfuscated/fake user object is returned” (:879);
  - gdy którekolwiek wyłączone → błąd „User already registered” (:880).
- Ciasteczka: `createServerClient` rejestruje `onAuthStateChange` i przy `SIGNED_IN` z oczekującymi zmianami woła `applyServerStorage` → `setAll` (`ssr/src/createServerClient.ts:187-210`). `_notifyAllSubscribers` czeka na wszystkie callbacki, a `signUp` czeka na `_notifyAllSubscribers` (:1093), więc w przypadku (a) ciasteczka sesji są ustawione w `context.cookies` (`src/lib/supabase.ts:20-24`) zanim `signUp` wróci, i trafiają do odpowiedzi 302. Wniosek: po udanej rejestracji przy wyłączonych potwierdzeniach użytkownik **jest zalogowany**.
- PKCE: `createServerClient` wymusza `flowType: "pkce"` (`ssr/src/createServerClient.ts:170`), więc `signUp` zapisuje też ciasteczko `…-code-verifier` (raport z `ssr/src/cookies.ts:476-495`; nie czytane przeze mnie). Repo nie ma trasy wymieniającej kod (`exchangeCodeForSession`, `verifyOtp`, `/auth/callback`: 0 trafień w `src/`). Ma to znaczenie dopiero po włączeniu potwierdzeń: link z maila wraca na `site_url` z `?code=`, którego nic nie odbiera.
- Rozróżnienie przypadków po stronie serwera (z `data`, bez e-maila):

  | Warunek | Rodzaj | Źródło |
  |---|---|---|
  | `error` | błąd (istniejący e-mail przy off, limit, awaria…) | już w `reportAuthError` |
  | `data.session` != null | zalogowany od razu (confirmations off) | `GoTrueClient.ts:877`, `:1091` |
  | `session` null, `user.identities.length > 0` | czeka na potwierdzenie (mail wysłany) | `:876`; `identities` w typie `User` (`auth-js/src/lib/types.ts:527`) |
  | `session` null, `user.identities` puste | prawdopodobnie istniejący e-mail („fake user”) | `:879` + audyt :83; **pusta tablica nie potwierdzona lokalnie** |
  | `user` null, bez błędu | nieoczekiwane (np. ciało bez `id` i tokenów) | `fetch.ts:263-264` |

### 3. Testy i skrypty dotykające rejestracji

- `scripts/smoke.mjs:156-160` („signup creates account”) i `:638-647` („signup creates account B”): oczekują `{ status: 302, location: "/auth/confirm-email" }`; matcher porównuje prefiksem (`:917`), więc `/auth/confirm-email?...` przejdzie, inna ścieżka nie. Następne kroki logują się tym samym kontem i oczekują `302 /` (`:166-170`). Smoke nie pobiera strony `/auth/confirm-email`. Biegnie w CI na `npm run dev` (`ci.yml`, job `integration`) i ręcznie na produkcji po deployu.
- `tests/http/validation.test.ts`: wiersze `/api/auth/signup` tylko dla odrzuconego wejścia (:57, :232-281), oczekują 3xx na `/auth/signup?error=` (:322-327). Żadnej udanej rejestracji.
- `tests/unit/auth-error-logging.test.ts:553-716`: prawdziwy supabase-js `signUp` z podmienionym `fetch` i storage w pamięci (wzorzec opisany w :20-24), tylko gałęzie błędów (500 SMTP :584-588, 429 :618-621, kody z tabeli :662-683, 403 `signup_disabled` :712-716). Ten sam wzorzec nadaje się na przypadki sukcesu (odpowiedź GoTrue z tokenami / bez / z pustymi `identities`).
- `tests/harness/accounts.ts:65-89`: konta przez `auth.admin.createUser({ email_confirm: true })`; nie zależą od ustawienia potwierdzeń. pgTAP (`supabase/tests/*.sql`) wstawia do `auth.users` bezpośrednio.
- `confirm-email.astro` nie jest na liście `npm run lint:ui` (`scripts/ui-literals.mjs:9-28`) i nie ma go w kitchen-sink; ma literały kolorów (`bg-white/70`, `text-stone-900`, `text-orange-700`, :22-27), jak pozostałe strony `/auth/*`.

### 4. Logowanie wyniku w konwencji `log.ts`

- Prefiksy i poziomy: nagłówek `src/lib/log.ts:1-19`; nigdy e-mail.
- `logAuthExpected(step, outcome, error, path)` — `console.warn("[auth] <step>: <outcome> name=… status=… code=… path=…")` (:146-151); wymaga `AuthError`, typy `AuthStep` (:112), `AuthExpectedOutcome` (:115).
- `logExpected(op, outcome, ids)` — `[db]`, warn (:107); `logInvariant` — `[db]`, error (:65).
- Wniosek: linia dla wyniku `signUp` bez błędu (np. `[auth] signUp: <kind> path=/api/auth/signup`) wymaga nowego helpera w `log.ts` (bez `AuthError`, bez e-maila, bez id użytkownika chyba że plan zdecyduje inaczej). Poziom: „nieoczekiwane” (user null) pasuje do `console.error` jak `logInvariant`; „istniejący e-mail ukryty przez GoTrue” do `console.warn`; zwykłe sukcesy — do decyzji (zob. Open Questions).

## Code References

- `src/pages/api/auth/signup.ts:28-35` — `signUp`, odrzucone `data`, zawsze `/auth/confirm-email`
- `src/pages/auth/confirm-email.astro:4-18` — `isAutoConfirmed = import.meta.env.DEV` i dwie treści
- `src/lib/auth.ts:22-30` — tabela komunikatów (w tym `user_already_exists`, `email_exists`); `:108-130` `reportAuthError`
- `src/lib/log.ts:112-151` — `AuthStep`, `AuthExpectedOutcome`, `logAuthError`, `logAuthExpected`
- `src/lib/supabase.ts:15-26` — `createServerClient` z `setAll` do `context.cookies`
- `src/middleware.ts:8`, `:35-42` — chronione tylko `/dashboard`, `/ingredients`
- `node_modules/@supabase/auth-js/src/GoTrueClient.ts:874-881` (dokumentacja), `:1083-1096` (kod `signUp`)
- `node_modules/@supabase/ssr/src/createServerClient.ts:170` (pkce), `:187-210` (`setAll` przy `SIGNED_IN`)
- `supabase/config.toml:154` (`site_url`), `:204-209` (`[auth.email]`, `enable_confirmations = false`)
- `scripts/smoke.mjs:156-170`, `:638-652`, `:917` — oczekiwania smoke dla rejestracji
- `tests/unit/auth-error-logging.test.ts:20-24`, `:553-716` — wzorzec testu `signUp` z podmienionym `fetch`
- `context/deployment/deploy-plan.md:20`, `:99`, `:104`, `:125` — Confirm email wyłączone na produkcji

## Architecture Insights

- `src/lib/auth.ts` jest jedynym miejscem, które zamienia wynik GoTrue na rodzaj, log i komunikat (`auth.ts:1-3`); naturalne miejsce na klasyfikację wyniku `signUp` (czysta funkcja `data → kind`, testowalna w projekcie `unit` bez Astro).
- Endpointy auth odpowiadają przekierowaniem (CLAUDE.md „API routes”). Wynik można przekazać stronie tylko przez URL (`?…`) albo przez stan sesji czytany na stronie (`Astro.locals.user` z middleware). Smoke akceptuje dodatkowy query string (prefiks), ale nie inną ścieżkę bez zmiany skryptu.
- Strony `/auth/*` nie są objęte kontraktem UI (`lint:ui`, kitchen-sink); dotknięcie `confirm-email.astro` nie wymaga ich sprzątania, chyba że plan tak zdecyduje.

## Historical Context (from prior changes)

- `context/archive/2026-11-27-observability-auth-error-logging/change.md:28` — A6 świadomie poza zakresem fixu nr 2: „decyzja produktowa, fix nr 6”. Ten sam change, `plan.md:224`: kontrakt „sukces jak dziś (`/`, `/auth/confirm-email`)” — obowiązywał tamten change, nie ten.
- `context/deployment/deploy-plan.md:99`, `:125` — Confirm email wyłączone na produkcji na potrzeby smoke'a; „włączyć przed dopuszczeniem obcych użytkowników (wtedy smoke test signup/signin wymaga zmiany)”. Supported: nic w repo nie mówi, że to zmieniono.
- Wcześniejsze change'e zakładają wyłączone potwierdzenia lokalnie: `context/archive/2026-10-04-first-substitute-lookup/plan.md:13`, `2026-11-04-testing-isolation-and-delete/research.md:92` („signup daje od razu sesję” — zgodne z `GoTrueClient.ts:877`, `:1091`), `2026-11-21-testing-validation-and-gates/research.md:132`.
- Brak dokumentu o własnym SMTP na produkcji; SMTP pojawia się tylko jako tryb awarii (audyt A2 :79).

## Related Research

- `context/archive/2026-11-27-observability-auth-error-logging/research.md` — klasyfikacja błędów GoTrue (fix nr 2)
- `context/audits/observability/2026-11-26_auth-writes-lookup.md` — audyt źródłowy (A6 :83, §6 :131)

## Open Questions

Do rozstrzygnięcia w `/10x-plan` (decyzje użytkownika):

1. **Co pokazać przy sesji (confirmations off)?** Np. przekierować prosto na `/` (użytkownik jest zalogowany; zmienia oczekiwanie smoke `:159`, `:646`), albo zostać na `/auth/confirm-email` z poprawną treścią „konto utworzone, jesteś zalogowany” (np. `?…` albo odczyt `Astro.locals.user` na stronie; smoke przechodzi bez zmian).
2. **Co pokazać przy „fake user” (istniejący e-mail, confirmations on)?** Ujawnienie „konto już istnieje” przeczy celowi obfuskacji GoTrue (wyliczanie kont); neutralny komunikat „jeśli konto nie istnieje, wysłaliśmy link” jest bezpieczniejszy. Do decyzji.
3. **Które wyniki logować i na jakim poziomie?** Audyt: „log only the outcome kind (no e-mail)”. Kandydaci: `user` null bez błędu (error, niezmiennik), „fake user” (warn), zwykłe sukcesy (bez logu albo info).
4. **Czy ten change obejmuje gałąź „confirmations on”, skoro produkcja ma je wyłączone?** Kod może ją obsłużyć z góry (deploy-plan :104 zapowiada włączenie), ale bez trasy wymiany kodu PKCE (0 trafień w `src/`) i bez SMTP sama treść strony nie wystarczy do pełnego przepływu z potwierdzeniem — to osobny zakres.
5. **Weryfikacja `identities: []`**: lokalnie niepotwierdzone. Test unit z podmienionym `fetch` przytrzyma decyzję w kodzie, ale nie kształt odpowiedzi GoTrue; potwierdzenie wymagałoby stosu z `enable_confirmations = true` (zmiana `config.toml` i restart stosu) albo hostowanego projektu.
