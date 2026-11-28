---
change_id: observability-auth-error-logging
title: Observability auth error logging
status: archived
created: 2026-11-27
updated: 2026-11-28
archived_at: 2026-11-28T19:54:49Z
---

## Notes

<!-- Free-form notes for this change: links, ad-hoc context, decisions that don't belong in research/frame/plan. -->

Punkt odniesienia dla `/10x-observability-audit --verify context/audits/observability/2026-11-26_auth-writes-lookup.md`.

### Zamknięte znaleziska

- **A1** (middleware gubi awarię GoTrue): `src/middleware.ts` czyta użytkownika przez `readUser` (`src/lib/auth.ts`); awaria (status 0, ≥ 500, brak statusu) daje jedną linię `console.error` `[auth] getUser failed: … path=<pathname>` i na chronionej trasie przekierowanie z „Usługa logowania jest chwilowo niedostępna. Spróbuj za chwilę.” — `tests/unit/auth-error-logging.test.ts` (odrzucony `fetch`, 503, refresh stale 503) i ręczna próba z `docker stop supabase_auth_10x-astro-starter` (faza 1, 5d76e90).
- **A2** (`error.message` z GoTrue w `?error=`): sign-in i sign-up przekierowują z komunikatem z `reportAuthError`, awaria loguje `[auth] signIn failed` / `[auth] signUp failed`, złe hasło nic nie loguje — test unit, prawdziwe `invalid_credentials` w `tests/services/auth-error-logging.test.ts` i polski `location` w `tests/http/auth-errors.test.ts`.
- **A3** (429 wygląda jak złe hasło): 429 daje jeden `console.warn` `[auth] <step>: rate_limited` i „Zbyt wiele prób…” albo „Wysłano zbyt wiele wiadomości e-mail…” — tylko test unit (kształt z auth-js, bez potwierdzenia na stosie).
- **A4** (wynik `signOut()` ignorowany): `signout.ts` sprawdza `error` i przy 503 loguje `[auth] signOut failed`, 401 nic (auth-js traktuje jako sukces); przekierowanie dalej na `/` — test unit (faza 2, 6af3eff).
- **A5** (martwa sesja nie do odróżnienia od awarii): `refresh_token_not_found`, `refresh_token_already_used`, `session_expired` i `bad_jwt` dają `console.warn` `[auth] getUser: session_dead` z kodem i ścieżką, bez `outage` — test unit i prawdziwe `bad_jwt` ze statusem 4xx na lokalnym stosie.
- **A7** (zepsute ciasteczko bez kontekstu): każda linia `[auth]` ma `path=`, a brak sesji przy ciasteczku `sb-…-auth-token` (całym albo w kawałkach) daje warn `session_dead` ze ścieżką — test unit (samo ciasteczko PKCE `-code-verifier` nic nie loguje).
- **F7** („no logger in the app yet”): ciało, które nie jest formularzem, idzie przez `logBadForm` w `src/lib/log.ts`; w `src/pages/api/auth/` nie ma już `console.*` ani `eslint-disable no-console` — `npm run lint` i ciała nie-formularze w `tests/http/validation.test.ts`.

### Otwarte

- **A6**: `confirm-email.astro` dalej decyduje z `import.meta.env.DEV`, nie z odpowiedzi `signUp` (decyzja produktowa, fix nr 6).
- **P1**: pusty klient przy braku sekretów nie zostawia logu (fix nr 4).
- **503**: awaria GoTrue dalej kończy się przekierowaniem 302, nie odpowiedzią 503 (fix nr 5).
- **Czas refreshu**: przy awarii i wygasłym tokenie auth-js ponawia refresh do ok. 25–30 s w jednym żądaniu (osobna decyzja).
- Znany duplikat poza naszą kontrolą: przy nieudanym refreshu auth-js sam wypisuje surowy błąd (`_emitInitialSession`), przy 429 jako `console.error` (decyzja A, plan „Current State Analysis”); test unit przypina tę linię.
