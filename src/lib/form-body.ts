import { logBadForm } from "@/lib/log";

/**
 * The body of a form POST, or null when it is not form data (JSON, empty, no Content-Type). Without this a non-form
 * body would surface as an unhandled 500; the endpoint answers null with its usual "Nieprawidłowe dane formularza."
 * redirect. The failure is logged once with the route and the Content-Type (logBadForm), never the body: it may
 * carry a password or other user data. `route` is the endpoint's path, never with a query.
 */
export async function readForm(request: Request, route: string): Promise<FormData | null> {
  try {
    return await request.formData();
  } catch (cause) {
    logBadForm(route, request.headers.get("content-type") ?? "none", cause);
    return null;
  }
}
