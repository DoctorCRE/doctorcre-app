import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { carrContractIdentity } from "./carr-contract.mjs";
import { FixtureHtmlRewriter } from "./fixtures/worker-html.ts";

Object.defineProperty(globalThis, "HTMLRewriter", { configurable: true, value: FixtureHtmlRewriter });

test('only the tour editor allows same-origin workspace framing', async () => {
  for (const path of ['/tours/route-editor.html','/tours','/deals']) {
    const response = await handleDoctorcreRequest(request(path,{headers:{cookie:'__Host-dealroom_session=opaque'}}),environment({
      carr:{fetch:async () => new Response('ok')},assets:{fetch:async () => new Response('asset')},
    }));
    assert.equal(response.headers.get('x-frame-options'),path === '/tours/route-editor.html' ? 'SAMEORIGIN' : 'DENY');
    assert.ok(response.headers.get('content-security-policy').includes(`frame-ancestors '${path === '/tours/route-editor.html' ? 'self' : 'none'}'`));
  }
});

test('blocking 1: shared map modules, CSS and derived worker URLs pass through deployed asset routing',async()=>{
 const css='/tours/vendor/maplibre-gl-6.4.1/maplibre-gl.css';
 const module=new URL('/tours/vendor/maplibre-gl-6.4.1/maplibre-gl.mjs','https://example.test');
 for(const path of ['/js/leads-territory-map.js','/js/market-map-shell.js',new URL(css,'https://example.test/').pathname,module.pathname,new URL('maplibre-gl-shared.mjs',module).pathname,new URL('maplibre-gl-worker.mjs',module).pathname]){
 let calls=0;const response=await handleDoctorcreRequest(request(path),environment({assets:{fetch:async()=>{calls++;return new Response('asset')}}}));
 assert.equal(response.status,200,path);assert.equal(calls,1,path);
 }
});

import { handleDoctorcreRequest } from "../src/worker.js";
import { routeContract } from "../js/routes.js";

const HOST = "doctorcre-app-staging.joe-bookout-carr-us.workers.dev";
const request = (path, init) => new Request(`https://${HOST}${path}`, init);

test('Invoices use an admitted gate and restore the original sign-in deep link', async () => {
  for (const outcome of [200, 302, 403]) {
    let forwarded, assets = 0;
    const response = await handleDoctorcreRequest(request('/invoices?invoice=demo', {headers:{cookie:'session=opaque'}}), environment({
      carr:{fetch:async value=>{forwarded=value;return new Response(null,{status:new URL(value.url).pathname==='/business'?outcome:404,headers:outcome===302?{location:request('/auth/login?return_to=%2Fbusiness').url}:{}});}},
      assets:{fetch:async value=>{assets++;return new Response(`asset:${new URL(value.url).pathname}`);}}
    }));
    assert.equal(response.status,outcome); assert.equal(new URL(forwarded.url).pathname,'/business');
    assert.equal(forwarded.headers.get('cookie'),'session=opaque'); assert.equal(assets,outcome===200?1:0);
    if(outcome===200)assert.equal(await response.text(),'asset:/invoices.html');
    if(outcome===302)assert.equal(new URL(response.headers.get('location')).searchParams.get('return_to'),'/invoices?invoice=demo');
  }
});

function environment({ carr, assets } = {}) {
  return {
    APP_ENV: "staging",
    GIT_SHA: "1".repeat(40),
    CF_VERSION_METADATA: { id: "version-one", tag: "staging-one", timestamp: "2026-09-14T00:00:00Z" },
    CARR: carr,
    ASSETS: assets || { fetch: async (assetRequest) => new Response(`asset:${new URL(assetRequest.url).pathname}`) },
  };
}

test('older directory references reach only the corresponding engine read', async () => {
  const forwarded = [];
  const env = {
    ...environment(),
    PARTNER_SIGN_IN: 'engine',
    PARTNER_APP: { fetch: async value => {
      forwarded.push(new URL(value.url));
      return new Response('directory record');
    } },
  };
  const query = '?contract=vendor-directory.v2';
  const base = '/api/v1/business';
  for (const record of ['clients/C-013', 'vendors/V-102', 'vendors/V-CPA-006',
    'clients/00000000-0000-4000-8000-000000000001']) {
    const response = await handleDoctorcreRequest(request(`${base}/${record}${query}`), env);
    assert.equal(await response.text(), 'directory record');
    const actual = forwarded.pop();
    assert.equal(actual.pathname + actual.search, `/api/engine/${record}${query}`);
  }
  for (const record of ['clients/V-102', 'vendors/C-013', 'clients/C-013%2Fextra',
    'clients/C-013%0A', 'vendors/V-', 'vendors/V-102/extra', 'relationships/V-102']) {
    assert.equal((await handleDoctorcreRequest(request(`${base}/${record}${query}`), env)).status, 404, record);
    assert.equal(forwarded.length, 0, record);
  }
});

test("vendor email threads follow the Clients and Vendors engine switch", async () => {
  const path = "/api/engine/vendors/00000000-0000-4000-8000-000000000001/emails/00000000-0000-4000-8000-000000000099";
  const cookie = "__Host-dealroom_session=opaque";
  const forwarded = [];
  const env = {
    ...environment(),
    ENGINE: { fetch: async (value) => {
      forwarded.push(value);
      return Response.json({ thread: [] });
    } },
    ENGINE_ROUTING: { get: async () => null },
  };
  assert.equal((await handleDoctorcreRequest(request(path), env)).status, 404);
  assert.equal(forwarded.length, 0);
  env.ENGINE_ROUTING.get = async (key) => key === "clients-vendors-from-engine" ? "on" : null;
  const response = await handleDoctorcreRequest(request(path, { headers: { cookie } }), env);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { thread: [] });
  assert.equal(forwarded.length, 1);
  assert.equal(new URL(forwarded[0].url).pathname, path);
  assert.equal(forwarded[0].headers.get("cookie"), cookie);
});

test("protected documents use CARR as the auth gate and serve DoctorCRE-owned assets", async () => {
  let forwarded;
  const env = environment({ carr: { fetch: async (value) => {
    forwarded = value;
    return new Response("transitional CARR asset", { headers: { "set-cookie": "__Host-dealroom_session=fresh; Path=/; Secure; HttpOnly; SameSite=Lax" } });
  } } });
  const response = await handleDoctorcreRequest(request("/leads?owner=joe", { headers: { cookie: "__Host-dealroom_session=opaque" } }), env);
  assert.equal(await response.text(), "asset:/leads.html");
  assert.equal(new URL(forwarded.url).pathname, "/leads");
  assert.equal(forwarded.redirect, "manual");
  assert.equal(forwarded.headers.get("cookie"), "__Host-dealroom_session=opaque");
  assert.match(response.headers.get("set-cookie"), /__Host-dealroom_session=fresh/);
  assert.match(response.headers.get("content-security-policy"), /default-src 'self'/);
});

test("auth redirects and API refusals pass through without exposing a second authority path", async () => {
  const redirect = await handleDoctorcreRequest(request("/"), environment({
    carr: { fetch: async () => new Response(null, { status: 302, headers: { location: `https://${HOST}/auth/login?return_to=%2F` } }) },
  }));
  assert.equal(redirect.status, 302);
  assert.equal(redirect.headers.get("location"), `https://${HOST}/auth/login?return_to=%2F`);

  let forwarded;
  const refusal = await handleDoctorcreRequest(request("/mcp", { method: "POST", body: "{}" }), environment({
    carr: { fetch: async (value) => { forwarded = value; return new Response('{"error":"unauthorized"}', { status: 401 }); } },
  }));
  assert.equal(refusal.status, 401);
  assert.equal(forwarded.method, "POST");
  assert.equal(await forwarded.text(), "{}");

  for (const path of ["/api/call-context", "/api/post-call?session=S-1"]) {
    const response = await handleDoctorcreRequest(request(path), environment({
      carr: { fetch: async () => new Response("proxied") },
    }));
    assert.equal(await response.text(), "proxied");
  }
});

test("CARR outages fail closed and never substitute cached business data", async () => {
  const env = environment({ carr: { fetch: async () => { throw new Error("offline"); } } });
  const document = await handleDoctorcreRequest(request("/deals"), env);
  assert.equal(document.status, 503);
  assert.match(await document.text(), /No cached business data/);
  const api = await handleDoctorcreRequest(request("/api/v1/command-center"), env);
  assert.equal(api.status, 503);
  assert.deepEqual(await api.json(), { error: "carr_unavailable" });
});

test("public assets bypass CARR, while unknown and mutation routes fail closed", async () => {
  let carrCalls = 0;
  const env = environment({ carr: { fetch: async () => { carrCalls += 1; return new Response(); } } });
  assert.equal(await (await handleDoctorcreRequest(request("/js/app.js"), env)).text(), "asset:/js/app.js");
  assert.equal(await (await handleDoctorcreRequest(request("/icons/dealroom.svg"), env)).text(), "asset:/public-shell/icons/dealroom.svg");
  assert.equal(await (await handleDoctorcreRequest(request("/favicon.ico"), env)).text(), "asset:/public-shell/icons/dealroom.svg");
  assert.equal(await (await handleDoctorcreRequest(request("/public-shell/shell.css"), env)).text(), "asset:/public-shell/shell.css");
  assert.equal(carrCalls, 0);
  assert.equal((await handleDoctorcreRequest(request("/unknown"), env)).status, 404);
  assert.equal((await handleDoctorcreRequest(request("/leads", { method: "POST" }), env)).status, 405);
});

test("the independent status page is served without a CARR call", async () => {
  let carrCalls = 0;
  const env = environment({ carr: { fetch: async () => { carrCalls += 1; return new Response(); } } });
  assert.equal(await (await handleDoctorcreRequest(request("/status"), env)).text(), "asset:/status.html");
  assert.equal(carrCalls, 0, "the status page must not consult CARR");
  assert.equal((await handleDoctorcreRequest(request("/status", { method: "POST" }), env)).status, 405);
  assert.equal(carrCalls, 0);
  assert.equal((await handleDoctorcreRequest(request("/leads", { method: "POST" }), env)).status, 405);
});

test("Closing anniversaries uses the admitted Business gate and preserves the sign-in return path", async () => {
  let forwarded;
  const response = await handleDoctorcreRequest(request("/leases?quarter=2027-Q1", {
    headers: { cookie: "__Host-dealroom_session=opaque" },
  }), environment({ carr: { fetch: async value => { forwarded = value; return new Response(); } } }));
  assert.equal(await response.text(), "asset:/lease-anniversaries.html");
  assert.equal(new URL(forwarded.url).pathname, "/business");
  assert.equal(new URL(forwarded.url).search, "");
  assert.equal(forwarded.headers.get("cookie"), "__Host-dealroom_session=opaque");
  const signedOut = await handleDoctorcreRequest(request("/leases?quarter=2027-Q1"), environment({
    carr: { fetch: async () => new Response(null, { status: 302, headers: {
      location: `https://${HOST}/auth/login?return_to=%2Fbusiness`,
    } }) },
  }));
  assert.equal(new URL(signedOut.headers.get("location")).searchParams.get("return_to"), "/leases?quarter=2027-Q1");
});

test("the retired lease radar API returns 404 without reaching CARR", async () => {
  const forwarded = [];
  const response = await handleDoctorcreRequest(request("/api/v1/business/leases?scope=team", {
    headers: { cookie: "__Host-dealroom_session=opaque" },
  }), environment({ carr: { fetch: async value => {
    forwarded.push(value.url);
    return new Response("old lease radar");
  } } }));
  assert.equal(response.status, 404);
  assert.deepEqual(forwarded, []);
});

test('retired tour report routes stay closed with CARR sign-in and engine deal saves', async () => {
  const env = {
    ...environment({
      carr: { fetch: async () => new Response('legacy tour response') },
    }),
    PARTNER_SIGN_IN: 'carr',
    ENGINE_ROUTING: { get: async () => 'on' },
  };
  for (const path of ['/api/tours/projection', '/api/tours/projection/candidates',
    '/api/tours/pdf/preview', '/api/tours/pdf/download', '/api/tours/feedback',
    '/share', '/api/share/report']) {
    assert.equal((await handleDoctorcreRequest(request(path), env)).status, 404, path);
  }
  for (const path of ['/api/tours/projection', '/api/tours/projection/seal', '/api/tours/pdf/render',
    '/api/tours/pdf/review', '/api/tours/share/issue', '/api/tours/share/rotate', '/api/tours/share/revoke']) {
    assert.equal((await handleDoctorcreRequest(request(path, { method: 'POST' }), env)).status, 409, path);
  }
  env.ENGINE_ROUTING = { get: async () => null };
  const oldSave = await handleDoctorcreRequest(request('/api/tours/projection', { method: 'POST' }), env);
  assert.equal(oldSave.status, 404);
  for (const path of ['/api/tours/library', '/api/tours/detail', '/api/tours/property-evidence/v1']) {
    assert.equal(await (await handleDoctorcreRequest(request(path), env)).text(), 'legacy tour response');
  }
});

test("release identity is explicit", async () => {
  const release = await (await handleDoctorcreRequest(request("/app-release"), environment())).json();
  assert.deepEqual(release, {
    service: "doctorcre-app", environment: "staging", source_commit: "1".repeat(40),
    provider_version_id: "version-one", provider_version_tag: "staging-one",
    provider_version_created_at: "2026-09-14T00:00:00Z",
    carr_contract: carrContractIdentity,
    route_contract: { schema: routeContract.schema, version: routeContract.version },
  });
});


test("app failures retain the generic response without invoking an unsupported sink", async () => {
  let captures = 0;
  const env = environment({ assets: { fetch: async () => { throw new Error("synthetic private detail"); } } });
  env.CARR_ERRORS = { capture: async () => { captures++; } };
  const response = await handleDoctorcreRequest(request("/js/app.js"), env);
  assert.equal(response.status, 500);
  assert.deepEqual(await response.json(), { error: "internal_error" });
  assert.equal(captures, 0);
});

test('client portal uses the existing authenticated business gate and restores its own sign-in return', async () => {
  for (const status of [200, 302, 403]) {
    let forwarded, assets = 0;
    const response = await handleDoctorcreRequest(request('/client-portal'), environment({
      carr: { fetch: async value => {
        forwarded = value;
        return new Response(null, { status, headers: status === 302 ? { location: request('/auth/login?return_to=%2Fbusiness').url } : {} });
      } },
      assets: { fetch: async value => { assets++; return new Response(new URL(value.url).pathname); } },
    }));
    assert.equal(new URL(forwarded.url).pathname, '/business');
    assert.equal(response.status, status);
    assert.equal(assets, status === 200 ? 1 : 0);
    if (status === 200) assert.equal(await response.text(), '/client-portal.html');
    if (status === 302) assert.equal(new URL(response.headers.get('location')).searchParams.get('return_to'), '/client-portal');
  }
});

test('phone capture ships behind the existing partner gate with narrowly scoped microphone permission', async () => {
  const env = environment({ carr: { fetch: async value => new Response(null, { status: new URL(value.url).pathname === '/business' ? 200 : 404 }) } });
  const response = await handleDoctorcreRequest(request('/calls?session=synthetic'), env);
  assert.equal(response.status, 200);
  assert.equal(await response.text(), 'asset:/calls.html');
  assert.match(response.headers.get('permissions-policy'), /microphone=\(self\)/);
  assert.match(response.headers.get('content-security-policy'), /media-src 'self' blob:/);
  const home = await handleDoctorcreRequest(request('/css/app-shell.css'), env);
  assert.match(home.headers.get('permissions-policy'), /microphone=\(\)/);
});

test('switched linked routes serve guidance through their existing auth gates', async () => {
  for (const [path, key, oldAsset, newAsset, links] of [
    ['/review-workflows?email=example#homeEmailFollowups', null, 'review-workflows-moved', 'review-workflows-moved', ['/', '/deals', '/calendar']],
    ['/leases?lease=example', 'deals-saves-from-engine', 'lease-anniversaries', 'lease-anniversaries', []],
    ['/client-portal?slug=example', 'deals-saves-from-engine', 'client-portal', 'client-website-moved', ['/deals']],
  ]) {
    for (const on of [false, true]) {
      const env = {
        ...environment({ carr: { fetch: async () => new Response(null) } }),
        ...(key === null && { APP_ENV: on ? 'production' : 'fixture' }),
        ENGINE_ROUTING: { get: async name => name === key ? (on ? 'on' : 'off') : null },
      };
      const response = await handleDoctorcreRequest(request(path, { method: 'HEAD' }), env);
      assert.equal(response.status, 200, path);
      assert.equal(await response.text(), `asset:/${on ? newAsset : oldAsset}.html`, path);
    }
    const html = await readFile(new URL(`../${newAsset}.html`, import.meta.url), 'utf8');
    const main = html.match(/<main\b[\s\S]*?<\/main>/)?.[0];
    assert.ok(main);
    assert.deepEqual([...main.matchAll(/<a href="([^"]+)"/g)].map(match => match[1]), links);
  }
});

test('the switched client portal takes a signed-in partner with a deal link to Client website', async () => {
  const path = '/client-portal?deal=example&slug=old-website';
  for (const status of [200, 302]) {
    const env = {
      ...environment({ carr: { fetch: async () => new Response(null, {
        status, headers: status === 302 ? { location: '/auth/login?return_to=%2Fbusiness' } : {},
      }) } }),
      ENGINE_ROUTING: { get: async name => name === 'deals-saves-from-engine' ? 'on' : null },
    };
    const response = await handleDoctorcreRequest(request(path), env);
    assert.equal(response.status, 302);
    const target = new URL(response.headers.get('location'), request(path).url);
    if (status === 200) {
      assert.equal(target.pathname + target.search, '/deals?deal=example&tab=client-portal');
      assert.equal(response.headers.get('cache-control'), 'no-store');
    } else {
      assert.equal(target.pathname, '/auth/login');
      assert.equal(target.searchParams.get('return_to'), path);
    }
  }
});

test('every response names the deployed version for open tabs, and none without a version', async () => {
  const assets = { fetch: async () => new Response('asset') };
  const stamped = await handleDoctorcreRequest(request('/js/routes.js'), environment({ assets }));
  assert.equal(stamped.headers.get('server-timing'), 'version;desc="version-one"');
  const missing = await handleDoctorcreRequest(request('/no-such-page'), environment({ assets }));
  assert.equal(missing.status, 404);
  assert.equal(missing.headers.get('server-timing'), 'version;desc="version-one"');
  const local = { ...environment({ assets }), CF_VERSION_METADATA: undefined };
  assert.equal((await handleDoctorcreRequest(request('/js/routes.js'), local)).headers.get('server-timing'), null);
});

test("document uploads follow the selected record and save switches", async () => {
  const hash = "a".repeat(64);
  const id = "00000000-0000-4000-8000-000000000051";
  for (const kind of ["deal", "lead"]) {
    const board = `${kind}s-from-engine`;
    const otherBoard = kind === "lead" ? "deals-from-engine" : "leads-from-engine";
    const files = `/api/engine/files/${hash}`;
    const documents = `/api/engine/${kind}s/${id}/documents`;
    for (const [switches, expected] of [
      [[board, "deals-saves-from-engine"], 201],
      [[otherBoard, "deals-saves-from-engine"], 404],
      [[board], 404],
    ]) {
      const forwarded = [];
      const env = {
        ...environment(),
        ENGINE_ROUTING: { get: async key => switches.includes(key) ? "on" : null },
        ENGINE: { fetch: async value => {
          const url = new URL(value.url);
          forwarded.push([value.method, url.pathname, url.search, await value.text()]);
          return new Response(null, { status: 201 });
        } },
      };
      const put = await handleDoctorcreRequest(request(files + (kind === "lead" ? "?record=lead" : ""), {
        method: "PUT", body: "example bytes",
      }), env);
      const post = await handleDoctorcreRequest(request(documents, { method: "POST", body: "{}" }), env);
      assert.equal(put.status, expected, kind);
      assert.equal(post.status, expected, kind);
      assert.deepEqual(forwarded, expected === 201 ? [
        ["PUT", files, "", "example bytes"],
        ["POST", documents, "", "{}"],
      ] : []);
      const read = await handleDoctorcreRequest(request(`${documents}/${id}/text?extraction_id=${id}`), env);
      assert.equal(read.status, 201);
    }
  }
});

test("Home forwards the exact retry key and preserves a newer-reply refusal", async () => {
  const [id, idempotency_key, attempt_id, previous_attempt_id, review_activity_id] = Array.from({ length: 5 }, (_, index) =>
    `00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`);
  const retry = { idempotency_key, version: 3, attempt_id, previous_attempt_id };
  const refusal = { error: "draft_changed", reason: "newer_partner_reply", version: 3, review_activity_id };
  let forwarded;
  const env = {
    ...environment(),
    ENGINE: { fetch: async value => {
      forwarded = value;
      return Response.json(refusal, { status: 409 });
    } },
  };
  const response = await handleDoctorcreRequest(request("/mcp", {
    method: "POST",
    headers: { "content-type": "application/json", "x-carr-csrf": "synthetic" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: {
      name: "retry-engine-home-draft", arguments: { id, ...retry },
    } }),
  }), env);
  assert.equal(new URL(forwarded.url).pathname, `/api/engine/reply-drafts/${id}/retry`);
  assert.equal(forwarded.headers.get("x-carr-csrf"), "synthetic");
  assert.deepEqual(await forwarded.json(), retry);
  const { result } = await response.json();
  assert.equal(result.isError, true);
  assert.deepEqual(JSON.parse(result.content[0].text), refusal);
});

test("Deals List date command follows both Deals switches and forwards the exact step version", async () => {
  const path = '/api/engine/next-steps/00000000-0000-4000-8000-000000000091/changes';
  const payload = {
    due_on: '2026-12-04', seen_change_id: 0, strict_version: true, require_open: true,
    idempotency_key: '00000000-0000-4000-8000-000000000092',
  };
  const dealRead = 'deals-from-engine';
  const dealSave = 'deals-saves-from-engine';

  for (const switches of [[dealRead], [dealSave], [dealRead, dealSave]]) {
    const forwarded = [];
    const env = {
      ...environment(),
      ENGINE_ROUTING: { get: async (key) => switches.includes(key) ? 'on' : null },
      ENGINE: { fetch: async (req) => {
        assert.equal(new URL(req.url).pathname, path);
        const command = await req.json();
        forwarded.push(command);
        return command.seen_change_id === 7
          ? Response.json({ error: 'step_ended' }, { status: 409 })
          : Response.json({ seen_change_id: 1 });
      } },
    };
    const post = (command) => handleDoctorcreRequest(request(path, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(command),
    }), env);
    const response = await post(payload);
    if (switches.length === 1) {
      assert.equal(response.status, 409);
      assert.deepEqual(await response.json(), { error: 'reload_deals' });
      assert.deepEqual(forwarded, []);
      const { require_open, ...ordinary } = payload;
      assert.equal((await post(ordinary)).status, 200);
      assert.deepEqual(forwarded, [ordinary]);
    } else {
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), { seen_change_id: 1 });
      const ended = { ...payload, seen_change_id: 7 };
      const refusal = await post(ended);
      assert.equal(refusal.status, 409);
      assert.deepEqual(await refusal.json(), { error: 'step_ended' });
      assert.deepEqual(forwarded, [payload, ended]);
    }
  }
});

test("Doc share routes require engine partner sign-in and forward session and CSRF", async () => {
  const id = "00000000-0000-4000-8000-000000000001";
  const copy = `/api/engine/doc/shares/${id}`;
  const outgoing = `/api/engine/doc/conversations/${id}/shares`;
  const routes = [
    ["GET", "/api/engine/doc/shares"], ["GET", copy], ["POST", `${copy}/continue`],
    ["POST", `${copy}/revoke`], ["GET", outgoing], ["POST", outgoing], ["POST", `${outgoing}/preview`],
  ];
  const forwarded = [];
  const env = {
    ...environment(), PARTNER_SIGN_IN: "carr",
    ENGINE: { fetch: async () => new Response("legacy binding") },
    PARTNER_APP: {
      async fetch(value) {
        forwarded.push([value.method, new URL(value.url).pathname, value.headers.get("cookie"),
          value.headers.get("x-carr-csrf"), await value.text()]);
        return new Response("engine binding");
      },
    },
  };
  for (const [method, path] of routes) {
    assert.equal((await handleDoctorcreRequest(request(path, { method }), env)).status, 404, path);
  }
  const cookie = "__Host-doctorcre_session=fixture";
  env.PARTNER_SIGN_IN = "engine";
  for (const [method, path] of routes) {
    const headers = { cookie, "x-carr-csrf": "fixture-csrf" };
    const body = method === "POST" ? "{}" : undefined;
    const response = await handleDoctorcreRequest(request(path, { method, headers, body }), env);
    assert.equal(await response.text(), "engine binding", path);
    assert.deepEqual(forwarded.at(-1), [method, path, cookie, "fixture-csrf", body ?? ""]);
  }
});

test("Doc child routes require engine partner sign-in and preserve the exact request", async () => {
  const id = "00000000-0000-4000-8000-000000000001";
  const child = `/api/engine/doc/child-jobs/${id}`;
  const enqueue = `/api/engine/doc/conversations/${id}/turns/${id}/child-jobs`;
  const requests = [
    [child, undefined],
    [enqueue, { jobs: [{ idempotency_key: id, lead_id: id, prompt: "Example" }] }],
    [`${child}/answer`, { question_id: id, answer: "Example" }],
    [`${child}/retry`, { idempotency_key: id }],
    [`${child}/cancel`, {}],
  ];
  const forwarded = [];
  const headers = { cookie: "__Host-doctorcre_session=fixture", "x-carr-csrf": "fixture-csrf" };
  const env = {
    ...environment(),
    PARTNER_APP: { async fetch(value) {
      forwarded.push([value.method, new URL(value.url).pathname, value.headers.get("cookie"),
        value.headers.get("x-carr-csrf"), await value.text()]);
      return Response.json({});
    } },
    ENGINE: { fetch: async () => new Response("legacy binding") },
  };
  for (const [path, command] of requests) {
    const method = command ? "POST" : "GET";
    const body = command ? JSON.stringify(command) : undefined;
    const call = () => request(path, { method, headers, body });
    assert.equal((await handleDoctorcreRequest(call(), { ...env, PARTNER_SIGN_IN: "carr" })).status, 404, path);
    assert.equal((await handleDoctorcreRequest(call(), { ...env, PARTNER_SIGN_IN: "engine" })).status, 200, path);
    assert.deepEqual(forwarded.at(-1), [method, path, headers.cookie, headers["x-carr-csrf"], body ?? ""]);
  }
  assert.equal(forwarded.length, requests.length);
});

test("Doc question uploads preserve the multipart body and partner write proofs", async () => {
  const path = "/api/engine/doc/turns";
  const ask = JSON.stringify({ question: "Read this example", idempotency_key: "00000000-0000-4000-8000-000000000001" });
  const form = new FormData();
  form.set("ask", ask);
  form.append("files", new File(["%PDF-1.7 example"], "Example.pdf", { type: "application/pdf" }));
  const proofs = {
    cookie: "__Host-doctorcre_session=fixture",
    origin: "https://app.doctorcre.com",
    "sec-fetch-site": "same-origin",
    "x-carr-csrf": "fixture-csrf",
    "x-requested-with": "XMLHttpRequest",
  };
  const source = request(path, { method: "POST", body: form });
  const type = source.headers.get("content-type");
  assert.match(type, /^multipart\/form-data; boundary=/);
  const bytes = await source.arrayBuffer();
  const upload = (destination = path, method = "POST", headers = proofs, body = bytes) =>
    request(destination, { method, headers: { ...headers, "content-type": type }, body });

  let calls = 0;
  const env = {
    ...environment(),
    PARTNER_SIGN_IN: "engine",
    PARTNER_APP: { async fetch(value) {
      calls++;
      if (new URL(value.url).pathname !== path) return Response.json({ error: "not_found" }, { status: 404 });
      if (value.headers.get("cookie") !== proofs.cookie) return Response.json({ error: "unauthorized" }, { status: 401 });
      if (value.headers.get("origin") !== proofs.origin) return Response.json({ error: "forbidden" }, { status: 403 });
      if ((await value.clone().arrayBuffer()).byteLength > 5_065_536)
        return Response.json({ error: "too_large" }, { status: 413 });
      for (const [key, proof] of Object.entries(proofs)) assert.equal(value.headers.get(key), proof, key);
      assert.equal(value.headers.get("content-type"), type);
      assert.deepEqual(await value.clone().arrayBuffer(), bytes);
      const forwarded = await value.formData();
      assert.deepEqual(forwarded.getAll("ask"), [ask]);
      const [file] = forwarded.getAll("files");
      assert.equal(file.name, "Example.pdf");
      assert.equal(await file.text(), "%PDF-1.7 example");
      return Response.json({}, { status: 202 });
    } },
  };
  assert.equal((await handleDoctorcreRequest(upload(), { ...env, PARTNER_SIGN_IN: "carr" })).status, 404);
  assert.equal((await handleDoctorcreRequest(upload(path, "PUT"), env)).status, 405);
  assert.equal(calls, 0);
  assert.equal((await handleDoctorcreRequest(upload(path, "POST", {}), env)).status, 401);
  assert.equal((await handleDoctorcreRequest(upload(path, "POST", { ...proofs, origin: "https://example.test" }), env)).status, 403);
  assert.equal((await handleDoctorcreRequest(upload(`${path}/unknown`), env)).status, 404);
  assert.equal((await handleDoctorcreRequest(upload(path, "POST", proofs, new Uint8Array(5_065_537)), env)).status, 413);
  assert.equal((await handleDoctorcreRequest(upload(), env)).status, 202);
});

test('Doc skill action links only redirect to valid Doc chat destinations', async (t) => {
  const id = '11111111-1111-4111-8111-111111111111';
  const ref = `al1_${Buffer.from(`ds:${id}`).toString('base64url')}`;
  const base = `/doc-chats?chat=${id}&turn=${id}`;
  let answer;
  const calls = [];
  const env = {
    ...environment(), PARTNER_SIGN_IN: 'engine',
    PARTNER_APP: { fetch: async value => {
      calls.push(new URL(value.url).pathname);
      return new URL(value.url).pathname === '/auth/session' ? Response.json({ actor: { slug: 'partner' } }) : answer();
    } },
  };
  const send = suffix => handleDoctorcreRequest(request(`/a/${ref}${suffix}`, { headers: { cookie: '__Host-doctorcre_session=synthetic' } }), env);
  for (const suffix of ['', `&child_job=${id}`, `&question=${id}`, `&child_job=${id}&question=${id}`]) {
    answer = () => Response.json({ kind: 'doc_skill', path: base + suffix });
    const response = await send('?mode=live');
    assert.equal(response.status, 302);
    assert.equal(response.headers.get('location'), `https://${HOST}${base}${suffix}&mode=live`);
  }
  assert.ok(calls.includes(`/api/engine/action-links/${ref}`));
  for (const path of [base + '&extra=1', base + '#fragment', base.replace('/doc-chats', '/other'), base.replace(id, id.toUpperCase()).replace('11111111', 'AAAAAAAA'), base.replace(id, 'bad'), `https://evil.example${base}`, `//evil.example${base}`]) {
    answer = () => Response.json({ kind: 'doc_skill', path });
    const response = await send('');
    assert.equal(response.status, 503, path);
    assert.equal(response.headers.get('location'), null);
  }
  for (const [kind, legacyIdentity, path, destination] of [
    ['lead', `ld:${id}`, `/leads?lead=${id}`, `/leads?lead=${id}`],
    ['reply_draft', `rd:${id}:joe:1`, `/api/engine/home/cards/reply_draft:${id}`, `/inbox/card/reply_draft:${id}`],
  ]) {
    await t.test(`refuses ${kind} for a Doc skill reference`, async () => {
      answer = () => Response.json({ kind, path });
      const mismatched = await send('');
      const legacyRef = `al1_${Buffer.from(legacyIdentity).toString('base64url')}`;
      const legacy = await handleDoctorcreRequest(
        request(`/a/${legacyRef}`, { headers: { cookie: '__Host-doctorcre_session=synthetic' } }),
        env,
      );
      assert.equal(legacy.status, 302, kind);
      assert.equal(legacy.headers.get('location'), `https://${HOST}${destination}`);
      assert.equal(mismatched.status, 503, kind);
      assert.equal(mismatched.headers.get('location'), null);
    });
  }
  answer = () => Response.json({ kind: 'foreign', path: base });
  assert.equal((await send('')).status, 503);
  answer = () => new Response(null, { status: 404 });
  const missing = await send('');
  assert.equal(missing.status, 404);
  assert.equal(missing.headers.get('location'), null);
});

test("Step item progress follows both Deals switches and preserves the exact command and refusal", async () => {
  const step = '00000000-0000-4000-8000-000000000091';
  const item = '00000000-0000-4000-8000-000000000093';
  const path = `/api/engine/next-steps/${step}/items/${item}/progress`;
  const payload = { base_version: 0, completed: false, idempotency_key: '00000000-0000-4000-8000-000000000092' };
  const dealRead = 'deals-from-engine';
  const dealSave = 'deals-saves-from-engine';
  const refusal = { error: 'step_ended', status: 'done' };

  for (const switches of [[dealRead], [dealSave], [dealRead, dealSave]]) {
    const forwarded = [];
    const env = {
      ...environment(),
      ENGINE_ROUTING: { get: async (key) => switches.includes(key) ? 'on' : null },
      ENGINE: { fetch: async (req) => {
        assert.equal(new URL(req.url).pathname, path);
        forwarded.push(await req.json());
        return Response.json(refusal, { status: 409 });
      } },
    };
    const post = (command) => handleDoctorcreRequest(request(path, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(command),
    }), env);
    const response = await post(payload);
    assert.equal(response.status, 409);
    assert.deepEqual(await response.json(), switches.length === 1 ? { error: 'reload_deals' } : refusal);
    assert.deepEqual(forwarded, switches.length === 1 ? [] : [payload]);
    if (switches.length === 2) {
      assert.equal((await post({ ...payload, completed: "false" })).status, 400);
      assert.deepEqual(forwarded, [payload]);
    }
  }
});

test("document text proxy preserves the exact extraction request and engine refusal", async () => {
  const deal = "00000000-0000-4000-8000-000000000091";
  const document = "00000000-0000-4000-8000-000000000092";
  const extraction = "00000000-0000-4000-8000-000000000093";
  const unknown = "00000000-0000-4000-8000-000000000094";
  const path = `/api/engine/deals/${deal}/documents/${document}/text`;
  const pages = ["Example lease text."];
  const latest = { document_id: document, content_hash: "a".repeat(64), extraction_id: extraction, pages };

  for (const [query, expectedStatus, expectedBody] of [
    ["", 200, { pages }],
    ["?include_extraction=true", 200, latest],
    [`?extraction_id=${extraction}`, 200, latest],
    [`?extraction_id=${unknown}`, 404, { error: "not_found" }],
  ]) {
    const target = path + query;
    let forwarded = 0;
    const response = await handleDoctorcreRequest(request(target), {
      ...environment(),
      PARTNER_SIGN_IN: "engine",
      PARTNER_APP: { fetch: async (req) => {
        forwarded++;
        const url = new URL(req.url);
        assert.equal(url.pathname + url.search, target);
        return Response.json(expectedBody, { status: expectedStatus });
      } },
    });
    assert.equal(forwarded, 1);
    assert.equal(response.status, expectedStatus);
    assert.deepEqual(await response.json(), expectedBody);
  }
});

test("engine signed-in device calls preserve the request and return API responses", async () => {
  const cookie = "__Host-doctorcre_session=demo-session";
  const csrf = "synthetic-write-proof";
  const origin = `https://${HOST}`;
  const sessions = "/auth/sessions";
  for (const [method, path, status] of [
    ["GET", sessions, 200],
    ["GET", sessions, 401],
    ["GET", sessions, 503],
    ["GET", sessions, 502],
    ["POST", `${sessions}/example%2Fdevice/revoke`, 204],
    ["POST", `${sessions}/revoke-others`, 204],
  ]) {
    const body = status === 200 ? { sessions: [] } : { error: "fixture_refusal" };
    const forwarded = [];
    const response = await handleDoctorcreRequest(request(path, {
      method,
      headers: {
        accept: "application/json",
        cookie: `${cookie}; __Host-dealroom_session=old-session`,
        ...(method === "POST" ? { origin, "x-carr-csrf": csrf, "sec-fetch-site": "same-origin" } : {}),
      },
    }), {
      ...environment(),
      PARTNER_SIGN_IN: "engine",
      PARTNER_APP: { fetch: async (req) => {
        forwarded.push(req);
        return status === 204 ? new Response(null, { status }) : Response.json(body, { status });
      } },
    });

    assert.equal(forwarded.length, 1);
    const [sent] = forwarded;
    assert.equal(sent.url, origin + path);
    assert.equal(sent.method, method);
    assert.equal(sent.headers.get("cookie"), cookie);
    assert.equal(sent.headers.get("accept"), "application/json");
    if (method === "POST") {
      assert.equal(sent.headers.get("origin"), origin);
      assert.equal(sent.headers.get("x-carr-csrf"), csrf);
      assert.equal(sent.headers.get("sec-fetch-site"), "same-origin");
    }
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal(response.status, status === 502 ? 503 : status);
    if (status === 204) assert.equal(await response.text(), "");
    else {
      assert.match(response.headers.get("content-type"), /^application\/json/);
      assert.deepEqual(await response.json(), status === 502 ? { error: "sign_in_unavailable" } : body);
    }
  }
});

test("directory selection follows the existing save gates and preserves the exact signed-in intent", async () => {
  const lead = 'leads-from-engine';
  const save = 'deals-saves-from-engine';
  const vendors = 'clients-vendors-from-engine';
  const id = '00000000-0000-4000-8000-000000000091';
  const key = '00000000-0000-4000-8000-000000000092';
  const proof = 'synthetic-write-proof';
  const cookie = '__Host-doctorcre_session=demo-session';
  const origin = `https://${HOST}`;
  for (const [directory, switches, action] of [
    ['leads', [lead, save], { kind: 'claim' }],
    ['vendors', [vendors], { kind: 'set-relationship', relationship: 'parked', reason: 'Example reason' }],
  ]) {
    const path = `/api/engine/${directory}/selection`;
    const body = JSON.stringify({ kind: 'save', id, revision: '91', key, action });
    const receipt = { status: 'saved', id, revision: '93', undoable: true, replayed: true };
    const headers = { 'content-type': 'application/json', 'x-carr-csrf': proof, 'sec-fetch-site': 'same-origin', cookie, origin };
    for (const enabled of [switches, ...switches.map(missing => switches.filter(name => name !== missing))]) {
      const open = enabled.length === switches.length;
      const env = {
        ...environment({
          carr: { fetch: async () => new Response('synthetic gate') },
          assets: { fetch: async () => new Response('<html><body>Directory</body></html>') },
        }),
        ENGINE_ROUTING: { get: async name => enabled.includes(name) ? 'on' : null },
        ENGINE: { fetch: async () => Response.json(receipt) },
      };
      const document = await handleDoctorcreRequest(request(`/${directory}`), env);
      assert.equal((await document.text()).includes('data-directory-selection'), open);
      const response = await handleDoctorcreRequest(request(path, { method: 'POST', headers, body }), env);
      assert.equal(response.status, open ? 200 : 404, `${directory} needs ${switches.join(' and ')}`);
    }

    for (const signIn of ['carr', 'engine']) {
      const forwarded = [];
      const binding = { fetch: async req => {
        forwarded.push(req);
        return Response.json(receipt);
      } };
      const env = {
        ...environment(),
        PARTNER_SIGN_IN: signIn,
        PARTNER_APP: binding,
        ENGINE: binding,
        ENGINE_ROUTING: { get: async name => signIn === 'carr' && switches.includes(name) ? 'on' : null },
      };
      const response = await handleDoctorcreRequest(request(path, { method: 'POST', headers, body }), env);
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), receipt);
      assert.equal(forwarded.length, 1);
      const [sent] = forwarded;
      assert.equal(new URL(sent.url).pathname, path);
      assert.equal(sent.method, 'POST');
      for (const [name, value] of Object.entries(headers)) assert.equal(sent.headers.get(name), value);
      assert.equal(await sent.text(), body);

      const read = await handleDoctorcreRequest(request(path), env);
      assert.equal(read.status, 405);
      assert.equal(read.headers.get('allow'), 'POST');
      assert.equal(forwarded.length, 1);
    }
  }
});

test("Standing job DELETE forwards only the partner route with its version and write proof", async () => {
  const path = "/api/engine/doc/standing-jobs/00000000-0000-4000-8000-000000000001";
  const proof = {
    cookie: "__Host-doctorcre_session=fixture",
    "x-carr-csrf": "fixture-csrf",
    "content-type": "application/json",
    origin: new URL(request(path).url).origin,
    "sec-fetch-site": "same-origin",
  };
  const forwarded = [];
  const env = {
    ...environment(), PARTNER_SIGN_IN: "carr",
    PARTNER_APP: {
      async fetch(req) {
        forwarded.push([req.method, new URL(req.url).pathname, await req.json()]);
        for (const [name, value] of Object.entries(proof)) assert.equal(req.headers.get(name), value);
        return new Response(null, { status: 204 });
      },
    },
  };
  const remove = (target) => handleDoctorcreRequest(request(target, {
    method: "DELETE", headers: proof, body: JSON.stringify({ version: 7 }),
  }), env);
  assert.equal((await remove(path)).status, 404);
  env.PARTNER_SIGN_IN = "engine";
  assert.equal((await remove(`${path}/run-now`)).status, 405);
  assert.equal((await remove(path)).status, 204);
  assert.deepEqual(forwarded, [["DELETE", path, { version: 7 }]]);
});

test("Deal Workbench and Side Panel engine routes forward cleanly with session and CSRF headers", async () => {
  const dealId = "00000000-0000-4000-8000-000000000011";
  const docId = "00000000-0000-4000-8000-000000000012";
  const commentId = "00000000-0000-4000-8000-000000000013";
  const receiptId = "00000000-0000-4000-8000-000000000014";
  const cookie = "__Host-doctorcre_session=fixture";
  const csrf = "fixture-csrf";
  const routes = [
    ["GET", "/api/engine/preferences/contract-date-warnings"],
    ["POST", "/api/engine/preferences/contract-date-warnings"],
    ["GET", `/api/engine/deals/${dealId}/field-history`],
    ["POST", `/api/engine/deals/${dealId}/field-restore`],
    ["POST", `/api/engine/deals/${dealId}/field-restore/${receiptId}/undo`],
    ["GET", `/api/engine/deals/${dealId}/documents/${docId}/comments`],
    ["POST", `/api/engine/deals/${dealId}/documents/${docId}/comments`],
    ["POST", `/api/engine/deals/${dealId}/documents/${docId}/comments/${commentId}/edit`],
    ["POST", `/api/engine/deals/${dealId}/documents/${docId}/comments/${commentId}/delete`],
    ["POST", `/api/engine/deals/${dealId}/documents/${docId}/notes`],
    ["POST", `/api/engine/deals/${dealId}/document-comments/email-draft`],
    ["GET", "/api/engine/deals/step-owners"],
    ["GET", `/api/engine/records/deal/${dealId}/visits`],
    ["POST", `/api/engine/records/deal/${dealId}/visits`],
    ["GET", `/api/engine/records/lead/${dealId}/visits`],
    ["GET", `/api/engine/records/client/${dealId}/visits`],
    ["GET", `/api/engine/records/vendor/${dealId}/visits`],
  ];
  const forwarded = [];
  const env = {
    ...environment(),
    PARTNER_SIGN_IN: "engine",
    PARTNER_APP: {
      async fetch(req) {
        forwarded.push([req.method, new URL(req.url).pathname, req.headers.get("cookie"), req.headers.get("x-carr-csrf")]);
        return Response.json({ ok: true });
      },
    },
  };
  for (const [method, path] of routes) {
    const headers = {
      cookie,
      ...(method === "POST" ? { "content-type": "application/json", "x-carr-csrf": csrf } : {}),
    };
    const response = await handleDoctorcreRequest(request(path, {
      method,
      headers,
      ...(method === "POST" ? { body: "{}" } : {}),
    }), env);
    assert.equal(response.status, 200, `${method} ${path}`);
    assert.deepEqual(await response.json(), { ok: true }, `${method} ${path}`);
    assert.deepEqual(forwarded.at(-1), [method, path, cookie, method === "POST" ? csrf : null], `${method} ${path}`);
  }
  assert.equal(forwarded.length, routes.length);
});

test("field-restore routes stay gated behind deals-saves-from-engine under legacy sign-in", async () => {
  const dealId = "00000000-0000-4000-8000-000000000011";
  const receiptId = "00000000-0000-4000-8000-000000000014";
  let forwarded = 0;
  const switches = new Map([["deals-from-engine", "on"], ["deals-saves-from-engine", "off"]]);
  const env = {
    ...environment(),
    ENGINE_ROUTING: { get: async (key) => switches.get(key) ?? null },
    ENGINE: {
      async fetch() {
        forwarded += 1;
        return Response.json({ ok: true });
      },
    },
  };
  for (const path of [
    `/api/engine/deals/${dealId}/field-restore`,
    `/api/engine/deals/${dealId}/field-restore/${receiptId}/undo`,
  ]) {
    const blocked = await handleDoctorcreRequest(request(path, { method: "POST", body: "{}" }), env);
    assert.equal(blocked.status, 404, `blocked ${path}`);
  }
  assert.equal(forwarded, 0);

  switches.set("deals-saves-from-engine", "on");
  for (const path of [
    `/api/engine/deals/${dealId}/field-restore`,
    `/api/engine/deals/${dealId}/field-restore/${receiptId}/undo`,
  ]) {
    const allowed = await handleDoctorcreRequest(request(path, { method: "POST", body: "{}" }), env);
    assert.equal(allowed.status, 200, `allowed ${path}`);
  }
  assert.equal(forwarded, 2);
});

test('live upgrades forward the cursor and handshake and return the socket intact', async () => {
  const origin = `https://${HOST}`;
  const path = '/api/engine/live?after=first%3A3';
  const upgrade = { status: 101, webSocket: new EventTarget() };
  for (const engine of [false, true]) {
    const session = engine ? '__Host-doctorcre_session=demo' : '__Host-dealroom_session=demo';
    let forwarded;
    const binding = { fetch: async value => { forwarded = value; return upgrade; } };
    const response = await handleDoctorcreRequest(request(path, { headers: {
      upgrade: 'websocket', origin, cookie: engine ? `${session}; __Host-dealroom_session=stale; unrelated=discard` : session,
      'sec-websocket-key': 'synthetic-key', 'sec-websocket-version': '13',
    } }), {
      ...environment(),
      ...(engine ? { PARTNER_SIGN_IN: 'engine', PARTNER_APP: binding } : { ENGINE: binding }),
    });
    assert.equal(response, upgrade);
    assert.equal(new URL(forwarded.url).pathname + new URL(forwarded.url).search, path);
    assert.equal(forwarded.headers.get('origin'), origin);
    assert.equal(forwarded.headers.get('cookie'), session);
    assert.equal(forwarded.headers.get('upgrade'), 'websocket');
    assert.equal(forwarded.headers.get('sec-websocket-version'), '13');
    assert.equal(forwarded.headers.get('sec-websocket-key'), 'synthetic-key');
  }
});

test("Attention OS uses the signed-in proxy for sweep preferences, tier cursors, handoff, and opaque receipts", async () => {
  const id = "00000000-0000-4000-8000-000000000011";
  const key = "00000000-0000-4000-8000-000000000012";
  const token = "A".repeat(43);
  const cookie = "__Host-doctorcre_session=fixture";
  const csrf = "fixture-csrf";
  const visits = `/api/engine/records/deal/${id}/visits`;
  const writes = new Map([
    ["/api/engine/preferences", { idempotency_key: key, base_version: 0, time_zone: "America/Chicago",
      sweep_times: ["08:00", "12:30", "16:30"], quiet_from: null, quiet_until: null, push_to_device: false }],
    ["/api/engine/home/handoff", { idempotency_key: key, proposal_id: id, expected_ball_user_id: id,
      expected_routing_revision: "1", recipient_id: key }],
    [visits, { idempotency_key: key, snapshot_receipt: token, snapshot_change_id: "41" }],
  ]);
  const requests = [];
  const env = { ...environment(), PARTNER_SIGN_IN: "engine", PARTNER_APP: {
    async fetch(req) {
      const url = new URL(req.url);
      assert.equal(req.headers.get("cookie"), cookie);
      assert.equal(req.headers.get("x-carr-csrf"), req.method === "POST" ? csrf : null);
      requests.push([req.method, url.pathname + url.search, req.method === "POST" ? await req.json() : null]);
      return Response.json(url.pathname === visits ? { snapshot_receipt: token } : { ok: true });
    },
  } };
  const reads = [
    "/api/engine/preferences",
    "/api/engine/updates?attention_tier=2&before=sample%7Etier-2",
    "/api/engine/updates/count?attention_tier=1",
    "/api/engine/home/inbox?view=dashboard&contract=home-inbox.v6",
    visits + "?limit=1",
  ];
  for (const path of reads) {
    const response = await handleDoctorcreRequest(request(path, { headers: { cookie } }), env);
    assert.equal(response.status, 200);
    if (path.startsWith(visits)) assert.equal((await response.json()).snapshot_receipt, token);
  }
  for (const [path, body] of writes) {
    const response = await handleDoctorcreRequest(request(path, {
      method: "POST", headers: { cookie, "content-type": "application/json", "x-carr-csrf": csrf },
      body: JSON.stringify(body),
    }), env);
    assert.equal(response.status, 200);
  }
  assert.deepEqual(requests, [
    ...reads.map(path => ["GET", path, null]),
    ...[...writes].map(([path, body]) => ["POST", path, body]),
  ]);
});
