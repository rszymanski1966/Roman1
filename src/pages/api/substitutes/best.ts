import type { APIRoute } from "astro";
import { createClient } from "@/lib/supabase";
import { readForm } from "@/lib/form-body";
import { listRedirect, readListView } from "@/lib/list-view";
import { logInvalidFields } from "@/lib/log";
import { bestSwapNotice, isUuid, setBestSubstitute } from "@/lib/services/substitutes";

// The route this endpoint answers, as it goes to the log (never the query).
const ROUTE = "/api/substitutes/best";
const INVALID_FORM = "Nieprawidłowe dane formularza.";

function field(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === "string" ? value.trim() : "";
}

/** Marks (is_best = "1") or unmarks (is_best = "0") a substitute as the best one of its pair, from the list page. */
export const POST: APIRoute = async (context) => {
  const supabase = createClient(context.request.headers, context.cookies);
  if (!supabase) {
    return context.redirect(listRedirect(null, { error: "Baza danych nie jest skonfigurowana." }));
  }

  if (!context.locals.user) {
    return context.redirect("/auth/signin");
  }

  // A body that is not form data is logged by readForm and gives null.
  const form = await readForm(context.request, ROUTE);
  if (!form) {
    return context.redirect(listRedirect(null, { error: INVALID_FORM }));
  }

  // The view to return to (ingredient, category, q, match); malformed ids are logged and give null (readListView).
  const view = readListView(form, ROUTE);
  if (!view) {
    return context.redirect(listRedirect(null, { error: INVALID_FORM }));
  }

  const substituteId = field(form, "substitute_id");
  if (!isUuid(substituteId)) {
    return context.redirect(listRedirect(view, { error: "Nie znaleziono zamiennika." }));
  }

  const isBestValue = field(form, "is_best");
  if (isBestValue !== "1" && isBestValue !== "0") {
    // A hidden field of the list's form: anything else means broken markup or a forged request.
    logInvalidFields(ROUTE, ["is_best"]);
    return context.redirect(listRedirect(view, { error: INVALID_FORM }, substituteId));
  }

  // The service returns a short, user-safe message on failure (no SQL details).
  const result = await setBestSubstitute(supabase, substituteId, isBestValue === "1");
  if (result.error !== null) {
    return context.redirect(listRedirect(view, { error: result.error }, substituteId));
  }

  // Only a swap gets a notice; marking without a previous best or unmarking is visible on the list itself.
  const { substituteName, replacedName } = result.data;
  if (replacedName !== null) {
    return context.redirect(listRedirect(view, { notice: bestSwapNotice(replacedName, substituteName) }));
  }
  return context.redirect(listRedirect(view));
};
