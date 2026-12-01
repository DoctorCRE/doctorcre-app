import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import type { Page } from "playwright";
import { chromium } from "./browser-harness.mjs";
import { ownedServer as startFixtureServer } from "./fixture-probe.ts";
import { directoryFixture } from "./fixtures/vendor-directory.synthetic.mjs";

const shots = process.env.NATIONAL_ACCOUNT_SHOTS ?? "out/test-artifacts/national-account-tiles";
const ACCOUNT = "0d9e3a4c-0000-4000-8000-00000000a001";
const QUIET = "0d9e3a4c-0000-4000-8000-00000000a002";

const mix = (total: number, open_deal: number, past_client: number) => ({
  total,
  open_deal,
  past_client,
  no_deal_yet: total - open_deal - past_client,
});
// Made-up counts: Demo Music Studios has six locations, Demo Quiet Brand none of Dell's.
const accountCounts = (account: string, owner: string | null) =>
  account === ACCOUNT
    ? mix(owner === "dell" ? 2 : 6, 1, owner === "dell" ? 0 : 2)
    : owner === "dell"
      ? mix(0, 0, 0)
      : mix(3, 0, 1);
const tilesFor = (owner: string | null) => {
  const locations = mix(owner === "dell" ? 2 : 9, 1, owner === "dell" ? 0 : 3);
  return {
    all: mix(120, 12, 30),
    national_accounts: { accounts: owner === "dell" ? 1 : 2, ...locations },
    practice_types: [{ practice_type: "Dental", ...mix(120, 12, 30) }],
    not_set: mix(0, 0, 0),
  };
};
const groupedAccountsFor = (owner: string | null, extra = 0) =>
  [
    { account_client_id: ACCOUNT, account_name: "Demo Music Studios", account_owner: "joe" },
    { account_client_id: QUIET, account_name: "Demo Quiet Brand", account_owner: "dell" },
  ].map((account) => {
    const counts = accountCounts(account.account_client_id, owner);
    if (account.account_client_id === ACCOUNT) {
      counts.total += extra;
      counts.no_deal_yet += extra;
    }
    return { ...account, counts: { accounts: Number(counts.total > 0), ...counts } };
  });

async function openClients(
  t: TestContext,
  path: string,
  width = 1440,
  height = 900,
  theme = "dark",
  initial: { accountsStatus?: number; emptyAccounts?: boolean } = {},
) {
  const server = await startFixtureServer();
  t.after(() => server.stop());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width, height } });
  await page.addInitScript((saved) => localStorage.setItem("dealroom-theme", saved), theme);
  const asked: URL[] = [];
  const accountCountRequests: URL[] = [];
  const dealsRequests: URL[] = [];
  const served: { extra: number; hold: Promise<void> | null; accountsStatus: number; emptyAccounts: boolean } = {
    extra: 0,
    hold: null,
    accountsStatus: initial.accountsStatus ?? 200,
    emptyAccounts: Boolean(initial.emptyAccounts),
  };
  await page.route("https://**", (r) => r.abort());
  await page.route("**/api/v1/business/**", async (r) => {
    const url = new URL(r.request().url());
    if (url.pathname === "/api/v1/business/clients") asked.push(url);
    // The fixture is declared as a loose record; the tiles ride beside its list answer.
    const payload = directoryFixture(url.href) as Record<string, unknown>;
    if (url.searchParams.get("tiles") === "true") {
      payload.tiles = tilesFor(url.searchParams.get("owner"));
    }
    return r.fulfill({ json: payload });
  });
  await page.route(
    (url) => url.pathname === "/api/engine/clients/account-counts",
    async (r) => {
      const url = new URL(r.request().url());
      accountCountRequests.push(url);
      await served.hold;
      if (served.accountsStatus !== 200)
        return r.fulfill({ status: served.accountsStatus, json: { error: "DEPENDENCY_UNAVAILABLE" } });
      return r.fulfill({
        json: { accounts: served.emptyAccounts ? [] : groupedAccountsFor(url.searchParams.get("owner"), served.extra) },
      });
    },
  );
  await page.route(
    (url) => url.pathname === "/api/engine/deals",
    (r) => {
      dealsRequests.push(new URL(r.request().url()));
      return r.fulfill({ status: 500, json: { error: "UNEXPECTED_DEALS_BOARD_READ" } });
    },
  );
  await page.route("**/mcp", (r) => r.fulfill({ json: { jsonrpc: "2.0", id: 1, result: { content: [] } } }));
  await page.goto(`${server.url}${path}`);
  return { page, asked, accountCountRequests, dealsRequests, served };
}

const perAccountTileReads = (asked: URL[]) =>
  asked.filter((url) => url.searchParams.get("tiles") === "true" && url.searchParams.has("national_account"));

const tile = (page: Page, name: string) =>
  page.locator("a.directory-tile", { has: page.locator(".tile-name", { hasText: name }) });

test("National Accounts opens a tile per account from the grouped endpoint without per-account fan-out", async (t) => {
  const { page, asked, accountCountRequests, dealsRequests } = await openClients(t, "/clients");
  await tile(page, "National Accounts").click();
  await page.waitForURL(/accounts=true/);
  await tile(page, "Demo Music Studios").waitFor();
  assert.deepEqual(dealsRequests, [], "does not read the deals board for account tiles");
  assert.deepEqual(perAccountTileReads(asked), [], "no per-account fan-out count requests");
  assert.equal(accountCountRequests.length, 1, "one grouped account-counts request");
  assert.equal(accountCountRequests[0]?.searchParams.has("owner"), false);
  assert.deepEqual(await page.locator("a.directory-tile .tile-name").allTextContents(), [
    "All locations",
    "Demo Music Studios",
    "Demo Quiet Brand",
  ]);
  const account = tile(page, "Demo Music Studios");
  assert.equal(await account.locator(".tile-count").textContent(), "6");
  assert.deepEqual(await account.locator(".tile-mix li").allTextContents(), [
    "1 Open deal",
    "2 Past client",
    "3 No deal yet",
  ]);
  assert.equal(await account.locator(".tile-foot").textContent(), "Owner Joe");
  assert.equal(await tile(page, "All locations").locator(".tile-count").textContent(), "9");
  assert.equal(await page.locator("#placeBack").textContent(), "Clients");
  assert.equal(await page.locator("#accountsBack").isHidden(), true);
  assert.equal(await page.locator("#resultSummary").textContent(), "National Accounts · 2 accounts");
  assert.equal(await page.locator("#searchInput").getAttribute("placeholder"), "Find a client");
  assert.equal(await page.locator(".record-row").count(), 0, "no list under the tiles");

  await page.getByRole("button", { name: "Dell", exact: true }).click();
  await page.waitForURL(/owner=dell/);
  await page.waitForFunction(() => document.querySelectorAll("a.directory-tile").length === 2);
  assert.equal(accountCountRequests.length, 2, "owner change issues one grouped request");
  assert.equal(accountCountRequests.at(-1)?.searchParams.get("owner"), "dell");
  assert.deepEqual(perAccountTileReads(asked), [], "owner change issues no per-account fan-out");
  assert.equal(await tile(page, "Demo Music Studios").locator(".tile-count").textContent(), "2");
  assert.equal(await tile(page, "Demo Quiet Brand").count(), 0, "an account with none of Dell's locations has no tile");

  await tile(page, "Demo Music Studios").click();
  await page.waitForURL(new RegExp(`national_account=${ACCOUNT}`));
  await page.locator(".record-row").first().waitFor();
  const list = asked.filter((url) => !url.searchParams.has("tiles")).at(-1);
  assert.equal(list?.searchParams.get("national_account"), ACCOUNT);
  assert.equal(list?.searchParams.get("owner"), "dell");
  assert.equal(await page.locator("#accountsBack").textContent(), "National Accounts");
  assert.match((await page.locator("#resultSummary").textContent()) ?? "", /^Demo Music Studios · /);
  assert.equal(await page.locator("#resultsTitle").textContent(), "Clients / National Accounts / Demo Music Studios");
  await page.locator("#tableFilters [data-status-filter]").first().waitFor();
  assert.deepEqual(await page.locator("#tableFilters [data-status-filter]").allTextContents(), [
    "Open deal 1",
    "No deal yet 1",
  ]);
  await page.locator(".record-row .row-name").first().click();
  await page.locator("#recordPanel").waitFor({ state: "visible" });
  await page.waitForFunction(() => document.querySelector("#recordTitle")?.textContent !== "Opening…");
  assert.equal(await page.locator("#recordBody").isVisible(), true);
  await page.getByRole("button", { name: "Close record", exact: true }).click();
  await page.locator("#recordPanel").waitFor({ state: "hidden" });

  await page.locator("#accountsBack").click();
  await page.waitForURL(/accounts=true/);
  await tile(page, "All locations").click();
  await page.waitForURL(/national_account=any/);
  await page.locator(".record-row").first().waitFor();
  assert.equal(asked.at(-1)?.searchParams.get("national_account"), "any");
  assert.match((await page.locator("#resultSummary").textContent()) ?? "", /^All locations · /);
  assert.deepEqual(perAccountTileReads(asked), [], "entire navigation emits zero per-account tile count requests");
  assert.deepEqual(dealsRequests, [], "entire navigation never touches the deals board");
});

test("An account tile's counts follow a refresh when the window regains focus and stay on screen while it runs", async (t) => {
  const { page, asked, accountCountRequests, served } = await openClients(t, "/clients?accounts=true");
  const count = tile(page, "Demo Music Studios").locator(".tile-count");
  await count.waitFor();
  assert.equal(await count.textContent(), "6");

  let release = () => {};
  served.extra = 4;
  served.hold = new Promise((resolve) => {
    release = resolve;
  });
  await Promise.all([
    page.waitForRequest((request) => new URL(request.url()).pathname === "/api/engine/clients/account-counts"),
    page.evaluate(() => window.dispatchEvent(new Event("focus"))),
  ]);
  assert.equal(await count.textContent(), "6", "the old tiles stay while the grouped account read runs");
  assert.equal(await page.locator(".directory-tile-grid .skeleton-line").count(), 0, "no flash to skeletons");
  release();
  await page.waitForFunction(
    (name) =>
      [...document.querySelectorAll("a.directory-tile")]
        .find((el) => el.querySelector(".tile-name")?.textContent === name)
        ?.querySelector(".tile-count")?.textContent === "10",
    "Demo Music Studios",
  );
  assert.equal(accountCountRequests.length, 2);
  assert.deepEqual(perAccountTileReads(asked), []);
});

test("An account's link names the account and counts its chips from the grouped read", async (t) => {
  const { page, asked, accountCountRequests, dealsRequests } = await openClients(
    t,
    `/clients?national_account=${ACCOUNT}`,
    1280,
    640,
  );
  await page.waitForFunction(() =>
    document.querySelector("#resultSummary")?.textContent?.startsWith("Demo Music Studios"),
  );
  await page.locator("#tableFilters [data-status-filter]").first().waitFor();
  assert.deepEqual(await page.locator("#tableFilters [data-status-filter]").allTextContents(), [
    "Open deal 1",
    "Past client 2",
    "No deal yet 3",
  ]);
  assert.equal(accountCountRequests.length, 1);
  assert.deepEqual(perAccountTileReads(asked), []);
  assert.deepEqual(dealsRequests, []);
});

test("Empty account counts keep All locations and a failed grouped read shows the tile error with retry", async (t) => {
  const empty = await openClients(t, "/clients?accounts=true", 1440, 900, "dark", { emptyAccounts: true });
  await tile(empty.page, "All locations").waitFor();
  assert.deepEqual(await empty.page.locator("a.directory-tile .tile-name").allTextContents(), ["All locations"]);

  const failed = await openClients(t, "/clients?accounts=true", 1440, 900, "dark", { accountsStatus: 503 });
  await failed.page.locator("#directoryTiles [role=alert]").waitFor();
  failed.served.accountsStatus = 200;
  await failed.page.locator('#directoryTiles [data-retry="tiles"]').click();
  await tile(failed.page, "Demo Music Studios").waitFor();
  assert.equal(await tile(failed.page, "Demo Music Studios").locator(".tile-count").textContent(), "6");

  const expired = await openClients(t, "/clients?accounts=true", 1440, 900, "dark", { accountsStatus: 401 });
  await expired.page.getByText("Your session has ended", { exact: true }).waitFor();
  assert.equal(await expired.page.locator("#resultSummary").textContent(), "Signed out");
  assert.equal(await expired.page.locator("#directoryTiles").isHidden(), true);
});

test("The Status column uses the tiles' words, never Roster or Cold", async (t) => {
  const { page } = await openClients(t, "/clients?all=true");
  await page.locator(".record-row").first().waitFor();
  const words = new Set(
    await page
      .locator(".record-row")
      .evaluateAll((rows) =>
        rows.map((row) => row.querySelector('[data-fact="Status"] .fact-value')?.textContent?.trim() ?? ""),
      ),
  );
  assert.deepEqual([...words].sort(), ["No deal yet", "Open deal", "Past client"]);
});

for (const [width, height] of [
  [1440, 900],
  [1280, 640],
  [390, 844],
] as const)
  for (const theme of ["dark", "light"])
    test(`National Accounts at ${width} in ${theme}`, async (t) => {
      const { page } = await openClients(t, "/clients?accounts=true", width, height, theme);
      await tile(page, "Demo Music Studios").waitFor();
      await page.screenshot({ path: `${shots}/tiles-${width}-${theme}.png`, fullPage: width === 390 });
      await tile(page, "Demo Music Studios").click();
      await page.locator(".record-row").first().waitFor();
      await page.locator("#tableFilters [data-status-filter]").first().waitFor();
      await page.screenshot({ path: `${shots}/locations-${width}-${theme}.png`, fullPage: width === 390 });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
      const dell = await page.getByRole("button", { name: "Dell", exact: true }).boundingBox();
      assert.ok(dell && dell.x + dell.width <= width, "the owner chips stay in view beside the trail");
    });
