import type { APIContext, MiddlewareNext } from "astro";
import { defineMiddleware } from "astro:middleware";
import { SUPABASE_KEY, SUPABASE_URL } from "astro:env/server";
import { AUTH_OUTAGE_MESSAGE } from "@/lib/auth";
import { isErrorRender, withRouteErrorLog } from "@/lib/route-errors";
import { authenticateRequest } from "@/lib/supabase";

const PROTECTED_ROUTES = ["/dashboard", "/ingredients"];

async function handle(context: APIContext, next: MiddlewareNext): Promise<Response> {
  // Astro renders 500.astro through the middleware after a route threw, with the original URL: no GoTrue call and no
  // redirect of a protected route there, so the error page is shown as it is.
  if (isErrorRender(context.routePattern)) {
    context.locals.user = null;
    context.locals.supabase = null;
    return next();
  }

  // One client per request: it resolves the user here, and pages and endpoints query with it (locals.supabase).
  // An outage of GoTrue is logged by readUser; it only changes the redirect of a protected route.
  const { supabase, user, outage } = await authenticateRequest(
    { url: SUPABASE_URL, key: SUPABASE_KEY },
    { headers: context.request.headers, pathname: context.url.pathname },
    context.cookies,
  );
  context.locals.supabase = supabase;
  context.locals.user = user;

  if (PROTECTED_ROUTES.some((route) => context.url.pathname.startsWith(route))) {
    if (!context.locals.user) {
      if (outage) {
        return context.redirect(`/auth/signin?error=${encodeURIComponent(AUTH_OUTAGE_MESSAGE)}`);
      }
      return context.redirect("/auth/signin");
    }
  }

  return next();
}

// Every exception from the route or from the logic above leaves one [route] line and an empty 500, which Astro
// replaces with src/pages/500.astro (src/lib/route-errors.ts).
export const onRequest = defineMiddleware((context, next) => withRouteErrorLog(context, () => handle(context, next)));
