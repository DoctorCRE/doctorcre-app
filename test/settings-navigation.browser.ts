import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import test from "node:test";
import { createQaServer } from "../scripts/qa-fixture-server.mjs";
import { chromium } from "./browser-harness.mjs";

test("Opening page settings work at desktop and phone widths", async (t) => {
  const server = await (await createQaServer()).start();
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const captures = "out/test-artifacts/settings-navigation";
  await mkdir(captures, { recursive: true });

  for (const [width, launchPage] of [
    [1440, "Deals"],
    [390, "Calendar"],
  ] as const) {
    await t.test(`${width}px opens ${launchPage} and preserves direct links`, async (t) => {
      const page = await browser.newPage({ viewport: { width, height: 900 }, hasTouch: width === 390 });
      t.after(() => page.close());
      const home = `${server.origin}/`;
      const settings = `${server.origin}/settings`;
      const openingPage = page.getByRole("combobox", { name: "Open on", exact: true });
      const selected = () => openingPage.locator("option:checked").textContent();
      const destination = `/${launchPage.toLowerCase()}`;
      const primary = page.getByRole("navigation", { name: "Primary navigation" });

      const seeded = await page.request.post(`${server.origin}/api/test/seed`, {
        data: { namespace: `settings-navigation-${width}`, viewer: "joe", reset: true },
      });
      assert.equal(seeded.ok(), true);
      await page.goto(home);
      await page.locator("#homeRoot[data-home-ready]").waitFor({ state: "attached" });
      await page.getByRole("button", { name: "Joe: account and settings" }).click();
      await page.getByRole("link", { name: "Settings", exact: true }).click();
      await openingPage.waitFor();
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
      await page.screenshot({ path: `${captures}/settings-${width}.png` });

      await page.goto(home);
      await page.waitForURL((url) => url.pathname === destination);
      await primary.getByRole("link", { name: launchPage, exact: true }).waitFor();
      assert.equal(
        await primary.getByRole("link", { name: launchPage, exact: true }).getAttribute("aria-current"),
        "page",
      );
      await primary.getByRole("link", { name: "Home", exact: true }).click();
      await page.locator("#homeRoot[data-home-ready]").waitFor({ state: "attached" });
      assert.equal(page.url(), home);
      await page.reload();
      await page.locator("#homeRoot[data-home-ready]").waitFor({ state: "attached" });
      assert.equal(page.url(), home);

      await page.goto(`${server.origin}/workspace`);
      await page.locator("#homeRoot[data-home-ready]").waitFor({ state: "attached" });
      assert.equal(page.url(), home);

      const link = `${server.origin}/deals?view=list#board`;
      await page.goto(link);
      await primary.getByRole("link", { name: "Deals", exact: true }).waitFor();
      assert.equal(page.url(), link);
      const homeLink = `${home}?card=synthetic-review`;
      await page.goto(homeLink);
      await page.locator("#homeRoot[data-home-ready]").waitFor({ state: "attached" });
      assert.equal(page.url(), homeLink);
      await page.goBack();
      assert.equal(page.url(), link);
      await page.reload();
      assert.equal(page.url(), link);
      await page.goForward();
      assert.equal(page.url(), homeLink);

      await page.goto(`${settings}?actor=dell`);
      assert.equal(await selected(), "Home");
      await openingPage.selectOption({ label: launchPage === "Deals" ? "Calendar" : "Deals" });
      await page.goto(settings);
      assert.equal(await selected(), launchPage);

      await openingPage.selectOption({ label: "Home" });
      await page.goto(home);
      await page.locator("#homeRoot[data-home-ready]").waitFor({ state: "attached" });
      assert.equal(page.url(), home);

      await page.evaluate(() => localStorage.setItem("dealroom-open-on-joe", "/invalid"));
      await page.goto(home);
      await page.locator("#homeRoot[data-home-ready]").waitFor({ state: "attached" });
      assert.equal(page.url(), home);
    });
  }
});

test("A fresh launch waits for the session before opening a page or asking for sign-in", async (t) => {
  const server = await (await createQaServer()).start();
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());

  for (const [width, name, destination, status] of [
    [1440, "Deals", "/deals", 200],
    [390, "Calendar", "/calendar", 200],
    [390, "Deals", "/deals", 401],
  ] as const) {
    const outcome = status === 401 ? "shows sign-in when the session expires" : `paints ${name} first`;
    await t.test(`${width}px ${outcome}`, async (t) => {
      const page = await browser.newPage({ viewport: { width, height: 900 } });
      t.after(async () => {
        await page.unrouteAll({ behavior: "ignoreErrors" });
        await page.close();
      });
      const origin = "https://app.doctorcre.com";
      const seeded = await page.request.post(`${server.origin}/api/test/seed`, {
        data: { namespace: `settings-first-paint-${width}-${status}`, viewer: "joe", reset: true },
      });
      assert.equal(seeded.ok(), true);
      const requested = Promise.withResolvers<void>();
      const releaseSession = Promise.withResolvers<void>();
      await page.route(`${origin}/**`, async (route) => {
        const url = new URL(route.request().url());
        if (url.pathname === "/auth/session") {
          requested.resolve();
          await releaseSession.promise;
          if (status === 401) return route.fulfill({ status, json: { error: "not_authenticated" } });
          return route.fulfill({ json: { actor: { slug: "joe" }, csrf_token: "synthetic" } });
        }
        const response = await route.fetch({ url: `${server.origin}${url.pathname}${url.search}` });
        await route.fulfill({ response });
      });
      await page.addInitScript((path) => localStorage.setItem("dealroom-open-on-joe", path), destination);

      try {
        await page.goto(origin, { waitUntil: "domcontentloaded" });
        await requested.promise;
        await page.evaluate(
          () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
        );
        const home = page.getByRole("link", { name: "Home", exact: true }).and(page.locator('[aria-current="page"]'));
        assert.equal(await home.isVisible(), false, "Home painted before the session resolved");
        assert.equal(await page.getByText("Loading…", { exact: true }).isVisible(), true);
      } finally {
        releaseSession.resolve();
      }

      if (status === 401) {
        await page.waitForURL((url) => url.pathname === "/public-shell/session-ended.html");
        await page.getByRole("link", { name: "Sign in again" }).waitFor();
      } else {
        await page.waitForURL(`${origin}${destination}`);
        const current = page.getByRole("link", { name, exact: true }).and(page.locator('[aria-current="page"]'));
        await current.waitFor();
      }
      assert.equal(await page.locator(".app-first-loading").count(), 0);
    });
  }
});

test("Startup keeps Loading until paint and offers a reload after entry failure", async (t) => {
  const server = await (await createQaServer()).start();
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());

  for (const [name, path, destination, script, message, painted, throws] of [
    ["Home shell", "/", "/", "app-shell.js", "Inbox unavailable.", "#homeRoot[data-home-ready]"],
    ["Home inbox", "/", "/", "ui-inbox.generated.js", "Inbox unavailable.", "#homeRoot[data-home-ready]"],
    ["Deals shell", "/deals", "/deals", "app-shell.js", "The board is unavailable.", "#boardView"],
    ["Deals", "/deals", "/deals", "pipeline.js", "The board is unavailable.", "#boardView"],
    ["Saved Deals launch", "/", "/deals", "pipeline.js", "The board is unavailable.", "#boardView"],
    ["Clients", "/clients", "/clients", "workspace-business.js", "Records unavailable.", "#searchInput"],
    [
      "Clients entry throws",
      "/clients",
      "/clients",
      "workspace-business.js",
      "Records unavailable.",
      "#searchInput",
      true,
    ],
    ["Vendors", "/vendors", "/vendors", "workspace-business.js", "Records unavailable.", "#searchInput"],
  ] as const) {
    await t.test(name, async (t) => {
      const phone = name === "Home inbox" || name === "Vendors";
      const page = await browser.newPage({ viewport: { width: phone ? 390 : 1440, height: 900 } });
      const releaseEntry = Promise.withResolvers<void>();
      t.after(async () => {
        releaseEntry.resolve();
        await page.unrouteAll({ behavior: "ignoreErrors" });
        await page.close();
      });
      const seeded = await page.request.post(`${server.origin}/api/test/seed`, {
        data: { namespace: `startup-${name.replaceAll(" ", "-").toLowerCase()}`, viewer: "joe", reset: true },
      });
      assert.equal(seeded.ok(), true);
      if (path !== destination) {
        await page.addInitScript(() => localStorage.setItem("dealroom-open-on-joe", "/deals"));
      }

      const entry = `**/js/${script}`;
      const held = Promise.withResolvers<void>();
      await page.route(entry, async (route) => {
        held.resolve();
        await releaseEntry.promise;
        if (throws) {
          return route.fulfill({ contentType: "text/javascript", body: 'throw new Error("Synthetic startup error");' });
        }
        await route.abort();
      });

      await page.goto(server.origin + path, { waitUntil: "commit" });
      await held.promise;
      assert.equal(new URL(page.url()).pathname, destination);
      const loading = page.getByRole("status").filter({ hasText: /^Loading…$/ });
      await loading.waitFor({ timeout: 5_000 });
      assert.equal(await loading.count(), 1);
      assert.equal(await page.locator(painted).isVisible(), false);

      releaseEntry.resolve();
      const failure = page.getByRole("status").filter({ hasText: message });
      const reload = failure.getByRole("button", { name: "Reload page" });
      await reload.waitFor({ timeout: 5_000 });
      if (phone) assert.ok(await reload.evaluate((button) => button.getBoundingClientRect().height >= 44));
      assert.equal(await loading.count(), 0);

      await page.unroute(entry);
      await reload.click();
      await page.locator(painted).waitFor();
      assert.equal(new URL(page.url()).pathname, destination);
      assert.equal(await page.locator(".app-first-loading").count(), 0);
    });
  }
});
