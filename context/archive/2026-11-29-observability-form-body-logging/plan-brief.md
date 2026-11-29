# Log ciała, które nie jest formularzem, i odrzuconych pól w endpointach POST: plan brief

> Full plan: `context/changes/observability-form-body-logging/plan.md`
> Research: `context/changes/observability-form-body-logging/research.md`

## What & Why

Fix nr 3 z audytu observability zamyka W6. Gdy ciało POST nie jest formularzem albo ukryte pole widoku listy jest zepsute, sześć endpointów danych odpowiada „Nieprawidłowe dane formularza.” i nie zostawia żadnego śladu. Jeśli zepsuje się markup (np. zniknie ukryte pole `ingredient`), trafi to każdego użytkownika, a w Workers Logs nic nie będzie widać.

## Starting Point

W endpointach danych jest sześć pustych `catch {}` przy `formData()`, pięć cichych odrzuceń `parseListView` i cichy zły `is_best` w `best.ts`. Gotowy jest `logBadForm` w `src/lib/log.ts`, którego dziś używają tylko sign-in i sign-up, inline. `parseListView` obsługuje też strony GET, gdzie `null` to zwykły fallback.

## Desired End State

Każdy z tych przypadków daje jedną linię `warn` z przedrostkiem `[form]`, trasą i Content-Type albo nazwami złych pól, bez wartości. Przykład: `[form] POST /api/substitutes/best: invalid field ingredient`. Użytkownik widzi to samo co dziś. Nowy endpoint, który czyta ciało albo widok z pominięciem helperów, łamie `npm run lint` w CI.

## Key Decisions Made

| Decision | Choice | Why (1 sentence) | Source |
| --- | --- | --- | --- |
| Zakres | W6 + zły `is_best` w `best.ts`; endpointowe `isUuid` → W4 | `is_best` ma ten sam komunikat i tę samą przyczynę; `isUuid` dawałby szum z losowych id | Plan |
| Kształt | `readForm(request, route)` w `src/lib/form-body.ts` dla wszystkich 8 POST; `readListView(form, route)` obok `parseListView` | Jeden wzorzec w `src/pages/api` i test unit na prawdziwym `Request` bez importu handlera | Plan |
| Format linii o polach | `[form] POST <route>: invalid field <pole>[, <pole>]`, `warn`, tylko nazwy pól | Wskazuje pole, nie loguje danych; wspólny dla widoku i `is_best` | Plan |
| `parseListView` | bez zmian wyniku; log tylko w ścieżce POST | Pięć stron GET traktuje `null` jako fallback | Research |
| Dowód podpięcia | `no-restricted-syntax` w `eslint.config.js` dla `src/pages/api/**` + ręczny przegląd linii w dev | Testy http nie widzą konsoli dev; lint działa w CI | Plan |
| Odpowiedzi endpointów | bez zmian (302 + ten sam `?error=`) | Przypięte w `tests/http/validation.test.ts`; fix dodaje tylko log | Research |

## Scope

**In scope:**
- nowy `logInvalidFields` w `log.ts`, `readForm` w `src/lib/form-body.ts`, `invalidListViewFields` i `readListView` w `list-view.ts`, unit `tests/unit/form-body-logging.test.ts`;
- 8 endpointów POST na helperach i log `is_best`;
- reguła ESLint i wiersz http dla `is_best`;
- `CLAUDE.md` (API routes), `test-plan.md` §6.1/§6.4, notatka w `change.md`.

**Out of scope:**
- endpointowe `isUuid` → „Nie znaleziono …” (W4);
- walidacja pól dodawania i edycji;
- log na stronach GET;
- zmiana statusów i komunikatów;
- fixy 4–6 z audytu.

## Architecture / Approach

Ten sam kształt co w fixach 1 i 2: logika „przeczytaj, zaloguj, zwróć `null`” siedzi w `src/lib/` i loguje wyłącznie przez `log.ts`. Endpoint robi jedno wywołanie i przy `null` przekierowuje tak samo jak dziś. Reguła ESLint pilnuje, że w `src/pages/api/` nie ma bezpośredniego `.formData()` ani `parseListView`.

## Phases at a Glance

| Phase | What it delivers | Key risk |
| --- | --- | --- |
| 1. Helpery (test-first) | `readForm`, `invalidListViewFields`/`readListView`, `logInvalidFields`; unit czerwony → zielony | Rozjazd reguł `invalidListViewFields` i `parseListView` (pilnuje go tabela w teście) |
| 2. Podpięcie, reguła, dokumentacja | 8 endpointów na helperach, `is_best`, ESLint z kontrolą złamania, http + smoke, ręczny przegląd linii, docs | Edycja `src/pages/` przy działającym dev; limit logowań przed smoke'iem |

**Prerequisites:** lokalny stos (`npx supabase start`) i `npm run dev` dla `test:http` i smoke; `main` @ `41708fa`.
**Estimated effort:** ok. 1 sesja na 2 fazy.

## Open Risks & Assumptions

- Tekst błędu `formData()` w workerd nie był sprawdzany. Nie ma to znaczenia dla linii, bo przyczyna idzie tylko w `cause`.
- Reguła ESLint nie sprawdza, czy `ROUTE` jest poprawna. To zostaje do ręcznego przeglądu linii (2.6).
- Workers Logs prawdopodobnie nie rozwija zagnieżdżonego `cause`. Linia sama w sobie zawiera trasę i Content-Type.

## Success Criteria (Summary)

- Ciało, które nie jest formularzem, zepsuty widok listy i zły `is_best` zostawiają w logach jedną linię `[form]` z trasą, bez danych użytkownika.
- Użytkownik i testy http widzą dokładnie te same odpowiedzi co przed zmianą.
- Endpoint z pominięciem helperów nie przejdzie `npm run lint` w CI.
