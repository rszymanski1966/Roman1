import type { APIRoute } from "astro";
import { reportAuthError } from "@/lib/auth";
import { readCredentials } from "@/lib/auth-fields";
import { readForm } from "@/lib/form-body";
import { createClient } from "@/lib/supabase";

const FORM_PAGE = "/auth/signup";
// The route this endpoint answers, as it goes to the log (never the query).
const ROUTE = "/api/auth/signup";

export const POST: APIRoute = async (context) => {
  // A body that is not form data is logged by readForm (Content-Type only, never the body: it may carry the
  // password) and gives null.
  const form = await readForm(context.request, ROUTE);
  if (!form) {
    return context.redirect(`${FORM_PAGE}?error=${encodeURIComponent("Nieprawidłowe dane formularza.")}`);
  }
  // The confirmation is checked here too: SignUpForm.tsx checks it only with JS.
  const credentials = readCredentials(form, { confirm: true });
  if ("error" in credentials) {
    return context.redirect(`${FORM_PAGE}?error=${encodeURIComponent(credentials.error)}`);
  }

  const supabase = createClient(context.request.headers, context.cookies);
  if (!supabase) {
    return context.redirect(`${FORM_PAGE}?error=${encodeURIComponent("Baza danych nie jest skonfigurowana.")}`);
  }
  const { error } = await supabase.auth.signUp(credentials);

  if (error) {
    // Logged by kind and turned into a Polish message; GoTrue's own message is never shown or logged.
    return context.redirect(`${FORM_PAGE}?error=${encodeURIComponent(reportAuthError("signUp", error, ROUTE))}`);
  }

  return context.redirect("/auth/confirm-email");
};
