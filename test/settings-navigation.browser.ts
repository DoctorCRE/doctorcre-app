import assert from "node:assert/strict";
import test from "node:test";
import type { Page } from "playwright";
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
