import type { APIContext, MiddlewareNext } from "astro";
import { defineMiddleware } from "astro:middleware";
import { SUPABASE_URL } from "astro:env/server";
import { AUTH_OUTAGE_MESSAGE, authCookieName, readUser } from "@/lib/auth";
import { isErrorRender, withRouteErrorLog } from "@/lib/route-errors";
import { createClient } from "@/lib/supabase";

const PROTECTED_ROUTES = ["/dashboard", "/ingredients"];

async function handle(context: APIContext, next: MiddlewareNext): Promise<Response> {
  // Astro renders 500.astro through the middleware after a route threw, with the original URL: no GoTrue call and no
  // redirect of a protected route there, so the error page is shown as it is.
  if (isErrorRender(context.routePattern)) {
    context.locals.user = null;
    return next();
  }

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
}

// Every exception from the route or from the logic above leaves one [route] line and an empty 500, which Astro
// replaces with src/pages/500.astro (src/lib/route-errors.ts).
export const onRequest = defineMiddleware((context, next) => withRouteErrorLog(context, () => handle(context, next)));
