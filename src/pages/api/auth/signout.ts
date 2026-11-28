import type { APIRoute } from "astro";
import { reportAuthError } from "@/lib/auth";
import { createClient } from "@/lib/supabase";

export const POST: APIRoute = async (context) => {
  const supabase = createClient(context.request.headers, context.cookies);
  if (supabase) {
    const { error } = await supabase.auth.signOut();
    // A failed sign-out is logged; the user still ends on / (auth-js already treats 401/403/404 as success).
    if (error) reportAuthError("signOut", error, "/api/auth/signout");
  }
  return context.redirect("/");
};
