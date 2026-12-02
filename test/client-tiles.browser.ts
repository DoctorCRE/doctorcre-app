import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import test, { after, type TestContext } from "node:test";
import type { Page } from "playwright";
import { chromium } from "./browser-harness.mjs";
import { ownedServer } from "./fixture-probe.ts";
import { directoryFixture } from "./fixtures/vendor-directory.synthetic.mjs";

let sharedServer: ReturnType<typeof ownedServer> | undefined;
const startFixtureServer = () => (sharedServer ??= ownedServer());
after(() =>
  sharedServer?.then(
    (server) => server.stop(),
    () => {},
  ),
);

const shots = process.env.CLIENT_TILES_SHOTS ?? "out/test-artifacts/client-tiles";
await mkdir(shots, { recursive: true });

const mix = (total: number, open_deal: number, past_client: number) => ({
  total,
  open_deal,
  past_client,
  no_deal_yet: total - open_deal - past_client,
});
// Made-up counts; Dell owns a third of each.
const tilesFor = (owner: string | null) => {
  const n = (count: number) => (owner === "dell" ? Math.floor(count / 3) : count);
  return {
    all: mix(n(120), n(12), n(30)),
    national_accounts: { accounts: 1, ...mix(n(9), n(3), 0) },
    practice_types: [
      { practice_type: "Dental", ...mix(n(64), n(6), n(18)) },
      { practice_type: "Veterinary", ...mix(n(21), n(3), n(6)) },
      { practice_type: "Physical Therapy", ...mix(n(12), 0, n(3)) },
    ],
    not_set: mix(n(23), n(3), n(3)),
  };
};

type TilesAnswer = ReturnType<typeof tilesFor> | "refused";

async function openClients(
  t: TestContext,
  width: number,
  height: number,
  theme = "dark",
  tiles: (owner: string | null) => TilesAnswer | Promise<TilesAnswer> = tilesFor,
) {
  const server = await startFixtureServer();
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width, height } });
  await page.addInitScript((saved) => localStorage.setItem("dealroom-theme", saved), theme);
  const asked: URL[] = [];
  await page.route("https://**", (r) => r.abort());
  await page.route("**/api/v1/business/**", async (r) => {
    const url = new URL(r.request().url());
    if (url.pathname === "/api/v1/business/clients") asked.push(url);
    // The fixture is declared as a loose record; the tiles ride beside its list answer.
    const payload = directoryFixture(url.href) as Record<string, unknown>;
    if (url.searchParams.get("tiles") === "true") {
      const answer = await tiles(url.searchParams.get("owner"));
      if (answer === "refused") return r.fulfill({ status: 503, json: { error: { code: "DEPENDENCY_UNAVAILABLE" } } });
      payload.tiles = answer;
    }
    return r.fulfill({ json: payload });
  });
  await page.route("**/mcp", (r) => r.fulfill({ json: { jsonrpc: "2.0", id: 1, result: { content: [] } } }));
  await page.goto(`${server.url}/clients`);
  await page.locator("a.directory-tile, #directoryTiles [role=alert]").first().waitFor();
  return { page, asked };
}

const tileNames = (page: Page) => page.locator("a.directory-tile .tile-name").allTextContents();
const countOf = (page: Page, name: string) =>
  page
    .locator("a.directory-tile", { has: page.locator(".tile-name", { hasText: name }) })
    .locator(".tile-count")
    .textContent();

test("Clients opens on tiles in the approved order, and a tile opens its clients", async (t) => {
  const { page, asked } = await openClients(t, 1440, 772);
  assert.deepEqual(await tileNames(page), [
    "All clients",
    "National Accounts",
    "Dental",
    "Veterinary",
    "Physical Therapy",
    "Not set",
  ]);
  assert.equal(await page.locator(".record-row").count(), 0, "no list under the tiles");
  assert.equal(await countOf(page, "All clients"), "120");
  assert.equal(await countOf(page, "National Accounts"), "1", "one account");
  assert.equal(await page.locator("#resultSummary").textContent(), "120 clients");
  const dental = page.locator("a.directory-tile", { hasText: "Dental" });
  assert.deepEqual(await dental.locator(".tile-mix li").allTextContents(), [
    "6 Open deal",
    "18 Past client",
    "40 No deal yet",
  ]);
  assert.equal(
    await page.locator("a.directory-tile", { hasText: "National Accounts" }).locator(".tile-foot").textContent(),
    "9 locations",
  );
  assert.equal(asked.at(-1)?.searchParams.get("tiles"), "true");
  assert.equal(
    await page.evaluate(() => document.documentElement.scrollHeight > innerHeight),
    false,
    "one screen tall",
  );
  await page.screenshot({ path: `${shots}/dj-cl-a2-1440x772-dark.png` });

  await page.getByRole("button", { name: "Dell", exact: true }).click();
  await page.waitForURL(/owner=dell/);
  await page.waitForFunction(() => document.querySelector("a.directory-tile .tile-count")?.textContent === "40");
  assert.equal(asked.at(-1)?.searchParams.get("owner"), "dell");

  const listRead = (practiceType: string | null) =>
    page.waitForResponse((response) => {
      const url = new URL(response.url());
      return (
        response.ok() &&
        url.pathname === "/api/v1/business/clients" &&
        !url.searchParams.has("tiles") &&
        url.searchParams.get("practice_type") === practiceType
      );
    });
  const dentalRead = listRead("Dental");
  await dental.click();
  await page.waitForURL(/practice_type=Dental/);
  const list = new URL((await dentalRead).url());
  await page.locator(".record-row").first().waitFor();
  assert.equal(await page.locator("#directoryTiles").isHidden(), true);
  assert.equal(list.searchParams.get("owner"), "dell");

  await page.goBack();
  const notSetRead = listRead("");
  await page.locator("a.directory-tile", { hasText: "Not set" }).click();
  await page.waitForURL(/not_set=true/);
  await notSetRead;
  await page.locator(".record-row").first().waitFor();

  await page.goBack();
  const allRead = listRead(null);
  await page.locator("a.directory-tile", { hasText: "All clients" }).click();
  await page.waitForURL(/all=true/);
  const all = new URL((await allRead).url());
  await page.locator(".record-row").first().waitFor();
  assert.equal(all.searchParams.has("all"), false, "All clients is the plain list read");
});

test("Inside a tile its chips count and filter its clients, and Clients goes back to the tiles", async (t) => {
  for (const [width, height] of [
    [1440, 772],
    [390, 844],
  ] as const) {
    const { page, asked } = await openClients(t, width, height, "light");
    await page.locator("a.directory-tile", { hasText: "Dental" }).click();
    await page.waitForURL(/practice_type=Dental/);
    await page.locator(".record-row").first().waitFor();
    const chips = page.locator("#tableFilters [data-status-filter]");
    await chips.first().waitFor();
    assert.deepEqual(
      await chips.allTextContents(),
      ["Open deal 6", "Past client 18", "No deal yet 40"],
      `Dental's counts at ${width}`,
    );
    assert.equal(await page.locator("#chipBar").isVisible(), false, "no removable chips beside the table");
    assert.equal(await page.locator("#searchInput").getAttribute("placeholder"), "Find in Dental");
    await page.screenshot({ path: `${shots}/dl-cl-a3-open-${width}-light.png`, fullPage: width === 390 });
    const noDeal = chips.filter({ hasText: "No deal yet" });
    await noDeal.click();
    await page.waitForURL(/status=no_deal_yet/);
    await page.locator(".record-row").first().waitFor();
    assert.equal(asked.at(-1)?.searchParams.get("status"), "no_deal_yet");
    assert.equal(await noDeal.getAttribute("aria-pressed"), "true");
    await noDeal.click();
    await page.waitForURL((url) => !url.searchParams.has("status"));
    const back = page.locator("#placeBack");
    assert.equal(await back.textContent(), "Clients");
    await back.click();
    await page.waitForURL((url) => !url.searchParams.has("practice_type"));
    await page.locator("a.directory-tile").first().waitFor();
    assert.equal(await page.locator("#listRegion").isHidden(), true);
    assert.equal(await back.isHidden(), true, "the tiles need no way back");
  }
  const { page } = await openClients(t, 1440, 772);
  await page.locator("a.directory-tile", { hasText: "All clients" }).click();
  await page.locator(".record-row").first().waitFor();
  assert.match((await page.locator("#resultSummary").textContent()) ?? "", /^All clients · /);
  await page.locator("#tableFilters [data-status-filter]").first().waitFor();
  assert.deepEqual(await page.locator("#tableFilters [data-status-filter]").allTextContents(), [
    "Open deal 12",
    "Past client 30",
    "No deal yet 78",
  ]);
});

test("Client territories stay on one line at 1280px", async (t) => {
  const { page } = await openClients(t, 1280, 720, "light");
  const city = "Example North Township and Central Medical District";
  await page.route("**/api/v1/business/clients?**", (route) => {
    const payload = directoryFixture(route.request().url());
    const rows = payload.rows;
    assert.ok(Array.isArray(rows));
    const [first, ...rest]: unknown[] = rows;
    assert.ok(typeof first === "object" && first !== null);
    return route.fulfill({ json: { ...payload, rows: [{ ...first, city }, ...rest] } });
  });
  await page.locator("a.directory-tile", { hasText: "All clients" }).click();
  const territory = page.locator('.record-row [data-fact="Territory"] .fact-value').filter({ hasText: city });
  await territory.waitFor();
  const fit = await territory.evaluate((value) => {
    const range = document.createRange();
    range.selectNodeContents(value);
    const area = value.parentElement?.getBoundingClientRect();
    return {
      lines: new Set([...range.getClientRects()].map(({ top }) => top)).size,
      contained: area !== undefined && value.getBoundingClientRect().right <= area.right,
    };
  });
  assert.deepEqual(fit, { lines: 1, contained: true }, "the long territory stays on one line inside its column");
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
});

for (const [width, height] of [
  [390, 844],
  [1440, 900],
] as const) {
  test(`Clients status chips refresh with the list at ${width}px`, async (t) => {
    let parked = false;
    const finishCounts = Promise.withResolvers<void>();
    t.after(() => finishCounts.resolve());
    const { page, asked } = await openClients(t, width, height, "light", async (owner) => {
      const tiles = tilesFor(owner);
      if (!parked) return tiles;
      await finishCounts.promise;
      return { ...tiles, all: mix(120, 11, 30) };
    });
    await page.route("**/api/v1/business/clients?**", (route) => {
      const url = new URL(route.request().url());
      if (url.searchParams.has("tiles")) return route.fallback();
      const payload = directoryFixture(url.href);
      assert.ok("rows" in payload && Array.isArray(payload.rows) && payload.rows.length);
      const [first, ...rest] = payload.rows;
      return route.fulfill({
        json: {
          ...payload,
          rows: [
            {
              ...first,
              name: "Example Quartz Clinic",
              recorded_status: parked ? "cold" : "active_deal",
              recorded_status_label: parked ? "Cold" : "Active deal",
              active_deals: [],
            },
            ...rest,
          ],
        },
      });
    });
    await page.locator("a.directory-tile", { hasText: "All clients" }).click();
    const rowStatus = page.locator(".record-row", { hasText: "Example Quartz Clinic" }).locator('[data-fact="Status"]');
    const chips = page.locator("#tableFilters");
    await rowStatus.getByText("Open deal", { exact: true }).waitFor();
    await chips.getByRole("button", { name: "Open deal 12", exact: true }).waitFor();

    parked = true;
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await rowStatus.getByText("No deal yet", { exact: true }).waitFor();
    await t.test("keyboard focus stays on the status chip after delayed counts arrive", async () => {
      await chips.getByRole("button", { name: "Past client 30", exact: true }).focus();
      await page.keyboard.press("Shift+Tab");
      const previous = chips.getByRole("button", { name: "Open deal 12", exact: true });
      assert.equal(await previous.evaluate((chip) => chip === document.activeElement), true);

      finishCounts.resolve();
      const refreshed = chips.getByRole("button", { name: "Open deal 11", exact: true });
      await refreshed.waitFor();
      assert.equal(await refreshed.evaluate((chip) => chip === document.activeElement), true);
    });
    assert.equal(await chips.getByRole("button", { name: "No deal yet 79", exact: true }).count(), 1);
    assert.equal(
      asked
        .filter((url) => url.searchParams.get("tiles") === "true")
        .at(-1)
        ?.searchParams.get("owner") ?? "all",
      "all",
    );
  });
}

test("A tile's link counts its chips without opening the tiles first", async (t) => {
  const { page, asked } = await openClients(t, 1280, 640);
  await page.goto(new URL("/clients?practice_type=dental&owner=dell", page.url()).href);
  await page.locator("#tableFilters [data-status-filter]").first().waitFor();
  assert.deepEqual(await page.locator("#tableFilters [data-status-filter]").allTextContents(), [
    "Open deal 2",
    "Past client 6",
    "No deal yet 13",
  ]);
  const counted = asked.filter((url) => url.searchParams.get("tiles") === "true").at(-1);
  assert.equal(counted?.searchParams.get("owner"), "dell", "the counts follow the owner chip");
  assert.equal(counted?.searchParams.has("practice_type"), false, "the counts come from the opening tiles");
});

test("No clients still shows the tiles, and a failed read shows the tile error", async (t) => {
  const zero = (): TilesAnswer => ({
    all: mix(0, 0, 0),
    national_accounts: { accounts: 0, ...mix(0, 0, 0) },
    practice_types: [],
    not_set: mix(0, 0, 0),
  });
  const empty = await openClients(t, 1440, 772, "dark", zero);
  assert.equal(await countOf(empty.page, "All clients"), "0");
  assert.equal(await empty.page.locator("#directoryTiles").isVisible(), true);

  const failed = await openClients(t, 1440, 772, "dark", () => "refused");
  assert.equal(await failed.page.locator("#directoryTiles [role=alert]").isVisible(), true);
  assert.equal(await failed.page.locator("body").getAttribute("data-tiles"), "");
});

test("A tile click opens in the app without reloading the page", async (t) => {
  const { page } = await openClients(t, 1440, 772);
  await page.evaluate(() => Reflect.set(window, "kept", true));
  await page.locator("a.directory-tile", { hasText: "Dental" }).click();
  await page.waitForURL(/practice_type=Dental/);
  await page.locator(".record-row").first().waitFor();
  assert.equal(await page.evaluate(() => Reflect.get(window, "kept")), true, "same page, no reload");
});

test("Find a client searches every tile and clearing it brings the tiles back", async (t) => {
  const { page, asked } = await openClients(t, 1280, 640);
  await page.screenshot({ path: `${shots}/dj-cl-a2-1280x640-dark.png` });
  const find = page.getByPlaceholder("Find a client");
  await find.fill("Demo Practice");
  await page.waitForURL(/q=Demo/);
  await page.locator(".record-row").first().waitFor();
  assert.equal(await page.locator("#directoryTiles").isHidden(), true);
  assert.equal(asked.at(-1)?.searchParams.has("practice_type"), false);
  await find.fill("");
  await page.waitForURL((url) => !url.searchParams.has("q"));
  await page.locator("a.directory-tile").first().waitFor();
  assert.equal(await page.locator("#listRegion").isHidden(), true);
});

test("On a phone the tiles are two across with the name and the number", async (t) => {
  const { page } = await openClients(t, 390, 844);
  const tops = await page
    .locator("a.directory-tile")
    .evaluateAll((tiles) => tiles.slice(0, 2).map((tile) => tile.getBoundingClientRect().top));
  assert.equal(tops[0], tops[1], "the first two tiles share a row");
  assert.equal(await page.locator(".tile-mix").first().isVisible(), false);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await page.screenshot({ path: `${shots}/dj-cl-a2-390-dark.png`, fullPage: true });
});

test("Light theme", async (t) => {
  for (const [width, height] of [
    [1440, 772],
    [1280, 640],
    [390, 844],
  ] as const) {
    const { page } = await openClients(t, width, height, "light");
    await page.screenshot({
      path: `${shots}/dj-cl-a2-${width === 390 ? "390" : `${width}x${height}`}-light.png`,
      fullPage: width === 390,
    });
  }
});

for (const [width, height] of [
  [390, 844],
  [1440, 900],
] as const) {
  test(`first saved Client view checks the other owner's practice types before navigating at ${width}px`, async (t) => {
    const { page, asked } = await openClients(t, width, height);
    const origin = new URL(page.url()).origin;
    const views = page.getByRole("button", { name: "Views", exact: true });
    const dialog = page.getByRole("dialog", { name: "Views" });
    await page.goto(`${origin}/clients?practice_type=Dental&owner=dell&sort=status`);
    await views.click({ timeout: 5000 });
    await dialog.getByRole("textbox", { name: "View name" }).fill("Dell dental");
    await dialog.getByRole("button", { name: "Save current view" }).click();
    await dialog.getByText("View saved on this device.").waitFor();
    await page.goto(`${origin}/clients?owner=joe`);
    await page.locator("a.directory-tile", { hasText: "Dental" }).waitFor();
    const initialUrl = page.url();
    const atRestore = asked.length;
    const gate = Promise.withResolvers<void>();
    const checking = Promise.withResolvers<void>();
    await page.route("**/api/v1/business/clients?**", async (route) => {
      const url = new URL(route.request().url());
      if (url.searchParams.get("owner") !== "dell" || url.searchParams.get("tiles") !== "true") return route.fallback();
      checking.resolve();
      await gate.promise;
      const tiles = tilesFor("dell");
      return route.fulfill({
        json: {
          ...directoryFixture(url.href),
          tiles: { ...tiles, practice_types: tiles.practice_types.filter((tile) => tile.practice_type !== "Dental") },
        },
      });
    });
    await views.click();
    try {
      await dialog.getByRole("button", { name: "Dell dental", exact: true }).click();
      const outcome = await Promise.race([
        checking.promise.then(() => "checked"),
        page.waitForURL((url) => url.searchParams.get("owner") === "dell", { timeout: 5000 }).then(() => "navigated"),
      ]);
      assert.equal(outcome, "checked", "first restore checks the saved owner before navigating");
      assert.equal(page.url(), initialUrl);
    } finally {
      gate.resolve();
    }
    await page.getByText("Some saved filters are unavailable.", { exact: true }).waitFor();
    await page.waitForURL((url) => url.searchParams.get("owner") === "dell");
    const restored = new URL(page.url()).searchParams;
    assert.equal(restored.has("practice_type"), false);
    assert.equal(restored.get("sort"), "status");
    assert.ok(asked.slice(atRestore).every((url) => !url.searchParams.has("practice_type")));
  });
}

for (const width of [390, 1440])
  test(`Client views replace names, restore filters and stay with the partner at ${width}px`, async (t) => {
    const { page } = await openClients(t, width, 900);
    const origin = new URL(page.url()).origin;
    const dialog = page.getByRole("dialog", { name: "Views" });
    for (const { name, path } of [
      { name: "Dental work", path: "/clients?practice_type=Dental&owner=joe&sort=name" },
      { name: "All clients", path: "/clients?all=true&sort=owner" },
      { name: "Dental work", path: "/clients?practice_type=Dental&owner=joe&sort=status" },
    ]) {
      await page.goto(`${origin}${path}`);
      await page.getByRole("button", { name: "Views", exact: true }).click({ timeout: 5000 });
      await dialog.getByRole("textbox", { name: "View name" }).fill(name);
      await dialog.getByRole("button", { name: "Save current view" }).click();
      await dialog.getByText("View saved on this device.", { exact: true }).waitFor();
      await dialog.getByRole("button", { name, exact: true }).waitFor();
    }
    await page.goto(`${origin}/clients`);
    await page.getByRole("button", { name: "Views", exact: true }).click();
    await dialog.getByRole("button", { name: "Dental work", exact: true }).click();
    await page.waitForURL((url) => url.searchParams.get("practice_type") === "Dental");
    assert.equal(new URL(page.url()).searchParams.get("owner"), "joe");
    assert.equal(new URL(page.url()).searchParams.get("sort"), "status");
    await page.getByRole("button", { name: "Views", exact: true }).click();
    await dialog.getByRole("button", { name: "All clients", exact: true }).click();
    await page.waitForURL((url) => url.searchParams.get("sort") === "owner");
    assert.equal(new URL(page.url()).searchParams.has("practice_type"), false);

    await page.goto(`${origin}/clients?actor=dell`);
    await page.getByRole("button", { name: "Views", exact: true }).click();
    await dialog.getByText("No saved views").waitFor();
    assert.equal(await dialog.getByRole("button", { name: "Dental work", exact: true }).count(), 0);
  });
