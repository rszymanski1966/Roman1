// The middleware's guard for exceptions thrown in a route (or in the middleware itself). Without it Astro catches
// the exception, logs only the bare stack string and answers an empty 500. With it the exception leaves one [route]
// line (src/lib/log.ts logRouteError) and the empty 500 still goes back to Astro, which renders src/pages/500.astro
// in its place. No astro:* imports, so tests/unit/route-errors.test.ts covers it.
import { logRouteError } from "@/lib/log";

/** The parts of Astro's middleware context the wrapper needs. */
export interface RouteContext {
  request: Request;
  url: URL;
  routePattern: string;
}

/** True when Astro renders the error page (500.astro) after a route threw: no auth, no redirect there. */
export function isErrorRender(routePattern: string): boolean {
  return routePattern === "/500";
}

/**
 * Runs the middleware's logic. A thrown exception or a rejected promise is logged as one [route] line and becomes an
 * empty 500, which Astro replaces with 500.astro.
 */
export async function withRouteErrorLog(context: RouteContext, run: () => Promise<Response>): Promise<Response> {
  try {
    // `return await`: a bare `return run()` would let the rejection escape the try.
    return await run();
  } catch (error) {
    logRouteError(context.request.method, context.url.pathname, context.routePattern, error);
    return new Response(null, { status: 500 });
  }
}
