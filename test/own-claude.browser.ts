import assert from "node:assert/strict";
import test from "node:test";
import { appAssetSnapshot } from "../scripts/fixture-app-assets.mjs";
import { startWorkerFixture } from "../scripts/fixture-http.mjs";
import { chromium } from "./browser-harness.mjs";

const csrf = "synthetic-write-proof";
const flowId = "c".repeat(43);
const claudeWebCallback = "https://claude.ai/api/mcp/auth_callback";
const claudeCodeCallback = "http://127.0.0.1:8765/callback";

type ConsentState = {
  partner: "Joe" | "Dell";
  client: "Claude" | "Claude Code";
  scopes: ("mcp:read" | "mcp:propose" | "offline_access")[];
  callback: string;
  state: string;
  consumed: boolean;
  expired?: boolean;
  signedOut?: boolean;
  tamperedRedirect?: string;
};

type Connection = {
  id: string;
  client: "Claude" | "Claude Code";
  scopes: ("mcp:read" | "mcp:propose" | "offline_access")[];
  connected_at: string;
  expires_at: string;
};

test("Claude consent page names partner, client, and permissions and handles approve, decline, and refusals", async (t) => {
  let consent: ConsentState = {
    partner: "Joe",
    client: "Claude",
    scopes: ["mcp:read", "mcp:propose", "offline_access"],
    callback: claudeWebCallback,
    state: "synthetic-state",
    consumed: false,
  };
  const postCalls: { headers: Record<string, string | null>; body: unknown }[] = [];

  const server = await startWorkerFixture({
    assets: await appAssetSnapshot(),
    env: {
      PARTNER_SIGN_IN: "engine",
      WORKSPACE_COMMAND_CENTER_READ_ENABLED: "true",
      PARTNER_APP: {
        fetch: async (request: Request) => {
          const url = new URL(request.url);
          if (url.pathname === `/claude/consent/${flowId}`) {
            if (url.search) {
              return Response.json({ error: "invalid_request", restart: true }, { status: 400 });
            }
            if (consent.signedOut) {
              return Response.json({ error: "sign_in_required", restart: true }, { status: 401 });
            }
            if (consent.expired || consent.consumed) {
              return Response.json({ error: "invalid_request", restart: true }, { status: 400 });
            }
            if (request.method === "GET") {
              return Response.json({
                partner: consent.partner,
                client: consent.client,
                scopes: consent.scopes,
                csrf_token: csrf,
              });
            }
            if (request.method === "POST") {
              const body: unknown = await request.json();
              postCalls.push({
                headers: {
                  accept: request.headers.get("accept"),
                  "content-type": request.headers.get("content-type"),
                  "x-carr-csrf": request.headers.get("x-carr-csrf"),
                  origin: request.headers.get("origin"),
                  "sec-fetch-site": request.headers.get("sec-fetch-site"),
                },
                body,
              });
              if (request.headers.get("x-carr-csrf") !== csrf || request.headers.get("origin") !== url.origin) {
                return Response.json({ error: "write_proof_required" }, { status: 403 });
              }
              consent.consumed = true;
              if (consent.tamperedRedirect) {
                return Response.json({ redirect_to: consent.tamperedRedirect });
              }
              const accept = typeof body === "object" && body !== null && "accept" in body && body.accept === true;
              const target = new URL(consent.callback);
              target.searchParams.set("state", consent.state);
              target.searchParams.set("iss", url.origin);
              if (accept) target.searchParams.set("code", "synthetic-auth-code");
              else target.searchParams.set("error", "access_denied");
              return Response.json({ redirect_to: target.href });
            }
          }
          return Response.json({ error: "not_found" }, { status: 404 });
        },
      },
    },
  });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());

  for (const [width, theme, partner, client, callback] of [
    [1440, "dark", "Joe", "Claude", claudeWebCallback],
    [390, "light", "Dell", "Claude Code", claudeCodeCallback],
  ] as const) {
    await t.test(`${width}px ${theme} ${partner} ${client} approve and decline`, async (t) => {
      const page = await browser.newPage({ viewport: { width, height: 900 }, colorScheme: theme });
      t.after(() => page.context().close());
      await page.addInitScript(
        (selectedTheme) =>
          localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme: selectedTheme })),
        theme,
      );

      // Intercept external Claude callbacks so no network leaves localhost.
      const redirected: string[] = [];
      await page.route("**/*", async (route) => {
        const target = route.request().url();
        if (target.startsWith(server.origin)) return route.continue();
        redirected.push(target);
        return route.fulfill({ status: 200, contentType: "text/plain", body: "callback received" });
      });

      consent = {
        partner,
        client,
        scopes: ["mcp:read", "mcp:propose", "offline_access"],
        callback,
        state: "synthetic-state-1",
        consumed: false,
      };
      postCalls.length = 0;

      const response = await page.goto(`${server.origin}/claude/consent/${flowId}`);
      assert.equal(response?.status(), 200);
      assert.equal(await page.locator("html").getAttribute("data-theme"), theme);

      await page.getByRole("heading", { name: new RegExp(`Connect ${client} to DoctorCRE`) }).waitFor();
      await page.getByText(`Signed in as ${partner}`).waitFor();
      const permissions = page.getByRole("list", { name: "Permissions" });
      assert.match((await permissions.textContent()) ?? "", /Read your deals/i);
      assert.match((await permissions.textContent()) ?? "", /Propose saves/i);

      const approve = page.getByRole("button", { name: "Approve", exact: true });
      const decline = page.getByRole("button", { name: "Decline", exact: true });
      for (const control of [approve, decline]) {
        assert.equal(
          await control.evaluate((element) => {
            const { left, right, height } = element.getBoundingClientRect();
            const minHeight = matchMedia("(pointer: coarse)").matches ? 44 : 32;
            return left >= 0 && right <= innerWidth && height >= minHeight;
          }),
          true,
        );
      }

      await approve.click();
      await page.waitForURL((url) => url.href.startsWith(callback));
      assert.equal(redirected.length, 1);
      const approvedUrl = new URL(redirected[0] ?? "");
      assert.equal(approvedUrl.searchParams.get("code"), "synthetic-auth-code");
      assert.equal(approvedUrl.searchParams.get("state"), "synthetic-state-1");
      assert.equal(approvedUrl.searchParams.get("iss"), server.origin);
      assert.deepEqual(postCalls.at(-1)?.body, { accept: true });
      assert.equal(postCalls.at(-1)?.headers["x-carr-csrf"], csrf);
      assert.equal(postCalls.at(-1)?.headers.accept, "application/json");
      assert.equal(postCalls.at(-1)?.headers["content-type"], "application/json");

      // Decline returns access_denied to the validated callback.
      redirected.length = 0;
      consent = {
        partner,
        client,
        scopes: ["mcp:read", "mcp:propose"],
        callback,
        state: "synthetic-state-2",
        consumed: false,
      };
      await page.goto(`${server.origin}/claude/consent/${flowId}`);
      await decline.waitFor();
      await decline.click();
      await page.waitForURL((url) => url.href.startsWith(callback));
      const declinedUrl = new URL(redirected[0] ?? "");
      assert.equal(declinedUrl.searchParams.get("error"), "access_denied");
      assert.equal(declinedUrl.searchParams.get("state"), "synthetic-state-2");
      assert.equal(declinedUrl.searchParams.get("iss"), server.origin);
      assert.deepEqual(postCalls.at(-1)?.body, { accept: false });
    });
  }

  await t.test("expired, signed-out, and tampered callbacks refuse safely without redirecting", async (t) => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    t.after(() => page.context().close());
    const externalRequests: string[] = [];
    await page.route("**/*", async (route) => {
      const target = route.request().url();
      if (target.startsWith(server.origin)) return route.continue();
      externalRequests.push(target);
      return route.abort();
    });

    consent = {
      partner: "Joe",
      client: "Claude",
      scopes: ["mcp:read"],
      callback: claudeWebCallback,
      state: "synthetic-state",
      consumed: false,
      expired: true,
    };
    await page.goto(`${server.origin}/claude/consent/${flowId}`);
    await page.getByText(/Start again from Claude/).waitFor();
    assert.equal(await page.getByRole("button", { name: "Approve" }).count(), 0);
    assert.deepEqual(externalRequests, []);

    // Session ended before decision.
    consent = {
      partner: "Joe",
      client: "Claude",
      scopes: ["mcp:read"],
      callback: claudeWebCallback,
      state: "synthetic-state",
      consumed: false,
    };
    await page.goto(`${server.origin}/claude/consent/${flowId}`);
    const approve = page.getByRole("button", { name: "Approve", exact: true });
    await approve.waitFor();
    consent.signedOut = true;
    await approve.click();
    await page.getByText(/Sign in to DoctorCRE, then start again from Claude\./).waitFor();
    assert.equal(page.url(), `${server.origin}/claude/consent/${flowId}`);
    assert.deepEqual(externalRequests, []);

    // Duplicate consent attempt (already consumed) refuses safely.
    consent = {
      partner: "Joe",
      client: "Claude",
      scopes: ["mcp:read"],
      callback: claudeWebCallback,
      state: "synthetic-state",
      consumed: false,
    };
    await page.goto(`${server.origin}/claude/consent/${flowId}`);
    await approve.waitFor();
    consent.consumed = true;
    await approve.click();
    await page.getByText(/Start again from Claude/).waitFor();
    assert.equal(page.url(), `${server.origin}/claude/consent/${flowId}`);
    assert.deepEqual(externalRequests, []);

    // Unvalidated callback URL returned by server is refused client-side.
    consent = {
      partner: "Joe",
      client: "Claude",
      scopes: ["mcp:read"],
      callback: claudeWebCallback,
      state: "synthetic-state",
      consumed: false,
      tamperedRedirect: `https://evil.example.test/callback?code=leaked&state=synthetic-state&iss=${encodeURIComponent(server.origin)}`,
    };
    await page.goto(`${server.origin}/claude/consent/${flowId}`);
    await approve.waitFor();
    await approve.click();
    await page.getByText(/Start again from Claude/).waitFor();
    assert.equal(page.url(), `${server.origin}/claude/consent/${flowId}`);
    assert.deepEqual(externalRequests, []);
  });

  await t.test("query parameters on the consent URL refuse on both worker and direct HTML loads", async (t) => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    t.after(() => page.context().close());
    const externalRequests: string[] = [];
    await page.route("**/*", async (route) => {
      const target = route.request().url();
      if (target.startsWith(server.origin)) return route.continue();
      externalRequests.push(target);
      return route.abort();
    });

    consent = {
      partner: "Joe",
      client: "Claude",
      scopes: ["mcp:read", "mcp:propose"],
      callback: claudeWebCallback,
      state: "synthetic-state",
      consumed: false,
    };

    const queryUrl = `${server.origin}/claude/consent/${flowId}?state=injected&op=approve`;
    const workerRefusal = await page.goto(queryUrl);
    assert.equal(workerRefusal?.status(), 400);
    await page.getByText(/Start again from Claude/).waitFor();
    assert.equal(await page.getByRole("button", { name: "Approve" }).count(), 0);
    assert.deepEqual(externalRequests, []);

    // Defense in depth: even a direct HTML load forwards location.search and refuses without an Approve button.
    await page.route(queryUrl, async (route) => {
      if (route.request().resourceType() !== "document") return route.fallback();
      const directHtml = await route.fetch({ url: `${server.origin}/claude/consent/${flowId}` });
      return route.fulfill({ response: directHtml });
    });
    const directLoad = await page.goto(queryUrl);
    assert.equal(directLoad?.status(), 200);
    await page.getByText(/Start again from Claude/).waitFor();
    assert.equal(await page.getByRole("button", { name: "Approve" }).count(), 0);
    assert.deepEqual(externalRequests, []);
  });
});

test("Settings lists Claude connections, disconnects with write proof, and sign-out leaves grants intact", async (t) => {
  const webConn: Connection = {
    id: "11111111-1111-4111-8111-111111111111",
    client: "Claude",
    scopes: ["mcp:read", "mcp:propose", "offline_access"],
    connected_at: "2026-11-28T15:00:00Z",
    expires_at: "2026-12-28T15:00:00Z",
  };
  const codeConn: Connection = {
    id: "22222222-2222-4222-8222-222222222222",
    client: "Claude Code",
    scopes: ["mcp:read"],
    connected_at: "2026-11-29T15:00:00Z",
    expires_at: "2026-12-29T15:00:00Z",
  };
  let connections: Connection[] = [webConn, codeConn];
  let signedIn = true;
  let revokeRefusal: number | undefined;
  const revokedIds: string[] = [];
  let signOutCalls = 0;

  const server = await startWorkerFixture({
    assets: await appAssetSnapshot(),
    env: {
      PARTNER_SIGN_IN: "engine",
      WORKSPACE_COMMAND_CENTER_READ_ENABLED: "true",
      PARTNER_APP: {
        fetch: async (request: Request) => {
          const url = new URL(request.url);
          if (url.pathname === "/auth/session") {
            if (!signedIn) return Response.json({ error: "not_authenticated" }, { status: 401 });
            return Response.json({ actor: { slug: "joe", display: "Joe" }, csrf_token: csrf });
          }
          if (url.pathname === "/auth/sessions" && request.method === "GET") {
            return Response.json({
              sessions: [
                {
                  id: "current",
                  label: "Chrome on Mac",
                  last_seen_at: "2026-11-30T13:00:00Z",
                  signed_in_at: "2026-11-20T13:00:00Z",
                  current: true,
                },
              ],
            });
          }
          if (url.pathname === "/auth/claude-connections" && request.method === "GET") {
            return Response.json({ connections });
          }
          const revokeMatch = /^\/auth\/claude-connections\/([^/]+)\/revoke$/.exec(url.pathname);
          if (revokeMatch && request.method === "POST") {
            assert.equal(request.headers.get("origin"), url.origin);
            assert.equal(request.headers.get("x-carr-csrf"), csrf);
            assert.equal(request.headers.get("sec-fetch-site"), "same-origin");
            assert.equal(await request.text(), "");
            if (revokeRefusal) {
              const status = revokeRefusal;
              revokeRefusal = undefined;
              return Response.json({ error: "unavailable" }, { status });
            }
            const id = decodeURIComponent(revokeMatch[1] ?? "");
            revokedIds.push(id);
            connections = connections.filter((row) => row.id !== id);
            return new Response(null, { status: 204 });
          }
          if (url.pathname === "/auth/signout" && request.method === "POST") {
            assert.equal(request.headers.get("x-carr-csrf"), csrf);
            signOutCalls++;
            signedIn = false;
            return new Response(null, { status: 303, headers: { location: "/" } });
          }
          return Response.json({ error: "fixture_route_unavailable" }, { status: 404 });
        },
      },
    },
  });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());

  for (const [width, theme] of [
    [1440, "dark"],
    [390, "light"],
  ] as const) {
    await t.test(`${width}px ${theme}`, async (t) => {
      connections = [webConn, codeConn];
      signedIn = true;
      revokeRefusal = 503;
      revokedIds.length = 0;
      signOutCalls = 0;

      const page = await browser.newPage({ viewport: { width, height: 900 }, colorScheme: theme });
      t.after(() => page.context().close());
      await page.addInitScript(
        (selectedTheme) =>
          localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme: selectedTheme })),
        theme,
      );

      await page.goto(`${server.origin}/settings?mode=live`);
      const section = page.getByRole("region", { name: "Claude connections", exact: true });
      const list = section.getByRole("list", { name: "Active Claude connections" });
      const webRow = list.getByRole("listitem").filter({ hasText: /^ClaudeRead/ });
      const codeRow = list.getByRole("listitem").filter({ hasText: "Claude Code" });
      await codeRow.waitFor({ timeout: 5_000 });
      assert.equal(await list.getByRole("listitem").count(), 2);
      assert.match((await webRow.textContent()) ?? "", /Read and propose saves/);
      assert.match((await codeRow.textContent()) ?? "", /Read only/);

      const disconnectCode = codeRow.getByRole("button", { name: "Disconnect" });
      assert.equal(
        await disconnectCode.evaluate((element) => {
          const { left, right, height } = element.getBoundingClientRect();
          const minHeight = matchMedia("(pointer: coarse)").matches ? 44 : 32;
          return left >= 0 && right <= innerWidth && height >= minHeight;
        }),
        true,
      );

      // Escape cancels without revoking and returns focus.
      await disconnectCode.click();
      const dialog = page.getByRole("dialog", { name: "Disconnect Claude Code?" });
      await dialog.waitFor();
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "detached" });
      assert.deepEqual(revokedIds, []);
      assert.equal(await disconnectCode.evaluate((node) => node === document.activeElement), true);

      // Refusal recovers with Refresh and keeps connection visible.
      await disconnectCode.click();
      await dialog.getByRole("button", { name: "Disconnect", exact: true }).click();
      await section.getByText("Couldn't disconnect.").waitFor();
      assert.equal(await codeRow.isVisible(), true);
      const refresh = section.getByRole("button", { name: "Refresh" });
      assert.equal(await refresh.evaluate((node) => node === document.activeElement), true);
      await refresh.press("Enter");
      await disconnectCode.and(page.locator(":enabled")).waitFor();

      // Successful disconnect removes only that connection.
      await disconnectCode.click();
      await dialog.getByRole("button", { name: "Disconnect", exact: true }).click();
      await codeRow.waitFor({ state: "detached" });
      assert.deepEqual(revokedIds, [codeConn.id]);
      assert.equal(await list.getByRole("listitem").count(), 1);
      assert.equal(await webRow.isVisible(), true);

      // Signing out of DoctorCRE ends only the browser session and leaves remaining Claude connection active.
      const signIns = page.getByRole("region", { name: "Sign-ins", exact: true });
      await signIns.getByRole("button", { name: "Sign out", exact: true }).click();
      await page.waitForURL(`${server.origin}/public-shell/session-ended.html`);
      assert.equal(signOutCalls, 1);
      assert.deepEqual(revokedIds, [codeConn.id]);
      assert.equal(connections.length, 1);
      assert.equal(connections[0]?.id, webConn.id);
    });
  }
});
