---
change_id: observability-form-body-logging
title: Observability form body logging
status: archived
created: 2026-11-29
updated: 2026-11-29
archived_at: 2026-11-29T16:30:45Z
---

## Notes

Fix nr 3 z audytu `context/audits/observability/2026-11-26_auth-writes-lookup.md` (§6 :128). Zamyka:

- **W6**: sześć pustych `catch {}` przy `formData()` w endpointach danych → `readForm` (`src/lib/form-body.ts`) z linią `[form] POST <route>: body is not form data (Content-Type: …)`. Pięć cichych odrzuceń `parseListView` → `readListView` z linią `[form] POST <route>: invalid field <pole>[, <pole>]`.
- **Spoza audytu**: zły `is_best` w `src/pages/api/substitutes/best.ts` → `[form] POST /api/substitutes/best: invalid field is_best`.
- Sign-in i sign-up też czytają ciało przez `readForm`. Reguła `no-restricted-syntax` w `eslint.config.js` pilnuje tego w `src/pages/api/`.

Zostaje do **W4**: endpointowe `isUuid` na id z ukrytego pola → „Nie znaleziono …” bez logu (`ingredients/delete.ts`, `rename.ts`, `substitutes/best.ts`, `delete.ts`, `update.ts`).
