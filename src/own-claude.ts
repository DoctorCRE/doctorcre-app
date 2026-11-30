// Claude connects through the app origin; the engine makes every OAuth and consent decision.
// Each route forwards only the proofs its engine endpoint reads.
const SESSION_COOKIE = "__Host-doctorcre_session";
const BINDING_COOKIE = "__Host-doctorcre_claude";

export type ClaudeRoute = {
  readonly path: RegExp;
  readonly cookies: readonly string[];
  readonly headers: readonly string[];
  readonly browser?: boolean;
  readonly consent?: boolean;
};

const browserCookies = [SESSION_COOKIE, BINDING_COOKIE] as const;
const ROUTES: readonly ClaudeRoute[] = [
  { path: /^\/\.well-known\/oauth-authorization-server$/, cookies: [], headers: [] },
  { path: /^\/auth\/oauth2\/authorize$/, cookies: browserCookies, headers: [], browser: true },
  { path: /^\/claude\/resume\/[^/]+$/, cookies: browserCookies, headers: [], browser: true },
  { path: /^\/claude\/consent\/[^/]+$/, cookies: browserCookies, headers: [], consent: true },
  { path: /^\/auth\/oauth2\/(?:token|revoke)$/, cookies: [], headers: ["authorization"] },
  { path: /^\/auth\/claude-connections(?:\/[^/]+\/revoke)?$/, cookies: [SESSION_COOKIE], headers: [] },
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
