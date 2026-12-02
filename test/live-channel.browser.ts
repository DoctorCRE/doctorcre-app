import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import test from "node:test";
import { expect } from "@playwright/test";
import { appAssetSnapshot } from "../scripts/fixture-app-assets.mjs";
import { startWorkerFixture } from "../scripts/fixture-http.mjs";
import { chromium } from "./browser-harness.mjs";

const captures = "out/test-artifacts/live-channel";
const hint = "Changes show when you come back to this tab or reload";

test("the live channel warning fits the shared top bar in both themes", { timeout: 120_000 }, async (t) => {
  const server = await startWorkerFixture({
    assets: await appAssetSnapshot(),
    env: {
      PARTNER_SIGN_IN: "engine",
      PARTNER_APP: {
        async fetch(request) {
          return new URL(request.url).pathname === "/auth/session"
            ? Response.json({ actor: { slug: "joe" }, csrf_token: "synthetic-csrf" })
            : new Response(null, { status: 404 });
        },
      },
    },
  });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  await mkdir(captures, { recursive: true });

  for (const width of [1440, 390]) {
    for (const theme of ["light", "dark"]) {
      await t.test(`${width} ${theme}`, async (t) => {
        const page = await browser.newPage({ viewport: { width, height: 900 }, hasTouch: width === 390 });
        t.after(() => page.close());
        await page.addInitScript(
          (theme) => localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme })),
          theme,
        );
        await page.clock.install();
        let attempts = 0;
        await page.routeWebSocket("**/api/engine/live", (socket) => {
          attempts++;
          if (attempts <= 9) socket.close();
          else socket.send(JSON.stringify({ type: "hello", epoch: "demo", seq: 0 }));
        });
        await page.goto(`${server.origin}/deals?mode=live`);
        const topbar = page.getByRole("region", { name: "App controls" });
        const warning = topbar.getByText("Not live", { exact: true });
        await topbar.getByRole("link", { name: "Ask Doc" }).waitFor();
        assert.equal(await warning.isVisible(), false);
        for (let attempt = 1; attempt <= 9; attempt++) {
          await expect.poll(() => attempts).toBe(attempt);
          if (attempt < 9) await page.clock.fastForward(61_000);
        }
        await warning.waitFor();
        assert.equal(await topbar.getByRole("status").getAttribute("title"), hint);
        assert.equal(await page.locator("html").getAttribute("data-theme"), theme);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
        assert.equal(await warning.evaluate((node) => getComputedStyle(node).whiteSpace), "nowrap");
        const box = await topbar.boundingBox();
        const mark = await warning.boundingBox();
        assert.ok(box && mark && mark.x >= box.x && mark.x + mark.width <= box.x + box.width);
        assert.ok(mark.y >= box.y && mark.y + mark.height <= box.y + box.height);
        await topbar.screenshot({ path: `${captures}/${width}-${theme}.png` });

        await page.evaluate(() => window.dispatchEvent(new Event("focus")));
        await warning.waitFor({ state: "hidden" });
        await expect.poll(() => attempts).toBe(10);
      });
    }
  }
});
