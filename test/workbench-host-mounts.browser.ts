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

test("Deal Field History resolves UUID owner_user_id and market_id labels and Overview highlights changed fields", async (t) => {
  const joeId = "00000000-0000-4000-8000-00000000b101";
  const dellId = "00000000-0000-4000-8000-00000000b102";
  const currentMarketId = "00000000-0000-4000-8000-00000000b201";
  const priorMarketId = "00000000-0000-4000-8000-00000000b202";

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
          const dealPayload = {
            id: DEAL_ID,
            deal_id: DEAL_ID,
            name: "Example Oak Dental",
            client_name: "Example Oak Dental",
            client_id: "00000000-0000-4000-8000-00000000c201",
            phase: "site_selection",
            owner: "joe",
            seen: 15,
            kind: "lease",
            reason: "relocation",
            market: "Example North Metro",
            market_id: currentMarketId,
            next_deal_saves: true,
            next_actions: [],
            critical_dates: [],
            vendors: [],
            participants: [],
            documents: [],
            email_follow_ups: [],
            correspondence: [],
            thread: [],
          };
          if (pathname === "/api/engine/deals") {
            return Response.json({
              schema_version: "local-deals-board.v2",
              actor: "joe",
              deals: [dealPayload],
            });
          }
          if (pathname === `/api/engine/deals/${DEAL_ID}`) {
            return Response.json(dealPayload);
          }
          if (pathname === "/api/engine/deals/step-owners") {
            return Response.json([
              { owner_party_id: dellId, slug: "dell", label: "Dell" },
              { owner_party_id: joeId, slug: "joe", label: "Joe" },
            ]);
          }
          if (pathname === "/api/engine/markets") {
            return Response.json([
              { market_id: currentMarketId, name: "Example North Metro" },
              { market_id: priorMarketId, name: "Example South Metro" },
            ]);
          }
          if (pathname === `/api/engine/records/deal/${DEAL_ID}/visits`) {
            return Response.json(
              request.method === "GET" ? visitSnapshot("deal", DEAL_ID, "15") : visitAck("deal", DEAL_ID, "15"),
            );
          }
          if (pathname === `/api/engine/deals/${DEAL_ID}/field-history`) {
            return Response.json({
              deal_id: DEAL_ID,
              fields: [
                {
                  field: "owner_user_id",
                  current_value: joeId,
                  current_version: 5,
                  history: [
                    {
                      source_kind: "change",
                      change_id: "14",
                      action: "update",
                      changed_at: "2026-11-28T15:00:00.000Z",
                      who: "Dell",
                      job: null,
                      source: { kind: "partner_edit" },
                      before: { known: true, value: dellId },
                      after: { known: true, value: joeId },
                      restorable: true,
                    },
                  ],
                },
                {
                  field: "market_id",
                  current_value: currentMarketId,
                  current_version: 4,
                  history: [
                    {
                      source_kind: "change",
                      change_id: "13",
                      action: "update",
                      changed_at: "2026-11-27T15:00:00.000Z",
                      who: "Joe",
                      job: null,
                      source: { kind: "partner_edit" },
                      before: { known: true, value: priorMarketId },
                      after: { known: true, value: currentMarketId },
                      restorable: true,
                    },
                  ],
                },
              ],
              recent_restores: [],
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

  await expect(
    page.locator('#recordPanel [data-slv-field="owner_user_id"][data-since-last-visit-changed]').first(),
  ).toBeVisible();

  await page.locator("#dealFieldHistoryDetails > summary").click();
  const historyRegion = page.getByRole("region", { name: "Deal field history" });
  await expect(historyRegion).toBeVisible();
  await expect(historyRegion).toContainText("Joe");
  await expect(historyRegion).toContainText("Dell");
  await expect(historyRegion).toContainText("Example North Metro");
  await expect(historyRegion).toContainText("Example South Metro");
  assert.equal(
    (await historyRegion.textContent())?.includes("Partner ("),
    false,
    "Must never render raw Partner UUID prefix",
  );
  assert.equal(
    (await historyRegion.textContent())?.includes("Market ("),
    false,
    "Must never render raw Market UUID prefix",
  );
});

test("Deal Documents mounts Clause comments viewer, preserves session on 403 AUTHORIZATION_REFUSED, and opens deep links", async (t) => {
  const docId = "00000000-0000-4000-8000-00000000d101";
  const extractionId = "00000000-0000-4000-8000-00000000d102";
  const existingCommentId = "00000000-0000-4000-8000-00000000d103";
  const createdCommentId = "00000000-0000-4000-8000-00000000d104";
  const dellUserId = "00000000-0000-4000-8000-00000000d105";
  const joeUserId = "00000000-0000-4000-8000-00000000d106";
  const contentHash = "a".repeat(64);
  const pages = [
    "Tenant shall pay base rent of $38.00 per rentable square foot.",
    "Section 4.2 Renewal option gives Tenant two five-year renewal terms.",
  ];
  const textQueries: string[] = [];
  const comments: Record<string, unknown>[] = [
    {
      id: existingCommentId,
      revision: 1,
      deal_id: DEAL_ID,
      document_id: docId,
      extraction_id: extractionId,
      content_hash: contentHash,
      page: 1,
      start: 0,
      end: 29,
      quote: "Tenant shall pay base rent of",
      comment: "Confirm base rent step-up.",
      author_user_id: dellUserId,
      author_slug: "dell",
      author_label: "Dell",
      can_edit: true,
      can_delete: false,
      created_at: "2026-11-28T10:00:00.000Z",
      updated_at: "2026-11-28T10:00:00.000Z",
      open_text_href: `/deals?deal=${DEAL_ID}&document=${docId}&extraction=${extractionId}&page=1`,
      available: true,
    },
  ];
  let editAttempts = 0;

  const server = await startWorkerFixture({
    assets: await appAssetSnapshot(),
    env: {
      PARTNER_SIGN_IN: "engine",
      ENGINE_ROUTING: { get: async () => "on" },
      PARTNER_APP: {
        async fetch(request: Request) {
          const url = new URL(request.url);
          const { pathname } = url;
          if (pathname === "/auth/session") {
            return Response.json({ actor: { slug: "joe" }, csrf_token: CSRF });
          }
          const dealPayload = {
            id: DEAL_ID,
            deal_id: DEAL_ID,
            name: "Example Oak Dental",
            client_name: "Example Oak Dental",
            client_id: "00000000-0000-4000-8000-00000000c201",
            phase: "legal",
            owner: "joe",
            seen: 20,
            kind: "lease",
            reason: "relocation",
            market: "Example City",
            next_deal_saves: true,
            next_actions: [],
            critical_dates: [],
            vendors: [],
            participants: [],
            documents: [
              { id: docId, name: "Synthetic Lease.pdf", version: 1, prepared_at: "2026-11-28T09:00:00.000Z" },
            ],
            email_follow_ups: [],
            correspondence: [],
            thread: [],
          };
          if (pathname === "/api/engine/deals") {
            return Response.json({ schema_version: "local-deals-board.v2", actor: "joe", deals: [dealPayload] });
          }
          if (pathname === `/api/engine/deals/${DEAL_ID}`) {
            return Response.json(dealPayload);
          }
          if (pathname === `/api/engine/records/deal/${DEAL_ID}/visits`) {
            return Response.json(
              request.method === "GET" ? visitSnapshot("deal", DEAL_ID, "20") : visitAck("deal", DEAL_ID, "20"),
            );
          }
          if (pathname === `/api/engine/deals/${DEAL_ID}/documents/${docId}/text`) {
            textQueries.push(url.search);
            return Response.json({
              document_id: docId,
              content_hash: contentHash,
              extraction_id: extractionId,
              pages,
            });
          }
          if (pathname === `/api/engine/deals/${DEAL_ID}/documents/${docId}/comments`) {
            if (request.method === "GET") {
              return Response.json({
                deal_id: DEAL_ID,
                document_id: docId,
                content_hash: contentHash,
                comments,
                suggested_recipients: [],
              });
            }
            if (request.method === "POST") {
              assert.equal(request.headers.get("x-carr-csrf"), CSRF);
              const raw: unknown = await request.json();
              assert.ok(typeof raw === "object" && raw !== null);
              const pageNum = "page" in raw && typeof raw.page === "number" ? raw.page : 1;
              const start = "start" in raw && typeof raw.start === "number" ? raw.start : 0;
              const end = "end" in raw && typeof raw.end === "number" ? raw.end : 1;
              const quote = "quote" in raw && typeof raw.quote === "string" ? raw.quote : "";
              const commentText = "comment" in raw && typeof raw.comment === "string" ? raw.comment : "";
              const created = {
                id: createdCommentId,
                revision: 1,
                deal_id: DEAL_ID,
                document_id: docId,
                extraction_id: extractionId,
                content_hash: contentHash,
                page: pageNum,
                start,
                end,
                quote,
                comment: commentText,
                author_user_id: joeUserId,
                author_slug: "joe",
                author_label: "Joe",
                can_edit: true,
                can_delete: true,
                created_at: "2026-11-29T10:00:00.000Z",
                updated_at: "2026-11-29T10:00:00.000Z",
                open_text_href: `/deals?deal=${DEAL_ID}&document=${docId}&extraction=${extractionId}&page=${pageNum}`,
                available: true,
              };
              comments.push(created);
              return Response.json(created, { status: 201 });
            }
          }
          if (pathname === `/api/engine/deals/${DEAL_ID}/documents/${docId}/comments/${existingCommentId}/edit`) {
            editAttempts += 1;
            return Response.json({ error: "AUTHORIZATION_REFUSED" }, { status: 403 });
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

  await page.getByRole("tab", { name: "Documents", exact: true }).click();
  await page.getByRole("button", { name: "Open text for Synthetic Lease.pdf, Version 1" }).click();

  const dialog = page.getByRole("dialog", { name: "Synthetic Lease.pdf" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText("Confirm base rent step-up.")).toBeVisible();
  assert.equal(textQueries[0], "?include_extraction=true");

  // Highlight a clause on page 1 and add a new comment.
  await dialog.locator("[data-clause-page-text]").evaluate((node) => {
    const textNode = node.firstChild;
    if (!textNode) throw new Error("Missing page text node");
    const range = document.createRange();
    range.setStart(textNode, 30);
    range.setEnd(textNode, 56);
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(range);
    node.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
  });
  await dialog.getByLabel("Comment on selected clause").fill("Ask landlord to cap rent.");
  await dialog.getByRole("button", { name: "Add to comments" }).click();
  await expect(dialog.getByText("Ask landlord to cap rent.")).toBeVisible();

  // Trigger a non-author 403 AUTHORIZATION_REFUSED edit and confirm the session stays alive.
  const firstComment = dialog.locator("li.clause-comment-card").first();
  await firstComment.getByRole("button", { name: "Edit", exact: true }).click();
  await firstComment.getByRole("textbox", { name: "Edit comment" }).fill("Attempted non-author edit");
  await firstComment.getByRole("button", { name: "Save edit" }).click();
  await expect(dialog.getByText("Only the comment author can change or delete this comment.")).toBeVisible();
  assert.equal(editAttempts, 1);
  await expect(dialog).toBeVisible();
  assert.equal(new URL(page.url()).pathname, "/deals");

  await dialog.getByRole("button", { name: "Close document text" }).click();
  await expect(dialog).toBeHidden();

  // Deep-link directly to extraction + page 2.
  await page.goto(
    `${server.origin}/deals?deal=${DEAL_ID}&document=${docId}&extraction=${extractionId}&page=2&mode=live`,
  );
  const deepDialog = page.getByRole("dialog", { name: "Synthetic Lease.pdf" });
  await expect(deepDialog).toBeVisible();
  await expect(deepDialog.locator("[data-clause-page-text]")).toContainText("Section 4.2 Renewal option");
  assert.equal(textQueries.at(-1), `?extraction_id=${extractionId}`);
});

test("Deal Offer Rounds resolves property labels, mounts late-arriving offers, and saves counteroffer deal note", async (t) => {
  const propId = "00000000-0000-4000-8000-00000000e101";
  const offerId = "00000000-0000-4000-8000-00000000e102";
  const docId = "00000000-0000-4000-8000-00000000e103";
  let includeOffers = false;
  const savedNotes: { csrf: string | null; body: unknown }[] = [];

  const sampleOffer = {
    id: offerId,
    deal_id: DEAL_ID,
    property_id: propId,
    round: 1,
    answers_round: null,
    from_party_id: "00000000-0000-4000-8000-00000000e104",
    from_party_name: "Example Landlord Rep",
    from_role: "landlord_rep",
    from_role_label: "Landlord rep",
    offered_at: "2026-11-25T16:00:00.000Z",
    expires_on: "2026-12-10",
    status: "open",
    rent_per_sf_yr: 42,
    nnn_per_sf_yr: 12,
    term_months: 120,
    ti_per_sf: 50,
    free_rent_months: 4,
    escalation_pct: 3,
    commencement_on: null,
    commencement_days_after_delivery: 120,
    other_terms: null,
    submarket_condition: "balanced",
    documents: [{ document_id: docId, version: 1 }],
    claims: [],
  };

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
          const dealPayload = {
            id: DEAL_ID,
            deal_id: DEAL_ID,
            name: "Example Oak Dental",
            client_name: "Example Oak Dental",
            client_id: "00000000-0000-4000-8000-00000000c201",
            phase: "negotiation",
            owner: "joe",
            seen: 25,
            kind: "lease",
            reason: "relocation",
            market: "Example City",
            next_deal_saves: true,
            properties: [{ id: propId, name: "Oak Ridge Medical Plaza", address: "100 Example Way" }],
            offers: includeOffers ? [sampleOffer] : [],
            next_actions: [],
            critical_dates: [],
            vendors: [],
            participants: [],
            documents: [{ id: docId, name: "Round 1 LOI.pdf", version: 1 }],
            email_follow_ups: [],
            correspondence: [],
            thread: [],
          };
          if (pathname === "/api/engine/deals") {
            return Response.json({ schema_version: "local-deals-board.v2", actor: "joe", deals: [dealPayload] });
          }
          if (pathname === `/api/engine/deals/${DEAL_ID}`) {
            return Response.json(dealPayload);
          }
          if (pathname === `/api/engine/records/deal/${DEAL_ID}/visits`) {
            return Response.json(
              request.method === "GET" ? visitSnapshot("deal", DEAL_ID, "25") : visitAck("deal", DEAL_ID, "25"),
            );
          }
          if (pathname === "/api/engine/activities" && request.method === "POST") {
            const body = await request.json();
            savedNotes.push({ csrf: request.headers.get("x-carr-csrf"), body });
            return Response.json({
              ok: true,
              activity_id: "00000000-0000-4000-8000-00000000e109",
              change_id: 26,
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

  await page.getByRole("tab", { name: "Documents", exact: true }).click();
  // Offers arrive on a subsequent refresh.
  includeOffers = true;
  await page.locator("[data-refresh-detail]").click();

  const offersSection = page.getByRole("region", { name: "Filed offer rounds" });
  await expect(offersSection).toBeVisible();
  await expect(offersSection.getByRole("heading", { name: "Oak Ridge Medical Plaza" })).toBeVisible();

  await offersSection.getByRole("button", { name: "Try terms from Round 1" }).click();
  await offersSection.getByLabel("Base rent ($/SF/yr)").fill("39");
  await offersSection.getByRole("button", { name: "Save as deal note" }).click();
  await expect(offersSection.getByRole("status")).toContainText("Saved proposed counteroffer as a deal note.");
  assert.equal(savedNotes.length, 1);
  assert.equal(savedNotes[0]?.csrf, CSRF);
});
