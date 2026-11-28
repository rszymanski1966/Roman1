import type { APIRoute } from "astro";
import { reportAuthError } from "@/lib/auth";
import { readCredentials } from "@/lib/auth-fields";
import { logBadForm } from "@/lib/log";
import { createClient } from "@/lib/supabase";

const FORM_PAGE = "/auth/signin";
// The route this endpoint answers, as it goes to the log (never the query).
const ROUTE = "/api/auth/signin";

export const POST: APIRoute = async (context) => {
  let form: FormData;
  try {
    form = await context.request.formData();
  } catch (cause) {
    // Non-form body (JSON, empty, no Content-Type) would otherwise surface as an unhandled 500. Logged with the
    // Content-Type only, never the body: it may carry the password.
    logBadForm(ROUTE, context.request.headers.get("content-type") ?? "none", cause);
    return context.redirect(`${FORM_PAGE}?error=${encodeURIComponent("Nieprawidłowe dane formularza.")}`);
  }
  const credentials = readCredentials(form, { confirm: false });
  if ("error" in credentials) {
    return context.redirect(`${FORM_PAGE}?error=${encodeURIComponent(credentials.error)}`);
  }

  const supabase = createClient(context.request.headers, context.cookies);
  if (!supabase) {
    return context.redirect(`${FORM_PAGE}?error=${encodeURIComponent("Baza danych nie jest skonfigurowana.")}`);
  }
  const { error } = await supabase.auth.signInWithPassword(credentials);

  if (error) {
    // Logged by kind and turned into a Polish message; GoTrue's own message is never shown or logged.
    return context.redirect(`${FORM_PAGE}?error=${encodeURIComponent(reportAuthError("signIn", error, ROUTE))}`);
  }

  return context.redirect("/");
};
