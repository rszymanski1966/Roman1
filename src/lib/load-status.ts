// The status of a page whose data load failed (audit L1, context/audits/observability/2026-11-26_auth-writes-lookup.md).
// The page still renders its alert; only the status changes, so Workers Logs tell a failed request from a
// successful one. The cause is already logged by the service (src/lib/services/substitutes.ts), not here.
// Call it in the page's own frontmatter (Astro.response): a status set in a child component such as Layout is too
// late, because the response has already been created when the streamed children render.

/** The part of Astro.response this helper writes. */
export interface ResponseStatus {
  status?: number;
  statusText?: string;
}

/**
 * Sets 503 Service Unavailable when any of the page's load errors is set (a user-safe message from a failed
 * ServiceResult); with no error the response is left as it is. "Not found" (ok(null)) is not an error here.
 */
export function markLoadFailure(response: ResponseStatus, ...errors: (string | null)[]): void {
  if (errors.every((error) => error === null)) return;
  response.status = 503;
  response.statusText = "Service Unavailable";
}
