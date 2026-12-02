import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import test, { type TestContext } from "node:test";
import type { Locator, Page } from "playwright";
import { appAssetSnapshot } from "../scripts/fixture-app-assets.mjs";
import { startWorkerFixture } from "../scripts/fixture-http.mjs";
import worker from "../src/worker.js";
import { chromium } from "./browser-harness.mjs";

const shots = process.env.CLIENT_PORTAL_SHOTS ?? "out/test-artifacts/deal-client-portal";
await mkdir(shots, { recursive: true });
const dealId = "00000000-0000-4000-8000-00000000d170";
const share = "https://share.example.test";
const site = `${share}/example-cedar`;
const grant = `${share}/example-cedar/?grant=00000000-0000-4000-8000-00000000d171`;
const marketId = "00000000-0000-4000-8000-00000000d173";
const closingMarketId = "00000000-0000-4000-8000-00000000d175";
const session = { actor: { slug: "joe" }, csrf_token: "synthetic-csrf" };

type PortalOptions = {
  width?: number;
  height?: number;
  theme?: "dark" | "light";
  url?: string | null;
  clientCopy?: boolean;
  fixture?: boolean;
  closed?: boolean;
  recordedMarket?: boolean;
};

const originalCopy = "Review <space needs>\n  Space per operatory: 100–120 sq ft per operatory\n";
const updatedCopy = "Review <space needs>\n  Space per operatory: 110–130 sq ft per operatory\n";
const staleMeasure = "Asking rent: 22 USD per sq ft per year";

async function openPortal(
  t: TestContext,
  {
    width = 1440,
    height = 772,
    theme = "dark",
    url = site,
    clientCopy = false,
    fixture = false,
    closed = false,
    recordedMarket = true,
  }: PortalOptions = {},
) {
  const server = await startWorkerFixture({
    assets: await appAssetSnapshot(),
    env: { CARR: { fetch: async () => Response.json(session) }, ENGINE_ROUTING: { get: async () => "on" } },
  });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width, height }, colorScheme: theme });
  await context.addInitScript((theme) => localStorage.setItem("dealroom-theme", theme), theme);
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: server.origin });
  await context.route(`${share}/**`, (route) =>
    route.fulfill({ contentType: "text/html", body: "<title>Example client site</title>" }),
  );
  const page = await context.newPage();
  await page.clock.setFixedTime(new Date("2026-11-25T17:00:00Z"));
  const grants: string[] = [];
  const snapshotPath = `/api/engine/deals/${dealId}/playbook-snapshots`;
  const snapshots = new Map<string, { content: string; approved: boolean }>();
  const approvals: string[] = [];
  let currentCopy = originalCopy;
  let workflowAvailable = clientCopy;
  let latestReleased: { snapshot_id: string; released_at: string; released_by: string } | null = null;
  const guidance = {
    item_id: "00000000-0000-4000-8000-00000000d174",
    version: 1,
    title: "Example vacancy",
    amount: "0.2",
    unit: "fraction",
    effective_on: "2026-08-25",
    last_checked_on: "2026-08-25",
    freshness: { stale: true, due_on: "2026-11-23" },
    conditions: [],
    sources: [{ id: "source", locator: "Example vacancy survey", observed_on: "2026-08-24" }],
  };
  const deal = {
    id: dealId,
    deal_id: dealId,
    name: "Example Cedar Dental Relocation",
    client_name: "Example Cedar Dental",
    client_id: "00000000-0000-4000-8000-00000000c170",
    phase: closed ? "closed" : "site_selection",
    ...(closed && { outcome: "won", closed_on: "2026-11-18" }),
    owner: "joe",
    seen: 4,
    kind: "lease",
    reason: "relocation",
    market: recordedMarket ? "Example City" : null,
    market_id: recordedMarket ? marketId : null,
    closing_market_id: closed ? closingMarketId : null,
    client_portal_url: url,
    next_deal_saves: true,
    next_actions: [],
    critical_dates: [],
    vendors: [],
    email_follow_ups: [],
    correspondence: [],
    documents: [],
    ...(clientCopy && {
      checklist: {
        schema_version: "deal-checklist.v1",
        template_state: "current",
        workflow: { id: "00000000-0000-4000-8000-00000000d172", version: 1, state: "current" },
        reference_guidance: [{ ...guidance, title: "Example metro vacancy" }],
        phases: [
          {
            id: "site_selection",
            items: [
              {
                id: "space-needs",
                label: "Review <space needs>",
                status: "not_recorded",
                position: 1,
                guidance: [guidance],
              },
            ],
          },
        ],
      },
    }),
  };
  const env = {
    GIT_SHA: "0".repeat(40),
    APP_ENV: "fixture",
    CLIENT_WEBSITE_ORIGIN: share,
    ENGINE_ROUTING: { get: async () => "on" },
    CARR: { fetch: async () => Response.json(session) },
    ENGINE: {
      fetch: async (request: Request) => {
        const path = new URL(request.url).pathname;
        if (request.method === "POST" && path === `/api/engine/deals/${dealId}/client-website/open`) {
          grants.push(path);
          return Response.json({ url: grant });
        }
        if (clientCopy && path.startsWith(snapshotPath)) {
          const [snapshotId = "", action] = path.slice(snapshotPath.length + 1).split("/");
          if (request.method === "POST") {
            const { idempotency_key } = await request.json();
            assert.match(idempotency_key, /^[0-9a-f-]{36}$/);
            assert.equal(request.headers.get("x-carr-csrf"), session.csrf_token);
            if (path === snapshotPath) {
              const snapshotId = crypto.randomUUID();
              snapshots.set(snapshotId, { content: currentCopy, approved: false });
              return Response.json({ snapshot_id: snapshotId, content: currentCopy }, { status: 201 });
            }
            const copy = snapshots.get(snapshotId);
            if (copy && action === "release") {
              approvals.push(snapshotId);
              if (!copy.approved && copy.content !== currentCopy)
                return Response.json({ error: "preview_changed" }, { status: 409 });
              if (!copy.approved) {
                latestReleased = { snapshot_id: snapshotId, released_at: "2026-11-25T17:00:00Z", released_by: "joe" };
                copy.approved = true;
              }
              return Response.json({ snapshot_id: snapshotId });
            }
          }
          const copy = snapshots.get(snapshotId);
          if (request.method === "GET" && copy?.approved)
            return new Response(copy.content, {
              headers: {
                "content-type": "text/plain; charset=utf-8",
                "content-disposition": 'attachment; filename="playbook.txt"',
              },
            });
        }
        if (path === `/api/engine/deals/${dealId}`)
          return Response.json({
            ...deal,
            ...(clientCopy && { client_copy: { latest_released: latestReleased } }),
            ...(!workflowAvailable && { checklist: null }),
          });
        if (
          path === `/api/engine/markets/${closed ? closingMarketId : marketId}/knowledge` &&
          new URL(request.url).searchParams.get("deal_id") === dealId
        )
          return Response.json({
            market: { id: closed ? closingMarketId : marketId, name: closed ? "Example Closing City" : "Example City" },
            deal_id: dealId,
            town: { city: "Example sealed town", retired_on: null },
            observations: [],
            rents: [],
            deals: [],
          });
        if (path === `/api/engine/deals/${dealId}/tours`) return Response.json({ tours: [], past_tours: [] });
        if (path === "/api/engine/deals")
          return Response.json({ schema_version: "local-deals-board.v2", actor: "joe", deals: [deal] });
        return Response.json({ error: "not_found" }, { status: 404 });
      },
    },
  };
  await page.route(/\/(mcp|api\/engine\/.*)$/, async (route) => {
    const request = route.request();
    const body = request.postData();
    const reply = await worker.fetch(
      new Request(request.url(), {
        method: request.method(),
        headers: await request.allHeaders(),
        ...(body === null ? {} : { body }),
      }),
      env,
    );
    await route.fulfill({
      status: reply.status,
      headers: Object.fromEntries(reply.headers),
      body: Buffer.from(await reply.arrayBuffer()),
    });
  });
  const mode = fixture ? "fixture" : "live";
  const id = fixture ? "00000000-0000-4000-8000-000000000101" : dealId;
  await page.goto(`${server.origin}/deals?mode=${mode}&deal=${id}`);
  await page.getByRole("tab", { name: "Client website" }).click();
  await page.waitForLoadState("networkidle");
  return {
    page,
    grants,
    approvals,
    loseWorkflow: () => {
      workflowAvailable = false;
    },
    changeSource: () => {
      currentCopy = updatedCopy;
    },
  };
}

test("the client website tab opens the client's site unlocked and copies the client's link", async (t) => {
  const { page, grants } = await openPortal(t);
  const portal = page.getByRole("region", { name: "Website for Example Cedar Dental" });
  await portal.waitFor();
  assert.equal(await page.getByText(/portal/i).count(), 0, "the partner view uses client website wording");
  const preview = portal.getByRole("button", { name: /share\.example\.test\/example-cedar/ });
  assert.ok(((await preview.boundingBox())?.height ?? 0) >= 200, "the preview link is large");

  const copy = portal.getByRole("button", { name: "Copy client link" });
  const openAsClient = portal.getByRole("button", { name: /^Open as client/ });
  const before = await openAsClient.boundingBox();
  await copy.click();
  await assert.doesNotReject(portal.getByRole("button", { name: "Copied" }).waitFor());
  assert.deepEqual(await openAsClient.boundingBox(), before, "Copied leaves Open as client in place");
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), site, "the copied link is the client's own");
  await portal.getByRole("button", { name: "Copy client link" }).waitFor({ timeout: 4000 });

  for (const control of [openAsClient, preview]) {
    const [tab] = await Promise.all([page.context().waitForEvent("page"), control.click()]);
    await tab.waitForURL(grant);
    await tab.close();
  }
  assert.equal(grants.length, 2, "each open asks the engine for its own one-use grant");
  assert.equal(await portal.locator("iframe").count(), 0, "the share site refuses framing, so nothing frames it");
});

test("a deal with no client website says so in one line", async (t) => {
  const { page } = await openPortal(t, { url: null });
  const panel = page.getByRole("tabpanel", { name: "Client website" });
  assert.equal((await panel.textContent())?.trim(), "No client website yet.");
});

for (const [width, height] of [
  [1440, 772],
  [1280, 640],
  [500, 900],
] as const) {
  for (const theme of ["dark", "light"] as const) {
    test(`the client website tab fits at ${width} in the ${theme} theme`, async (t) => {
      const { page } = await openPortal(t, { width, height, theme });
      const portal = page.getByRole("region", { name: "Website for Example Cedar Dental" });
      await portal.waitFor();
      for (const name of ["Copy client link", "Open as client", "share.example.test/example-cedar"]) {
        const bounds = await portal.getByRole("button", { name }).boundingBox();
        assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= width, `${name} fits the width`);
        assert.ok(bounds.y + bounds.height <= height, `${name} is on the first screen`);
      }
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      const preview = await portal.locator(".deal-client-portal-preview").boundingBox();
      assert.ok(preview && preview.height >= Math.min(height / 2, 360) - 1, "the preview link is large at every width");
      await page.screenshot({ path: `${shots}/dh-C6-site-${width}-${theme}.png` });
      if (width === 1440) {
        const empty = await openPortal(t, { width, height, theme, url: null });
        await empty.page.screenshot({ path: `${shots}/dh-C6-none-${width}-${theme}.png` });
      }
    });
  }
}

async function downloadBytes(page: Page, control: Locator) {
  const [file] = await Promise.all([page.waitForEvent("download"), control.click()]);
  assert.equal(file.suggestedFilename(), "playbook.txt");
  return readFile(await file.path());
}

test("a partner downloads the exact client copy after approval and can still download it during a new preview", async (t) => {
  const { page, approvals, changeSource } = await openPortal(t, { clientCopy: true, url: null });
  const copy = page.getByRole("region", { name: "Client copy", exact: true });
  const prepare = copy.getByRole("button", { name: "Prepare" });
  const approve = copy.getByRole("button", { name: "Approve" });
  const download = copy.getByRole("button", { name: "Download" });
  const preview = copy.getByLabel("Client copy preview");

  await prepare.click({ timeout: 4000 });
  await preview.waitFor();
  assert.equal(await preview.textContent(), originalCopy);
  assert.ok(!(await preview.textContent())?.includes(staleMeasure));
  assert.equal(await download.isVisible(), false);
  assert.deepEqual(approvals, []);

  await approve.click();
  const released = await downloadBytes(page, download);
  assert.deepEqual(released, Buffer.from(originalCopy));
  assert.equal(approvals.length, 1);

  changeSource();
  await prepare.click();
  await preview.filter({ hasText: "110–130 sq ft per operatory" }).waitFor();
  assert.equal(await preview.textContent(), updatedCopy);
  assert.deepEqual(await downloadBytes(page, download), released);
  assert.equal(approvals.length, 1, "preparing a new preview does not approve it");
  await page.screenshot({ path: `${shots}/client-copy-replacement-dark.png` });
});

test("a changed client copy shows a fresh preview and asks for approval again", async (t) => {
  const { page, approvals, changeSource } = await openPortal(t, { clientCopy: true, theme: "light", width: 500 });
  const copy = page.getByRole("region", { name: "Client copy", exact: true });
  const prepare = copy.getByRole("button", { name: "Prepare" });
  const approve = copy.getByRole("button", { name: "Approve" });
  const download = copy.getByRole("button", { name: "Download" });
  const preview = copy.getByLabel("Client copy preview");
  await prepare.click({ timeout: 4000 });
  await preview.waitFor();
  assert.equal(await preview.textContent(), originalCopy);

  changeSource();
  await approve.click();
  await copy
    .getByRole("status")
    .filter({ hasText: /changed.*review/i })
    .waitFor();
  await preview.filter({ hasText: "110–130 sq ft per operatory" }).waitFor();
  assert.equal(await preview.textContent(), updatedCopy);
  assert.equal(await download.isVisible(), false);
  assert.equal(approvals.length, 1, "the replacement still needs a partner's approval");
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await page.screenshot({ path: `${shots}/client-copy-changed-light.png` });

  await approve.click();
  await download.waitFor();
  assert.equal(approvals.length, 2);
  assert.notEqual(approvals[0], approvals[1]);
});

test("the synthetic deal can prepare, approve and download without an engine", async (t) => {
  const { page } = await openPortal(t, { fixture: true });
  const copy = page.getByRole("region", { name: "Client copy", exact: true });
  await copy.getByRole("button", { name: "Prepare" }).click();
  const preview = copy.getByLabel("Client copy preview");
  await preview.waitFor();
  const expected = "Example space estimate\n  Space per operatory: 100 sq ft per operatory\n";
  assert.equal(await preview.textContent(), expected);
  await copy.getByRole("button", { name: "Approve" }).click();
  const download = copy.getByRole("button", { name: "Download" });
  assert.deepEqual(await downloadBytes(page, download), Buffer.from(expected));
  await page.reload();
  await page.getByRole("tab", { name: "Client website" }).click();
  await download.waitFor({ timeout: 4000 });
  assert.deepEqual(await downloadBytes(page, download), Buffer.from(expected));
});

test("a fresh portal downloads the saved copy even without a current workflow", async (t) => {
  const { page, approvals, changeSource, loseWorkflow } = await openPortal(t, { clientCopy: true, url: null });
  const copy = page.getByRole("region", { name: "Client copy", exact: true });
  const prepare = copy.getByRole("button", { name: "Prepare" });
  const approve = copy.getByRole("button", { name: "Approve" });
  const download = copy.getByRole("button", { name: "Download approved copy" });
  const preview = copy.getByLabel("Client copy preview");
  const reopen = async () => {
    await page.reload();
    await page.getByRole("tab", { name: "Client website" }).click();
    await download.waitFor({ timeout: 4000 });
  };

  await prepare.click();
  await approve.click();
  const firstDownload = await downloadBytes(page, download);

  await reopen();
  assert.deepEqual(await downloadBytes(page, download), firstDownload);
  changeSource();
  await prepare.click();
  await preview.filter({ hasText: "110–130 sq ft per operatory" }).waitFor();
  assert.deepEqual(await downloadBytes(page, download), firstDownload);
  assert.equal(approvals.length, 1);

  loseWorkflow();
  await reopen();
  assert.equal(await prepare.count(), 0);
  assert.deepEqual(await downloadBytes(page, download), Buffer.from(originalCopy));
  const wrongDeal = "00000000-0000-4000-8000-00000000d175";
  assert.equal(
    await page.evaluate(
      async (path) => (await fetch(path)).status,
      `/api/engine/deals/${wrongDeal}/playbook-snapshots/${approvals[0]}`,
    ),
    404,
  );
});

test("the deal dialog labels stale attached guidance and references beside the dated evidence", async (t) => {
  const { page } = await openPortal(t, { clientCopy: true });
  await page.getByRole("tab", { name: "Overview" }).click();
  await page.getByRole("button", { name: "Review <space needs>" }).click();
  const dialog = page.getByRole("dialog", { name: "Review <space needs>" });
  await dialog.getByText("Workflow references", { exact: true }).click();
  for (const title of ["Example vacancy", "Example metro vacancy"]) {
    const article = dialog
      .getByRole("article")
      .filter({ has: page.getByRole("heading", { name: title, exact: true }) });
    await article.getByText("Stale · Review due Nov 23, 2026", { exact: true }).waitFor({ timeout: 4000 });
    await article.getByText("20%", { exact: true }).waitFor();
    await article.getByText("Effective Aug 25, 2026", { exact: true }).waitFor();
    await article.getByText("Last checked Aug 25, 2026", { exact: true }).waitFor();
    await article.getByText("Example vacancy survey", { exact: true }).waitFor();
    await article.getByText("Aug 24, 2026", { exact: true }).waitFor();
  }
});

for (const [name, closed, recordedMarket, expectedMarket] of [
  ["a deal without a sealed closing", false, true, marketId],
  ["a deal with a different sealed closing market", true, true, closingMarketId],
  ["a closed deal with only a sealed market", true, false, closingMarketId],
] as const) {
  test(`the market link for ${name} asks for that exact deal`, async (t) => {
    const { page } = await openPortal(t, { closed, recordedMarket });
    const market = page.getByRole("link", { name: closed ? "Closing market" : "Example City", exact: true });
    await market.waitFor({ timeout: 4000 });
    const read = page.waitForResponse((response) => response.url().includes("/knowledge?deal_id="));
    await market.click();
    const response = await read;
    const url = new URL(response.url());
    assert.equal(url.pathname, `/api/engine/markets/${expectedMarket}/knowledge`);
    assert.equal(url.searchParams.get("deal_id"), dealId);
    assert.equal(response.status(), 200);
    if (closed) await page.getByText(/Example sealed town/).waitFor();
  });
}
