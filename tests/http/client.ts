// Minimal HTTP client for tests against the running dev server (npm run dev), modelled on scripts/smoke.mjs: one
// cookie jar per session, the Origin header (Astro's checkOrigin rejects form POSTs without it) and no redirect
// following, so a test sees the status and the Location the endpoint chose.

// BASE_URL from the environment, forwarded by vitest.config.ts (Vitest overwrites BASE_URL itself in the workers).
export const BASE_URL = (process.env.HTTP_TEST_BASE_URL ?? "http://localhost:4321").replace(/\/+$/, "");

const SERVER_DOWN =
  `Serwer aplikacji nie odpowiada pod ${BASE_URL}. Uruchom \`npm run dev\` (albo ustaw BASE_URL) ` +
  "i powtórz `npm run test:http`.";

export interface HttpResponse {
  status: number;
  // Same-origin redirects as path + query + hash (so they compare across BASE_URL spellings); "" without a Location.
  location: string;
  body: string;
  // The raw Set-Cookie headers of this response (getSetCookie()), attributes included; [] when it set none.
  setCookies: string[];
}

export type FormFields = Record<string, string>;

/** A request body sent as is; contentType undefined = no Content-Type header at all. */
export interface RawBody {
  body?: string;
  contentType?: string;
}

function relativeLocation(raw: string | null): string {
  if (!raw) return "";
  const url = new URL(raw, BASE_URL);
  return url.origin === new URL(BASE_URL).origin ? `${url.pathname}${url.search}${url.hash}` : url.href;
}

// The Supabase session cookie, whole (`sb-<ref>-auth-token`) or as a chunk (`.0`, `.1`…); never the PKCE
// `-code-verifier`.
const SESSION_COOKIE = /^(sb-.+-auth-token)(?:\.(\d+))?$/;

// @supabase/ssr's encoding of the session cookie value (ssr/dist/module/cookies.js: BASE64_PREFIX + base64url(JSON)).
const BASE64_PREFIX = "base64-";

interface StoredSession {
  // The cookie name without a chunk suffix.
  name: string;
  session: Record<string, unknown> & { expires_at: number };
}

/** One browser-like session: its own cookies, sent with every request and updated from every response. */
export class HttpSession {
  private readonly cookies = new Map<string, string>();

  /** A second browser with the same cookies, i.e. the same signed-in session without a new sign-in. */
  copy(): HttpSession {
    const copy = new HttpSession();
    for (const [name, value] of this.cookies) copy.cookies.set(name, value);
    return copy;
  }

  /** `expires_at` (seconds) of the Supabase session in this jar; null without a session cookie. */
  sessionExpiresAt(): number | null {
    return this.readSession()?.session.expires_at ?? null;
  }

  /**
   * Rewrites `expires_at` (seconds) of the Supabase session in this jar, e.g. into the past to make the server refresh
   * it. Reads the whole or chunked cookie and writes it back as one unchunked `base64-` cookie.
   */
  setSessionExpiresAt(expiresAt: number): void {
    const stored = this.readSession();
    if (!stored) throw new Error("Brak ciasteczka sesji Supabase w tej sesji HTTP.");
    for (const name of [...this.cookies.keys()]) {
      if (SESSION_COOKIE.exec(name)?.[1] === stored.name) this.cookies.delete(name);
    }
    const json = JSON.stringify({ ...stored.session, expires_at: expiresAt });
    this.cookies.set(stored.name, BASE64_PREFIX + Buffer.from(json, "utf8").toString("base64url"));
  }

  private readSession(): StoredSession | null {
    const parts = new Map<string, { whole?: string; chunks: Map<number, string> }>();
    for (const [name, value] of this.cookies) {
      const match = SESSION_COOKIE.exec(name);
      if (!match) continue;
      const entry = parts.get(match[1]) ?? { chunks: new Map<number, string>() };
      if (name === match[1]) entry.whole = value;
      else entry.chunks.set(Number(match[2]), value);
      parts.set(match[1], entry);
    }
    if (parts.size === 0) return null;
    if (parts.size > 1) throw new Error(`Więcej niż jedno ciasteczko sesji Supabase: ${[...parts.keys()].join(", ")}`);
    const [[name, entry]] = [...parts];
    // @supabase/ssr reads the whole cookie first and the chunks only without it (combineChunks).
    let raw = entry.whole;
    if (raw === undefined) {
      raw = "";
      for (let index = 0; entry.chunks.has(index); index += 1) raw += entry.chunks.get(index) ?? "";
    }
    const value = decodeURIComponent(raw);
    const json = value.startsWith(BASE64_PREFIX)
      ? Buffer.from(value.slice(BASE64_PREFIX.length), "base64url").toString("utf8")
      : value;
    const session = JSON.parse(json) as Record<string, unknown>;
    if (typeof session.expires_at !== "number") throw new Error(`Sesja w ciasteczku ${name} nie ma expires_at.`);
    return { name, session: session as StoredSession["session"] };
  }

  get(path: string): Promise<HttpResponse> {
    return this.request("GET", path);
  }

  postForm(path: string, fields: FormFields): Promise<HttpResponse> {
    return this.request("POST", path, {
      body: new URLSearchParams(fields).toString(),
      contentType: "application/x-www-form-urlencoded",
    });
  }

  /**
   * POST with any body and Content-Type, bypassing the HTML form: same cookies and Origin as postForm (so Astro's
   * checkOrigin lets it through and the handler itself answers). Without contentType no Content-Type header is sent.
   */
  postRaw(path: string, options: RawBody = {}): Promise<HttpResponse> {
    return this.request("POST", path, options);
  }

  private async request(method: "GET" | "POST", path: string, payload?: RawBody): Promise<HttpResponse> {
    const contentType = payload?.contentType;
    // fetch labels a string body text/plain by itself; bytes keep the header absent when none was asked for.
    const body =
      payload?.body === undefined ? undefined : contentType ? payload.body : new TextEncoder().encode(payload.body);
    const response = await fetch(BASE_URL + path, {
      method,
      redirect: "manual",
      headers: {
        Cookie: [...this.cookies.entries()].map(([name, value]) => `${name}=${value}`).join("; "),
        Origin: BASE_URL,
        ...(contentType ? { "Content-Type": contentType } : {}),
      },
      body,
    });
    const setCookies = response.headers.getSetCookie();
    this.storeCookies(setCookies);
    return {
      status: response.status,
      location: relativeLocation(response.headers.get("location")),
      body: await response.text(),
      setCookies,
    };
  }

  private storeCookies(setCookies: string[]): void {
    for (const raw of setCookies) {
      const [pair = "", ...attributes] = raw.split(";");
      const [name = "", ...rest] = pair.split("=");
      const expired = attributes.some((attribute) => /^max-age=0$/i.test(attribute.trim()));
      if (expired) this.cookies.delete(name.trim());
      else this.cookies.set(name.trim(), rest.join("="));
    }
  }
}

/** Signs in through the app's own form endpoint (POST /api/auth/signin) and returns the signed-in session. */
export async function signIn(user: { email: string; password: string }): Promise<HttpSession> {
  const session = new HttpSession();
  const response = await session.postForm("/api/auth/signin", { email: user.email, password: user.password });
  // The endpoint answers a successful sign-in with a redirect home and a failed one with ?error= (never the password).
  if (response.status !== 302 || response.location !== "/") {
    throw new Error(
      `Logowanie ${user.email} przez /api/auth/signin nie powiodło się: ${response.status} ${response.location}`,
    );
  }
  return session;
}

/** Fails fast, with one readable message, when the dev server is not running (call it in beforeAll). */
export async function assertServerReachable(): Promise<void> {
  let response: Response;
  try {
    response = await fetch(`${BASE_URL}/`, { redirect: "manual", signal: AbortSignal.timeout(60_000) });
  } catch (cause) {
    throw new Error(SERVER_DOWN, { cause });
  }
  await response.body?.cancel();
  if (response.status >= 500) throw new Error(`${SERVER_DOWN} (GET / zwrócił ${response.status})`);
}

/** Text and attribute values decoded the way a browser reads them (the few entities the pages emit). */
export function decodeHtml(html: string): string {
  // &amp; last, so an escaped entity such as &amp;quot; stays the literal text &quot;.
  return html
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#38;/g, "&")
    .replace(/&amp;/g, "&");
}

/** Every link of the page with an href, as its decoded href and its trimmed visible text. */
export function links(body: string): { href: string; text: string }[] {
  // Attribute values may contain ">" (Tailwind classes such as [&>svg]:px-3), so quoted values are skipped whole.
  const anchors = body.matchAll(/<a\s((?:[^>"']|"[^"]*"|'[^']*')*)>([\s\S]*?)<\/a>/g);
  return [...anchors].flatMap((match) => {
    const href = /(?:^|\s)href="([^"]*)"/.exec(match[1])?.[1];
    if (href === undefined) return [];
    return [{ href: decodeHtml(href), text: decodeHtml(match[2].replace(/<[^>]*>/g, "")).trim() }];
  });
}
