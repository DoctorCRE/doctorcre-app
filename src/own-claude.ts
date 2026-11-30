// Claude connects through the app origin; the engine makes every OAuth and consent decision.
// Each route forwards only the proofs its engine endpoint reads.
const SESSION_COOKIE = "__Host-doctorcre_session";
const BINDING_COOKIE = "__Host-doctorcre_claude";

export type ClaudeRoute = {
  readonly path: RegExp;
  readonly cookies: readonly string[];
  readonly headers: readonly string[];
  readonly methods?: readonly string[];
  readonly browser?: boolean;
  readonly consent?: boolean;
  readonly review?: boolean;
  readonly writeProof?: boolean;
  readonly noBody?: boolean;
};

const browserCookies = [SESSION_COOKIE, BINDING_COOKIE] as const;
const ROUTES: readonly ClaudeRoute[] = [
  { path: /^\/\.well-known\/oauth-authorization-server$/, cookies: [], headers: [] },
  { path: /^\/auth\/oauth2\/authorize$/, cookies: browserCookies, headers: [], browser: true },
  { path: /^\/claude\/resume\/[^/]+$/, cookies: browserCookies, headers: [], browser: true },
  { path: /^\/claude\/consent\/[^/]+$/, cookies: browserCookies, headers: [], consent: true },
  { path: /^\/claude\/review\/[^/]+$/, cookies: [SESSION_COOKIE], headers: [], methods: ["GET", "HEAD"], review: true },
  { path: /^\/api\/engine\/claude\/review\/[^/]+$/, cookies: [SESSION_COOKIE], headers: [], methods: ["GET"] },
  {
    path: /^\/api\/engine\/claude\/decision$/,
    cookies: [SESSION_COOKIE],
    headers: [],
    methods: ["POST"],
    writeProof: true,
  },
  { path: /^\/auth\/oauth2\/(?:token|revoke)$/, cookies: [], headers: ["authorization"] },
  { path: /^\/auth\/claude-connections$/, cookies: [SESSION_COOKIE], headers: [] },
  { path: /^\/auth\/claude-connections\/[^/]+\/revoke$/, cookies: [SESSION_COOKIE], headers: [], noBody: true },
];

export function claudeRoute(pathname: string): ClaudeRoute | null {
  return ROUTES.find(({ path }) => path.test(pathname)) ?? null;
}

function isConsentDocument(route: ClaudeRoute, request: Request): boolean {
  return (
    Boolean(route.consent) &&
    (request.method === "GET" || request.method === "HEAD") &&
    request.headers.get("accept") !== "application/json"
  );
}

export function isConsentPage(route: ClaudeRoute, request: Request): boolean {
  return isConsentDocument(route, request) && !new URL(request.url).search;
}

export function isClaudeBrowserRequest(route: ClaudeRoute, request: Request): boolean {
  return Boolean(route.browser) || isConsentDocument(route, request);
}

export function claudeCookieHeader(cookieHeader: string | null, allowed: readonly string[]): string | null {
  if (!cookieHeader || !allowed.length) return null;
  const kept = cookieHeader
    .split(";")
    .map((part) => part.trim())
    .filter((part) => allowed.some((name) => part.startsWith(`${name}=`)));
  return kept.length ? kept.join("; ") : null;
}

export function isSameOriginRedirect(response: Response, requestUrl: URL): boolean {
  const location = response.headers.get("location");
  if (!location) return false;
  const target = URL.parse(location, requestUrl.origin);
  return Boolean(target && target.origin === requestUrl.origin);
}

export function hasClaudeWriteProof(request: Request, requestUrl: URL): boolean {
  return (
    request.headers.get("origin") === requestUrl.origin &&
    request.headers.get("sec-fetch-site") === "same-origin" &&
    Boolean(request.headers.get("x-carr-csrf")?.trim())
  );
}

// workerd gives body-less POSTs with Content-Length: 0 a non-null empty ReadableStream.
export async function hasRequestBody(request: Request): Promise<boolean> {
  if (!request.body) return false;
  const reader = request.body.getReader();
  try {
    // eslint-disable-next-line no-restricted-syntax -- Cap empty-body stream reads at eight chunks and cancel on first byte.
    for (let reads = 0; reads < 8; reads += 1) {
      const { done, value } = await reader.read();
      if (done) return false;
      if (value.byteLength > 0) {
        await reader.cancel().catch(() => {});
        return true;
      }
    }
    await reader.cancel().catch(() => {});
    return true;
  } finally {
    reader.releaseLock();
  }
}
