import assert from "node:assert/strict";
import test from "node:test";
import { CookieJar } from "jsdom";
import worker from "../src/worker.js";
import { FixtureHtmlRewriter } from "./fixtures/worker-html.ts";

Object.defineProperty(globalThis, "HTMLRewriter", { configurable: true, value: FixtureHtmlRewriter });

const app = "https://app.example.test";
const sessionName = "__Host-doctorcre_session";
const bindingName = "__Host-doctorcre_claude";
const session = `${sessionName}=synthetic-session`;
const binding = `${bindingName}=${"b".repeat(43)}`;
const csrf = "synthetic-csrf";
const writeProofs = { origin: app, "sec-fetch-site": "same-origin", "x-carr-csrf": csrf };
const callback = "https://claude.ai/api/mcp/auth_callback";
const resource = "https://engine.example.test/mcp";
const flowId = "c".repeat(43);
const connection = "44444444-4444-4444-8444-444444444444";
const authorizePath = `/auth/oauth2/authorize?${new URLSearchParams({
  response_type: "code",
  client_id: "https://claude.ai/oauth/mcp-oauth-client-metadata",
  redirect_uri: callback,
  resource,
  scope: "mcp:read mcp:propose offline_access",
  state: "synthetic-state",
  code_challenge: "d".repeat(43),
  code_challenge_method: "S256",
})}`;
const basic = `Basic ${btoa("synthetic-client:synthetic-secret")}`;
const tokenForm = new URLSearchParams({
  grant_type: "authorization_code",
  code: "e".repeat(43),
  code_verifier: "f".repeat(43),
  redirect_uri: callback,
  resource,
}).toString();
const formType = "application/x-www-form-urlencoded";
const claudePaths = [
  "/.well-known/oauth-authorization-server",
  authorizePath,
  `/claude/resume/${flowId}`,
  `/claude/consent/${flowId}`,
  "/auth/oauth2/token",
  "/auth/oauth2/revoke",
  "/auth/claude-connections",
  `/auth/claude-connections/${connection}/revoke`,
];

type Engine = (input: Request) => Response | Promise<Response>;

function fixture(engine: Engine, extra: Record<string, unknown> = {}) {
  const calls: { partner: Request[]; carr: Request[]; engine: Request[]; assets: string[] } = {
    partner: [],
    carr: [],
    engine: [],
    assets: [],
  };
  const env = {
    APP_ENV: "staging",
    GIT_SHA: "0".repeat(40),
    PARTNER_SIGN_IN: "engine",
    PARTNER_APP: {
      fetch: async (input: Request) => {
        calls.partner.push(input);
        return engine(input);
      },
    },
    CARR: {
      fetch: async (input: Request) => {
        calls.carr.push(input);
        return Response.json({ legacy: true });
      },
    },
    ENGINE: {
      fetch: async (input: Request) => {
        calls.engine.push(input);
        return Response.json({ legacy: true });
      },
    },
    ASSETS: {
      fetch: async (input: Request) => {
        const path = new URL(input.url).pathname;
        calls.assets.push(path);
        return new Response(input.method === "HEAD" ? null : path);
      },
    },
    ...extra,
  };
  return {
    calls,
    send: (path: string, init?: RequestInit) => worker.fetch(new Request(app + path, init), env),
  };
}

const forwarded = (calls: { partner: Request[] }) => {
  const request = calls.partner.at(-1);
  assert.ok(request);
  return request;
};

test("discovery, token and revocation reach PartnerApp with only their own proofs", async (t) => {
  const engineResponse = () =>
    Response.json({ issuer: app }, { headers: { "cache-control": "public", pragma: "no-cache" } });
  const cases = [
    { path: "/.well-known/oauth-authorization-server", init: { headers: { cookie: `${session}; ${binding}` } } },
    {
      path: "/auth/oauth2/token",
      init: {
        method: "POST",
        headers: { "content-type": formType, authorization: basic, cookie: `${session}; ${binding}` },
        body: tokenForm,
      },
    },
    {
      path: "/auth/oauth2/revoke",
      init: { method: "POST", headers: { "content-type": formType, authorization: basic }, body: "token=synthetic" },
    },
  ];
  for (const { path, init } of cases) {
    await t.test(path, async () => {
      const { send, calls } = fixture(engineResponse);
      const response = await send(path, init);
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), { issuer: app });
      assert.equal(response.headers.get("cache-control"), "no-store");
      assert.equal(response.headers.get("pragma"), "no-cache");
      const request = forwarded(calls);
      assert.equal(request.url, app + path);
      assert.equal(request.method, init.method ?? "GET");
      assert.equal(request.redirect, "manual");
      assert.equal(request.headers.get("cookie"), null);
      if (path === "/.well-known/oauth-authorization-server") {
        assert.equal(request.headers.get("authorization"), null);
        return;
      }
      assert.equal(request.headers.get("authorization"), basic);
      assert.equal(request.headers.get("content-type"), formType);
      assert.equal(await request.text(), init.body);
      assert.deepEqual(calls.carr, []);
    });
  }
});

test("browser steps carry the session and browser binding cookies and keep engine redirects", async (t) => {
  const bindingCookie = `${binding}; Path=/; Max-Age=600; Secure; HttpOnly; SameSite=Lax`;
  const engine = (input: Request) => {
    const path = new URL(input.url).pathname;
    if (path.startsWith("/claude/consent/") && input.method === "POST")
      return Response.json({ redirect_to: `${callback}?state=synthetic-state&iss=${app}&code=synthetic` });
    if (path.startsWith("/claude/consent/"))
      return Response.json({ partner: "Joe", client: "Claude", scopes: ["mcp:read"], csrf_token: csrf });
    return new Response(null, {
      status: 303,
      headers: { location: `${app}/claude/consent/${flowId}`, "set-cookie": bindingCookie },
    });
  };
  const browserCookies = `__Host-dealroom_session=stale; ${session}; preference=fixture; ${binding}`;
  const cases = [
    { path: authorizePath, init: { headers: { cookie: browserCookies, authorization: basic } } },
    { path: `/claude/resume/${flowId}`, init: { headers: { cookie: browserCookies } } },
    {
      path: `/claude/consent/${flowId}`,
      init: { headers: { cookie: browserCookies, accept: "application/json" } },
    },
    {
      path: `/claude/consent/${flowId}`,
      init: {
        method: "POST",
        headers: {
          ...writeProofs,
          cookie: browserCookies,
          accept: "application/json",
          "content-type": "application/json",
        },
        body: JSON.stringify({ accept: true }),
      },
    },
  ];
  for (const { path, init } of cases) {
    await t.test(`${init.method ?? "GET"} ${path.split("?")[0]}`, async () => {
      const { send, calls } = fixture(engine);
      const response = await send(path, init);
      const request = forwarded(calls);
      assert.equal(request.url, app + path);
      assert.equal(request.method, init.method ?? "GET");
      assert.equal(request.redirect, "manual");
      assert.equal(request.headers.get("cookie"), `${session}; ${binding}`);
      assert.equal(request.headers.get("authorization"), null);
      assert.equal(response.headers.get("cache-control"), "no-store");
      if (path.startsWith("/claude/consent/")) {
        assert.equal(response.status, 200);
        assert.equal(request.headers.get("accept"), "application/json");
        if (init.method === "POST") {
          for (const [name, value] of Object.entries(writeProofs)) assert.equal(request.headers.get(name), value);
          assert.equal(request.headers.get("content-type"), "application/json");
          assert.equal(await request.text(), init.body);
        }
        return;
      }
      assert.equal(response.status, 303);
      assert.equal(response.headers.get("location"), `${app}/claude/consent/${flowId}`);
      assert.deepEqual(response.headers.getSetCookie(), [
        bindingCookie,
        "__Host-dealroom_session=; Path=/; Max-Age=0; Secure; HttpOnly; SameSite=Lax",
      ]);
    });
  }
});

test("the consent page itself loads without asking the engine", async () => {
  const { send, calls } = fixture(() => Response.json({ error: "unexpected" }, { status: 500 }));
  for (const method of ["GET", "HEAD"]) {
    const response = await send(`/claude/consent/${flowId}`, {
      method,
      headers: { accept: "text/html,application/xhtml+xml", cookie: `${session}; ${binding}` },
    });
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-security-policy") ?? "", /frame-ancestors 'none'/);
    assert.equal(calls.assets.at(-1), "/claude-consent.html");
    if (method === "HEAD") assert.equal(response.body, null);
  }
  assert.deepEqual(calls.partner, []);
});

test("a consent URL with query parameters forwards to the engine and renders an app restart page", async () => {
  const queryPath = `/claude/consent/${flowId}?state=injected&op=approve`;
  const { send, calls } = fixture((input) => {
    assert.equal(new URL(input.url).search, "?state=injected&op=approve");
    return Response.json({ error: "invalid_request", restart: true }, { status: 400 });
  });
  for (const method of ["GET", "HEAD"]) {
    const response = await send(queryPath, {
      method,
      headers: { accept: "text/html,application/xhtml+xml", cookie: `${session}; ${binding}` },
    });
    assert.equal(response.status, 400, method);
    assert.equal(response.headers.get("cache-control"), "no-store", method);
    assert.match(response.headers.get("content-type") ?? "", /^text\/html\b/, method);
    assert.match(response.headers.get("content-security-policy") ?? "", /frame-ancestors 'none'/, method);
    if (method === "HEAD") assert.equal(response.body, null);
    else assert.match(await response.text(), /Start again from Claude/);
  }
  assert.deepEqual(calls.assets, []);
  assert.equal(calls.partner.length, 2);
  assert.equal(calls.partner[0]?.url, app + queryPath);
});

test("refused browser steps end on an app restart page without following any callback", async (t) => {
  for (const status of [400, 401]) {
    for (const path of [authorizePath, `/claude/resume/${flowId}`]) {
      await t.test(`${status} ${path.split("?")[0]}`, async () => {
        const { send } = fixture(() =>
          Response.json(
            { error: status === 401 ? "sign_in_required" : "invalid_request", restart: true },
            { status, headers: { location: callback } },
          ),
        );
        const response = await send(path, { headers: { accept: "text/html", cookie: `${session}; ${binding}` } });
        assert.equal(response.status, status);
        assert.equal(response.headers.get("location"), null);
        assert.equal(response.headers.get("cache-control"), "no-store");
        assert.match(response.headers.get("content-type") ?? "", /^text\/html\b/);
        assert.match(await response.text(), /Start again from Claude/);
      });
    }
  }
  await t.test("an off-origin redirect on authorize or resume is refused without forwarding the callback", async () => {
    for (const path of [authorizePath, `/claude/resume/${flowId}`]) {
      const { send } = fixture(
        () => new Response(null, { status: 303, headers: { location: "https://evil.example.test/steal" } }),
      );
      const response = await send(path, { headers: { accept: "text/html", cookie: `${session}; ${binding}` } });
      assert.equal(response.status, 400, path);
      assert.equal(response.headers.get("location"), null, path);
      assert.equal(response.headers.get("cache-control"), "no-store", path);
      assert.match(await response.text(), /Start again from Claude/);
    }
  });
  await t.test("a refused decision stays JSON for the consent page", async () => {
    const { send } = fixture(() => Response.json({ error: "invalid_request", restart: true }, { status: 400 }));
    const response = await send(`/claude/consent/${flowId}`, {
      method: "POST",
      headers: { ...writeProofs, cookie: `${session}; ${binding}`, "content-type": "application/json" },
      body: JSON.stringify({ accept: true }),
    });
    assert.equal(response.status, 400);
    assert.equal(response.headers.get("location"), null);
    assert.deepEqual(await response.json(), { error: "invalid_request", restart: true });
  });
});

test("engine outages fail closed: pages for browser steps, JSON for clients and Settings", async () => {
  for (const engine of [
    () => new Response("Unavailable", { status: 503 }),
    () => {
      throw Error("unavailable");
    },
  ]) {
    const { send, calls } = fixture(engine);
    for (const path of [authorizePath, `/claude/resume/${flowId}`]) {
      const response = await send(path, { headers: { accept: "text/html" } });
      assert.equal(response.status, 503, path);
      assert.match(await response.text(), /DoctorCRE is temporarily unavailable/);
    }
    for (const path of ["/auth/claude-connections", "/.well-known/oauth-authorization-server"]) {
      const response = await send(path, { headers: { accept: "text/html", cookie: session } });
      assert.equal(response.status, 503, path);
      assert.match(response.headers.get("content-type") ?? "", /application\/json|text\/plain/, path);
      assert.equal(response.headers.get("cache-control"), "no-store");
    }
    const token = await send("/auth/oauth2/token", {
      method: "POST",
      headers: { "content-type": formType },
      body: tokenForm,
    });
    assert.equal(token.status, 503);
    assert.deepEqual(calls.carr, []);
    assert.deepEqual(calls.engine, []);
  }
});

test("Claude routes never fall back to CARR", async (t) => {
  for (const mode of ["carr", undefined]) {
    await t.test(`sign-in setting ${mode ?? "unset"}`, async () => {
      const { send, calls } = fixture(() => Response.json({ engine: true }), { PARTNER_SIGN_IN: mode });
      for (const path of claudePaths) {
        for (const method of ["GET", "POST"]) {
          const response = await send(path, { method, headers: { cookie: session, accept: "application/json" } });
          assert.equal(response.status, 404, `${method} ${path}`);
        }
      }
      assert.deepEqual(calls.carr, []);
      assert.deepEqual(calls.engine, []);
      assert.deepEqual(calls.partner, []);
    });
  }
});

test("Settings lists and disconnects connections with the partner session and write proofs only", async () => {
  const list = { connections: [{ id: connection, client: "Claude Code", scopes: ["mcp:read"] }] };
  const { send, calls } = fixture((input) =>
    input.method === "GET" ? Response.json(list) : new Response(null, { status: 204 }),
  );
  const listed = await send("/auth/claude-connections", { headers: { cookie: `${session}; ${binding}` } });
  assert.equal(listed.status, 200);
  assert.deepEqual(await listed.json(), list);
  assert.equal(forwarded(calls).headers.get("cookie"), session);

  const path = `/auth/claude-connections/${connection}/revoke`;
  const revoked = await send(path, { method: "POST", headers: { ...writeProofs, cookie: `${session}; ${binding}` } });
  assert.equal(revoked.status, 204);
  const request = forwarded(calls);
  assert.equal(request.url, app + path);
  assert.equal(request.method, "POST");
  assert.equal(request.body, null);
  assert.equal(request.headers.get("cookie"), session);
  for (const [name, value] of Object.entries(writeProofs)) assert.equal(request.headers.get(name), value);
  assert.deepEqual(calls.carr, []);
});

test("Settings disconnect forwards a body-less POST when given an empty body and Content-Length 0", async () => {
  const { send, calls } = fixture(() => new Response(null, { status: 204 }));
  const path = `/auth/claude-connections/${connection}/revoke`;
  const response = await send(path, {
    method: "POST",
    headers: {
      ...writeProofs,
      cookie: `${session}; ${binding}`,
      "content-length": "0",
      "content-type": "text/plain;charset=UTF-8",
    },
    body: "",
  });
  assert.equal(response.status, 204);
  assert.equal(calls.partner.length, 1);
  const request = forwarded(calls);
  assert.equal(request.url, app + path);
  assert.equal(request.method, "POST");
  assert.equal(request.body, null);
  assert.equal(request.headers.get("content-length"), null);
  assert.equal(request.headers.get("content-type"), null);
  assert.equal(request.headers.get("cookie"), session);
  for (const [name, value] of Object.entries(writeProofs)) assert.equal(request.headers.get(name), value);
});

test("Settings disconnect refuses a non-empty request body with 400 without calling PartnerApp", async () => {
  const { send, calls } = fixture(() => new Response(null, { status: 204 }));
  const path = `/auth/claude-connections/${connection}/revoke`;
  const response = await send(path, {
    method: "POST",
    headers: { ...writeProofs, cookie: session, "content-type": "application/json" },
    body: JSON.stringify({ unexpected: true }),
  });
  assert.equal(response.status, 400);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual(await response.json(), { error: "invalid_request" });
  assert.deepEqual(calls.partner, []);
});

test("Google sign-in and sign-out keep their own proofs and leave Claude connections alone", async () => {
  const { send, calls } = fixture(() => new Response(null, { status: 302, headers: { location: "/" } }));
  const cookie = `${session}; ${binding}; __Host-doctorcre_oauth_state=synthetic-state`;
  await send(`/auth/login?return_to=${encodeURIComponent(`/claude/resume/${flowId}`)}`, { headers: { cookie } });
  await send("/auth/callback/google?state=fixture&code=fixture", { headers: { cookie } });
  await send("/auth/signout", { method: "POST", headers: { ...writeProofs, cookie } });
  assert.deepEqual(
    calls.partner.map((request) => [
      new URL(request.url).pathname + new URL(request.url).search,
      request.headers.get("cookie"),
    ]),
    [
      [`/auth/login?return_to=${encodeURIComponent(`/claude/resume/${flowId}`)}`, session],
      ["/auth/callback/google?state=fixture&code=fixture", `${session}; __Host-doctorcre_oauth_state=synthetic-state`],
      ["/auth/signout", session],
    ],
  );
});

// A small stand-in for the engine's continuation rules, so a browser's cookies travel the whole connection.
function continuationEngine() {
  const flows = new Map<string, { binding: string; session: string | null; state: string }>();
  const sessions = new Set(["first-session"]);
  let count = 0;
  const read = (input: Request, name: string) =>
    input.headers
      .get("cookie")
      ?.split("; ")
      .find((part) => part.startsWith(`${name}=`))
      ?.slice(name.length + 1);
  const restart = (status: 400 | 401) =>
    Response.json({ error: status === 401 ? "sign_in_required" : "invalid_request", restart: true }, { status });
  const redirect = (location: string, cookie?: string) =>
    new Response(null, { status: 303, headers: { location, ...(cookie && { "set-cookie": cookie }) } });
  return {
    sessions,
    async fetch(input: Request) {
      const url = new URL(input.url);
      const current = read(input, sessionName);
      const signedIn = current && sessions.has(current) ? current : null;
      if (url.pathname === "/auth/signout") {
        if (signedIn) sessions.delete(signedIn);
        return redirect("/", `${sessionName}=; Path=/; Max-Age=0; Secure; HttpOnly; SameSite=Lax`);
      }
      if (url.pathname === "/auth/oauth2/authorize") {
        const id = String(++count).padStart(43, "c");
        const browser = read(input, bindingName) ?? String(count).padStart(43, "b");
        flows.set(id, { binding: browser, session: signedIn, state: url.searchParams.get("state") ?? "" });
        const login = `/auth/login?return_to=${encodeURIComponent(`/claude/resume/${id}`)}`;
        return redirect(
          signedIn ? `/claude/consent/${id}` : login,
          `${bindingName}=${browser}; Path=/; Max-Age=600; Secure; HttpOnly; SameSite=Lax`,
        );
      }
      const [, step, id] = /^\/claude\/(resume|consent)\/(.+)$/.exec(url.pathname) ?? [];
      const flow = id ? flows.get(id) : undefined;
      if (!flow || flow.binding !== read(input, bindingName)) return restart(400);
      if (!signedIn) return restart(401);
      if (step === "resume") {
        flow.session ??= signedIn;
        return redirect(`/claude/consent/${id}`);
      }
      if (flow.session !== signedIn) return restart(400);
      if (input.method === "GET")
        return Response.json({
          partner: "Joe",
          client: "Claude",
          scopes: ["mcp:read", "mcp:propose"],
          csrf_token: csrf,
        });
      const decision: unknown = await input.json();
      const accept = typeof decision === "object" && decision !== null && "accept" in decision && decision.accept;
      flows.delete(id ?? "");
      const target = new URL(callback);
      target.searchParams.set("state", flow.state);
      target.searchParams.set("iss", app);
      target.searchParams.set(accept ? "code" : "error", accept ? "synthetic-code" : "access_denied");
      return Response.json({ redirect_to: target.href });
    },
  };
}

test("a browser connects through sign-in, consent and refusal with only its own host cookies", async () => {
  const engine = continuationEngine();
  const { send } = fixture((input) => engine.fetch(input));
  const browser = () => new CookieJar(undefined, { prefixSecurity: "strict" });
  const visit = async (jar: CookieJar, path: string, init: RequestInit = {}) => {
    const response = await send(path, {
      ...init,
      headers: { ...init.headers, cookie: jar.getCookieStringSync(app) },
    });
    for (const value of response.headers.getSetCookie()) jar.setCookieSync(value, app);
    return response;
  };
  const decide = (jar: CookieJar, id: string, accept: boolean) =>
    visit(jar, `/claude/consent/${id}`, {
      method: "POST",
      headers: { ...writeProofs, accept: "application/json", "content-type": "application/json" },
      body: JSON.stringify({ accept }),
    });
  const consentId = (response: Response) =>
    /\/claude\/consent\/([^/?]+)$/.exec(response.headers.get("location") ?? "")?.[1] ?? "";

  const first = browser();
  const start = await visit(first, authorizePath);
  const login = new URL(start.headers.get("location") ?? "", app);
  assert.equal(login.pathname, "/auth/login");
  const resume = login.searchParams.get("return_to") ?? "";
  assert.match(resume, /^\/claude\/resume\/c+1$/);
  first.setCookieSync(`${sessionName}=first-session; Path=/; Secure; HttpOnly; SameSite=Lax`, app);

  const other = browser();
  other.setCookieSync(`${sessionName}=first-session; Path=/; Secure; HttpOnly; SameSite=Lax`, app);
  assert.equal((await visit(other, resume)).status, 400);

  const id = consentId(await visit(first, resume));
  const details = await visit(first, `/claude/consent/${id}`, { headers: { accept: "application/json" } });
  assert.deepEqual((await details.json()).partner, "Joe");
  assert.equal((await visit(other, `/claude/consent/${id}`, { headers: { accept: "application/json" } })).status, 400);

  const approved = new URL((await (await decide(first, id, true)).json()).redirect_to);
  assert.equal(approved.origin + approved.pathname, callback);
  assert.deepEqual(Object.fromEntries(approved.searchParams), {
    state: "synthetic-state",
    iss: app,
    code: "synthetic-code",
  });
  const duplicate = await decide(first, id, true);
  assert.equal(duplicate.status, 400);
  assert.equal(duplicate.headers.get("location"), null);

  const declinedId = consentId(await visit(first, authorizePath));
  const declined = new URL((await (await decide(first, declinedId, false)).json()).redirect_to);
  assert.equal(declined.searchParams.get("error"), "access_denied");

  const lateId = consentId(await visit(first, authorizePath));
  await visit(first, "/auth/signout", { method: "POST", headers: writeProofs });
  const late = await decide(first, lateId, true);
  assert.equal(late.status, 401);
  assert.equal((await late.json()).restart, true);
});
