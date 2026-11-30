import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test, { type TestContext } from "node:test";
import type { Locator, Page } from "playwright";
import { appAssetSnapshot } from "../scripts/fixture-app-assets.mjs";
import { startWorkerFixture } from "../scripts/fixture-http.mjs";
import { chromium } from "./browser-harness.mjs";

const session = { actor: { slug: "joe" }, csrf_token: "synthetic-joe" };

const phases = [
  ["pending", "Prospective Client"],
  ["research", "Research"],
  ["site_selection", "Site Selection"],
  ["negotiation", "Negotiating"],
  ["legal", "Legal"],
  ["due_diligence", "Due Diligence"],
  ["closing", "Closing"],
] satisfies [string, string][];

const dealPhases = phases.flatMap(([phase]) => Array<string>(phase === "closing" ? 2 : 3).fill(phase));
const deals = dealPhases.map((phase, n) => ({
  id: `00000000-0000-4000-8000-${String(n + 1).padStart(12, "0")}`,
  name: `Example Practice ${n + 1}`,
  owner: "joe",
  phase,
  operating_state: "active",
  attention: n === 0 ? { reason: "A next step is late." } : null,
  open_actions: [
    {
      id: `step-${n}`,
      description:
        "Call the landlord to confirm the inspection date, access arrangements and handover instructions before sending the plan",
      owner: "joe",
      due_on: n === 0 ? "2026-11-17" : "2026-11-18",
    },
  ],
  ...(n === 19 && {
    phase_change: {
      automatic: true,
      source: "call_capture",
      event_id: "example-phase-move",
      prior_phase: "research",
      phase,
      evidence_date: "2026-11-16",
      call: { happened_at: "2026-11-16T16:00:00Z" },
    },
  }),
}));

const [plainDeal] = deals;
const movedDeal = deals.find((deal) => deal.phase_change);
assert.ok(plainDeal && movedDeal);
const [plainStep] = plainDeal.open_actions;
assert.ok(plainStep);

const vendor = {
  party_id: "00000000-0000-4000-9000-000000000001",
  role: "lender",
  company: { name: "Example Finance" },
  contact: { name: "Example Representative", email: "example@example.invalid" },
};

const parked = {
  id: "00000000-0000-4000-8000-000000000021",
  name: "Example Parked Practice",
  owner: "dell",
  phase: "research",
  operating_state: "parked",
  parking_reason: "client_paused",
  parking_note: "Waiting for the example lease.",
  phase_change: {
    ...movedDeal.phase_change,
    event_id: "example-parked-move",
    prior_phase: "pending",
    phase: "research",
  },
  vendors: [vendor],
  client_portal_url: "https://example.invalid/client",
};

const crowdedParkedDeals = [
  { count: 4, company: "Example Finance Company", contact: "Example Finance Representative for North Region" },
  { count: 6, company: vendor.company.name, contact: vendor.contact.name },
].map(({ count, company, contact }) => ({
  ...parked,
  id: `00000000-0000-4000-8000-00000000002${count}`,
  name: `Example Practice with ${count} Vendors`,
  vendors: Array.from({ length: count }, (_, index) => ({
    ...vendor,
    party_id: `00000000-0000-4000-9000-00000000000${index + 1}`,
    company: { name: `${company} ${index + 1}` },
    contact: { ...vendor.contact, name: contact },
  })),
}));

const dimensions = [
  { width: 1280, height: 599 },
  { width: 1280, height: 640 },
  { width: 1440, height: 779 },
  { width: 390, height: 844 },
].flatMap((viewport) =>
  ["light", "dark"].flatMap((theme) => [false, true].map((hasTouch) => ({ ...viewport, theme, hasTouch }))),
);

async function visibleDealRows(page: Page) {
  return page.locator(".deal-list .deal-row").evaluateAll(async (rows) => {
    // Today resizes the top bar, whose observer can move the view controls to a separate row.
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    const area = document.querySelector("#kanban")?.getBoundingClientRect();
    return rows.filter((row) => {
      const box = row.getBoundingClientRect();
      return area && box.top >= area.top && box.bottom <= area.bottom;
    }).length;
  });
}

async function parkedExtrasHeight(row: Locator) {
  const [rowBox, reviveBox, vendorBox] = await Promise.all([
    row.boundingBox(),
    row.getByRole("button", { name: "Revive" }).boundingBox(),
    row.getByRole("link", { name: /Example Finance/ }).boundingBox(),
  ]);
  assert.ok(rowBox && reviveBox && vendorBox);
  assert.ok(rowBox.height <= 64, `the parked row is ${rowBox.height}px tall`);
  assert.ok(Math.abs(reviveBox.y - vendorBox.y) < 1, "vendor and Revive share the extras line");
  assert.ok(await row.evaluate((el) => el.scrollWidth <= el.clientWidth));
  return rowBox.height;
}

async function openList(page: Page, origin: string, theme: string, mode = "live") {
  await page.addInitScript(
    (theme) => localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme })),
    theme,
  );
  await page.clock.setFixedTime(new Date("2026-11-18T18:00:00Z"));
  await page.goto(`${origin}/deals?mode=${mode}&view=list`);
  const list = page.locator(".deal-list");
  await list.locator(".deal-row").first().waitFor();
  return list;
}

async function listFixture(t: TestContext, boardDeals: object[], actor = () => "joe") {
  const env = {
    GIT_SHA: "0".repeat(40),
    APP_ENV: "fixture",
    ENGINE_ROUTING: { get: async () => "on" },
    CARR: { fetch: async () => Response.json({ ...session, actor: { slug: actor() } }) },
    ENGINE: {
      fetch: async (request: Request) =>
        new URL(request.url).pathname.endsWith("/prospects")
          ? Response.json({ count: 0, prospects: [] })
          : Response.json({
              schema_version: "local-deals-board.v2",
              actor: actor(),
              deals: boardDeals,
              closed_deals: [],
              lost_deals: [],
            }),
    },
  };
  const server = await startWorkerFixture({ assets: await appAssetSnapshot(), env });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  return { server, browser };
}

test("Deals List groups rows in board order and keeps move receipts and Parked actions visible", async (t) => {
  const { server, browser } = await listFixture(t, [...deals, parked, ...crowdedParkedDeals]);

  for (const { width, height, hasTouch, theme } of dimensions) {
    await t.test(`${width}x${height} ${theme}, ${hasTouch ? "coarse" : "fine"} pointer`, async (t) => {
      const page = await browser.newPage({ viewport: { width, height }, hasTouch, reducedMotion: "reduce" });
      t.after(() => page.close());
      const list = await openList(page, server.origin, theme);
      const headings = list.getByRole("heading", { level: 3 });
      const counts = phases.map(([slug, name]) => `${name} ${deals.filter((deal) => deal.phase === slug).length}`);
      assert.deepEqual(
        (await headings.allTextContents()).map((name) => name.trim().replace(/\s+/g, " ")),
        [...counts, "Parked 3"],
      );
      assert.equal(await list.locator(".deal-row").count(), deals.length);
      const plain = list
        .locator(".deal-row")
        .filter({ has: page.getByRole("button", { name: plainDeal.name, exact: true }) });
      const next = plain.getByText(plainStep.description, { exact: true });
      assert.equal(await next.getAttribute("title"), plainStep.description);
      assert.equal(await next.evaluate((el) => getComputedStyle(el).textOverflow), "ellipsis");
      assert.equal(await plain.getByText("Due Nov 17", { exact: true }).getAttribute("data-tone"), "late");
      assert.equal(await plain.getByText("Needs attention", { exact: true }).isVisible(), true);
      assert.equal(await plain.locator(".owner [aria-hidden]").textContent(), "J");
      assert.match(await plain.ariaSnapshot(), /Owner: Joe/);
      assert.equal(await list.getByText("Due today", { exact: true }).first().getAttribute("data-tone"), "today");

      const moved = list
        .locator(".deal-row")
        .filter({ has: page.getByRole("button", { name: movedDeal.name, exact: true }) });
      const receipt = moved.locator(".auto-move");
      assert.equal(await receipt.getByText("Moved automatically", { exact: true }).isVisible(), true);
      assert.equal(await receipt.getByText("Mon, Nov 16, 2026", { exact: true }).isVisible(), true);
      assert.equal(await receipt.getByText(/Call on/).isVisible(), true);
      assert.equal(await moved.getByRole("button", { name: "Undo" }).count(), 0);
      const [summaryBox, moveBox, plainBox] = await Promise.all([
        moved.getByRole("button", { name: movedDeal.name, exact: true }).boundingBox(),
        receipt.boundingBox(),
        plain.boundingBox(),
      ]);
      assert.ok(summaryBox && moveBox && plainBox);
      assert.ok(moveBox.y >= summaryBox.y + summaryBox.height, "the receipt follows the summary");
      if (width >= 1024 && !hasTouch) assert.ok(moveBox.height < 26, "the receipt fits on the second line");
      if (!hasTouch) assert.ok(plainBox.height >= 34 && plainBox.height <= (width === 390 ? 64 : 40));
      const nextBox = await next.boundingBox();
      const nameBox = await plain.getByRole("button", { name: plainDeal.name, exact: true }).boundingBox();
      assert.ok(nextBox && nameBox);
      if (width === 390) assert.ok(nextBox.y >= nameBox.y + nameBox.height);
      else {
        assert.ok(Math.abs(nextBox.y + nextBox.height / 2 - nameBox.y - nameBox.height / 2) < 1);
        const owner = list.locator(".deal-list-head").getByText("Owner", { exact: true });
        const [ownerBox, markBox] = await Promise.all([owner.boundingBox(), moved.locator(".owner").boundingBox()]);
        assert.ok(ownerBox && markBox);
        assert.equal(markBox.x, ownerBox.x, "unflagged deals align with the Owner column");
      }
      const today = page.getByRole("button", { name: "Today sidebar", exact: true });
      let density: { closed: number; open: number } | undefined;
      if (width === 1280 && height === 640 && !hasTouch) {
        const closed = await visibleDealRows(page);
        await today.click();
        const open = await visibleDealRows(page);
        await today.click();
        t.diagnostic(`full rows with Today closed/open: ${closed}/${open}`);
        density = { closed, open };
      }

      const phase = headings.first().getByRole("button");
      await phase.press("Space");
      assert.equal(await phase.getAttribute("aria-expanded"), "false");
      assert.equal(await plain.count(), 0);
      await phase.press("Enter");
      assert.equal(await plain.count(), 1);

      const parkedToggle = headings.last().getByRole("button");
      assert.equal(await parkedToggle.getAttribute("aria-expanded"), "false");
      await parkedToggle.press("Enter");
      const parkedRow = list.locator(".deal-row").filter({ hasText: parked.name });
      assert.equal(await parkedRow.getByText(parked.parking_note, { exact: true }).isVisible(), true);
      assert.equal(await parkedRow.getByRole("button", { name: "Revive" }).isVisible(), true);
      assert.equal(await parkedRow.getByRole("button", { name: /Client website/ }).isVisible(), true);
      assert.equal(await parkedRow.getByText("Moved automatically", { exact: true }).isVisible(), true);
      const parkedVendor = parkedRow.getByRole("link", { name: /Example Finance/ });
      assert.equal(await parkedVendor.isVisible(), true);
      const parkedHeight = width >= 1024 && !hasTouch ? await parkedExtrasHeight(parkedRow) : undefined;
      if (!hasTouch && width === 390) {
        await parkedRow.getByRole("button", { name: parked.name, exact: true }).click({ button: "right" });
        const menu = page.getByRole("menu", { name: `Actions for ${parked.name}` });
        assert.deepEqual(await menu.getByRole("menuitem").allTextContents(), ["Open", "Revive", "Client website"]);
        await page.keyboard.press("Escape");
      }

      assert.equal(await page.evaluate(() => matchMedia("(pointer: coarse)").matches), hasTouch);
      const controls = hasTouch
        ? list.locator("button, a, summary").filter({ visible: true })
        : list.getByRole("button");
      const targets = await controls.evaluateAll((elements) =>
        elements.map((element) => {
          const { width, height } = element.getBoundingClientRect();
          return { name: element.textContent, width, height };
        }),
      );
      assert.deepEqual(
        targets.filter((target) =>
          hasTouch ? target.width < 44 || target.height < 44 : target.height < 28 || target.height > 32,
        ),
        [],
      );
      const fit = await page.evaluate(() => ({
        horizontal: document.documentElement.scrollWidth <= innerWidth,
        pageFits: document.documentElement.scrollHeight <= innerHeight,
      }));
      assert.equal(fit.horizontal, true);
      if (width >= 1024) {
        assert.equal(fit.pageFits, true);
        assert.equal(await today.getAttribute("aria-expanded"), "false");
        await today.click();
        assert.equal(await today.getAttribute("aria-expanded"), "true");
        assert.equal(await page.evaluate(() => document.documentElement.scrollHeight <= innerHeight), true);
        if (parkedHeight !== undefined) {
          const openHeight = await parkedExtrasHeight(parkedRow);
          t.diagnostic(`parked row height with Today closed/open: ${parkedHeight}/${openHeight}px`);
        }
      }
      assert.equal(await page.locator("html").getAttribute("data-theme"), theme);
      if (density) {
        assert.ok(density.closed >= 11 && density.open >= 11, `only ${density.closed}/${density.open} full rows fit`);
      }
      for (const deal of crowdedParkedDeals) {
        await t.test(`${deal.vendors.length} vendors fit without overlap`, async (t) => {
          const row = list.locator(".deal-row").filter({ hasText: deal.name });
          const vendorCount = deal.vendors.length;
          assert.equal(await row.getByRole("link", { name: /Example Finance/ }).count(), vendorCount);
          assert.equal(await row.getByText("Contact details", { exact: true }).count(), vendorCount);
          const { overflow, overlaps, controlCount } = await row.evaluate((row) => {
            const { left, right } = row.getBoundingClientRect();
            const controls = Array.from(row.querySelectorAll(".work-card-actions :is(a, button, summary)"))
              .filter((control) => control.getClientRects().length > 0)
              .map((control) => control.getBoundingClientRect());
            const overflow = Math.max(
              0,
              row.scrollWidth - row.clientWidth,
              ...controls.map((control) => Math.max(left - control.left, control.right - right)),
            );
            const overlaps = controls.flatMap((control, index) =>
              controls
                .slice(index + 1)
                .filter(
                  (other) =>
                    control.left < other.right &&
                    other.left < control.right &&
                    control.top < other.bottom &&
                    other.top < control.bottom,
                ),
            ).length;
            return { overflow, overlaps, controlCount: controls.length };
          });
          assert.equal(controlCount, vendorCount * 2 + 2);
          t.diagnostic(`${overflow}px horizontal overflow, ${overlaps} overlapping pairs`);
          assert.deepEqual({ overflow, overlaps }, { overflow: 0, overlaps: 0 });
        });
      }
      if (width === 1280 && height === 640 && !hasTouch) {
        const addDeal = page.getByRole("button", { name: "Add deal", exact: true });
        const addDealPosition = () =>
          addDeal.evaluate(async (button) => {
            await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
            const { x, y } = button.getBoundingClientRect();
            return { x, y };
          });
        const positions = [];
        for (const view of ["closed", "lost"]) {
          await page.goto(`${server.origin}/deals?mode=live&view=${view}`);
          const empty = page.getByText(`No ${view} deals.`, { exact: true });
          await empty.waitFor();
          assert.equal(await today.getAttribute("aria-expanded"), "true");
          const direct = await addDealPosition();
          await page.getByRole("button", { name: "List", exact: true }).click();
          await list.locator(".deal-row").first().waitFor();
          await page.getByRole("button", { name: new RegExp(`^${view} deals$`, "i") }).click();
          await empty.waitFor();
          positions.push({ view, direct, fromList: await addDealPosition() });
        }
        assert.deepEqual(
          positions.map(({ view, fromList }) => ({ view, position: fromList })),
          positions.map(({ view, direct }) => ({ view, position: direct })),
          "Add deal stays in the same position when entering Closed or Lost from List",
        );
      }
    });
  }
});

test("Deals List shows copied moves and vendor links on the same row", async (t) => {
  const firstVendor = { ...vendor, contact: undefined };
  const secondVendor = { ...firstVendor, party_id: "00000000-0000-4000-9000-000000000002" };
  const seed = JSON.parse(await readFile("data/board-seed.json", "utf8"));
  const server = await startWorkerFixture({
    assets: await appAssetSnapshot(),
    env: { CARR: { fetch: async () => Response.json(session) } },
  });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  t.after(() => page.close());
  await page.route("**/data/board-seed.json", (route) =>
    route.fulfill({
      json: {
        ...seed,
        seed_events: [
          ...seed.seed_events,
          {
            id: "example-loi-move",
            actor: "claude",
            verb: "patch-deal-field",
            subject_type: "deal",
            subject_id: "d14",
            field: "phase",
            old_value: "Research",
            new_value: "Negotiation",
            automatic: true,
            change_reason: "LOI sent",
            evidence_date: "2026-10-03",
            recorded_at: "2026-10-03T12:00:00Z",
          },
        ],
        deals: seed.deals.map((deal: { id: string }) =>
          deal.id === "d14"
            ? { ...deal, phase: "Negotiation", vendors: [vendor] }
            : deal.id === "d06"
              ? { ...deal, vendors: [firstVendor, secondVendor] }
              : deal,
        ),
      },
    }),
  );
  const list = await openList(page, server.origin, "dark", "demo");
  const row = list.locator('[data-id="d14"]');
  assert.equal(await row.getByText("Moved automatically: LOI sent", { exact: true }).isVisible(), true);
  const vendorLink = row.getByRole("link", { name: vendor.company.name });
  assert.equal(await vendorLink.count(), 1);
  assert.equal(await vendorLink.isVisible(), true);
  const linkBox = await vendorLink.boundingBox();
  assert.ok(linkBox && linkBox.width >= 44 && linkBox.height >= 44);
  await row.getByText("Contact details", { exact: true }).click();
  assert.equal(await row.getByRole("link", { name: vendor.contact.email }).isVisible(), true);
  assert.equal(await page.locator("#recordPanel").isVisible(), false);
  await page.getByRole("button", { name: "Parked", exact: true }).click();
  const parkedLinks = list.locator('[data-id="d06"]').getByRole("link", { name: vendor.company.name });
  assert.deepEqual(
    await parkedLinks.evaluateAll((links) =>
      links.map((link) => new URL(link.getAttribute("href") ?? "", location.href).searchParams.get("record")),
    ),
    [firstVendor.party_id, secondVendor.party_id],
  );
  await page.route("**/vendors?*", (route) => route.fulfill({ body: "Example vendor" }));
  await vendorLink.click();
  assert.equal(new URL(page.url()).pathname, "/vendors");
  assert.equal(new URL(page.url()).searchParams.get("record"), vendor.party_id);
  assert.equal(new URL(page.url()).searchParams.get("q"), vendor.company.name);
});

test("Deals List groups the same deals and remembers folds and columns", async (t) => {
  const sample = deals.slice(0, 3).map((deal, index) => ({
    ...deal,
    owner: index === 0 ? "dell" : "joe",
    client_id: index === 2 ? null : `example-client-${index}`,
    client_name: index === 2 ? null : "Example Clinic",
    market_id: index === 2 ? null : "example-market",
    market: index === 2 ? null : "Example Market",
    next_critical_date: { due_on: "2026-12-01" },
    last_touch: "2026-11-16",
    open_actions:
      index === 0
        ? [{ ...plainStep, description: "Confirm the example appointment", client_step: true }]
        : deal.open_actions,
  }));
  const { server, browser } = await listFixture(t, [...sample, parked]);

  for (const width of [1440, 390]) {
    await t.test(`${width}px`, async (t) => {
      const page = await browser.newPage({ viewport: { width, height: 900 } });
      t.after(async () => {
        await page.unrouteAll({ behavior: "wait" });
        await page.close();
      });
      await page.route("**/mcp", (route) => route.continue());
      const list = await openList(page, server.origin, "light");
      assert.equal(await list.getByText("Client step: Confirm the example appointment", { exact: true }).count(), 1);
      await page.getByRole("button", { name: "List options" }).click();
      const group = page.getByLabel("Group by");
      async function chooseGroup(name: string) {
        await group.selectOption({ label: name });
        assert.equal(await list.locator(".deal-row").count(), sample.length);
      }

      await chooseGroup("Phase");
      assert.equal(await list.getByRole("button", { name: "Prospective Client 3", exact: true }).count(), 1);
      await chooseGroup("Owner");
      assert.equal(await list.getByRole("button", { name: "Dell 1", exact: true }).count(), 1);
      assert.equal(await list.getByRole("button", { name: "Joe 2", exact: true }).count(), 1);
      await chooseGroup("Market");
      assert.equal(await list.getByRole("button", { name: "Example Market 2", exact: true }).count(), 1);
      assert.equal(await list.getByRole("button", { name: "Not recorded 1", exact: true }).count(), 1);
      await chooseGroup("Client");

      await page.keyboard.press("Escape");
      const clinics = list.getByRole("button", { name: "Example Clinic 1", exact: true });
      assert.equal(await clinics.count(), 2);
      await clinics.first().click();
      assert.equal(await clinics.first().getAttribute("aria-expanded"), "false");
      assert.equal(await clinics.last().getAttribute("aria-expanded"), "true");
      assert.equal(await list.locator(".deal-row").count(), 2);

      await page.getByRole("button", { name: "List options" }).click();
      const market = page.getByRole("checkbox", { name: "Market", exact: true });
      await market.check();
      for (const name of ["Next critical date", "Next step date", "Last activity"]) {
        await page.getByRole("checkbox", { name, exact: true }).check();
      }
      const firstRow = list.locator(".deal-row").first();
      assert.equal(await firstRow.getByText("Tue, Dec 1, 2026", { exact: true }).count(), 1);
      assert.equal(await firstRow.getByText("Wed, Nov 18, 2026", { exact: true }).count(), 1);
      assert.equal(await firstRow.getByText("Mon, Nov 16, 2026", { exact: true }).count(), 1);
      assert.equal(await firstRow.evaluate((row) => row.scrollWidth <= row.clientWidth), true);
      assert.equal(await list.locator(".deal-row").getByText("Example Market", { exact: true }).isVisible(), true);
      await page.reload();
      await list.locator(".deal-row").first().waitFor();
      assert.equal(await clinics.first().getAttribute("aria-expanded"), "false");
      assert.equal(await clinics.last().getAttribute("aria-expanded"), "true");
      assert.equal(await list.locator(".deal-row").getByText("Example Market", { exact: true }).isVisible(), true);
      await page.getByRole("button", { name: "List options" }).click();
      await market.uncheck();
      assert.equal(await list.locator(".deal-row").getByText("Example Market", { exact: true }).count(), 0);
    });
  }
});

test("Deals List saves and restores named views per partner", async (t) => {
  let actor = "joe";
  const joeDeal = deals[0];
  const source = deals[3];
  assert.ok(joeDeal && source);
  const dellDeal = { ...source, owner: "dell", market: "Example Market" };
  const { server, browser } = await listFixture(t, [joeDeal, dellDeal], () => actor);
  for (const width of [390, 1440]) {
    await t.test(`${width}px`, async (t) => {
      actor = "joe";
      const page = await browser.newPage({ viewport: { width, height: 900 } });
      t.after(async () => {
        await page.unrouteAll({ behavior: "wait" });
        await page.close();
      });
      await page.route("**/api/engine/deals*", (route) => route.continue());
      const list = await openList(page, server.origin, "light");
      const listURL = page.url();
      const toolbar = page.locator(".board-toolbar");
      const owner = toolbar.locator("#boardChips");
      const views = toolbar.getByRole("button", { name: "Views", exact: true });
      const dialog = page.getByRole("dialog", { name: "Views", exact: true });

      async function save(name: string) {
        await views.click({ timeout: 5000 });
        await dialog.getByLabel("View name").fill(name);
        await dialog.getByRole("button", { name: "Save current view" }).click();
        await dialog.getByText("View saved on this device.").waitFor();
        await dialog.getByRole("button", { name: "Close views" }).click();
      }

      await owner.getByRole("button", { name: "Dell" }).click();
      await save("Joe by phase");
      await owner.getByRole("button", { name: "Joe" }).click();
      await save("Joe by phase");
      await owner.getByRole("button", { name: "Dell" }).click();
      await toolbar.getByRole("button", { name: "List options" }).click();
      await page.getByLabel("Group by").selectOption("market");
      await page.keyboard.press("Escape");
      await save("Dell by market");
      await page.reload();

      await views.click();
      await dialog.getByRole("button", { name: "Joe by phase" }).click();
      await list.getByRole("button", { name: joeDeal.name }).waitFor();
      assert.equal(await list.getByRole("button", { name: dellDeal.name }).count(), 0);
      assert.equal(await list.getByRole("button", { name: "Prospective Client 1" }).count(), 1);

      await views.click();
      await dialog.getByRole("button", { name: "Dell by market" }).click();
      await list.getByRole("button", { name: dellDeal.name }).waitFor();
      assert.equal(await list.getByRole("button", { name: joeDeal.name }).count(), 0);
      assert.equal(await list.getByRole("button", { name: "Example Market 1" }).count(), 1);

      await page.evaluate(() => {
        const key = "doctorcre.list-views.v1:deals-list:joe";
        const entries = JSON.parse(localStorage.getItem(key) ?? "[]");
        entries.push({ name: "Old options", filters: "owner=former&filter=retired&group=retired" });
        localStorage.setItem(key, JSON.stringify(entries));
      });
      await views.click();
      await dialog.getByRole("button", { name: "Old options" }).click();
      await page.getByRole("status").filter({ hasText: "Some saved filters are unavailable." }).waitFor();
      assert.equal(await list.locator(".deal-row").count(), 2);

      await page.evaluate(() => localStorage.removeItem("doctorcre-session-binding-v1"));
      actor = "dell";
      await page.goto(listURL);
      await views.click();
      await dialog.getByText("No saved views", { exact: true }).waitFor();
      await dialog.getByRole("button", { name: "Close views" }).click();
      await toolbar.getByRole("button", { name: "Board", exact: true }).click();
      assert.equal(await views.isVisible(), false);
    });
  }
});

test("Deals List saves a view over corrupt storage and still reports a write failure", async (t) => {
  const { browser, server } = await listFixture(t, [plainDeal]);
  const page = await browser.newPage();
  const key = "doctorcre.list-views.v1:deals-list:joe";
  await openList(page, server.origin, "light");
  await page.evaluate((key) => localStorage.setItem(key, "{broken"), key);
  await page.getByRole("button", { name: "Views", exact: true }).click();

  const dialog = page.getByRole("dialog", { name: "Views", exact: true });
  const name = dialog.getByLabel("View name");
  const save = dialog.getByRole("button", { name: "Save current view" });
  const status = dialog.getByRole("status");
  await name.fill("Recovered view");
  await save.click();
  await dialog.getByText(/View saved on this device|Could not save this view/).waitFor();
  assert.equal(await status.textContent(), "View saved on this device.");
  await dialog.getByRole("button", { name: "Recovered view", exact: true }).waitFor();

  const saved = await page.evaluate((key) => localStorage.getItem(key), key);
  assert.ok(saved);
  assert.equal(JSON.parse(saved)[0]?.name, "Recovered view");

  await page.evaluate(() => {
    Storage.prototype.setItem = () => {
      throw new DOMException("Synthetic storage quota", "QuotaExceededError");
    };
  });
  await name.fill("Unsaved view");
  await save.click();
  await dialog.getByText("Could not save this view.", { exact: true }).waitFor();
  assert.equal(await page.evaluate((key) => localStorage.getItem(key), key), saved);
  assert.equal(await name.inputValue(), "Unsaved view");
});

test("Deals List keeps views saved from two open tabs", async (t) => {
  const { browser, server } = await listFixture(t, [plainDeal]);
  const context = await browser.newContext();
  const first = await context.newPage();
  const second = await context.newPage();

  for (const page of [first, second]) {
    await openList(page, server.origin, "light");
    await page.getByRole("button", { name: "Views", exact: true }).click();
    await page.getByText("No saved views", { exact: true }).waitFor();
  }

  for (const [page, name] of [
    [first, "First tab"],
    [second, "Second tab"],
  ] as const) {
    const dialog = page.getByRole("dialog", { name: "Views", exact: true });
    await dialog.getByLabel("View name").fill(name);
    await dialog.getByRole("button", { name: "Save current view" }).click();
    await dialog.getByText("View saved on this device.").waitFor();
  }

  await first.reload();
  await first.getByRole("button", { name: "Views", exact: true }).click();
  const dialog = first.getByRole("dialog", { name: "Views", exact: true });
  await dialog.getByRole("button", { name: "Second tab", exact: true }).waitFor();
  assert.equal(await dialog.getByRole("button", { name: "First tab", exact: true }).count(), 1);
});
