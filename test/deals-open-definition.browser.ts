import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import test, { type TestContext } from "node:test";
import { expect } from "@playwright/test";
import { appAssetSnapshot } from "../scripts/fixture-app-assets.mjs";
import { startWorkerFixture } from "../scripts/fixture-http.mjs";
import { chromium } from "./browser-harness.mjs";

const definition = {
  key: "open_deals",
  label: "Open deals",
  definition:
    "A deal counts as open when it has a client, is active, and has no outcome, closing date, invoice date, or ended phase. Parked deals that meet the other rules have their own count.",
  scope_definitions: {
    local_deals:
      "Counts local deals in the seven open phase columns, even when a column is collapsed. The owner and shortcut selections apply. Parked deals also count in their own lane when their phase has no column.",
  },
  revision: 2,
  effective_on: "2026-11-28",
};

const firstDeal = { id: "1", name: "Example Orthodontics", owner: "joe", phase: "pending" };
const deals = [
  firstDeal,
  { id: "2", name: "Example Imaging", owner: "dell", phase: "legal" },
  { id: "3", name: "Example Dental", owner: "joe", phase: "research", operating_state: "parked" },
  { id: "4", name: "Example Eye Care", owner: "dell", phase: null },
  { id: "5", name: "Example National Dental", owner: "joe", phase: "research", workspace_kind: "national_account" },
  { id: "6", name: "Example Surgery", owner: "dell", phase: "invoiced" },
];
const definitionPath = "/api/engine/ontology/definitions/open_deals";
let assets: ReturnType<typeof appAssetSnapshot> | undefined;

async function openBoard(
  t: TestContext,
  partner: "joe" | "dell",
  viewport: { width: number; height: number },
  readDefinition = () => Response.json(definition),
) {
  assets ??= appAssetSnapshot();
  const reads: string[] = [];
  const server = await startWorkerFixture({
    assets: await assets,
    env: {
      PARTNER_SIGN_IN: "engine",
      PARTNER_APP: {
        async fetch(request: Request) {
          const path = new URL(request.url).pathname;
          const signedIn = request.headers.get("cookie") === `__Host-doctorcre_session=example-${partner}`;
          if (path === "/auth/session")
            return signedIn
              ? Response.json({ actor: { slug: partner }, csrf_token: "synthetic" })
              : new Response(null, { status: 401 });
          if (path === definitionPath) {
            if (!signedIn) return new Response(null, { status: 401 });
            reads.push(partner);
            return readDefinition();
          }
          if (path === "/api/engine/deals")
            return Response.json({
              schema_version: "local-deals-board.v2",
              actor: partner,
              deals,
              closed_deals: [],
              lost_deals: [],
            });
          if (path === `/api/engine/deals/${firstDeal.id}`) return Response.json(firstDeal);
          return new Response(null, { status: 404 });
        },
      },
    },
  });
  t.after(() => server.close());
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport });
  t.after(() => context.close());
  await context.addCookies([
    {
      name: "__Host-doctorcre_session",
      value: `example-${partner}`,
      url: server.origin.replace("http:", "https:"),
      secure: true,
    },
  ]);
  const page = await context.newPage();
  await page.goto(`${server.origin}/deals?mode=live`);
  await page.getByRole("status").filter({ hasText: "2 open deals · 1 parked" }).waitFor();
  return { page, reads };
}

for (const [partner, width, height] of [
  ["joe", 1280, 640],
  ["dell", 1440, 900],
] as const) {
  test(`the signed-in partner ${partner} can read the definition without changing the board count`, async (t) => {
    const { page, reads } = await openBoard(t, partner, { width, height });
    const trigger = page.getByRole("button", { name: "What counts?" });
    const dialog = page.getByRole("dialog", { name: "Open deals" });
    assert.deepEqual(reads, []);
    await trigger.waitFor({ timeout: 3000 });
    if (partner === "joe") {
      await trigger.focus();
      await page.keyboard.press("Enter");
    } else {
      await trigger.click();
    }
    await dialog.getByText(definition.definition, { exact: true }).waitFor();
    assert.deepEqual(reads, [partner]);
    assert.ok(await dialog.getByText(definition.scope_definitions.local_deals, { exact: true }).isVisible());
    assert.ok(
      await dialog
        .getByText("Version 2 · Approved definition · Effective Sat, Nov 28, 2026", { exact: true })
        .isVisible(),
    );
    const close = dialog.getByRole("button", { name: "Close" });
    assert.equal(await close.evaluate((button) => button === document.activeElement), true);

    const shots = "out/test-artifacts/deals-open-definition";
    await mkdir(shots, { recursive: true });
    await page.screenshot({ path: `${shots}/${width}x${height}.png` });
    if (partner === "joe") await page.keyboard.press("Escape");
    else await close.click();
    await dialog.waitFor({ state: "hidden" });
    assert.equal(await trigger.evaluate((button) => button === document.activeElement), true);
    const headline = (text: string) => page.getByRole("status").filter({ hasText: text });
    assert.ok(await headline("2 open deals · 1 parked").isVisible());
    await page.getByRole("button", { name: "Parked", exact: true }).click();
    assert.ok(await headline("2 open deals · 1 parked").isVisible());
    for (const [owner, count] of [
      ["Joe", 1],
      ["Dell", 0],
    ] as const) {
      await page.getByRole("button", { name: owner, exact: true }).click();
      assert.ok(await headline(`1 open deals · ${count} parked`).isVisible());
    }
  });
}

for (const disableRefresh of [false, true]) {
  test(
    disableRefresh
      ? "closing the offline definition with Refresh disabled focuses the Local Deals heading"
      : "closing the offline definition focuses the Local Deals heading",
    async (t) => {
      const { page } = await openBoard(t, "joe", { width: 1280, height: 640 });
      const trigger = page.getByRole("button", { name: "What counts?" });
      if (disableRefresh) {
        const refresh = page.getByRole("button", { name: "Refresh", exact: true });
        await refresh.evaluate((button) => button.setAttribute("disabled", ""));
        await expect(refresh).toBeDisabled();
      }
      await trigger.click();
      const dialog = page.getByRole("dialog", { name: "Open deals" });
      await dialog.getByText(definition.definition, { exact: true }).waitFor();

      await page.context().setOffline(true);
      await trigger.waitFor({ state: "hidden" });
      await page.keyboard.press("Escape");

      await dialog.waitFor({ state: "hidden" });
      await expect(page.getByRole("heading", { name: "Local Deals", level: 1 })).toBeFocused();
    },
  );
}

test("closing the definition after going forward to a deal focuses the deal heading", async (t) => {
  const { page } = await openBoard(t, "joe", { width: 1280, height: 640 });
  const trigger = page.getByRole("button", { name: "What counts?" });
  const dialog = page.getByRole("dialog", { name: "Open deals" });
  const dealHeading = page.getByRole("heading", { name: firstDeal.name, level: 1 });
  const detailRefresh = page.getByRole("button", { name: "Refresh deal", exact: true });

  await page.getByRole("button", { name: firstDeal.name, exact: true }).click();
  await detailRefresh.waitFor();
  await page.goBack();
  await trigger.click();
  await dialog.getByText(definition.definition, { exact: true }).waitFor();

  await page.goForward();
  await detailRefresh.waitFor();
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");

  await dialog.waitFor({ state: "hidden" });
  await expect(dealHeading).toBeFocused();
});

for (const [status, message] of [
  [503, "The Open deals definition is unavailable."],
  [204, "There is no approved Open deals definition yet."],
] as const) {
  test(`the definition panel explains a ${status} response and can retry`, async (t) => {
    let attempts = 0;
    const { page } = await openBoard(t, "joe", { width: 390, height: 844 }, () =>
      attempts++ === 0 ? new Response(null, { status }) : Response.json(definition),
    );
    const trigger = page.getByRole("button", { name: "What counts?" });
    await trigger.waitFor({ timeout: 3000 });
    assert.ok(((await trigger.boundingBox())?.height ?? 0) >= 44, "the link is a full-size touch target");
    await trigger.tap();
    const dialog = page.getByRole("dialog", { name: "Open deals" });
    assert.ok(((await dialog.getByRole("button", { name: "Close" }).boundingBox())?.height ?? 0) >= 44);
    await dialog.getByRole("status").getByText(message, { exact: true }).waitFor();
    await dialog.getByRole("button", { name: "Retry" }).click();
    await dialog.getByText(definition.definition, { exact: true }).waitFor();
    await page.keyboard.press("Escape");
    assert.ok(await page.getByRole("status").filter({ hasText: "2 open deals · 1 parked" }).isVisible());
  });
}
