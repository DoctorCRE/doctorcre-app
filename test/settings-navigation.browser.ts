import assert from "node:assert/strict";
import test from "node:test";
import type { Page } from "playwright";
import { appAssetSnapshot } from "../scripts/fixture-app-assets.mjs";
import { startWorkerFixture } from "../scripts/fixture-http.mjs";
import { createQaServer } from "../scripts/qa-fixture-server.mjs";
import { chromium } from "./browser-harness.mjs";

async function signIn(page: Page, origin: string, namespace: string, viewer: "joe" | "dell" = "joe") {
  const response = await page.request.post(`${origin}/api/test/seed`, { data: { namespace, viewer } });
  assert.equal(response.ok(), true);
}

test("A bare launch opens saved Deals before Home paints", async (t) => {
  const server = await (await createQaServer()).start();
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());

  for (const width of [1440, 390]) {
    await t.test(`${width}px`, async (t) => {
      const page = await browser.newPage({ viewport: { width, height: 900 } });
      const home = `${server.origin}/`;
      const deals = `${server.origin}/deals`;
      t.after(async () => {
        await page.unrouteAll({ behavior: "ignoreErrors" });
        await page.close();
      });
      await signIn(page, server.origin, `opening-page-launch-${width}`);
      await page.addInitScript(() => {
        if (location.pathname !== "/") return;
        localStorage.setItem("dealroom-open-on", "/deals");
        addEventListener("pagehide", () => {
          const paints = performance.getEntriesByName("first-contentful-paint").length;
          sessionStorage.setItem("home-paints", String(paints));
        });
      });
      await page.route(deals, async (route) => {
        const response = await route.fetch();
        await route.fulfill({ response });
      });
      await page.goto(home, { waitUntil: "commit" });
      await page.waitForURL(deals);
      assert.equal(await page.evaluate(() => sessionStorage.getItem("home-paints")), "0", "Home painted before Deals");
      const primary = page.getByRole("navigation", { name: "Primary navigation" });
      await primary
        .getByRole("link", { name: "Deals", exact: true })
        .and(page.locator('[aria-current="page"]'))
        .waitFor();
      await page.goBack();
      assert.notEqual(page.url(), home, "A launch redirect replaces the Home history entry");
    });
  }
});

test("Opening page settings work at desktop and phone widths", async (t) => {
  const server = await (await createQaServer()).start();
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());

  for (const [width, launchPage] of [
    [1440, "Deals"],
    [390, "Calendar"],
  ] as const) {
    await t.test(`${width}px saves ${launchPage} for this device`, async (t) => {
      const page = await browser.newPage({ viewport: { width, height: 900 } });
      t.after(() => page.close());
      const home = `${server.origin}/`;
      const settings = `${server.origin}/settings`;
      const destination = `${server.origin}/${launchPage.toLowerCase()}`;
      const openingPage = page.getByRole("combobox", { name: "Open on", exact: true });
      const selected = () => openingPage.locator("option:checked").textContent();
      const homeReady = page.locator("#homeRoot[data-home-ready]");
      const primary = page.getByRole("navigation", { name: "Primary navigation" });

      await signIn(page, server.origin, `settings-navigation-${width}`);
      await page.goto(home);
      await homeReady.waitFor({ state: "attached" });
      await page.getByRole("button", { name: "Joe: account and settings" }).click();
      await page.getByRole("link", { name: "Settings", exact: true }).click();
      await openingPage.waitFor();
      await page.getByRole("switch", { name: "Device push" }).waitFor();
      assert.equal(await openingPage.getAttribute("aria-describedby"), "openingPageHint");
      await page.getByText("Applies on this device", { exact: true }).waitFor();
      assert.equal(await selected(), "Home");
      assert.deepEqual(await openingPage.locator("option").allTextContents(), ["Home", "Deals", "Calendar"]);
      await openingPage.selectOption({ label: launchPage });
      await page.reload();
      assert.equal(await selected(), launchPage);
      assert.equal(
        await openingPage.evaluate((control) => {
          const bounds = control.getBoundingClientRect();
          return (
            bounds.left >= 0 &&
            bounds.right <= innerWidth &&
            bounds.height >= (matchMedia("(pointer: coarse)").matches ? 44 : 28)
          );
        }),
        true,
      );

      await signIn(page, server.origin, `settings-navigation-${width}`, "dell");
      await page.goto(settings);
      assert.equal(await selected(), launchPage);
      await page.goto(home, { waitUntil: "commit" });
      await page.waitForURL(destination);
      await primary
        .getByRole("link", { name: launchPage, exact: true })
        .and(page.locator('[aria-current="page"]'))
        .waitFor();
      await primary.getByRole("link", { name: "Home", exact: true }).click();
      await homeReady.waitFor({ state: "attached" });
      assert.equal(page.url(), home);
      await page.reload();
      await homeReady.waitFor({ state: "attached" });
      assert.equal(page.url(), home);

      await page.goto(`${server.origin}/workspace`);
      await homeReady.waitFor({ state: "attached" });
      assert.equal(page.url(), home);

      const deepLink = `${server.origin}/deals?view=list#board`;
      await page.goto(deepLink);
      await primary.getByRole("link", { name: "Deals", exact: true }).waitFor();
      assert.equal(page.url(), deepLink);
      await page.reload();
      assert.equal(page.url(), deepLink);
      await page.goBack();
      await homeReady.waitFor({ state: "attached" });
      assert.equal(page.url(), home);
      await page.goForward();
      assert.equal(page.url(), deepLink);

      const homeLink = `${home}?card=synthetic-review`;
      await page.goto(homeLink);
      await homeReady.waitFor({ state: "attached" });
      assert.equal(page.url(), homeLink);

      await page.goto(settings);
      await openingPage.selectOption({ label: "Home" });
      await page.goto(home);
      await homeReady.waitFor({ state: "attached" });
      assert.equal(page.url(), home);

      await page.evaluate(() => localStorage.setItem("dealroom-open-on", "/invalid"));
      await page.goto(home);
      await homeReady.waitFor({ state: "attached" });
      assert.equal(page.url(), home);

      await page.goto(settings);
      assert.equal(await selected(), "Home");
      await openingPage.selectOption({ label: "Deals" });
      await page.context().clearCookies();
      await page.goto(home);
      await page.getByRole("heading", { name: "Fixture sign in required" }).waitFor();
    });
  }
});

test("Engine Settings shows Sign-ins alongside the opening-page preference", async (t) => {
  const csrf = "synthetic-write-proof";
  const current = {
    id: "current",
    label: "Chrome on Mac",
    last_seen_at: "2026-11-29T13:00:00Z",
    signed_in_at: "2026-11-20T13:00:00Z",
    current: true,
  };
  const other = { ...current, id: "phone", label: "Safari on iPhone", last_seen_at: null, current: false };
  let sessions = [other, current];
  let denial: { status: number; session: number | "dell" } | undefined;
  let session: number | "dell" = 200;
  const server = await startWorkerFixture({
    assets: await appAssetSnapshot(),
    env: {
      PARTNER_SIGN_IN: "engine",
      WORKSPACE_COMMAND_CENTER_READ_ENABLED: "true",
      PARTNER_APP: {
        fetch: async (request: Request) => {
          const url = new URL(request.url);
          if (url.pathname === "/auth/session") {
            if (!sessions.length) return Response.json({ error: "not_authenticated" }, { status: 401 });
            if (session === "dell" || session === 200 || session === 202) {
              return Response.json(
                { actor: { slug: session === "dell" ? "dell" : "joe" }, csrf_token: csrf },
                { status: session === "dell" ? 200 : session },
              );
            }
            return Response.json({ error: "session_unavailable" }, { status: session });
          }
          if (url.pathname === "/auth/sessions" && request.method === "GET") return Response.json({ sessions });
          if (
            request.method === "POST" &&
            request.headers.get("origin") === url.origin &&
            request.headers.get("x-carr-csrf") === csrf
          ) {
            if (url.pathname === "/auth/sessions/revoke-others") {
              if (denial) {
                session = denial.session;
                return Response.json({ error: "forbidden" }, { status: denial.status });
              }
              sessions = [current];
              return new Response(null, { status: 204 });
            }
            if (url.pathname === "/auth/signout") {
              sessions = [];
              return new Response(null, { status: 303, headers: { location: "/" } });
            }
          }
          return Response.json({ error: "fixture_route_unavailable" }, { status: 404 });
        },
      },
    },
  });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());

  for (const width of [390, 1440]) {
    for (const theme of ["light", "dark"] as const) {
      await t.test(`${width}px ${theme}`, async (t) => {
        sessions = [other, current];
        session = 200;
        denial = { status: 403, session: 200 };
        const page = await browser.newPage({ viewport: { width, height: 900 }, colorScheme: theme });
        t.after(() => page.context().close());
        await page.addInitScript(
          (theme) => localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme })),
          theme,
        );
        const response = await page.goto(`${server.origin}/settings?mode=live`);
        assert.equal(response?.status(), 200);
        const openingPage = page.getByRole("combobox", { name: "Open on", exact: true });
        await openingPage.selectOption("/calendar");
        await page.reload();
        assert.equal(await openingPage.inputValue(), "/calendar");
        assert.equal(await page.locator("html").getAttribute("data-theme"), theme);
        const signIns = page.getByRole("region", { name: "Sign-ins", exact: true });
        const currentRow = signIns.getByRole("listitem").filter({ hasText: "This device" });
        await currentRow.waitFor({ timeout: 5_000 });
        assert.match((await currentRow.textContent()) ?? "", /Chrome on Mac/);
        assert.match((await signIns.textContent()) ?? "", /Last used unknown/);

        const revokeOthers = signIns.getByRole("button", { name: "Sign out everywhere else" });
        await revokeOthers.click();
        const confirmation = page.getByRole("dialog", { name: "Sign out of 1 other device?" });
        await confirmation.waitFor();
        const confirm = confirmation.getByRole("button", { name: "Sign out", exact: true });
        for (const control of [revokeOthers, confirm]) {
          assert.equal(
            await control.evaluate((element) => {
              const { left, right, height } = element.getBoundingClientRect();
              const minHeight = matchMedia("(pointer: coarse)").matches ? 44 : 32;
              return left >= 0 && right <= innerWidth && height >= minHeight;
            }),
            true,
          );
        }
        await confirm.press("Enter");
        const refusal = signIns.getByText("Couldn't sign out.", { exact: true });
        const ended = page.getByRole("heading", { name: "Session ended", exact: true });
        await refusal.or(ended).first().waitFor();
        assert.equal(await refusal.isVisible(), true, "a verified partner stays in Settings after a refused write");
        assert.equal(await openingPage.isVisible(), true);
        assert.equal(await signIns.getByRole("listitem").filter({ hasText: other.label }).isVisible(), true);
        const refresh = signIns.getByRole("button", { name: "Refresh" });
        assert.equal(await refresh.evaluate((button) => button === document.activeElement), true);
        await page.keyboard.press("Enter");
        await revokeOthers.and(page.locator(":enabled")).waitFor();
        assert.equal(await signIns.evaluate((region) => region.contains(document.activeElement)), true);

        denial = undefined;
        await revokeOthers.click();
        await confirm.click();
        await revokeOthers.waitFor({ state: "hidden" });
        assert.equal(await signIns.getByRole("listitem").count(), 1);
        await page.getByRole("button", { name: "Joe: account and settings" }).waitFor();
        await currentRow.getByRole("button", { name: "Sign out", exact: true }).click();
        await page.waitForURL(`${server.origin}/public-shell/session-ended.html`);
        assert.equal(sessions.length, 0);

        for (const [status, verified] of [
          [401, 200],
          [403, 401],
          [403, "dell"],
          [403, 503],
          [403, 202],
        ] as const) {
          await t.test(`retires after revoke ${status} and session ${verified}`, async (t) => {
            sessions = [other, current];
            session = 200;
            denial = { status, session: verified };
            const page = await browser.newPage({
              viewport: { width, height: 900 },
              colorScheme: theme,
            });
            t.after(() => page.context().close());
            await page.goto(`${server.origin}/settings?mode=live`);
            await page.getByRole("button", { name: "Sign out everywhere else" }).click();
            await page.getByRole("dialog").getByRole("button", { name: "Sign out", exact: true }).press("Enter");
            const refusal = page.getByText("Couldn't sign out.", { exact: true });
            const ended = page.getByRole("heading", { name: "Session ended", exact: true });
            await ended.or(refusal).first().waitFor();
            assert.equal(await refusal.count(), 0, "a failed session check retires Settings");
            await page.waitForURL((url) => url.pathname === "/public-shell/session-ended.html");
            await ended.waitFor();
            assert.equal(await page.getByRole("region", { name: "Sign-ins", exact: true }).count(), 0);
          });
        }
      });
    }
  }
});

test("Legacy Settings keeps the account Sign out and makes no device-list request", async (t) => {
  const server = await (await createQaServer()).start();
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  const deviceRequests: string[] = [];
  page.on("request", (request) => {
    const { pathname } = new URL(request.url());
    if (pathname.startsWith("/auth/sessions")) deviceRequests.push(pathname);
  });
  await signIn(page, server.origin, "settings-legacy-signout");
  await page.goto(`${server.origin}/settings?mode=live`);
  await page.getByRole("button", { name: "Joe: account and settings" }).click();
  assert.equal(await page.getByRole("heading", { name: "Sign-ins", exact: true }).count(), 0);
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await page.waitForURL(`${server.origin}/public-shell/session-ended.html`);
  assert.equal((await page.request.get(`${server.origin}/auth/session`)).status(), 401);
  assert.deepEqual(deviceRequests, []);
});
