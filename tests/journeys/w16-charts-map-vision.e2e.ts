import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { type Browser, test } from "@e2e-dev/web";
import { expect } from "e2e";
import { workspace } from "../../test/leads-workspace-fixture.mjs";

const deals = JSON.parse(readFileSync(new URL("../../test/fixtures/charts-synthetic.json", import.meta.url), "utf8"));
const noKey = !process.env.TYPESAFE_API_KEY;

async function serveFixtures(browser: Browser) {
  await browser.route("**/auth/session", (route) =>
    route.fulfill({ json: { actor: { slug: "dell" }, csrf_token: "synthetic-e2e-token" } }),
  );
  await browser.route("**/mcp", (route) => {
    const { name } = JSON.parse(route.request.postData ?? "{}").params;
    const body = name === "deal-room-board" ? deals : name === "lead-board" ? workspace() : { ok: true };
    return route.fulfill({ json: { result: { content: [{ type: "text", text: JSON.stringify(body) }] } } });
  });
  await browser.route("**/api/**", (route) =>
    route.fulfill({ json: { actor: { slug: "dell" }, csrf_token: "synthetic-e2e-token", items: [], counts: {} } }),
  );
}

test("W16 the By phase chart draws its bars in proportion to the board", async ({ app, browser }) => {
  await serveFixtures(browser);
  await app.open("/?view=charts&mode=live");
  await expect(browser.locator("#chartPhase tbody tr").first()).toBeVisible();
  const rows = await browser.evaluate(() =>
    Array.from(document.querySelectorAll("#chartPhase tbody tr"), (row) => {
      const count = Number(row.querySelector(".chart-count")?.textContent);
      const bar = row.querySelector(".chart-bar");
      const cell = row.querySelector(".chart-bar-cell");
      return {
        phase: row.querySelector("th")?.textContent?.trim() ?? "",
        count,
        width: bar?.getBoundingClientRect().width ?? 0,
        height: bar?.getBoundingClientRect().height ?? 0,
        cellWidth: cell
          ? cell.getBoundingClientRect().width -
            parseFloat(getComputedStyle(cell).paddingLeft) -
            parseFloat(getComputedStyle(cell).paddingRight)
          : 0,
      };
    }),
  );
  assert.deepEqual(
    rows.map(({ phase, count }) => [phase, count]),
    [
      ["Prospective Client", 31],
      ["Research", 17],
      ["Site Selection", 1],
      ["Negotiating", 9],
      ["Legal", 6],
      ["Due Diligence", 5],
      ["Closing", 1],
      ["Closed", 4],
    ],
  );
  test.skip(await browser.evaluate(() => matchMedia("(max-width: 480px)").matches), "the phone view draws no bars");
  const largest = Math.max(...rows.map((row) => row.count));
  assert.ok(largest > 0);
  for (const row of rows) {
    assert.ok(row.width > 0 && row.height > 0, `${row.phase}: bar ${row.width} x ${row.height}`);
    const expected = Math.max(2, (row.cellWidth * Math.round((row.count / largest) * 100)) / 100);
    assert.ok(Math.abs(row.width - expected) < 1, `count ${row.count}: width ${row.width}, expected ${expected}`);
  }
});

// W16: the territory pins are DOM markers over a canvas map, so the screenshot shows where they sit.
test("W16 the territory map pins every lead market on the Gulf Coast", async ({ app, browser, agent }) => {
  test.skip(noKey, "TYPESAFE_API_KEY is not set");
  await serveFixtures(browser);
  await app.open("/leads?mode=live");
  await browser.locator("#showTerritory").tap();
  await expect(browser.locator(".market-marker")).toHaveCount(2);
  await expect(browser.locator('.market-marker[aria-label="Mobile, AL: 1 leads"] b')).toHaveText("1");
  const coastalMarker = browser.locator(".market-marker").filter({ hasText: "13" });
  await expect(coastalMarker).toHaveCount(1);
  await expect(coastalMarker).toHaveAttribute("aria-label", /Pensacola, FL: 12/);
  await expect(coastalMarker).toHaveAttribute("aria-label", /Gulf Breeze, FL: 1/);
  await browser.evaluate(() => {
    document.querySelector("#territoryMap")?.scrollIntoView({ block: "center" });
    return null;
  });
  await agent.assert(
    "Inside the Territory map rectangle, exactly two count markers showing 1 and 13 are visible along the coastline; a marker may also show its place name. There are no other map pins. The market-name pills and Stage filter outside this rectangle are not map pins.",
    { vision: "only" },
  );
});
