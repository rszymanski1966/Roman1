import { defineMiddleware } from "astro:middleware";
import { SUPABASE_URL } from "astro:env/server";
import { AUTH_OUTAGE_MESSAGE, authCookieName, readUser } from "@/lib/auth";
import { createClient } from "@/lib/supabase";

const PROTECTED_ROUTES = ["/dashboard", "/ingredients"];

export const onRequest = defineMiddleware(async (context, next) => {
  const supabase = createClient(context.request.headers, context.cookies);

  // An outage of GoTrue is logged by readUser; it only changes the redirect of a protected route.
  let outage = false;
  // createClient returns a client only when SUPABASE_URL is set.
  if (supabase && SUPABASE_URL) {
    const result = await readUser(supabase, {
      pathname: context.url.pathname,
      cookieHeader: context.request.headers.get("Cookie"),
      sessionCookieName: authCookieName(SUPABASE_URL),
    });
    context.locals.user = result.user;
    outage = result.outage;
  } else {
    context.locals.user = null;
  }

  if (PROTECTED_ROUTES.some((route) => context.url.pathname.startsWith(route))) {
    if (!context.locals.user) {
      if (outage) {
        return context.redirect(`/auth/signin?error=${encodeURIComponent(AUTH_OUTAGE_MESSAGE)}`);
      }
      return context.redirect("/auth/signin");
    }
  }

  return next();
});
