import assert from "node:assert/strict";
import test from "node:test";
import { expect } from "@playwright/test";
import { appAssetSnapshot } from "../scripts/fixture-app-assets.mjs";
import { startWorkerFixture } from "../scripts/fixture-http.mjs";
import { chromium } from "./browser-harness.mjs";
import { directoryFixture } from "./fixtures/vendor-directory.synthetic.mjs";
import { FixtureHtmlRewriter } from "./fixtures/worker-html.ts";

Object.defineProperty(globalThis, "HTMLRewriter", { configurable: true, value: FixtureHtmlRewriter });

const CSRF = "synthetic-host-mount-csrf";
const DEAL_ID = "00000000-0000-4000-8000-00000000a101";
const STEP_ID = "00000000-0000-4000-8000-00000000a102";
const RECEIPT_ID = "00000000-0000-4000-8000-00000000a103";

function visitSnapshot(kind: "deal" | "vendor", id: string, changeId: string) {
  return {
    record_kind: kind,
    record_id: id,
    baseline: false,
    last_seen_change_id: "10",
    last_seen_at: "2026-11-28T14:00:00.000Z",
    baseline_established_at: "2026-11-20T14:00:00.000Z",
    snapshot_change_id: changeId,
    snapshot_receipt: `receipt-${kind}-${changeId}`,
    unseen_count: 1,
    has_more: false,
    changed_fields: ["owner_user_id"],
    changes: [
      {
        change_id: changeId,
        numeric_change_id: changeId,
        source_kind: "change",
        table_name: kind === "deal" ? "deal" : "party",
        action: "update",
        field: "owner_user_id",
        fields: ["owner_user_id"],
        summary: "Updated owner",
        prior_known: true,
        prior_value: "joe",
        new_known: true,
        new_value: "dell",
        changed_at: "2026-11-29T15:00:00.000Z",
        who: "dell",
        job: null,
        source: null,
        open_url: null,
      },
    ],
  };
}

function visitAck(kind: "deal" | "vendor", id: string, changeId: string) {
  return {
    ok: true,
    record_kind: kind,
    record_id: id,
    baseline_established: false,
    last_seen_change_id: changeId,
    last_seen_at: "2026-11-29T16:00:00.000Z",
    baseline_established_at: "2026-11-20T14:00:00.000Z",
    acknowledged_count: 1,
  };
}

test("Settings mounts contract-date reminder settings and saves with verified CSRF", async (t) => {
  const saves: { csrf: string | null; body: unknown }[] = [];
  let state = {
    offsets: {
      option_notice: [90, 60, 30],
      lease_end: [180, 90, 30],
      loi_expiry: [14, 7, 1],
      other: [14, 7],
    },
    delivery_time: "08:00",
    push_enabled: true,
    push_to_device: true,
    effective_from: "2026-11-29T12:00:00.000Z",
    base_version: 2,
  };

  const server = await startWorkerFixture({
    assets: await appAssetSnapshot(),
    env: {
      PARTNER_SIGN_IN: "engine",
      WORKSPACE_COMMAND_CENTER_READ_ENABLED: "true",
      PARTNER_APP: {
        async fetch(request: Request) {
          const { pathname } = new URL(request.url);
          if (pathname === "/auth/session") {
            return Response.json({ actor: { slug: "joe" }, csrf_token: CSRF });
          }
          if (pathname === "/api/engine/preferences") {
            return Response.json({
              preference: {
                version: 1,
                push_to_device: true,
                quiet_from: null,
                quiet_until: null,
                timezone: "America/Chicago",
              },
            });
          }
          if (pathname === "/api/engine/preferences/contract-date-warnings") {
            if (request.method === "GET") return Response.json(state);
            if (request.method === "POST") {
              const body: unknown = await request.json();
              saves.push({ csrf: request.headers.get("x-carr-csrf"), body });
              state = { ...state, delivery_time: "09:15", base_version: state.base_version + 1 };
              return Response.json({ ok: true, ...state });
            }
          }
          return Response.json({ error: "not_found" }, { status: 404 });
        },
      },
    },
  });
  t.after(() => server.close());

  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await page.goto(`${server.origin}/settings?mode=live`);

  const section = page.getByRole("region", { name: "Contract-date warnings" });
  await expect(section).toBeVisible();
  const timeInput = section.getByLabel("Delivery time (Central)");
  await expect(timeInput).toHaveValue("08:00");
  await timeInput.fill("09:15");
  await section.getByRole("button", { name: "Save warning settings" }).click();
  await expect(section.getByRole("status")).toContainText("Contract-date warning settings saved.");
  assert.equal(saves.length, 1);
  assert.equal(saves[0]?.csrf, CSRF);
});

test("Deal page mounts Since last visit on Overview and lazy-mounts Field history with restore reload", async (t) => {
  const visitCalls: string[] = [];
  let dealReads = 0;
  let dealName = "Example Oak Dental";
  let fieldHistoryReads = 0;
  const restorePosts: { csrf: string | null; body: unknown }[] = [];

  const server = await startWorkerFixture({
    assets: await appAssetSnapshot(),
    env: {
      PARTNER_SIGN_IN: "engine",
      ENGINE_ROUTING: { get: async () => "on" },
      PARTNER_APP: {
        async fetch(request: Request) {
          const { pathname } = new URL(request.url);
          if (pathname === "/auth/session") {
            return Response.json({ actor: { slug: "joe" }, csrf_token: CSRF });
          }
          const dealPayload = () => ({
            id: DEAL_ID,
            deal_id: DEAL_ID,
            name: dealName,
            client_name: "Example Oak Dental",
            client_id: "00000000-0000-4000-8000-00000000c201",
            phase: "site_selection",
            owner: "joe",
            seen: 12 + dealReads,
            kind: "lease",
            reason: "relocation",
            market: "Example City",
            next_deal_saves: true,
            next_actions: [],
            critical_dates: [],
            vendors: [],
            participants: [],
            documents: [],
            email_follow_ups: [],
            correspondence: [],
            thread: [],
          });
          if (pathname === "/api/engine/deals") {
            return Response.json({
              schema_version: "local-deals-board.v2",
              actor: "joe",
              deals: [dealPayload()],
            });
          }
          if (pathname === `/api/engine/deals/${DEAL_ID}`) {
            dealReads += 1;
            return Response.json(dealPayload());
          }
          if (pathname === `/api/engine/records/deal/${DEAL_ID}/visits`) {
            visitCalls.push(request.method);
            if (request.method === "GET") return Response.json(visitSnapshot("deal", DEAL_ID, "15"));
            if (request.method === "POST") return Response.json(visitAck("deal", DEAL_ID, "15"));
          }
          if (pathname === `/api/engine/deals/${DEAL_ID}/field-history`) {
            fieldHistoryReads += 1;
            return Response.json({
              deal_id: DEAL_ID,
              fields: [
                {
                  field: "name",
                  current_value: dealName,
                  current_version: dealName === "Example Oak Dental" ? 5 : 6,
                  history: [
                    {
                      source_kind: "change",
                      change_id: "14",
                      action: "update",
                      changed_at: "2026-11-28T15:00:00.000Z",
                      who: "Dell",
                      job: null,
                      source: { kind: "partner_edit" },
                      before: { known: true, value: "Example Cedar Dental" },
                      after: { known: true, value: "Example Oak Dental" },
                      restorable: true,
                    },
                  ],
                },
              ],
              recent_restores: [],
            });
          }
          if (pathname === `/api/engine/deals/${DEAL_ID}/field-restore`) {
            restorePosts.push({ csrf: request.headers.get("x-carr-csrf"), body: await request.json() });
            dealName = "Example Cedar Dental";
            return Response.json({
              receipt_id: RECEIPT_ID,
              deal_id: DEAL_ID,
              kind: "restore",
              source: "restore",
              change_id: 20,
              historical_source: { kind: "change", ref: "14" },
              actor: "joe",
              who: "Joe",
              restored_at: "2026-11-29T16:05:00.000Z",
              undo_expires_at: "2026-12-06T16:05:00.000Z",
              fields: [
                {
                  field: "name",
                  before: "Example Oak Dental",
                  after: "Example Cedar Dental",
                  before_version: 5,
                  after_version: 6,
                },
              ],
            });
          }
          return Response.json({ error: "not_found" }, { status: 404 });
        },
      },
    },
  });
  t.after(() => server.close());

  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.goto(`${server.origin}/deals?deal=${DEAL_ID}&mode=live`);

  const visitBanner = page.locator("#dealSinceLastVisit .since-last-visit");
  await expect(visitBanner).toBeVisible();
  await expect(visitBanner).toContainText("Since your last visit");
  await expect(visitBanner).toContainText("1 change");
  await expect.poll(() => visitCalls).toEqual(["GET", "POST"]);

  assert.equal(fieldHistoryReads, 0, "Field history stays lazy until opened");
  await page.locator("#dealFieldHistoryDetails > summary").click();
  const historyRegion = page.getByRole("region", { name: "Deal field history" });
  await expect(historyRegion).toBeVisible();
  await expect.poll(() => fieldHistoryReads).toBe(1);

  const readsBeforeRestore = dealReads;
  await historyRegion.getByRole("button", { name: "Restore Example Cedar Dental" }).click();
  await historyRegion.getByRole("button", { name: /Review restore/i }).click();
  await historyRegion.getByRole("button", { name: /Confirm restore/i }).click();
  await expect(historyRegion.getByText("Restored 1 field.")).toBeVisible();
  assert.equal(restorePosts.length, 1);
  assert.equal(restorePosts[0]?.csrf, CSRF);
  await expect.poll(() => dealReads).toBeGreaterThan(readsBeforeRestore);
});

test("Calendar List and Vendors side panels defer Since last visit until visible (Q08)", async (t) => {
  const vendorId = "00000000-0000-4000-8000-000000000001";
  const dealVisitCalls: string[] = [];
  const vendorVisitCalls: string[] = [];

  const server = await startWorkerFixture({
    assets: await appAssetSnapshot(),
    env: {
      PARTNER_SIGN_IN: "engine",
      WORKSPACE_COMMAND_CENTER_READ_ENABLED: "true",
      ENGINE_ROUTING: { get: async () => "on" },
      PARTNER_APP: {
        async fetch(request: Request) {
          const url = new URL(request.url);
          if (url.pathname === "/auth/session") {
            return Response.json({ actor: { slug: "joe" }, csrf_token: CSRF });
          }
          if (url.pathname === "/api/engine/calendar/list") {
            const item = {
              id: STEP_ID,
              source_kind: "next_step",
              owner: "joe",
              title: "Confirm signage dimensions",
              instruction: "Check sign dimensions with landlord",
              due_on: "2026-12-03",
              hold_until: null,
              record_id: DEAL_ID,
              record_kind: "deal",
              record_label: "Example Oak Dental",
              group_key: "2026-12-03",
              group_label: "Thu, Dec 3",
              beside: `deal:${DEAL_ID}`,
              beside_source: `next_step:${STEP_ID}`,
              open_url: `/deals?deal=${DEAL_ID}`,
            };
            return Response.json({
              schema_version: "calendar-list.v1",
              as_of: "2026-12-01",
              items: [item],
              next_cursor: null,
            });
          }
          if (url.pathname === `/api/engine/records/deal/${DEAL_ID}/visits`) {
            dealVisitCalls.push(request.method);
            return Response.json(
              request.method === "GET" ? visitSnapshot("deal", DEAL_ID, "21") : visitAck("deal", DEAL_ID, "21"),
            );
          }
          if (url.pathname === "/api/engine/vendors" || url.pathname === `/api/engine/vendors/${vendorId}`) {
            return Response.json(
              directoryFixture(request.url.replace("/api/engine/vendors", "/api/v1/business/vendors")),
            );
          }
          if (url.pathname === `/api/engine/records/vendor/${vendorId}/visits`) {
            vendorVisitCalls.push(request.method);
            return Response.json(
              request.method === "GET" ? visitSnapshot("vendor", vendorId, "31") : visitAck("vendor", vendorId, "31"),
            );
          }
          return Response.json({ error: "not_found" }, { status: 404 });
        },
      },
    },
  });
  t.after(() => server.close());

  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });

  await page.goto(`${server.origin}/calendar?view=list&mode=live`);
  await expect(page.getByRole("button", { name: /Confirm signage dimensions/ })).toBeVisible();
  assert.deepEqual(dealVisitCalls, [], "Closed Calendar List side panel must not fetch or ack visits");

  await page.getByRole("button", { name: /Confirm signage dimensions/ }).click();
  const calVisit = page.locator("#calListRecord .since-last-visit");
  await expect(calVisit).toBeVisible();
  await expect(calVisit).toContainText("1 change");
  await expect.poll(() => dealVisitCalls).toEqual(["GET", "POST"]);
  await page.locator("#calListRecord").getByRole("button", { name: "Close record" }).click();
  await expect(page.locator("#calListRecord")).toBeHidden();

  await page.goto(`${server.origin}/vendors?all=true&mode=live`);
  await expect(page.locator(".record-row").first()).toBeVisible();
  assert.deepEqual(vendorVisitCalls, [], "Hidden Vendors record panel must not fetch or ack visits");

  await page.locator(".record-row").first().click();
  const vendorVisit = page.locator("#recordSinceLastVisit .since-last-visit");
  await expect(vendorVisit).toBeVisible();
  await expect(vendorVisit).toContainText("1 change");
  await expect.poll(() => vendorVisitCalls).toEqual(["GET", "POST"]);
  await page.locator("#recordClose").click();
  await expect(page.locator("#recordPanel")).toBeHidden();
});
