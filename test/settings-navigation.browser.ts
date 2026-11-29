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

test("Home inbox bundle startup", async (t) => {
  const server = await (await createQaServer()).start();
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const bundle = "**/js/ui-inbox.generated.js";
  async function newPartnerPage(t: test.TestContext, namespace: string, width: number) {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    t.after(async () => {
      await page.unrouteAll({ behavior: "ignoreErrors" });
      await page.close();
    });
    const seeded = await page.request.post(`${server.origin}/api/test/seed`, {
      data: { namespace, viewer: "joe", reset: true },
    });
    assert.equal(seeded.ok(), true);
    return page;
  }

  await t.test("keeps a visible loading state while the inbox bundle is held", async (t) => {
    const page = await newPartnerPage(t, "settings-home-held", 1440);
    const releaseBundle = Promise.withResolvers<void>();
    await page.route(bundle, async (route) => {
      await releaseBundle.promise;
      await route.continue();
    });

    try {
      await Promise.all([page.waitForRequest(bundle), page.goto(server.origin, { waitUntil: "domcontentloaded" })]);
      const navigation = page.getByRole("navigation", { name: "Primary navigation" });
      await navigation.getByRole("link", { name: "Home", exact: true }).waitFor();
      const loading = page.getByRole("status").filter({ hasText: /^Loading…$/ });
      assert.ok(await loading.isVisible(), "Home lost its visible loading status while the bundle was held");
    } finally {
      releaseBundle.resolve();
    }

    await page.locator("#homeRoot[data-home-ready]").waitFor({ state: "visible" });
    assert.equal(await page.locator(".app-first-loading").count(), 0);
  });

  await t.test("offers a reload when the inbox bundle is aborted", async (t) => {
    const page = await newPartnerPage(t, "settings-home-aborted", 390);
    await page.route(bundle, (route) => route.abort());

    await page.goto(server.origin);
    const failure = page.getByRole("status").filter({ hasText: "Inbox unavailable" });
    await failure.waitFor();
    const reload = failure.getByRole("button", { name: "Reload page" });
    assert.ok(await reload.evaluate((button) => button.getBoundingClientRect().height >= 44));
    await page.unroute(bundle);
    await reload.click();
    await page.locator("#homeRoot[data-home-ready]").waitFor({ state: "visible" });
    assert.equal(await failure.count(), 0);
  });
});

test("The startup loading status leaves the DOM after the page mounts", async (t) => {
  const server = await (await createQaServer()).start();
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());

  for (const path of ["/", "/deals", "/clients", "/vendors"]) {
    await t.test(path, async (t) => {
      const page = await browser.newPage();
      t.after(() => page.close());
      const seeded = await page.request.post(`${server.origin}/api/test/seed`, {
        data: { namespace: `first-paint-${path.slice(1) || "home"}`, viewer: "joe", reset: true },
      });
      assert.equal(seeded.ok(), true);
      await page.goto(`${server.origin}${path}`);
      if (path === "/") await page.locator("#homeRoot[data-home-ready]").waitFor({ state: "visible" });
      else await page.getByRole("region", { name: "App controls" }).waitFor();
      assert.equal(await page.locator(".app-first-loading").count(), 0, "startup status is still in the DOM");
    });
  }
});
