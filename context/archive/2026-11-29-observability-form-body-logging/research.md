---
date: 2026-11-29T13:09:19+01:00
researcher: rszymanski1966 (z Claude Code)
git_commit: 41708fa60089c1b9218d5ab7c3f3ec859574e288
branch: main
repository: rszymanski1966/Roman1
topic: "Fix nr 3 z audytu observability (W6): log przy ciele, które nie jest formularzem, i przy odrzuconym widoku listy w endpointach danych"
tags: [research, observability, logging, api, form-data, list-view, w6]
status: complete
last_updated: 2026-11-29
last_updated_by: rszymanski1966 (z Claude Code)
---

# Research: W6, czyli puste `catch {}` przy `formData()` i odrzucenia `parseListView`

**Date**: 2026-11-29T13:09:19+01:00
**Researcher**: rszymanski1966 (z Claude Code)
**Git Commit**: 41708fa60089c1b9218d5ab7c3f3ec859574e288. W drzewie roboczym są niezacommitowane zmiany toolkitu (`CLAUDE.md`, `.claude/`), więc odnośniki są lokalnymi `plik:linia`. Pliki `src/` i `tests/` są takie jak w tym commicie.
**Branch**: main
**Repository**: rszymanski1966/Roman1

## Research Question

Fix nr 3 z `context/audits/observability/2026-11-26_auth-writes-lookup.md` §6 (:128) zamyka W6 (:97). Pytania:

1. Co dokładnie robi każdy z sześciu endpointów danych przy `formData()` i przy `parseListView`: kolejność kroków, przekierowanie i to, co jest pod ręką do logu.
2. Co już istnieje do użycia (`logBadForm`, wzorzec sign-in) i czego brakuje, żeby zalogować odrzucony widok z nazwą pola, bez wartości.
3. Jak to przetestować przy regułach `context/foundation/test-plan.md` §6, gdzie unit nie importuje handlerów tras.
4. Czy są sąsiednie gałęzie z tym samym objawem (zepsute ukryte pole, brak logu), których audyt nie wymienia.

## Summary

- **Pusty `catch {}` przy `formData()` mają te same sześć plików, które wymienia audyt.** Każdy blok `catch` nie ma wiązania, ma ten sam komentarz i przekierowuje z „Nieprawidłowe dane formularza.”. W `src/pages/` i `src/middleware.ts` logują tylko `signin.ts` i `signup.ts` (grep `@/lib/log|console\.`). Żaden z sześciu endpointów danych nie importuje `src/lib/log.ts`.
- **We wszystkich sześciu endpointach `formData()` jest trzecim krokiem**, po kliencie `null` („Baza danych nie jest skonfigurowana.”) i po braku `locals.user` (→ `/auth/signin`). Log z tego `catch` dostaną więc tylko żądania zalogowanego użytkownika przy skonfigurowanym kliencie. W sign-in `formData()` jest krokiem pierwszym (`signin.ts:13-20`).
- **`logBadForm(route, contentType, cause)` jest gotowy** (`src/lib/log.ts:118-125`) i ma test unit (`tests/unit/auth-error-logging.test.ts:345-366`). Endpointy danych nie mają stałej `ROUTE`, a sign-in ją ma (`signin.ts:8-9`).
- **`parseListView` zwraca `null` z dwóch powodów i nie mówi, z którego** (`src/lib/list-view.ts:34`): `ingredient` nie jest uuid albo `category` jest niepuste i nie jest uuid. Woła ją pięć endpointów i pięć stron `.astro` (GET). Na stronach `null` jest zwykłym fallbackiem, nie błędem. Log nie może więc siedzieć w samej `parseListView`, bo logowałby zwykłe wejścia GET.
- **Testy**: unit nie importuje handlerów (`test-plan.md:138`), a testy http nie widzą konsoli serwera dev. Log da się sprawdzić automatycznie tylko wtedy, gdy logika „przeczytaj ciało / widok, zaloguj, zwróć `null`” trafi do `src/lib/` (unit na prawdziwym `Request` z Node). Samo podpięcie w endpointach zostaje do sprawdzenia ręcznie albo statycznie, tak jak w fixie nr 2 (`reviews/impl-review.md:105-108` w archiwum). Obecne testy http już pilnują przekierowań i nie mogą się zmienić: 6 endpointów × 3 ciała nie-formularze, plus wiersze „without any field” dla rename i update.
- **Sąsiednie gałęzie bez logu spoza listy W6**: zła wartość `is_best` w `best.ts:43-46` (ten sam komunikat `INVALID_FORM`) i pięć sprawdzeń `isUuid` na id z ukrytego pola, które dają „Nie znaleziono …”. To decyzja zakresu dla planu (Open Questions).

## Detailed Findings

### 1. Sześć `catch` przy `formData()`

| Endpoint | `try`/`catch` | Przekierowanie w `catch` | Kroki przed |
|---|---|---|---|
| `src/pages/api/ingredients.ts` | `:62-68` (catch `:65`) | `errorRedirect("Nieprawidłowe dane formularza.")` → `/ingredients/new?error=…` (`:67`, `:33-50`) | klient `:53-56`, user `:58-60` |
| `src/pages/api/ingredients/delete.ts` | `:37-43` (catch `:40`) | `listRedirect(null, { error: INVALID_FORM })` → `/ingredients?error=…` (`:42`) | klient `:28-31`, user `:33-35` |
| `src/pages/api/ingredients/rename.ts` | `:37-43` (catch `:40`) | jak wyżej (`:42`) | klient `:28-31`, user `:33-35` |
| `src/pages/api/substitutes/best.ts` | `:24-30` (catch `:27`) | jak wyżej (`:29`) | klient `:15-18`, user `:20-22` |
| `src/pages/api/substitutes/delete.ts` | `:34-40` (catch `:37`) | jak wyżej (`:39`) | klient `:25-28`, user `:30-32` |
| `src/pages/api/substitutes/update.ts` | `:62-68` (catch `:65`) | jak wyżej (`:67`) | klient `:53-56`, user `:58-60` |

- Każdy z sześciu bloków to `} catch {` bez wiązania i z komentarzem „Non-form body (JSON, empty, no Content-Type) would otherwise surface as an unhandled 500.”. Błąd parsowania przepada, zanim ktokolwiek mógłby go zalogować. Żeby przekazać go jako `cause`, `catch` musi dostać wiązanie, jak w `signin.ts:15`.
- Content-Type jest dostępny tak samo jak w sign-in: `context.request.headers.get("content-type") ?? "none"` (`signin.ts:18`).
- Trasy do logu, czyli ścieżki plików pod `src/pages`: `/api/ingredients`, `/api/ingredients/delete`, `/api/ingredients/rename`, `/api/substitutes/best`, `/api/substitutes/delete`, `/api/substitutes/update`. Te same ścieżki ma `ENDPOINTS` w `tests/http/validation.test.ts:49-55`.
- Kiedy `formData()` rzuca: w Node 22 (`node -e`, lokalnie) dla `Content-Type: application/json` i dla pustego ciała bez Content-Type rzuca `TypeError: Content-Type was not one of "multipart/form-data" or "application/x-www-form-urlencoded".` Tekstu błędu w workerd (`npm run dev`, produkcja) nie sprawdzałem. Nie ma to znaczenia, bo linia logu nie zawiera tekstu przyczyny, a `cause` przechodzi bez zmian (`log.ts:124`).

### 2. `parseListView` i jej pięć odrzuceń w endpointach

- Funkcja (`src/lib/list-view.ts:31-42`) czyta `ingredient` i `category` z przyciętych pól (`:21-24`). Zwraca `null`, gdy `!isUuid(ingredient)`, a więc także przy pustym lub brakującym polu, albo gdy `category !== "" && !isUuid(category)` (`:34`). `q` i `match` nigdy nie dają `null`: `q` jest normalizowane, nieznany `match` zamienia się w `""` (`:38-40`). Wynik nie mówi, które z dwóch pól zawiodło.
- Pięć odrzuceń w endpointach. Każde to `listRedirect(null, { error: INVALID_FORM })`, bez logu:
  - `ingredients/delete.ts:46-49`
  - `ingredients/rename.ts:46-49`
  - `substitutes/best.ts:33-36`
  - `substitutes/delete.ts:43-46`
  - `substitutes/update.ts:71-74`

  Audyt podaje linie `if` (`:47`, `:34`, `:44`, `:72`). Zgadza się.
- `ingredients.ts` (dodawanie) nie woła `parseListView`. Jego formularz nie ma widoku, więc W6 dotyczy tam tylko `formData()`.
- Wywołania GET, w których `null` nie jest błędem:
  - `src/pages/ingredients/delete-ingredient.astro:25`
  - `delete-substitute.astro:18`
  - `edit-ingredient.astro:19`
  - `edit-substitute.astro:22`
  - `new.astro:31` (`listRedirect(parseListView(params))`, `null` = goła lista)

  Komentarze przy `:55`, `:37`, `:38` i `:41` w tych plikach mówią, że bez poprawnego widoku w URL formularz wraca do własnego widoku. Log wewnątrz `parseListView` trafiałby więc do Workers Logs przy każdym wejściu na te strony z niepełnym URL-em. Dlatego musi być w ścieżce POST.
- Kontrakt `parseListView` przypina `tests/unit/list-view.test.ts:26-69` (null przy złym `ingredient` `:47`, złym `category` `:52`; pusta kategoria `:57`). Zmiana typu zwracanego przez `parseListView` dotknęłaby pięciu stron `.astro`. Funkcja obok, która nazywa złe pole, albo opakowanie dla ścieżki POST zostawia te strony bez zmian.

### 3. Co jest w `src/lib/log.ts`

- `logBadForm` (`:118-125`) daje `console.warn(new Error("[form] POST <route>: body is not form data (Content-Type: <ct>)", { cause }))`. Treści ciała nie loguje (`:121`).
- Nagłówek modułu (`:1-12`) ustala, że to jedyne miejsce w `src/lib/`, które woła `console.*`. Przedrostek `[form]` jest opisany jako „a POST body that is not form data” (`:6`), a poziom `warn` (`:10`). Linia o złym polu widoku nie ma jeszcze funkcji ani opisu w nagłówku. Nowa funkcja (np. „invalid field <nazwa>”) wymaga dopisania przedrostka i poziomu do nagłówka.
- Reguła danych (`:11-12`) zakazuje logowania danych użytkownika i query stringów. Wartości pól widoku pochodzą od klienta: `q` to tekst wyszukiwania, a zepsute `ingredient` może zawierać dowolny tekst. Do linii trafia więc tylko nazwa pola. Tak brzmi też kierunek naprawy w audycie (`:97`: „a warn naming the field, no values”).

### 4. Sąsiednie gałęzie z tym samym objawem (poza listą W6)

- `substitutes/best.ts:43-46`: `is_best` inne niż `"1"`/`"0"` → `listRedirect(view, { error: INVALID_FORM }, substituteId)`, bez logu. To ten sam komunikat i ta sama klasa przyczyny (ukryte pole formularza listy), a audyt jej nie wymienia.
- Id z ukrytego pola, które nie jest uuid, kończy się komunikatem „Nie znaleziono …” bez logu:
  - `ingredients/delete.ts:51-54` (`ingredient_id`)
  - `ingredients/rename.ts:51-54` (`ingredient_id`)
  - `substitutes/best.ts:38-41` (`substitute_id`)
  - `substitutes/delete.ts:48-51` (`substitute_id`)
  - `substitutes/update.ts:76-79` (`substitute_id`)

  Odpowiedź nie odróżnia się od rzeczywistego „nie znaleziono” z serwisu, który od fixu nr 1 loguje `logExpected(…, "not_found")` (`log.ts:62-74`). Audyt zalicza „wrong id” do W4 (`:95`). Endpointowy `isUuid` nie jest jednak wymieniony ani w W4, ani w W6.
- `ingredients.ts:86-87`: pusta albo nie-uuid `category_id` to walidacja pola z `error_field` (wybór z listy). Ta gałąź ma czytelny komunikat przy polu i nie należy do W6.

### 5. Jak to przetestować

- **Unit** (`test-plan.md:127-138`): wolno importować funkcje z `@/lib/...`, nie wolno handlera trasy (`:138`). `Request` z Node 22 daje prawdziwy błąd `formData()` (sekcja 1), więc funkcja w `src/lib/`, która czyta ciało, loguje przez `logBadForm` i zwraca `null`, jest czystym celem testu unit: bez Supabase, bez mocków. Wzorzec szpiegów i asercji (jedno `warn`, `Error`, dokładny tekst, `cause`, brak ciała) jest w `tests/unit/auth-error-logging.test.ts:345-366`. Tak samo testuje się odczyt widoku z nazwą złego pola (`ingredient` / `category`, bez wartości), z wierszami jak w `tests/unit/list-view.test.ts`.
- **Http** (`test-plan.md:189-194`): testy wysyłają żądania do osobnego procesu `npm run dev`, więc nie widzą jego `console.*`. Obecny zestaw pilnuje zachowania, które fix ma zostawić bez zmian:
  - 6 endpointów danych × 3 ciała z `NON_FORM_BODIES` (`validation.test.ts:49-55`, `:60`, `:110-111`);
  - wiersze „without any field” dla `/api/ingredients/rename` (`:166-172`) i `/api/substitutes/update` (`:189-195`), które przechodzą przez `parseListView` → `null`;
  - wiersz `/api/ingredients without any field` (`:115-121`), który kończy się walidacją pól, a nie `catch`.

  Wyrocznia to 3xx, dokładna ścieżka `page`, niepusty `error`, status < 500 i niezmienione wiersze konta (`test-plan.md:192`).
- **Podpięcie w endpointach**: automatycznie widać tylko to, że przekierowania się nie zmieniły (http). To, że endpoint woła helper z właściwą trasą, zostaje do sprawdzenia ręcznie w terminalu z `npm run dev` albo przez statyczne sprawdzenie. W fixie nr 2 podpięcie sign-up/sign-out sprawdzono ręcznie i zaakceptowano to w impl-review (archiwum, `reviews/impl-review.md:105-108`). `eslint.config.js` nie ustawia `no-empty` (grep). Domyślna reguła ESLint uznaje blok z samym komentarzem za niepusty, więc lint nie złapie dziś takiego `catch`. Tego nie sprawdzałem uruchomieniem.

## Code References

- `src/pages/api/auth/signin.ts:8-20`: wzorzec `ROUTE` + `catch (cause)` + `logBadForm`.
- `src/lib/log.ts:1-12`: kontrakt modułu (jedyny `console.*` w `src/lib/`, przedrostki, poziomy, zakaz danych).
- `src/lib/log.ts:118-125`: `logBadForm`.
- `src/lib/list-view.ts:31-42`: `parseListView`, warunek `null` w `:34`.
- `src/pages/api/ingredients.ts:52-68`: kolejność kroków i `catch` w dodawaniu.
- `src/pages/api/ingredients/delete.ts:27-54`, `rename.ts:27-54`: `catch`, odrzucenie widoku, `isUuid` id.
- `src/pages/api/substitutes/best.ts:14-46`: `catch`, odrzucenie widoku, `isUuid`, `is_best`.
- `src/pages/api/substitutes/delete.ts:24-51`, `update.ts:52-79`: `catch`, odrzucenie widoku, `isUuid`.
- `src/pages/ingredients/{delete-ingredient,delete-substitute,edit-ingredient,edit-substitute,new}.astro`: GET-owe wywołania `parseListView` (fallback, nie błąd).
- `tests/unit/auth-error-logging.test.ts:345-366`: test `logBadForm`.
- `tests/unit/list-view.test.ts:26-69`: kontrakt `parseListView`.
- `tests/http/validation.test.ts:47-121`, `:166-195`: macierz ciał nie-formularzy i wiersze „without any field”.
- `context/foundation/test-plan.md:127-138`, `:174-194`: granice unit i http.

## Architecture Insights

- Fixy nr 1 i 2 trzymają logikę „błąd → log → wynik dla użytkownika” w `src/lib/` (serwisy; `src/lib/auth.ts` z `readUser`/`reportAuthError`), a endpoint robi jedno wywołanie. Dzięki temu log ma test unit lub services bez importu handlera. W6 pasuje do tego samego kształtu: helper czytający ciało i helper czytający widok z logiem, a w endpointach zamiana bloków na wywołania.
- `parseListView` jest wspólna dla POST (błąd) i GET (fallback). Log należy do strony POST, a sama funkcja zostaje czysta.
- Przekierowania i komunikaty są kontraktem przypiętym w testach http. Fix W6 dodaje tylko log i nie zmienia odpowiedzi.

## Historical Context (from prior changes)

- `context/archive/2026-11-27-observability-auth-error-logging/plan.md:54`: W6 odłożono jawnie do fixu nr 3 („tu powstaje tylko `logBadForm`, którego użyją”). **Potwierdzone**: `logBadForm` istnieje, a sześć endpointów go nie używa.
- `…/plan.md:216`: kontrakt `logBadForm`. **Potwierdzone**: zgodny z `log.ts:123-124`.
- `…/reviews/impl-review.md:96-108` (F5): podpięcie endpointów sprawdzono automatycznie tylko dla sign-in, resztę ręcznie, i dodano unit `logBadForm`. **Potwierdzone** (`tests/unit/auth-error-logging.test.ts:345-366`). To precedens dla sposobu dowodu podpięcia w tym fixie.
- Audyt `:97` (W6) i `:144`: „8 catch sites (6 without binding, all `formData()`)”. **Potwierdzone dla `src/pages/api`**: 8 wywołań `formData()`, z czego 6 bez wiązania. Od fixu nr 2 dwa wywołania w auth mają `catch (cause)`. Pełnego sweepu `catch` w `src/` dziś nie powtarzałem.
- Audyt `:135`: W6 potwierdza F6 część 1 z `context/archive/2026-11-21-testing-validation-and-gates/follow-ups/review-fixes.md`. Pliku nie czytałem ponownie, bo audyt już go rozstrzygnął.

## Related Research

- Nie dotyczy. Poprzedni change (fix nr 2) nie miał `research.md`. Najbliższy jest sam audyt: `context/audits/observability/2026-11-26_auth-writes-lookup.md`.

## Open Questions

Decyzje dla `/10x-plan`. Fakty powyżej są ustalone.

1. **Zakres**: tylko lista W6 (6 × `formData()`, 5 × `parseListView`), czy też `is_best` w `best.ts:43-46` (ten sam komunikat i klasa) oraz pięć endpointowych `isUuid` → „Nie znaleziono …”? Rekomendacja: dołączyć `is_best`, bo to ten sam objaw. `isUuid` zostawić do W4, bo to inny komunikat i inny poziom szumu: losowe id od klienta są też w testach izolacji.
2. **Kształt helpera i miejsce**: np. `readForm(request, route): Promise<FormData | null>` w nowym module `src/lib/` (bez `console.*`, loguje przez `log.ts`). Do tego odczyt widoku, który na `null` loguje nazwę pola (np. `listViewProblem(source): "ingredient" | "category" | null` obok `parseListView` i nowa funkcja w `log.ts`). Czy sign-in i sign-up też przejść na `readForm`, żeby wzorzec był jeden?
3. **Format linii o złym polu**: np. `[form] POST <route>: invalid field <ingredient|category>` na `warn`, z dopisaniem do nagłówka `log.ts`.
4. **Dowód podpięcia**: ręcznie w terminalu z dev (jak w fixie nr 2) czy dodatkowo statyczne sprawdzenie, że w `src/pages/api` nie ma `catch {` bez wiązania (np. w `scripts/db-access.mjs` albo jako reguła ESLint)?
