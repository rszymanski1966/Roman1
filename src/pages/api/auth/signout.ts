import type { APIRoute } from "astro";
import { reportAuthError } from "@/lib/auth";

export const POST: APIRoute = async (context) => {
  const supabase = context.locals.supabase;
  if (supabase) {
    const { error } = await supabase.auth.signOut();
    // A failed sign-out is logged; the user still ends on / (auth-js already treats 401/403/404 as success).
    if (error) reportAuthError("signOut", error, "/api/auth/signout");
  }
  return context.redirect("/");
};
