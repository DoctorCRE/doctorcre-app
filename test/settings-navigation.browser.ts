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

      await page.goto(`${settings}?actor=dell`);
      assert.equal(await selected(), "Home");
      await openingPage.selectOption({ label: launchPage === "Deals" ? "Calendar" : "Deals" });
      await page.goto(settings);
      assert.equal(await selected(), launchPage);

      await openingPage.selectOption({ label: "Home" });
      await page.goto(home);
      await page.locator("#homeRoot[data-home-ready]").waitFor({ state: "attached" });
      assert.equal(page.url(), home);
    });
  }
});
