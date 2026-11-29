# Log ciała, które nie jest formularzem, i odrzuconych pól w endpointach POST: plan implementacji

## Overview

Fix nr 3 z audytu observability (`context/audits/observability/2026-11-26_auth-writes-lookup.md` §6 :128) zamyka W6 (:97). Puste `catch {}` przy `formData()` w sześciu endpointach danych, pięć cichych odrzuceń `parseListView` i zła wartość `is_best` w `best.ts` dostają po jednej linii `console.warn`. Linia zawiera trasę oraz Content-Type albo nazwy złych pól, nigdy wartości. Przekierowania i komunikaty dla użytkownika się nie zmieniają.

## Current State Analysis

Pełne ustalenia: `context/changes/observability-form-body-logging/research.md`. Najważniejsze:

- Sześć bloków `} catch {` bez wiązania przy `formData()`. Każdy przekierowuje z „Nieprawidłowe dane formularza.” i nie zostawia śladu:
  - `src/pages/api/ingredients.ts:65`
  - `ingredients/delete.ts:40`
  - `ingredients/rename.ts:40`
  - `substitutes/best.ts:27`
  - `substitutes/delete.ts:37`
  - `substitutes/update.ts:65`

  W `src/pages` i `src/middleware.ts` logują dziś tylko `signin.ts` i `signup.ts`, które mają `catch (cause)` + `logBadForm`.
- Pięć odrzuceń widoku `parseListView(form)` → `null` → `listRedirect(null, { error: INVALID_FORM })`, bez logu:
  - `ingredients/delete.ts:46-49`
  - `rename.ts:46-49`
  - `best.ts:33-36`
  - `substitutes/delete.ts:43-46`
  - `update.ts:71-74`

  `parseListView` (`src/lib/list-view.ts:31-42`) nie mówi, które pole zawiodło (`ingredient` czy `category`, `:34`). Woła ją też pięć stron `.astro` (GET), gdzie `null` jest zwykłym fallbackiem. Log nie może więc siedzieć w samej funkcji.
- `best.ts:43-46`: `is_best` inne niż `"1"`/`"0"` daje ten sam komunikat, bez logu. Tej gałęzi nie ma w audycie.
- W endpointach danych kolejność kroków to: klient `null`, potem brak `locals.user`, potem `formData()`. W sign-in i sign-up `formData()` jest krokiem pierwszym.
- `logBadForm(route, contentType, cause)` jest gotowy (`src/lib/log.ts:118-125`) i ma unit (`tests/unit/auth-error-logging.test.ts:345-366`).
- Unit nie importuje handlerów (`context/foundation/test-plan.md:138`), a testy http nie widzą konsoli serwera dev.

## Desired End State

- Każdy z 8 endpointów POST czyta ciało przez `readForm(request, ROUTE)`. Gdy ciało nie jest formularzem, pojawia się jedna linia `warn`: `[form] POST <route>: body is not form data (Content-Type: <ct>)`, z błędem parsowania jako `cause`.
- Każdy z 5 endpointów z widokiem listy czyta go przez `readListView(form, ROUTE)`. Odrzucony widok daje jedną linię `warn`: `[form] POST <route>: invalid field <pole>[, <pole>]`, z polami w kolejności `ingredient`, `category`.
- `best.ts` przy złym `is_best` loguje `[form] POST /api/substitutes/best: invalid field is_best`.
- Statusy, `location` i komunikaty są identyczne jak dziś. Przypięte są w `tests/http/validation.test.ts`, z jednym nowym wierszem dla `is_best`.
- `npm run lint` łamie się, gdy plik w `src/pages/api/` woła `.formData()` albo `parseListView` bezpośrednio.

Weryfikacja: `npm run test:unit` (nowy plik testów), `npm run lint`, `npm run test:http`, smoke oraz ręczny przegląd linii `[form]` w terminalu z `npm run dev` podczas `npm run test:http`.

### Key Discoveries:

- `signin.ts:8-20`: wzorzec stałej `ROUTE` (pathname, nigdy query) i Content-Type `headers.get("content-type") ?? "none"`.
- `src/lib/log.ts:1-12`: `log.ts` jest jedynym miejscem w `src/lib/`, które woła `console.*`, i opisuje przedrostki i poziomy w nagłówku. Nowa funkcja trafia tam i musi zostać dopisana do nagłówka.
- `src/lib/list-view.ts:16-24`: `FieldSource` (FormData albo URLSearchParams) i przycinanie pól. Funkcja nazywająca złe pola musi czytać pola tak samo jak `parseListView`, inaczej oba wyniki się rozjadą.
- Node 22: `new Request(url, { method: "POST", body: "{}", headers: { "content-type": "application/json" } }).formData()` odrzuca `TypeError`. `POST` bez ciała i bez nagłówka także. Ciało tekstowe bez nagłówka dostaje `text/plain;charset=UTF-8`, więc przypadek „none” w teście to żądanie bez ciała.
- `eslint.config.js:16-40`: `no-restricted-syntax` nie jest dziś ustawione nigdzie, więc nowy blok dla `src/pages/api/**/*.ts` niczego nie nadpisuje.

## What We're NOT Doing

- Endpointowe `isUuid` na id z ukrytego pola → „Nie znaleziono …” (`delete.ts:51-54`, `rename.ts:51-54`, `best.ts:38-41`, `substitutes/delete.ts:48-51`, `update.ts:76-79`). Zostaje do W4, bo losowe id są też w testach izolacji i dawałyby szum.
- Walidacja pól formularza dodawania i edycji (`ingredients.ts:82-98`, `update.ts:89-93`). To błędy użytkownika z `error_field`, a nie zepsuty markup.
- Log na stronach GET przy `parseListView` → `null`. Tam to fallback, nie błąd.
- Zmiana typu zwracanego przez `parseListView`, zmiana przekierowań, komunikatów i statusów (np. 400 zamiast 302).
- Fixy 4–6 z audytu (P1, 503, A6, L3).

## Implementation Approach

Ten sam kształt co w fixach 1 i 2: logika „przeczytaj, zaloguj, zwróć `null`” trafia do `src/lib/` i ma test unit. W endpoincie zostaje jedno wywołanie. Faza 1 robi helpery test-first, na prawdziwym `Request` z Node, bez mocków. Faza 2 przepina endpointy, dokłada regułę ESLint, która pilnuje podpięcia w CI, a na koniec dokumentację. Odpowiedzi endpointów się nie zmieniają, więc obecny `tests/http/validation.test.ts` jest testem regresji.

## Critical Implementation Details

- **Edycja w `src/pages/` przy działającym `npm run dev`**: zapis przez narzędzie Edit (plik `*.tmp.*`) potrafi zabić serwer dev (ENOENT). Przy działającym dev zapisuj w miejscu (`cp` / `fs.writeFileSync`). Nie odpalaj `npm run build` ani `astro check`, gdy dev działa.
- **Limit logowań**: pełny przebieg `npm test` + `test:http` to ok. 29 logowań przy limicie 30 na 5 min. Smoke odpalaj dopiero po przerwie, nie zaraz po `test:http`.

## Phase 1: Helpery odczytu ciała i widoku (test-first)

### Overview

Nowa funkcja logu i dwa helpery w `src/lib/`. Testy unit są czerwone przed kodem i zielone po nim. Endpointy na razie się nie zmieniają.

### Changes Required:

#### 1. Test kontraktu (czerwony przed zmianą)

**File**: `tests/unit/form-body-logging.test.ts` (nowy)

**Intent**: Przypina linie `[form]` i to, że wartości nie trafiają do konsoli. Szpiedzy `console.warn`/`console.error` w `beforeEach`, przywracani w `afterEach`, jak w `tests/unit/auth-error-logging.test.ts`. Nagłówek pliku nazywa audyt W6 i ten plan jako źródła wyroczni.

**Contract**: Przypadki (oczekiwane wartości to literały):
- `readForm`:
  - JSON z `Content-Type: application/json` → `null`, jedno `warn` z `Error` o treści `[form] POST /api/substitutes/best: body is not form data (Content-Type: application/json)`, `cause` jest `TypeError`, ciało (znacznik w JSON-ie) nie występuje w argumentach.
  - `POST` bez ciała → `null`, linia z `(Content-Type: none)`.
  - Poprawne `application/x-www-form-urlencoded` → `FormData` z polami, zero wywołań konsoli.
- `invalidListViewFields` (`it.each`):

  | `ingredient` | `category` | wynik |
  |---|---|---|
  | brak | uuid | `["ingredient"]` |
  | `"nie-uuid"` | uuid | `["ingredient"]` |
  | uuid | `"nie-uuid"` | `["category"]` |
  | `"nie-uuid"` | `"nie-uuid"` | `["ingredient", "category"]` |
  | uuid | `""` | `[]` |
  | uuid | uuid | `[]` |

  W każdym wierszu `parseListView` zwraca `null` dokładnie wtedy, gdy wynik jest niepusty.
- `readListView`:
  - zły widok → `null` i jedno `warn` o treści `[form] POST /api/ingredients/rename: invalid field ingredient, category`; wartości pól i `q` (znacznik) nie występują w konsoli;
  - poprawny widok → ten sam obiekt co `parseListView`, zero wywołań konsoli.
- `logInvalidFields("/api/substitutes/best", ["is_best"])` → jedno `warn`: `[form] POST /api/substitutes/best: invalid field is_best`.

#### 2. Moduł logu

**File**: `src/lib/log.ts`

**Intent**: Dodaje linię o złych polach formularza. Nagłówek dostaje opis: przedrostek `[form]` obejmuje też złe pola, poziom `warn`, w linii są tylko nazwy pól.

**Contract**: `logInvalidFields(route: string, fields: readonly string[]): void` → `console.warn("[form] POST <route>: invalid field <fields.join(", ")>")`. Zwykły string, bez `Error` i `cause`, jak `logExpected`. `fields` to stałe nazwy z kodu, nigdy wartości.

#### 3. Odczyt ciała

**File**: `src/lib/form-body.ts` (nowy)

**Intent**: Jedno miejsce, w którym POST czyta ciało i loguje ciało, które nie jest formularzem. Bez `console.*`, loguje przez `log.ts`.

**Contract**: `readForm(request: Request, route: string): Promise<FormData | null>`. Gdy `request.formData()` odrzuci, woła `logBadForm(route, request.headers.get("content-type") ?? "none", cause)` i zwraca `null`. `route` to ścieżka endpointu bez query.

#### 4. Odczyt widoku listy

**File**: `src/lib/list-view.ts`

**Intent**: Nazwanie złych pól widoku i wersja dla POST, która je loguje. `parseListView` zostaje czysta dla stron GET, a jej wyniki się nie zmieniają (przypina je `tests/unit/list-view.test.ts`).

**Contract**:
- `invalidListViewFields(source: FieldSource): ("ingredient" | "category")[]`, w kolejności `ingredient`, `category`, z tymi samymi regułami co `list-view.ts:34`. `parseListView` korzysta z niej, więc oba wyniki się nie rozjadą.
- `readListView(source: FieldSource, route: string): ListView | null` → wynik `parseListView`, a przy `null` dodatkowo `logInvalidFields(route, invalidListViewFields(source))`.

### Success Criteria:

#### Automated Verification:

- Nowe przypadki w `tests/unit/form-body-logging.test.ts` są czerwone przed zmianą w `src/lib/`
- Te same przypadki zielone po zmianie, a `tests/unit/list-view.test.ts` i `tests/unit/auth-error-logging.test.ts` bez zmian zielone: `npm run test:unit`
- `npm run lint` (bez nowych ostrzeżeń `no-console` poza `src/lib/log.ts`)

**Implementation Note**: Po zielonych kryteriach automatycznych zatrzymaj się przed fazą 2.

---

## Phase 2: Podpięcie w endpointach, reguła ESLint i dokumentacja

### Overview

Osiem endpointów przechodzi na helpery, `best.ts` loguje zły `is_best`, reguła ESLint pilnuje, że w `src/pages/api/` nie ma bezpośredniego odczytu, a dokumentacja dostaje nową konwencję.

### Changes Required:

#### 1. Endpointy

**File**: `src/pages/api/ingredients.ts`, `src/pages/api/ingredients/{delete,rename}.ts`, `src/pages/api/substitutes/{best,delete,update}.ts`, `src/pages/api/auth/{signin,signup}.ts`

**Intent**: Bloki `try { formData() } catch` zastępuje `readForm`, a `parseListView(form)` zastępuje `readListView`. Każdy plik dostaje stałą `ROUTE` jak w `signin.ts:8-9`. W `best.ts` gałąź złego `is_best` woła `logInvalidFields(ROUTE, ["is_best"])` przed przekierowaniem. Kolejność kroków, przekierowania i komunikaty bez zmian. W sign-in i sign-up znikają import `logBadForm` i komentarz przy `catch`.

**Contract**: `ROUTE` = ścieżka pliku pod `src/pages`:
- `/api/ingredients`
- `/api/ingredients/delete`
- `/api/ingredients/rename`
- `/api/substitutes/best`
- `/api/substitutes/delete`
- `/api/substitutes/update`
- `/api/auth/signin`
- `/api/auth/signup`

`null` z helpera prowadzi do tego samego przekierowania co dziś.

#### 2. Reguła ESLint

**File**: `eslint.config.js`

**Intent**: Pusty `catch` przy `formData()` albo cichy `parseListView` w nowym endpoincie ma łamać `npm run lint`, które CI uruchamia w jobie `checks`.

**Contract**: Nowy blok `files: ["src/pages/api/**/*.ts"]` z `no-restricted-syntax: "error"` i dwoma selektorami:
- `CallExpression[callee.property.name='formData']`, z komunikatem wskazującym `readForm` z `@/lib/form-body`;
- `CallExpression[callee.name='parseListView']`, z komunikatem wskazującym `readListView` z `@/lib/list-view`.

Blok stoi w eksporcie przed `eslintPluginPrettier`.

#### 3. Wiersz testu HTTP dla `is_best`

**File**: `tests/http/validation.test.ts`

**Intent**: Gałąź `best.ts:43-46` nie ma dziś testu. Nowy wiersz przypina jej przekierowanie i wywołuje linię `is_best` podczas ręcznego przeglądu.

**Contract**: Wiersz `/api/substitutes/best with is_best outside 1 and 0`:
- `session: "user"`;
- `send: { form: (ids) => ({ substitute_id: ids.substitute, ...view(ids), is_best: "2" }) }`;
- `page: "/ingredients"`.

Wyrocznia jak w pozostałych wierszach: 3xx, `pathname`, niepusty `error`, wiersze konta bez zmian.

#### 4. Dokumentacja

**File**: `CLAUDE.md`, `context/foundation/test-plan.md`, `context/changes/observability-form-body-logging/change.md`

**Intent**: Następny endpoint ma od razu użyć helperów.

**Contract**:
- `CLAUDE.md`: punkt **API routes** dostaje zdanie, że endpoint POST czyta ciało przez `readForm` (`src/lib/form-body.ts`), a widok listy przez `readListView`; oba logują, a `npm run lint` pilnuje tego w `src/pages/api/`. Commit obejmuje tylko te hunki, bo w drzewie są niezacommitowane zmiany toolkitu w `CLAUDE.md`.
- `test-plan.md`:
  - §6.1: `tests/unit/form-body-logging.test.ts` jako plik referencyjny dla helperów `src/lib/` z logiem, na prawdziwym `Request`;
  - §6.4 (Walidacja): nowy endpoint POST czyta ciało przez `readForm`, a lint to wymusza.
- `change.md` (Notes): zamyka W6 i gałąź `is_best`; endpointowe `isUuid` zostaje do W4.

### Success Criteria:

#### Automated Verification:

- `npm run lint` zielony (reguła nie zgłasza żadnego pliku po przepięciu)
- Kontrola reguły: tymczasowe bezpośrednie `context.request.formData()` w `src/pages/api/substitutes/best.ts` daje błąd `no-restricted-syntax` w `npx eslint src/pages/api/substitutes/best.ts`; po cofnięciu zielony
- `npm run test:unit` i `npm run lint:db-access`
- Testy HTTP zielone przy działającym `npm run dev`, z nowym wierszem `is_best`: `npm run test:http`
- Smoke zielony przy działającym `npm run dev` (po przerwie na limit logowań)

#### Manual Verification:

- Podczas `npm run test:http` terminal z dev pokazuje linie `[form]` dla 8 tras, `invalid field ingredient` (rename, update) i `invalid field is_best`, bez wartości pól i hasła
- Zwykłe dodanie, edycja, „najlepszy” i usunięcie działają jak przed zmianą i nie zostawiają linii `[form]`

Szczegóły do 2.6: linie `[form] POST <route>: body is not form data (Content-Type: …)` dla 8 tras; `invalid field ingredient` z wierszy „without any field” dla `/api/ingredients/rename` i `/api/substitutes/update`; `invalid field is_best` dla `/api/substitutes/best`.

**Implementation Note**: Po zielonych kryteriach automatycznych zatrzymaj się na ręczny przegląd przed zamknięciem zmiany.

---

## Testing Strategy

### Unit Tests:

- `readForm` na prawdziwym `Request` z Node: JSON, brak ciała (Content-Type „none”), poprawny formularz bez logu.
- `invalidListViewFields`: tabela pól (brak, nie-uuid, pusta kategoria, oba złe) i zgodność z `parseListView`.
- `readListView` i `logInvalidFields`: dokładne linie, brak wartości w konsoli.

### Integration Tests:

- `tests/http/validation.test.ts` bez zmian w istniejących wierszach (6 endpointów danych i 2 auth × 3 ciała nie-formularze, wiersze „without any field”) plus nowy wiersz `is_best`. Pilnuje, że przekierowania są identyczne.
- `tests/http/isolation.test.ts` i smoke jako regresja zwykłych ścieżek formularzy.

### Manual Testing Steps:

1. Uruchom `npm run dev` w osobnym terminalu, potem `npm run test:http`, i przejrzyj linie `[form]` (lista w kryteriach fazy 2).
2. Sprawdź, że żadna linia nie zawiera `Walidacja…`, e-maila ani hasła z testów.
3. Wykonaj w przeglądarce dodanie, edycję, „najlepszy” i usunięcie: brak linii `[form]`.

## Performance Considerations

Brak. Jedno wywołanie funkcji zamiast `try`/`catch` inline, a log tylko na ścieżce błędu.

## Migration Notes

Brak migracji. Po deployu linie pojawiają się w Workers Logs pod przedrostkiem `[form]`.

## References

- Research: `context/changes/observability-form-body-logging/research.md`
- Audyt: `context/audits/observability/2026-11-26_auth-writes-lookup.md` (W6 :97, §6 :128)
- Wzorzec: `src/pages/api/auth/signin.ts:8-20`, `src/lib/log.ts:118-125`, `tests/unit/auth-error-logging.test.ts:345-366`
- Poprzedni fix: `context/archive/2026-11-27-observability-auth-error-logging/plan.md:54`, `reviews/impl-review.md:96-108`

## Progress

> Convention: `- [ ]` pending, `- [x]` done. Append ` — <commit sha>` when a step lands. Do not rename step titles. See `references/progress-format.md`.

### Phase 1: Helpery odczytu ciała i widoku (test-first)

#### Automated

- [x] 1.1 Nowe przypadki w `tests/unit/form-body-logging.test.ts` są czerwone przed zmianą w `src/lib/` — c9ac3c4
- [x] 1.2 Te same przypadki zielone po zmianie, a `tests/unit/list-view.test.ts` i `tests/unit/auth-error-logging.test.ts` bez zmian zielone: `npm run test:unit` — c9ac3c4
- [x] 1.3 `npm run lint` (bez nowych ostrzeżeń `no-console` poza `src/lib/log.ts`) — c9ac3c4

### Phase 2: Podpięcie w endpointach, reguła ESLint i dokumentacja

#### Automated

- [x] 2.1 `npm run lint` zielony (reguła nie zgłasza żadnego pliku po przepięciu) — f9ab52e
- [x] 2.2 Kontrola reguły: tymczasowe bezpośrednie `context.request.formData()` w `src/pages/api/substitutes/best.ts` daje błąd `no-restricted-syntax` w `npx eslint src/pages/api/substitutes/best.ts`; po cofnięciu zielony — f9ab52e
- [x] 2.3 `npm run test:unit` i `npm run lint:db-access` — f9ab52e
- [x] 2.4 Testy HTTP zielone przy działającym `npm run dev`, z nowym wierszem `is_best`: `npm run test:http` — f9ab52e
- [x] 2.5 Smoke zielony przy działającym `npm run dev` (po przerwie na limit logowań) — f9ab52e

#### Manual

- [x] 2.6 Podczas `npm run test:http` terminal z dev pokazuje linie `[form]` dla 8 tras, `invalid field ingredient` (rename, update) i `invalid field is_best`, bez wartości pól i hasła — f9ab52e
- [x] 2.7 Zwykłe dodanie, edycja, „najlepszy” i usunięcie działają jak przed zmianą i nie zostawiają linii `[form]` — f9ab52e
