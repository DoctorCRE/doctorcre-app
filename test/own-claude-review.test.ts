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
const csrf = "synthetic-review-csrf";
const writeProofs = { origin: app, "sec-fetch-site": "same-origin", "x-carr-csrf": csrf };
const proposalId = "11111111-1111-4111-8111-111111111111";
const saveKey = "22222222-2222-4222-8222-222222222222";
const reviewPagePath = `/claude/review/${proposalId}`;
const reviewApiPath = `/api/engine/claude/review/${proposalId}`;
const decisionApiPath = "/api/engine/claude/decision";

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
        return new Response(input.method === "HEAD" ? null : `<!doctype html><html><body>${path}</body></html>`, {
          headers: { "content-type": "text/html; charset=utf-8" },
        });
      },
    },
    ...extra,
  };
  return {
    calls,
    send: (path: string, init?: RequestInit) => worker.fetch(new Request(app + path, init), env),
  };
}

test("signed-out GET to the review URL redirects to Google sign-in with the exact local return path", async () => {
  const { send, calls } = fixture((input) => {
    assert.equal(new URL(input.url).pathname, "/auth/session");
    assert.equal(input.method, "GET");
    assert.equal(input.headers.get("cookie"), null);
    return Response.json({ error: "unauthorized", state: "sign_in_required" }, { status: 401 });
  });

  const response = await send(reviewPagePath, {
    headers: { accept: "text/html", cookie: `${binding}; __Host-dealroom_session=stale` },
  });
  assert.equal(response.status, 302);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.get("location"), `${app}/auth/login?return_to=${encodeURIComponent(reviewPagePath)}`);
  assert.equal(calls.partner.length, 1);
  assert.deepEqual(calls.assets, []);
  assert.deepEqual(calls.carr, []);
  assert.deepEqual(calls.engine, []);
});

test("signed-in GET and HEAD to the review URL serve claude-review.html with no-store, frame-ancestors none, and zero writes", async () => {
  const renewed = `${sessionName}=renewed-session; Path=/; Secure; HttpOnly; SameSite=Lax`;
  const { send, calls } = fixture((input) => {
    assert.equal(new URL(input.url).pathname, "/auth/session");
    assert.equal(input.method, "GET");
    assert.equal(input.headers.get("cookie"), session);
    return Response.json(
      { actor: { slug: "joe", display: "Joe" }, csrf_token: csrf },
      { headers: { "set-cookie": renewed } },
    );
  });

  for (const method of ["GET", "HEAD"]) {
    const response = await send(reviewPagePath, {
      method,
      headers: { accept: "text/html", cookie: `${session}; ${binding}; preference=1` },
    });
    assert.equal(response.status, 200, method);
    assert.equal(response.headers.get("cache-control"), "no-store", method);
    assert.match(response.headers.get("content-security-policy") ?? "", /frame-ancestors 'none'/, method);
    assert.equal(response.headers.get("x-frame-options"), "DENY", method);
    assert.deepEqual(response.headers.getSetCookie(), [renewed], method);
    assert.equal(calls.assets.at(-1), "/claude-review.html", method);
    if (method === "HEAD") assert.equal(response.body, null);
    else assert.match(await response.text(), /claude-review\.html/);
  }
  assert.equal(calls.partner.length, 2);
  assert.deepEqual(calls.carr, []);
  assert.deepEqual(calls.engine, []);
});

test("unexpected query strings on the review page are refused cleanly without touching PartnerApp or assets", async () => {
  const { send, calls } = fixture(() => Response.json({ unexpected: true }, { status: 500 }));
  for (const method of ["GET", "HEAD"]) {
    const response = await send(`${reviewPagePath}?decision=confirm&extra=1`, {
      method,
      headers: { accept: "text/html", cookie: session },
    });
    assert.equal(response.status, 400, method);
    assert.equal(response.headers.get("cache-control"), "no-store", method);
    assert.match(response.headers.get("content-type") ?? "", /^text\/html\b/, method);
    assert.match(response.headers.get("content-security-policy") ?? "", /frame-ancestors 'none'/, method);
    assert.equal(response.headers.get("x-frame-options"), "DENY", method);
    if (method === "HEAD") assert.equal(response.body, null);
    else assert.match(await response.text(), /review link/i);
  }
  assert.deepEqual(calls.partner, []);
  assert.deepEqual(calls.assets, []);
  assert.deepEqual(calls.carr, []);
});

test("review read and decision endpoints enforce exact HTTP methods", async () => {
  const { send, calls } = fixture(() => Response.json({ unexpected: true }));
  const cases = [
    { path: reviewPagePath, method: "POST", allow: "GET, HEAD" },
    { path: reviewApiPath, method: "POST", allow: "GET" },
    { path: decisionApiPath, method: "GET", allow: "POST" },
  ];
  for (const { path, method, allow } of cases) {
    const response = await send(path, { method, headers: { ...writeProofs, cookie: session } });
    assert.equal(response.status, 405, `${method} ${path}`);
    assert.equal(response.headers.get("allow"), allow, `${method} ${path}`);
    assert.equal(response.headers.get("cache-control"), "no-store", `${method} ${path}`);
  }
  assert.deepEqual(calls.partner, []);
});

test("review read forwards only the partner session cookie and allowed headers through PartnerApp with no-store", async () => {
  const { send, calls } = fixture(() =>
    Response.json(
      { status: "pending", proposal_id: proposalId, can_decide: true },
      { headers: { "cache-control": "public, max-age=60" } },
    ),
  );
  const response = await send(reviewApiPath, {
    headers: {
      accept: "application/json",
      cookie: `__Host-dealroom_session=stale; ${session}; ${binding}; preference=fixture`,
      authorization: "Bearer should-not-forward",
      "x-custom-secret": "nope",
    },
  });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual(await response.json(), { status: "pending", proposal_id: proposalId, can_decide: true });
  assert.deepEqual(response.headers.getSetCookie(), [
    "__Host-dealroom_session=; Path=/; Max-Age=0; Secure; HttpOnly; SameSite=Lax",
  ]);

  const forwarded = calls.partner.at(-1);
  assert.ok(forwarded);
  assert.equal(forwarded.url, app + reviewApiPath);
  assert.equal(forwarded.method, "GET");
  assert.equal(forwarded.redirect, "manual");
  assert.equal(forwarded.headers.get("cookie"), session);
  assert.equal(forwarded.headers.get("authorization"), null);
  assert.equal(forwarded.headers.get("x-custom-secret"), null);
  assert.deepEqual(calls.carr, []);
  assert.deepEqual(calls.engine, []);
});

test("decision POST enforces origin, sec-fetch-site, and CSRF write proofs before forwarding to PartnerApp", async (t) => {
  const body = JSON.stringify({ proposal_id: proposalId, decision: "confirm", save_key: saveKey });
  const badHeaders: [string, Record<string, string>][] = [
    ["missing origin", { "sec-fetch-site": "same-origin", "x-carr-csrf": csrf }],
    ["cross-origin", { origin: "https://evil.example.test", "sec-fetch-site": "same-origin", "x-carr-csrf": csrf }],
    ["missing sec-fetch-site", { origin: app, "x-carr-csrf": csrf }],
    ["cross-site sec-fetch-site", { origin: app, "sec-fetch-site": "cross-site", "x-carr-csrf": csrf }],
    ["missing csrf", { origin: app, "sec-fetch-site": "same-origin" }],
    ["blank csrf", { origin: app, "sec-fetch-site": "same-origin", "x-carr-csrf": "   " }],
  ];
  for (const [label, headers] of badHeaders) {
    await t.test(label, async () => {
      const { send, calls } = fixture(() => Response.json({ status: "saved" }));
      const response = await send(decisionApiPath, {
        method: "POST",
        headers: { ...headers, cookie: session, "content-type": "application/json" },
        body,
      });
      assert.equal(response.status, 403);
      assert.equal(response.headers.get("cache-control"), "no-store");
      assert.deepEqual(await response.json(), { error: "forbidden" });
      assert.deepEqual(calls.partner, []);
    });
  }

  await t.test("valid write proof forwards session cookie, write proof headers, and exact payload", async () => {
    const { send, calls } = fixture(() => Response.json({ status: "saved", proposal_id: proposalId }));
    const response = await send(decisionApiPath, {
      method: "POST",
      headers: {
        ...writeProofs,
        accept: "application/json",
        "content-type": "application/json",
        cookie: `${session}; ${binding}; other=ignored`,
        authorization: "Bearer stripped",
      },
      body,
    });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.deepEqual(await response.json(), { status: "saved", proposal_id: proposalId });

    const forwarded = calls.partner.at(-1);
    assert.ok(forwarded);
    assert.equal(forwarded.url, app + decisionApiPath);
    assert.equal(forwarded.method, "POST");
    assert.equal(forwarded.headers.get("cookie"), session);
    assert.equal(forwarded.headers.get("authorization"), null);
    for (const [name, value] of Object.entries(writeProofs)) assert.equal(forwarded.headers.get(name), value);
    assert.equal(await forwarded.text(), body);
    assert.deepEqual(calls.carr, []);
    assert.deepEqual(calls.engine, []);
  });
});

test("review and decision routes fail closed with 503 on PartnerApp outages without CARR fallback", async () => {
  const decisionBody = JSON.stringify({ proposal_id: proposalId, decision: "decline", save_key: saveKey });
  for (const engine of [
    () => new Response("Backend error", { status: 502 }),
    () => {
      throw Error("connection reset");
    },
  ]) {
    const { send, calls } = fixture(engine);

    const page = await send(reviewPagePath, { headers: { accept: "text/html", cookie: session } });
    assert.equal(page.status, 503);
    assert.equal(page.headers.get("cache-control"), "no-store");
    assert.match(page.headers.get("content-security-policy") ?? "", /frame-ancestors 'none'/);
    assert.match(await page.text(), /DoctorCRE is temporarily unavailable/);

    const read = await send(reviewApiPath, { headers: { accept: "application/json", cookie: session } });
    assert.equal(read.status, 503);
    assert.equal(read.headers.get("cache-control"), "no-store");
    assert.deepEqual(await read.json(), { error: "temporarily_unavailable" });

    const decide = await send(decisionApiPath, {
      method: "POST",
      headers: { ...writeProofs, cookie: session, "content-type": "application/json" },
      body: decisionBody,
    });
    assert.equal(decide.status, 503);
    assert.equal(decide.headers.get("cache-control"), "no-store");
    assert.deepEqual(await decide.json(), { error: "temporarily_unavailable" });

    assert.deepEqual(calls.carr, []);
    assert.deepEqual(calls.engine, []);
  }
});

test("review and decision routes return 404 without CARR or ENGINE fallback when PARTNER_SIGN_IN is not engine", async (t) => {
  for (const mode of ["carr", undefined]) {
    await t.test(`sign-in setting ${mode ?? "unset"}`, async () => {
      const { send, calls } = fixture(() => Response.json({ engine: true }), { PARTNER_SIGN_IN: mode });
      for (const path of [reviewPagePath, reviewApiPath, decisionApiPath]) {
        for (const method of ["GET", "POST"]) {
          const response = await send(path, {
            method,
            headers: { ...writeProofs, cookie: session, accept: "application/json" },
          });
          assert.equal(response.status, 404, `${method} ${path}`);
          assert.equal(response.headers.get("cache-control"), "no-store", `${method} ${path}`);
        }
      }
      assert.deepEqual(calls.carr, []);
      assert.deepEqual(calls.engine, []);
      assert.deepEqual(calls.partner, []);
      assert.deepEqual(calls.assets, []);
    });
  }
});

test("signed-out browser returns to the exact review URL after Google sign-in and confirms the update", async () => {
  const sessions = new Set<string>();
  const { send } = fixture((input) => {
    const url = new URL(input.url);
    const cookie = input.headers.get("cookie") ?? "";
    const token = cookie
      .split("; ")
      .find((part) => part.startsWith(`${sessionName}=`))
      ?.slice(sessionName.length + 1);
    const signedIn = Boolean(token && sessions.has(token));

    if (url.pathname === "/auth/session") {
      return signedIn
        ? Response.json({ actor: { slug: "joe", display: "Joe" }, csrf_token: csrf })
        : Response.json({ error: "unauthorized", state: "sign_in_required" }, { status: 401 });
    }
    if (url.pathname === "/auth/login") {
      const returnTo = url.searchParams.get("return_to") ?? "/";
      sessions.add("fresh-session");
      return new Response(null, {
        status: 302,
        headers: {
          location: `${app}${returnTo}`,
          "set-cookie": `${sessionName}=fresh-session; Path=/; Secure; HttpOnly; SameSite=Lax`,
        },
      });
    }
    if (url.pathname === reviewApiPath && signedIn) {
      return Response.json({ status: "pending", proposal_id: proposalId, can_decide: true, save_key: saveKey });
    }
    if (url.pathname === decisionApiPath && signedIn) {
      return Response.json({ status: "saved", proposal_id: proposalId });
    }
    return Response.json({ error: "unavailable" }, { status: 404 });
  });

  const jar = new CookieJar(undefined, { prefixSecurity: "strict" });
  const visit = async (path: string, init: RequestInit = {}) => {
    const response = await send(path, {
      ...init,
      headers: { ...init.headers, cookie: jar.getCookieStringSync(app) },
    });
    for (const value of response.headers.getSetCookie()) jar.setCookieSync(value, app);
    return response;
  };

  const first = await visit(reviewPagePath, { headers: { accept: "text/html" } });
  assert.equal(first.status, 302);
  const loginUrl = new URL(first.headers.get("location") ?? "", app);
  assert.equal(loginUrl.pathname, "/auth/login");
  assert.equal(loginUrl.searchParams.get("return_to"), reviewPagePath);

  const afterLogin = await visit(loginUrl.pathname + loginUrl.search, { headers: { accept: "text/html" } });
  assert.equal(afterLogin.status, 302);
  assert.equal(afterLogin.headers.get("location"), app + reviewPagePath);

  const page = await visit(reviewPagePath, { headers: { accept: "text/html" } });
  assert.equal(page.status, 200);

  const review = await visit(reviewApiPath, { headers: { accept: "application/json" } });
  assert.equal(review.status, 200);
  assert.equal((await review.json()).save_key, saveKey);

  const decided = await visit(decisionApiPath, {
    method: "POST",
    headers: { ...writeProofs, accept: "application/json", "content-type": "application/json" },
    body: JSON.stringify({ proposal_id: proposalId, decision: "confirm", save_key: saveKey }),
  });
  assert.equal(decided.status, 200);
  assert.deepEqual(await decided.json(), { status: "saved", proposal_id: proposalId });
});
