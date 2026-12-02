import assert from "node:assert/strict";
import test from "node:test";
import { expect } from "@playwright/test";
import type { Page } from "playwright";
import { invoiceTrackerFixture } from "../js/invoice-tracker-fixture.js";
import { relationshipNetworkFixture } from "../js/relationship-network-fixture.js";
import { appAssetSnapshot } from "../scripts/fixture-app-assets.mjs";
import { startWorkerFixture } from "../scripts/fixture-http.mjs";
import { chromium } from "./browser-harness.mjs";
import searchFixture from "./fixtures/search-synthetic.json" with { type: "json" };
import { detail, emptyQuietFollowUps, workspace } from "./leads-workspace-fixture.mjs";

const session = { actor: { slug: "joe" }, csrf_token: "synthetic-session" };
const oldName = "Example Original Practice";
const confirmedName = "Example Confirmed Practice";
const newName = "Example Updated Practice";
const stepDay = "2026-10-20";
const stepId = "demo-step";

const calendarPayload = (name: string, dueOn = stepDay, version = 0) => ({
  schema_version: "calendar-critical-dates.v1",
  critical_dates: [],
  next_steps: [
    {
      id: stepId,
      what: name,
      owner: "joe",
      record_kind: "deal",
      record_id: "demo-deal",
      record_label: "Example lease",
      due_on: dueOn,
      display_on: dueOn,
      days_late: 0,
      open_url: "/deals?deal=demo-deal",
      movable: true,
      change_id: version,
    },
  ],
});

type Surface = {
  path: string;
  topic: string;
  endpoint: string;
  tool?: string;
  payload: (name: string) => object;
};

const surfaces: Record<string, Surface> = {
  Calendar: {
    path: "/calendar?view=day&d=2026-10-20",
    topic: "critical_date",
    endpoint: "/api/engine/calendar/critical-dates",
    payload: calendarPayload,
  },
  Search: {
    path: "/search?q=Example",
    topic: "deal",
    endpoint: "/mcp",
    tool: "find",
    payload: (name) => {
      const payload = searchFixture.captures[0]?.payload;
      const party = payload?.parties[0];
      assert.ok(party);
      return { ...payload, parties: [{ ...party, name }] };
    },
  },
  Leads: {
    path: "/leads",
    topic: "lead",
    endpoint: "/mcp",
    tool: "lead-board",
    payload: (name) => {
      const board = workspace();
      const lead = board.leads[0];
      assert.ok(lead);
      return { ...board, leads: [{ ...lead, doctor_name: name }] };
    },
  },
  Relationships: {
    path: "/relationships",
    topic: "introduction",
    endpoint: "/api/v1/business/relationships",
    payload: (name) => {
      const network = relationshipNetworkFixture("2026-10-20T15:00:00Z");
      const node = network.nodes[0];
      assert.ok(node);
      return { ...network, nodes: [{ ...node, name }, ...network.nodes.slice(1)] };
    },
  },
  Invoices: {
    path: "/invoices",
    topic: "commission_payment",
    endpoint: "/mcp",
    tool: "read-invoice-tracker",
    payload: (name) => {
      const tracker = invoiceTrackerFixture("2026-10-20");
      const entry = tracker.entries[0];
      assert.ok(entry);
      return { ...tracker, entries: [{ ...entry, name }] };
    },
  },
};

async function liveTab(page: Page) {
  await page.clock.install({ time: new Date("2026-10-20T15:00:00Z") });
  await page.addInitScript(() => {
    class FixtureSocket {
      readyState = 1;
      onmessage?: (event: MessageEvent<string>) => void;
      onclose?: () => void;

      constructor() {
        document.documentElement.dataset.fixtureSocket = "connected";
        window.addEventListener("fixture-live-frame", (event) => {
          if (this.readyState === 1 && event instanceof CustomEvent) {
            this.onmessage?.(new MessageEvent("message", { data: JSON.stringify(event.detail) }));
          }
        });
      }

      close() {
        this.readyState = 3;
        this.onclose?.();
      }
    }
    Object.defineProperty(window, "WebSocket", { value: FixtureSocket });
  });
}

async function frame(page: Page, detail: object) {
  await page.evaluate(
    (value) => window.dispatchEvent(new CustomEvent("fixture-live-frame", { detail: value })),
    detail,
  );
}

const hello = { type: "hello", epoch: "demo", seq: 0 };
const notice = (topic: string, seq: number) => ({ type: "notice", seq, topic, id: "demo-record", version: seq });
const mcp = (id: unknown, body: unknown) => ({
  jsonrpc: "2.0",
  id,
  result: { content: [{ type: "text", text: JSON.stringify(body) }] },
});

test("signed-in pages reread their own records on live notices", async (t) => {
  const server = await startWorkerFixture({
    assets: await appAssetSnapshot(),
    env: {
      PARTNER_SIGN_IN: "engine",
      WORKSPACE_COMMAND_CENTER_READ_ENABLED: "true",
      PARTNER_APP: {
        async fetch() {
          return Response.json(session);
        },
      },
    },
  });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());

  for (const [label, surface] of Object.entries(surfaces)) {
    await t.test(label, async (t) => {
      const page = await browser.newPage();
      t.after(() => page.close());
      await liveTab(page);
      await page.addInitScript(
        ({ endpoint, tool }) => {
          const realFetch = window.fetch;
          window.fetch = (input, init) => {
            const path = new URL(input instanceof Request ? input.url : input, location.href).pathname;
            if (
              path === endpoint &&
              (!tool || (typeof init?.body === "string" && JSON.parse(init.body).params?.name === tool))
            ) {
              const data = document.documentElement.dataset;
              data.fixtureReads = String(Number(data.fixtureReads ?? "0") + 1);
            }
            return realFetch(input, init);
          };
        },
        { endpoint: surface.endpoint, tool: surface.tool },
      );
      let name = oldName;
      let payloadOverride: object | undefined;
      let holdCalendarRead: (() => Promise<void>) | undefined;
      await page.route(/\/(mcp|api\/engine\/.*|api\/v1\/business\/relationships)(\?|$)/, async (route) => {
        const request = route.request();
        const { pathname } = new URL(request.url());
        const rpc = pathname === "/mcp" ? request.postDataJSON() : null;
        if (pathname === surface.endpoint && (!surface.tool || rpc?.params?.name === surface.tool)) {
          const payload = payloadOverride ?? surface.payload(name);
          if (holdCalendarRead) await holdCalendarRead();
          return route.fulfill({ json: rpc ? mcp(rpc.id, payload) : payload });
        }
        if (pathname === "/api/engine/calendar/meetings") {
          return route.fulfill({
            json: { schema_version: "calendar-meetings.v1", meetings: [], tours: { state: "ready", items: [] } },
          });
        }
        return route.fulfill({
          json: rpc ? mcp(rpc.id, rpc.params.name === "quiet-follow-ups" ? emptyQuietFollowUps() : {}) : {},
        });
      });
      const url = new URL(surface.path, server.origin);
      url.searchParams.set("mode", "live");
      await page.goto(url.href);
      await expect(page.getByText(oldName, { exact: true }).first()).toBeVisible();
      await expect(page.locator("html")).toHaveAttribute("data-fixture-socket", "connected");
      name = confirmedName;
      await frame(page, hello);
      await expect(page.getByText(confirmedName, { exact: true }).first()).toBeVisible({ timeout: 2_000 });
      const reads = () => page.locator("html").getAttribute("data-fixture-reads");
      assert.equal(await reads(), "2");
      await frame(page, notice("doc_turn", 1));
      assert.equal(await reads(), "2", "an unrelated notice leaves the page's records alone");
      name = newName;
      if (label === "Calendar") {
        const manualName = "Example Manually Refreshed Practice";
        const { promise, resolve } = Promise.withResolvers<void>();
        holdCalendarRead = () => promise;
        try {
          const requested = page.waitForRequest((request) => new URL(request.url()).pathname === surface.endpoint);
          await frame(page, notice(surface.topic, 2));
          await requested;
          const refresh = page.getByRole("button", { name: "Refresh Calendar" });
          await refresh.click();
          await refresh.click();
          assert.equal(await reads(), "3", "Refresh Calendar waits for the live read");
          name = manualName;
        } finally {
          holdCalendarRead = undefined;
          resolve();
        }
        await expect(page.getByText(manualName, { exact: true }).first()).toBeVisible();
        assert.equal(await reads(), "4", "two clicks request one follow-up read");

        await t.test("confirms a moved step when its notice overlaps the save readback", async () => {
          const destination = "2026-10-21";
          await page.route(`**/api/engine/next-steps/${stepId}/changes`, (route) => {
            assert.equal(route.request().postDataJSON().due_on, destination);
            payloadOverride = calendarPayload(manualName, destination, 1);
            return route.fulfill({ json: { next_step_id: stepId, change_id: 1 } });
          });
          await page.getByRole("button", { name: "Week", exact: true }).click();
          await page
            .locator("#calGrid")
            .getByRole("button", { name: new RegExp(manualName) })
            .click();
          await page.getByRole("button", { name: "Move step", exact: true }).click();
          const editor = page.getByRole("dialog", { name: "Move step" });
          await editor.getByLabel("Due date").fill(destination);

          const readback = Promise.withResolvers<void>();
          const trailing = Promise.withResolvers<void>();
          let saveReads = 0;
          holdCalendarRead = () => (++saveReads === 1 ? readback.promise : trailing.promise);
          try {
            const requested = page.waitForRequest((request) => new URL(request.url()).pathname === surface.endpoint);
            await editor.getByRole("button", { name: "Save date" }).click();
            await requested;
            await frame(page, notice("next_step", 3));
            readback.resolve();
            await expect(editor).toBeHidden();
            await expect(page.locator("#calStepStatus")).toHaveText("Moved next step to Wed, Oct 21, 2026.", {
              timeout: 2_000,
            });
          } finally {
            holdCalendarRead = undefined;
            readback.resolve();
            trailing.resolve();
          }
          await expect(
            page.locator(`#calGrid [data-day="${destination}"] .cal-chip`).filter({ hasText: manualName }),
          ).toHaveCount(1);
        });
        return;
      }
      if (label === "Search") {
        const result = page.getByRole("link", { name: confirmedName, exact: true });
        await result.focus();
        await expect(result).toBeFocused();
      }
      await frame(page, notice(surface.topic, 2));
      await expect(page.getByText(newName, { exact: true }).first()).toBeVisible({ timeout: 2_000 });
      if (label === "Search") {
        await expect(page.getByRole("link", { name: newName, exact: true })).toBeFocused();
      }
      assert.equal(await reads(), "3");

      if (label === "Search") {
        await t.test("keeps focus when the same party moves from Organizations to Clients", async () => {
          const party = {
            id: "demo-party",
            name: "Example Group",
            kind: "company",
            city: null,
            lead_id: null,
            deals: [],
          };
          const results = (roles: string[]) => ({
            schema_version: "search.v1",
            parties: [{ ...party, roles }],
            deals: [],
          });

          payloadOverride = results([]);
          await frame(page, notice("party", 3));
          const organization = page
            .getByRole("region", { name: "Organizations", exact: true })
            .getByRole("link", { name: party.name, exact: true });
          await organization.focus();
          await expect(organization).toBeFocused();

          payloadOverride = results(["client"]);
          await frame(page, notice("client", 4));
          const client = page
            .getByRole("region", { name: "Clients", exact: true })
            .getByRole("link", { name: party.name, exact: true });
          await expect(client).toHaveAttribute("href", "/clients?record=demo-party");
          await expect(client).toBeFocused();
        });
      }
    });
  }

  await t.test("Leads opens a copied UUID while live refresh is requested", async (t) => {
    const page = await browser.newPage();
    t.after(() => page.close());
    await liveTab(page);

    const alias = "44444444-4444-4444-8444-444444444444";
    const board = workspace();
    const lead = board.leads[0];
    assert.ok(lead);
    const aliasRead = Promise.withResolvers<void>();
    const liveRead = Promise.withResolvers<void>();
    let boardReads = 0;
    let refreshing = false;
    await page.route("**/auth/session", async (route) => {
      if (refreshing) await liveRead.promise;
      return route.continue();
    });
    await page.route("**/mcp", async (route) => {
      const { id, params } = route.request().postDataJSON();
      if (params.name === "lead-board") {
        if (params.arguments.lead_id === alias) {
          await aliasRead.promise;
          return route.fulfill({ json: mcp(id, { ...board, detail: { ...detail(lead), id: alias } }) });
        }
        if (params.arguments.lead_id) {
          return route.fulfill({ json: mcp(id, { ...board, detail: detail(lead) }) });
        }
        if (++boardReads > 1) await liveRead.promise;
        return route.fulfill({ json: mcp(id, board) });
      }
      return route.fulfill({ json: mcp(id, params.name === "quiet-follow-ups" ? emptyQuietFollowUps() : {}) });
    });
    try {
      const requested = page.waitForRequest(
        (request) =>
          new URL(request.url()).pathname === "/mcp" && request.postDataJSON()?.params?.arguments?.lead_id === alias,
      );
      await page.goto(`${server.origin}/leads?mode=live&lead=${alias}`);
      await requested;
      refreshing = true;
      await frame(page, hello);
      aliasRead.resolve();
      await expect(
        page.locator("#leadDetail").getByText("Planning a dental relocation.", { exact: false }),
      ).toBeVisible({ timeout: 2_000 });
    } finally {
      aliasRead.resolve();
      liveRead.resolve();
    }
    await expect.poll(() => boardReads).toBe(2);
    await expect(page.locator("#leadBoard")).toHaveAttribute("aria-busy", "false");
    await expect(page.locator("#leadDetail")).toBeVisible();
  });
});
