import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import test from "node:test";
import type { Locator } from "playwright";
import { appAssetSnapshot } from "../scripts/fixture-app-assets.mjs";
import { startWorkerFixture } from "../scripts/fixture-http.mjs";
import worker from "../src/worker.js";
import { chromium } from "./browser-harness.mjs";

const shots = "out/test-artifacts/deal-activity";
const dealId = "00000000-0000-4000-8000-00000000d161";
const now = "2026-11-18T15:00:00Z";
const session = { actor: { slug: "joe" }, csrf_token: "synthetic-csrf" };
const signed = [
  "The lease is signed.",
  "",
  "Pat Example",
  "Example Realty Group",
  "555-010-0100 (o)",
  "examplerealty.com",
  "",
  "From: Sam Example",
  "Sent: Monday",
  "To: Pat Example",
  "Subject: Lease",
  "",
  "Is it signed?",
].join("\n");

function many() {
  return {
    id: dealId,
    deal_id: dealId,
    name: "Example Activity Deal",
    phase: "legal",
    owner: "joe",
    seen: 1,
    email_follow_ups: [],
    correspondence: [
      {
        kind: "email",
        activity_id: "mail-1",
        subject: "Example suite floor plan",
        sender_name: "Example Broker",
        happened_at: "2026-11-17T21:00:00Z",
      },
      { kind: "meeting", activity_id: "meet-1", title: "Property tour", happened_at: "2026-11-16T18:00:00Z" },
    ],
    thread: [
      { id: "note-1", kind: "note", text: "Tour plans confirmed", actor: "dell", created_at: "2026-11-17T20:00:00Z" },
    ],
    activities: [
      {
        id: "mail-1",
        kind: "email",
        summary: "Quoted body that must not be a second row",
        occurred_at: "2026-11-17T21:00:00Z",
      },
      {
        id: "raw-mail",
        kind: "email",
        actor: "agent",
        sender: "Pat Example <pat@example.com>",
        summary: signed,
        occurred_at: "2026-11-15T16:00:00Z",
      },
      { id: "call-1", kind: "call", actor: "joe", summary: "Called the landlord", occurred_at: "2026-11-15T15:00:00Z" },
    ],
    documents: [{ id: "file", name: "Example plan.pdf", actor: "mail_capture", prepared_at: "2026-11-16T14:00:00Z" }],
    events: [
      {
        id: "move",
        verb: "move-phase",
        field: "phase",
        new_value: "legal",
        actor: "agent",
        recorded_at: "2026-11-18T01:00:00Z",
      },
    ],
    imported_deal_history: [
      {
        id: "old-1",
        imported: true,
        actor: "joe",
        verb: "new-deal",
        field: null,
        new_value: { deal_type: "lease", reason: "Renewal" },
        recorded_at: "2025-01-06T00:00:00Z",
      },
    ],
    next_actions: [
      {
        id: "step",
        description: "Check the floor plan",
        status: "open",
        actor: "joe",
        updated_at: "2026-11-17T18:00:00Z",
      },
      {
        id: "done-step",
        description: "Send the sample plan",
        status: "done",
        actor: "joe",
        due_on: "2026-11-24",
        updated_at: "2026-11-17T18:30:00Z",
      },
    ],
    critical_dates: [
      {
        id: "due",
        kind: "due_diligence",
        status: "open",
        due_on: "2026-11-19",
        actor: "joe",
        updated_at: "2026-11-17T19:00:00Z",
      },
    ],
  };
}

function none() {
  const thread: { id: string; kind: string; text: string; actor: string; created_at: string }[] = [];
  return {
    id: dealId,
    deal_id: dealId,
    name: "Example Empty Deal",
    phase: "research",
    owner: "joe",
    seen: 1,
    email_follow_ups: [],
    correspondence: [],
    thread,
  };
}

async function revealActivity(activity: Locator) {
  await activity.evaluate((node: HTMLElement) => {
    const cover = Math.max(
      0,
      ...[...document.querySelectorAll(".app-layout-topbar, .app-layout-tabbar, .workspace-header")].map(
        (bar: Element) => bar.getBoundingClientRect().bottom,
      ),
    );
    let scroller = node.parentElement;
    while (scroller) {
      const style = getComputedStyle(scroller);
      if (/(auto|scroll)/.test(style.overflowY) && scroller.scrollHeight > scroller.clientHeight) break;
      scroller = scroller.parentElement;
    }
    const top = node.getBoundingClientRect().top;
    if (top >= cover + 1) return;
    if (scroller) scroller.scrollTop += top - cover;
    else window.scrollBy(0, top - cover);
  });
}

async function chipVisible(activity: Locator, name: string) {
  return activity.getByRole("button", { name, exact: true }).evaluate((node: HTMLElement) => {
    const box = node.getBoundingClientRect();
    if (box.width < 8 || box.height < 8 || box.bottom < 0 || box.top > window.innerHeight) return false;
    const hit = document.elementFromPoint(box.x + box.width / 2, box.y + Math.min(box.height / 2, 12));
    return Boolean(hit && (hit === node || node.contains(hit)));
  });
}

test("a deal's Activity is one filtered history, and an empty one says nothing is recorded", async (t) => {
  const notes: { id: string; kind: string; text: string; actor: string; created_at: string }[] = [];
  let variant: "many" | "none" | "saved" = "many";
  const server = await startWorkerFixture({
    assets: await appAssetSnapshot(),
    env: { CARR: { fetch: async () => Response.json(session) }, ENGINE_ROUTING: { get: async () => "on" } },
  });
  t.after(() => server.close());
  const env = {
    GIT_SHA: "0".repeat(40),
    APP_ENV: "fixture",
    ENGINE_ROUTING: { get: async () => "on" },
    CARR: { fetch: async () => Response.json(session) },
    ENGINE: {
      fetch: async (request: Request) => {
        const path = new URL(request.url).pathname;
        if (request.method === "POST" && path === "/api/engine/activities") {
          const body = await request.json();
          assert.equal(body.kind, "note");
          assert.equal(body.summary, "Called the example clinic");
          const id = "00000000-0000-4000-8000-00000000d162";
          notes.push({ id, kind: "note", text: body.summary, actor: "joe", created_at: body.happened_at });
          return Response.json({ activity_id: id }, { status: 201 });
        }
        if (path === `/api/engine/deals/${dealId}`)
          return Response.json(variant === "many" ? many() : { ...none(), thread: variant === "saved" ? notes : [] });
        if (path === "/api/engine/deals") {
          const deal = variant === "many" ? many() : none();
          return Response.json({ schema_version: "local-deals-board.v2", actor: "joe", deals: [deal] });
        }
        return Response.json({ error: "not_found" }, { status: 404 });
      },
    },
  };
  const browser = await chromium.launch();
  t.after(() => browser.close());
  await mkdir(shots, { recursive: true });

  for (const [width, height] of [
    [1440, 772],
    [1280, 640],
    [500, 900],
  ] as const)
    for (const theme of ["light", "dark"] as const) {
      const context = await browser.newContext({ viewport: { width, height }, colorScheme: theme });
      t.after(() => context.close());
      await context.addInitScript((choice) => {
        localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme: choice }));
      }, theme);
      const page = await context.newPage();
      await page.clock.setFixedTime(new Date(now));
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

      variant = "many";
      await page.goto(`${server.origin}/deals?mode=live&deal=${dealId}`);
      await page.getByRole("tab", { name: "Activity" }).click();
      const panel = page.getByRole("tabpanel", { name: "Activity" });
      const activity = panel.locator(".deal-activity");
      await panel.getByRole("heading", { name: "Activity", exact: true }).waitFor();
      assert.equal(await page.locator("html").getAttribute("data-theme"), theme);
      assert.deepEqual(await page.getByRole("tab").allTextContents(), [
        "Overview",
        "Activity",
        "Tours",
        "Documents",
        "Client website",
      ]);
      assert.equal(await panel.getByText("Dated events", { exact: true }).count(), 0);
      assert.equal(await panel.getByText("Phase timeline", { exact: true }).count(), 0);
      assert.equal(await panel.getByRole("region", { name: "History from the old system" }).count(), 0);
      assert.equal(await panel.getByText("Check the floor plan", { exact: true }).count(), 0);
      assert.equal(await panel.getByText("Due diligence", { exact: false }).count(), 0);
      const noteTop = await activity.locator("#activityNoteForm").evaluate((node) => node.getBoundingClientRect().top);
      const filterTop = await activity.locator(".chip-bar").evaluate((node) => node.getBoundingClientRect().top);
      assert.ok(noteTop < filterTop, `note box sits above filter chips at ${width}`);
      const titles = () => activity.locator(".activity-row:not([hidden]) .activity-title").allTextContents();
      const shown = await titles();
      for (const title of [
        "Moved to Legal",
        "Example suite floor plan",
        "Tour plans confirmed",
        "Send the sample plan · Done · Due Nov 24, 2026",
        "Property tour",
        "Example plan.pdf",
        "Called the landlord",
        "The lease is signed. Pat Example",
      ]) {
        assert.equal(shown.filter((text) => text === title).length, 1, title);
      }
      assert.equal(shown.filter((text) => text.startsWith("Opened the deal")).length, 1);
      assert.equal(shown.includes("Quoted body that must not be a second row"), false);
      assert.deepEqual(await activity.locator("h3").allTextContents(), [
        "This week",
        "Earlier in November",
        "January 2025",
      ]);
      assert.equal(
        await activity.locator(".activity-row").count(),
        await activity.locator(".activity-row > button.activity-open").count(),
      );
      await activity.getByRole("button", { name: "Emails", exact: true }).click();
      assert.deepEqual(await titles(), ["Example suite floor plan", "The lease is signed. Pat Example"]);
      await activity.getByRole("button", { name: "All", exact: true }).click();
      assert.equal(
        await activity.evaluate((node) => node.scrollWidth <= node.clientWidth),
        true,
        `${width} stays within the page`,
      );
      if (width >= 1280) {
        const fit = await page.evaluate(() => ({
          pageFits: document.documentElement.scrollHeight <= window.innerHeight + 1,
          visibleRows: [...document.querySelectorAll(".activity-row:not([hidden])")].filter((row) => {
            const box = row.getBoundingClientRect();
            return box.top >= 0 && box.bottom <= window.innerHeight;
          }).length,
        }));
        assert.equal(fit.pageFits, true, `desktop page does not scroll at ${width}x${height}`);
        assert.ok(fit.visibleRows >= 7, `at least 7 rows fit at ${width}x${height} (got ${fit.visibleRows})`);
      }
      await revealActivity(activity);
      for (const name of ["All", "Emails", "Notes", "Calls and meetings", "Documents", "Changes"]) {
        assert.equal(await chipVisible(activity, name), true, `${name} at ${width}`);
      }
      await page.screenshot({ path: `${shots}/dh-C1-many-${width}-${theme}.png`, animations: "disabled" });

      variant = "none";
      await page.goto(`${server.origin}/deals?mode=live&deal=${dealId}`);
      await page.getByRole("tab", { name: "Activity" }).click();
      await activity.getByText("Nothing recorded yet.", { exact: true }).waitFor();
      assert.equal(await activity.locator(".activity-row").count(), 0);
      const note = activity.getByLabel("Note", { exact: true });
      assert.equal(await note.isEnabled(), true);
      await revealActivity(activity);
      for (const name of ["All", "Emails", "Notes", "Calls and meetings", "Documents", "Changes"]) {
        assert.equal(await chipVisible(activity, name), true, `${name} at ${width} empty`);
      }
      await page.screenshot({ path: `${shots}/dh-C1-none-${width}-${theme}.png`, animations: "disabled" });
    }

  variant = "saved";
  const context = await browser.newContext({ viewport: { width: 1440, height: 772 }, colorScheme: "light" });
  t.after(() => context.close());
  await context.addInitScript(() => {
    localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme: "light" }));
  });
  const page = await context.newPage();
  await page.clock.setFixedTime(new Date(now));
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
  await page.goto(`${server.origin}/deals?mode=live&deal=${dealId}`);
  await page.getByRole("tab", { name: "Activity" }).click();
  const note = page.getByRole("tabpanel", { name: "Activity" }).getByLabel("Note", { exact: true });
  await note.fill("Line one");
  await note.press("Shift+Enter");
  assert.match(await note.inputValue(), /Line one\n/);
  await note.fill("Called the example clinic");
  await note.press("Enter");
  const saved = page.getByRole("tabpanel", { name: "Activity" });
  await saved.locator(".activity-title", { hasText: "Called the example clinic" }).waitFor();
  assert.equal(await saved.getByLabel("Note", { exact: true }).inputValue(), "");
  assert.equal(await saved.locator(".activity-empty:not([hidden])").count(), 0);
  await page.goto(`${server.origin}/deals?mode=live&deal=${dealId}&activity=${notes[0]?.id}`);
  const exact = page.getByRole("tabpanel", { name: "Activity" });
  const title = exact.locator("#activityPaneTitle");
  await title.waitFor();
  assert.equal(await title.textContent(), "Called the example clinic");
  assert.equal(await title.evaluate((node) => node === document.activeElement), true);
});

const conversation = {
  thread: [
    {
      activity_id: "mail-0",
      sender_name: "Rob Example",
      happened_at: "2026-11-02T22:40:00Z",
      body: "Can you send the suite plan?",
      folded: null,
    },
    {
      activity_id: "mail-1",
      sender_name: "Dell",
      happened_at: "2026-11-17T21:00:00Z",
      body: "Here is the plan.\n\nThe west door is open.",
      folded: "On Mon, Nov 2, Rob Example wrote:\n> Can you send the suite plan?",
    },
  ],
};

function opened() {
  const deal = many();
  return {
    ...deal,
    correspondence: [
      ...deal.correspondence.map((entry) =>
        entry.kind === "meeting"
          ? { ...entry, properties: [{ id: "lot-1", name: "Example Clinic", address: "10 Example Way" }] }
          : {
              ...entry,
              direction: "outbound",
              send_outcome: {
                outcome: "confirmed_sent",
                email_activity_id: entry.activity_id,
                draft_id: "draft-1",
                version: 3,
                attempt_id: "attempt-1",
                failure_reason: null,
                retry_eligible: false,
              },
            },
      ),
      {
        kind: "email",
        activity_id: "same-subject",
        subject: "Example suite floor plan",
        sender_name: "Example Neighbor",
        happened_at: "2026-11-17T20:00:00Z",
        direction: "outbound",
        send_outcome: {
          outcome: "confirmed_sent",
          email_activity_id: "mail-1",
          draft_id: "draft-1",
          version: 3,
          attempt_id: "attempt-1",
          failure_reason: null,
          retry_eligible: false,
        },
      },
      {
        kind: "email",
        activity_id: "mail-2",
        subject: "Example parking question",
        sender_name: "Example Broker",
        happened_at: "2026-11-14T21:00:00Z",
      },
    ],
    thread: deal.thread.map((note) => ({ ...note, text: "Tour plans confirmed\nDell brings the keys" })),
    activities: deal.activities.map((activity) =>
      activity.id === "call-1" ? { ...activity, summary: "Called the landlord\nThey agreed to Friday" } : activity,
    ),
    email_follow_ups: [
      {
        proposal_id: "00000000-0000-4000-8000-00000000d172",
        kind: "file_to_deal",
        title: "File this email",
        email: { activity_id: "mail-1", sender_name: "Dell", subject: "Example suite floor plan" },
      },
      {
        proposal_id: "00000000-0000-4000-8000-00000000d171",
        kind: "next_step",
        title: "Send Rob the signed plan",
        what: "Send Rob the signed plan",
        owner: "joe",
        due_on: "2026-11-20",
        email: { activity_id: "mail-1", sender_name: "Dell", subject: "Example suite floor plan" },
      },
    ],
  };
}

test("an Activity row opens beside the list, an email as its cleaned conversation", async (t) => {
  const reads: string[] = [];
  const env = {
    GIT_SHA: "0".repeat(40),
    APP_ENV: "fixture",
    ENGINE_ROUTING: { get: async () => "on" },
    CARR: { fetch: async () => Response.json(session) },
    ENGINE: {
      fetch: async (request: Request) => {
        const path = new URL(request.url).pathname;
        if (path.startsWith(`/api/engine/deals/${dealId}/emails/`)) {
          reads.push(path);
          return Response.json(conversation);
        }
        if (path === `/api/engine/deals/${dealId}`) return Response.json(opened());
        if (path === "/api/engine/deals")
          return Response.json({ schema_version: "local-deals-board.v2", actor: "joe", deals: [opened()] });
        return Response.json({ error: "not_found" }, { status: 404 });
      },
    },
  };
  const server = await startWorkerFixture({ assets: await appAssetSnapshot(), env });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  await mkdir(shots, { recursive: true });
  const evidence = process.env.C2_EVIDENCE_DIR;

  for (const [width, height] of [
    [1440, 772],
    [1280, 640],
    [390, 844],
  ] as const)
    for (const theme of ["light", "dark"] as const) {
      const context = await browser.newContext({ viewport: { width, height }, colorScheme: theme });
      t.after(() => context.close());
      await context.addInitScript((choice) => {
        localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme: choice }));
      }, theme);
      const page = await context.newPage();
      await page.clock.setFixedTime(new Date(now));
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
      await page.goto(`${server.origin}/deals?mode=live&deal=${dealId}&tab=activity&email=mail-1`);
      const activity = page.getByRole("tabpanel", { name: "Activity" }).locator(".deal-activity");
      const shot = async (name: string) => {
        await page.screenshot({ path: `${shots}/di-C2-${name}-${width}-${theme}.png`, animations: "disabled" });
        if (evidence)
          await page.screenshot({ path: `${evidence}/di-C2-${name}-${width}-${theme}.png`, animations: "disabled" });
      };

      const pane = activity.getByRole("region", { name: "Example suite floor plan" });
      await pane.getByText("Here is the plan.", { exact: true }).waitFor({ timeout: 5000 });
      assert.deepEqual(await pane.locator(".activity-message .deal-suggestion-from").allTextContents(), [
        "From Rob · Mon, Nov 2, 4:40 PM",
        "From Dell · Tue, Nov 17, 3:00 PM",
      ]);
      assert.equal(await pane.getByText("The west door is open.", { exact: true }).count(), 1);
      const suggestion = pane.getByRole("listitem", { name: "Send Rob the signed plan" });
      assert.equal(await suggestion.getByRole("button", { name: "Accept" }).count(), 1);
      assert.equal(await suggestion.getByRole("button", { name: "Dismiss" }).count(), 1);
      assert.equal(await pane.getByText("File email to this deal").count(), 0, "an opened email is already filed");
      const edges = await suggestion
        .locator(".deal-suggestion-buttons > button:not([hidden])")
        .evaluateAll((buttons) => buttons.map((button) => button.getBoundingClientRect()));
      for (const [index, edge] of edges.slice(1).entries())
        assert.ok(edge.left >= (edges[index]?.right ?? 0), `suggestion buttons do not overlap at ${width}`);
      await suggestion.getByRole("button", { name: "Edit" }).click();
      await suggestion.getByLabel("Next step").press("Escape");
      assert.equal(await suggestion.getByLabel("Next step").isVisible(), false, "Escape cancels the edit");
      assert.equal(await activity.locator(".activity-pane").count(), 1, "Escape in the edit keeps the email open");
      const suggestionTop = await suggestion.evaluate((node) => node.getBoundingClientRect().top);
      const firstMessageTop = await pane
        .locator(".activity-message")
        .first()
        .evaluate((node) => node.getBoundingClientRect().top);
      assert.ok(suggestionTop < firstMessageTop, "the suggestion sits above the conversation");
      assert.equal(
        await pane.getByRole("link", { name: "Reply" }).getAttribute("href"),
        `/doc-chats?email=mail-1#${new URLSearchParams({ question: "Draft a reply to this email." })}`,
      );
      assert.equal(await pane.getByRole("link", { name: "Ask Doc" }).getAttribute("href"), "/doc-chats?email=mail-1");
      assert.equal(await pane.getByText("On Mon, Nov 2, Rob Example wrote:").isVisible(), false);
      await shot("email");
      await pane.getByRole("button", { name: "Show the full emails" }).click();
      await pane.getByText("On Mon, Nov 2, Rob Example wrote:").waitFor();
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      const reopenCollapsed = async () => {
        await activity.getByRole("button", { name: /^Example parking question/ }).click();
        const other = activity.getByRole("region", { name: "Example parking question" });
        await other.getByText("Here is the plan.", { exact: true }).waitFor();
        assert.equal(
          await other.getByRole("button", { name: "Show the full emails" }).getAttribute("aria-expanded"),
          "false",
          "the next email opens with its earlier text folded",
        );
      };
      if (width >= 1280) {
        assert.equal(
          await activity.locator(".activity-pane").evaluate((node) => getComputedStyle(node).scrollbarWidth),
          "none",
        );
        await activity.locator(".activity-pane").evaluate((node: HTMLElement) => {
          node.style.maxBlockSize = "80px";
          node.scrollTop = 40;
        });
        await page.locator(".scroll-thumb").waitFor({ state: "attached" });
        await reopenCollapsed();
        const sideBySide = await page.evaluate(() => {
          const list = document.querySelector(".activity-list")?.getBoundingClientRect();
          const open = document.querySelector(".activity-pane")?.getBoundingClientRect();
          return Boolean(list && open && open.left >= list.right);
        });
        assert.equal(sideBySide, true, `the open email sits beside the list at ${width}`);
        assert.equal(await page.evaluate(() => document.documentElement.scrollHeight <= innerHeight + 1), true);
        await page.keyboard.press("Escape");
        assert.equal(await activity.locator(".activity-pane").count(), 0);
      } else {
        assert.equal(
          await activity.locator(".activity-list").isVisible(),
          false,
          "on a phone the open item replaces the list",
        );
        assert.equal(await pane.evaluate((node) => node.getBoundingClientRect().width >= innerWidth - 40), true);
        await pane.getByRole("button", { name: "Back" }).click();
        await reopenCollapsed();
        await activity.getByRole("button", { name: "Back" }).click();
        await activity.getByRole("button", { name: /Example suite floor plan.*Example Broker/s }).waitFor();
      }

      const matching = activity.getByRole("button", { name: /Example suite floor plan.*Example Broker/s });
      const unrelated = activity.getByRole("button", { name: /Example suite floor plan.*Example Neighbor/s });
      await matching.getByText("Confirmed sent", { exact: true }).waitFor({ timeout: 3000 });
      assert.equal(await unrelated.getByText("Confirmed sent", { exact: true }).count(), 0);

      for (const [row, name, heading, body] of [
        [/^Tour plans confirmed/, "note", "Tour plans confirmed", ["Dell brings the keys"]],
        [/^Called the landlord/, "call", "Called the landlord", ["They agreed to Friday"]],
        [/^Property tour/, "finished-tour", "Property tour", []],
      ] as const) {
        await activity.getByRole("button", { name: row }).click();
        const open = activity.locator(".activity-pane");
        await open.waitFor();
        assert.equal(await open.locator("h3").textContent(), heading, `${name} is headed by its first line`);
        assert.deepEqual(await open.locator(".activity-pane-body > p").allTextContents(), body, `${name} body`);
        if (name === "finished-tour")
          assert.deepEqual(
            await open.getByRole("list", { name: "Visited properties" }).getByRole("listitem").allTextContents(),
            ["Example Clinic, 10 Example Way"],
          );
        assert.equal(await open.getByRole("button", { name: "Show deal attribution" }).count(), 1);
        assert.equal(await open.getByRole("link", { name: "Reply" }).count(), 0);
        await shot(name);
        await open.getByRole("button", { name: width >= 1280 ? "Close" : "Back" }).click();
      }
      await context.close();
    }
  assert.equal(reads.length, 12, "each page reads each opened conversation once");
});

test("an opened imported change shows each fact once, and suggestions wait for saves", async (t) => {
  const env = {
    GIT_SHA: "0".repeat(40),
    APP_ENV: "fixture",
    ENGINE_ROUTING: { get: async (key: string) => (key === "deals-saves-from-engine" ? null : "on") },
    CARR: { fetch: async () => Response.json(session) },
    ENGINE: {
      fetch: async (request: Request) => {
        const path = new URL(request.url).pathname;
        if (path.startsWith(`/api/engine/deals/${dealId}/emails/`)) return Response.json(conversation);
        if (path === `/api/engine/deals/${dealId}`) return Response.json(opened());
        if (path === "/api/engine/deals")
          return Response.json({ schema_version: "local-deals-board.v2", actor: "joe", deals: [opened()] });
        return Response.json({ error: "not_found" }, { status: 404 });
      },
    },
  };
  const server = await startWorkerFixture({ assets: await appAssetSnapshot(), env });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 772 } });
  await page.clock.setFixedTime(new Date(now));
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
  await page.goto(`${server.origin}/deals?mode=live&deal=${dealId}`);
  await page.getByRole("tab", { name: "Activity" }).click();
  const activity = page.getByRole("tabpanel", { name: "Activity" }).locator(".deal-activity");
  await activity.getByRole("button", { name: /^Opened the deal/ }).click();
  const change = activity.locator(".activity-pane");
  assert.equal(await change.locator("h3").textContent(), "Opened the deal");
  const facts = await change.locator(".activity-pane-body > p").allTextContents();
  assert.ok(facts.length > 0 && !facts.includes("Opened the deal"), "the facts follow the heading once");

  await activity.getByRole("button", { name: /Example suite floor plan.*Example Broker/s }).click();
  const pane = activity.getByRole("region", { name: "Example suite floor plan" });
  await pane.getByText("Here is the plan.", { exact: true }).waitFor();
  await pane.getByRole("listitem", { name: "Send Rob the signed plan" }).waitFor();
  assert.equal(await pane.getByRole("button", { name: "Accept" }).count(), 0, "no dead buttons while saves are off");
});

test("Deal notes continue dash bullets and reopen as plain text", async (t) => {
  const saved: { id: string; kind: string; text: string; actor: string; created_at: string }[] = [];
  const server = await startWorkerFixture({
    assets: await appAssetSnapshot(),
    env: {
      CARR: { fetch: async () => Response.json(session) },
      ENGINE_ROUTING: { get: async () => "on" },
      ENGINE: {
        fetch: async (request: Request) => {
          const path = new URL(request.url).pathname;
          if (request.method === "POST" && path === "/api/engine/activities") {
            const body = await request.json();
            const id = crypto.randomUUID();
            saved.push({ id, kind: body.kind, text: body.summary, actor: "joe", created_at: now });
            return Response.json({ activity_id: id }, { status: 201 });
          }
          if (path === `/api/engine/deals/${dealId}`) return Response.json({ ...none(), thread: saved });
          if (path === "/api/engine/deals")
            return Response.json({ schema_version: "local-deals-board.v2", actor: "joe", deals: [none()] });
          return Response.json({ error: "not_found" }, { status: 404 });
        },
      },
    },
  });
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 500, height: 900 } });
  t.after(async () => {
    await page.unrouteAll({ behavior: "wait" });
    await browser.close();
    await server.close();
  });
  await page.route("**/api/engine/**", (route) => route.continue());
  await page.clock.setFixedTime(new Date(now));
  await page.goto(`${server.origin}/deals?mode=live&deal=${dealId}`);

  const overview = page.getByRole("textbox", { name: "Deal note", exact: true });
  await overview.fill("- Call");
  await overview.press("Shift+Enter");
  assert.equal(await overview.inputValue(), "- Call\n- ");
  await overview.press("Shift+Enter");
  assert.equal(await overview.inputValue(), "- Call\n");
  assert.equal(saved.length, 0);
  await overview.press("Enter");
  await overview.and(page.locator(":placeholder-shown")).waitFor();
  assert.equal(saved[0]?.text, "- Call");

  await page.getByRole("tab", { name: "Activity" }).click();
  const activity = page.getByRole("tabpanel", { name: "Activity" });
  const note = activity.getByRole("textbox", { name: "Note", exact: true });
  const firstLine = "- Call about lease";
  await note.fill(firstLine);
  await note.evaluate((element) => {
    if (element instanceof HTMLTextAreaElement) element.setSelectionRange(12, 12);
  });
  await note.press("Shift+Enter");
  assert.equal(await note.inputValue(), "- Call about\n-  lease");
  await note.press("ControlOrMeta+Z");
  assert.equal(await note.inputValue(), firstLine);
  assert.equal(
    await note.evaluate((element) =>
      element.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true, cancelable: true }),
      ),
    ),
    true,
  );
  await note.press("End");
  await note.press("Shift+Enter");
  await note.press("Shift+Enter");
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: server.origin });
  const pasted = '- Review the lease\n  - Keep <span id="synthetic-markup">draft</span> text';
  await page.evaluate((text) => navigator.clipboard.writeText(text), pasted);
  await note.press("ControlOrMeta+V");
  const expected = `${firstLine}\n${pasted}`;
  assert.equal(await note.inputValue(), expected);
  await note.press("Enter");
  await activity.getByRole("button", { name: new RegExp(firstLine) }).waitFor();
  assert.deepEqual(
    saved.map(({ kind, text }) => ({ kind, text })),
    [
      { kind: "note", text: "- Call" },
      { kind: "note", text: expected },
    ],
  );

  await page.reload();
  await page.getByRole("tab", { name: "Activity" }).click();
  await activity.getByRole("button", { name: new RegExp(firstLine) }).click();
  const reopened = activity.getByRole("region", { name: firstLine, exact: true });
  assert.deepEqual(await reopened.locator(".activity-pane-body p").allTextContents(), pasted.split("\n"));
  assert.equal(await reopened.locator("#synthetic-markup").count(), 0);
});

test("Find in Activity opens exact authorized matches and returns to the same reading position", async (t) => {
  const emailId = "00000000-0000-4000-8000-00000000d181";
  const foreignId = "00000000-0000-4000-8000-00000000d182";
  const otherDealId = "00000000-0000-4000-8000-00000000d183";
  const noteId = "00000000-0000-4000-8000-00000000d184";
  const callId = "00000000-0000-4000-8000-00000000d185";
  const marker = "allowance";
  const earlier = "📌 First allowance in the old text.\n\nThe second allowance is after <example>.";
  const revised = "Current earlier text after the edit.";
  const message = Array.from({ length: 80 }, (_, index) => `Example email line ${index + 1}.`).join("\n");
  const email = { activity_id: emailId, kind: "email", happened_at: "2025-01-06T00:00:00Z" };
  const note = { activity_id: noteId, kind: "note", happened_at: now };
  const call = { activity_id: callId, kind: "call", happened_at: now };
  const noteText = "Edited note with an allowance";
  const callText = "Call summary about the allowance";
  const nextCursor = Buffer.from("fixture-page-two").toString("base64url");
  const hit = (item: typeof email, text: string, field: string, at = text.indexOf(marker), occurrence = 1) => ({
    ...item,
    excerpt: text,
    match: {
      field,
      occurrence,
      offset: Array.from(text.slice(0, at)).length,
      length: marker.length,
      revision: "search-revision",
    },
  });
  const detail = {
    ...many(),
    correspondence: [
      ...many().correspondence,
      { kind: "email", activity_id: foreignId, subject: "Other mailbox", happened_at: now },
    ],
    thread: Array.from({ length: 32 }, (_, index) => ({
      id: `note-reading-${index}`,
      kind: "note",
      text: `Reading position ${index}`,
      actor: "joe",
      created_at: now,
    })),
  };
  const reads: string[] = [];
  let current = earlier;
  const base = `/api/engine/deals/${dealId}`;
  const engine = {
    fetch: async (request: Request) => {
      const { pathname, search, searchParams } = new URL(request.url);
      if (request.headers.get("cookie") !== "__Host-doctorcre_session=example-activity")
        return Response.json({ error: "unauthorized" }, { status: 401 });
      if (pathname === "/auth/session") return Response.json(session);
      if (pathname === "/api/engine/deals")
        return Response.json({ schema_version: "local-deals-board.v2", actor: "joe", deals: [detail] });
      if (pathname === base) return Response.json(detail);
      reads.push(pathname + search);
      if (pathname === `${base}/activity/find`) {
        const query = searchParams.get("query");
        if (query === "refused") return Response.json({ error: "not_found" }, { status: 404 });
        if (query === "offline") return Response.json({ error: "unavailable" }, { status: 503 });
        const cursor = searchParams.get("cursor");
        if (query !== marker) return Response.json({ matches: [], next_cursor: null });
        if (cursor === nextCursor)
          return Response.json({
            matches: [hit(email, earlier, "earlier_text", earlier.lastIndexOf(marker), 2)],
            next_cursor: null,
          });
        assert.equal(cursor, null);
        return Response.json({
          matches: [
            hit(note, noteText, "summary"),
            hit(call, callText, "summary"),
            hit(email, earlier, "earlier_text"),
          ],
          next_cursor: nextCursor,
        });
      }
      if (pathname === `${base}/activity/${emailId}`)
        return Response.json({
          ...email,
          fields: [
            { field: "message", text: message, revision: "message-revision" },
            {
              field: "earlier_text",
              text: current,
              revision: current === earlier ? "search-revision" : "edited-revision",
            },
          ],
        });
      for (const [item, text] of [
        [note, noteText],
        [call, callText],
      ] as const)
        if (pathname === `${base}/activity/${item.activity_id}`)
          return Response.json({
            ...item,
            fields: [{ field: "summary", text, revision: "search-revision" }],
          });
      if (pathname === `${base}/emails/${emailId}`)
        return Response.json({
          thread: [
            ...Array.from({ length: 12 }, (_, index) => ({
              activity_id: `00000000-0000-4000-8000-00000000e${String(index).padStart(3, "0")}`,
              sender_name: "Example Sender",
              happened_at: "2025-01-01T00:00:00Z",
              body: `Earlier conversation message ${index}`,
              folded: null,
            })),
            { ...email, sender_name: "Example Broker", body: message, folded: current },
          ],
        });
      return Response.json({ error: "not_found" }, { status: 404 });
    },
  };
  const server = await startWorkerFixture({
    assets: await appAssetSnapshot(),
    env: {
      GIT_SHA: "0".repeat(40),
      PARTNER_SIGN_IN: "engine",
      ENGINE_ROUTING: { get: async () => "on" },
      PARTNER_APP: engine,
    },
  });
  t.after(() => server.close());
  await mkdir(shots, { recursive: true });
  const browser = await chromium.launch();
  t.after(() => browser.close());

  for (const width of [1440, 390])
    for (const theme of ["light", "dark"] as const) {
      await t.test(`${width}px ${theme}`, async (sub) => {
        current = earlier;
        reads.length = 0;
        const context = await browser.newContext({ viewport: { width, height: 772 }, colorScheme: theme });
        sub.after(() => context.close());
        await context.addCookies([
          {
            name: "__Host-doctorcre_session",
            value: "example-activity",
            url: server.origin.replace("http:", "https:"),
            secure: true,
          },
        ]);
        await context.addInitScript((choice) => {
          localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme: choice }));
        }, theme);
        const page = await context.newPage();
        await page.clock.setFixedTime(new Date(now));
        await page.goto(`${server.origin}/deals?mode=live&deal=${dealId}`);
        await page.getByRole("tab", { name: "Activity" }).click();
        const panel = page.getByRole("tabpanel", { name: "Activity" });
        const launcher = panel.getByRole("button", { name: "Find in Activity" });
        const filter = panel.getByRole("button", { name: "Notes", exact: true });
        await filter.click();
        const reading = panel.getByRole("button", { name: /Reading position 15\b/ });
        await reading.scrollIntoViewIfNeeded();
        await reading.focus();
        const position = () => reading.evaluate((row) => row.getBoundingClientRect().top);
        const before = await position();
        await launcher.evaluate((button: HTMLButtonElement) => button.click());
        const find = page.getByRole("dialog", { name: "Find in Activity" });
        await find.waitFor();
        assert.equal(await page.locator("html").getAttribute("data-theme"), theme);
        const query = find.getByRole("searchbox");
        const search = async (value: string) => {
          await query.fill(value);
          await query.press("Enter");
        };
        for (const value of ["foreign-mailbox-marker", "other-deal-marker"]) {
          await search(value);
          await find.getByText("No matches in this deal’s Activity.", { exact: true }).waitFor();
        }
        for (const value of ["refused", "offline"]) {
          await search(value);
          await find.getByText("Couldn’t search this deal’s Activity.", { exact: true }).waitFor();
          assert.equal(await find.getByText("No matches in this deal’s Activity.", { exact: true }).count(), 0);
        }
        const refused = await page.request.get(`${server.origin}${base}/activity/${foreignId}`);
        assert.equal(refused.status(), 404);
        const wrongDeal = await page.request.get(
          `${server.origin}/api/engine/deals/${otherDealId}/activity/${emailId}`,
        );
        assert.equal(wrongDeal.status(), 404);

        await search(` ${marker} `);
        for (const text of [noteText, callText]) {
          await find.getByRole("button", { name: new RegExp(text) }).click();
          const match = find.locator("mark:focus");
          await match.waitFor();
          assert.equal(await match.textContent(), marker);
          assert.equal(await match.evaluate((mark) => mark.parentElement?.textContent), text);
          await find.getByRole("button", { name: "Back to results" }).click();
        }
        await find.getByRole("button", { name: "More matches" }).click();
        const emailHits = find.getByRole("button", { name: /First allowance in the old text/ });
        await emailHits.nth(1).click();
        const match = find.locator("mark:focus");
        await match.waitFor();
        assert.deepEqual(
          await match.evaluate((mark) => ({
            text: mark.textContent,
            preceding: mark.previousSibling?.textContent,
            expanded: mark.closest("details")?.open,
            inView: mark.getBoundingClientRect().top >= 0 && mark.getBoundingClientRect().bottom <= innerHeight,
          })),
          { text: marker, preceding: earlier.slice(0, earlier.lastIndexOf(marker)), expanded: true, inView: true },
        );
        assert.equal(await find.getByText("Earlier conversation message 0", { exact: true }).count(), 1);
        assert.equal(await find.locator("example").count(), 0, "the email and excerpt are plain text");
        assert.ok(reads.includes(`${base}/activity/find?query=${marker}&cursor=${nextCursor}`));
        assert.ok(reads.includes(`${base}/activity/${emailId}`));
        assert.ok(reads.includes(`${base}/emails/${emailId}`));
        assert.ok(!reads.includes(`${base}/emails/${foreignId}`));
        for (const term of ["foreign-mailbox-marker", "other-deal-marker"])
          assert.ok(reads.includes(`${base}/activity/find?query=${term}`));
        assert.equal(await find.evaluate((element) => element.scrollWidth <= element.clientWidth), true);
        const back = find.getByRole("button", { name: "Back to results" });
        assert.ok(
          await back.evaluate((button) => {
            const { x, y, width, height } = button.getBoundingClientRect();
            return button.contains(document.elementFromPoint(x + width / 2, y + height / 2));
          }),
          "Back to results stays visible at the match",
        );
        await page.screenshot({ path: `${shots}/find-exact-${width}-${theme}.png`, animations: "disabled" });

        await find.getByRole("button", { name: "Back to results" }).click();
        current = revised;
        await emailHits.nth(1).click();
        const notice = find.getByText("This match changed since you searched.", { exact: true });
        await notice.waitFor();
        assert.ok(
          await notice.evaluate((element) => {
            const dialog = element.closest("dialog");
            const header = dialog?.querySelector("header");
            if (!dialog || !header) return false;
            const { top, bottom } = element.getBoundingClientRect();
            return (
              top >= Math.max(0, header.getBoundingClientRect().bottom) &&
              bottom <= Math.min(innerHeight, dialog.getBoundingClientRect().bottom)
            );
          }),
          "The changed-match notice stays visible below the dialog header",
        );
        assert.equal(await notice.evaluate((element) => element === document.activeElement), true);
        await find.getByText(revised, { exact: true }).waitFor({ state: "visible" });
        assert.equal(await find.locator("mark").count(), 0);
        await find.getByRole("button", { name: "Close Find" }).click();
        await find.waitFor({ state: "hidden" });
        assert.equal(await filter.getAttribute("aria-pressed"), "true");
        assert.equal(await reading.evaluate((row) => row === document.activeElement), true);
        assert.equal(await position(), before);
      });
    }
});

test("deep-linking an Activity note focuses its pane title even when the board refresh races the initial paint", async (t) => {
  const noteId = "00000000-0000-4000-8000-00000000d163";
  const deal = {
    ...none(),
    thread: [{ id: noteId, kind: "note", text: "Called the example clinic", actor: "joe", created_at: now }],
  };
  let detailCalls = 0;
  let releaseSecondDetail = () => {};
  const secondDetailGate = new Promise<void>((resolve) => {
    releaseSecondDetail = resolve;
  });
  let secondDetailStarted = () => {};
  const secondDetailPending = new Promise<void>((resolve) => {
    secondDetailStarted = resolve;
  });
  const server = await startWorkerFixture({
    assets: await appAssetSnapshot(),
    env: { CARR: { fetch: async () => Response.json(session) }, ENGINE_ROUTING: { get: async () => "on" } },
  });
  t.after(() => server.close());
  const env = {
    GIT_SHA: "0".repeat(40),
    APP_ENV: "fixture",
    ENGINE_ROUTING: { get: async () => "on" },
    CARR: { fetch: async () => Response.json(session) },
    ENGINE: {
      fetch: async (request: Request) => {
        const path = new URL(request.url).pathname;
        if (path === `/api/engine/deals/${dealId}`) {
          detailCalls++;
          if (detailCalls === 2) {
            secondDetailStarted();
            await secondDetailGate;
          }
          return Response.json(deal);
        }
        if (path === "/api/engine/deals") {
          return Response.json({ schema_version: "local-deals-board.v2", actor: "joe", deals: [deal] });
        }
        return Response.json({ error: "not_found" }, { status: 404 });
      },
    },
  };
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 1440, height: 772 }, colorScheme: "light" });
  t.after(() => context.close());
  t.after(() => releaseSecondDetail());
  const page = await context.newPage();
  await page.clock.setFixedTime(new Date(now));
  // Land the initial board snapshot in the microtask between paintPanel() and panelRead settlement.
  await page.addInitScript(() => {
    const originalJson = Response.prototype.json;
    let boardValue: unknown;
    let detailValue: unknown;
    let resolveBoard: (value: unknown) => void = () => {};
    let resolveDetail: (value: unknown) => void = () => {};
    const boardPromise = new Promise<unknown>((resolve) => {
      resolveBoard = resolve;
    });
    const detailPromise = new Promise<unknown>((resolve) => {
      resolveDetail = resolve;
    });
    let seenBoard = false;
    let seenDetail = false;
    const schedule = (fn: (value: unknown) => void, value: unknown, ticks: number) => {
      if (ticks <= 0) fn(value);
      else queueMicrotask(() => schedule(fn, value, ticks - 1));
    };
    const releaseIfReady = () => {
      if (!boardValue || !detailValue) return;
      const channel = new MessageChannel();
      channel.port1.onmessage = () => {
        schedule(resolveBoard, boardValue, 0);
        schedule(resolveDetail, detailValue, 5);
      };
      channel.port2.postMessage(null);
    };
    const mcpText = (value: unknown): string | null => {
      if (typeof value !== "object" || value === null || !("result" in value)) return null;
      const result = value.result;
      if (typeof result !== "object" || result === null || !("content" in result) || !Array.isArray(result.content))
        return null;
      const first: unknown = result.content[0];
      return typeof first === "object" && first !== null && "text" in first && typeof first.text === "string"
        ? first.text
        : null;
    };
    Response.prototype.json = function () {
      return originalJson.call(this).then((value: unknown) => {
        const text = mcpText(value);
        if (text !== null) {
          if (!seenBoard && text.includes("local-deals-board.v2")) {
            seenBoard = true;
            boardValue = value;
            releaseIfReady();
            return boardPromise;
          }
          if (!seenDetail && text.includes("Example Empty Deal") && !text.includes("local-deals-board.v2")) {
            seenDetail = true;
            detailValue = value;
            releaseIfReady();
            return detailPromise;
          }
        }
        return value;
      });
    };
  });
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

  await page.goto(`${server.origin}/deals?mode=live&deal=${dealId}&activity=${noteId}`);
  const exact = page.getByRole("tabpanel", { name: "Activity" });
  const title = exact.locator("#activityPaneTitle");
  await title.waitFor();
  await secondDetailPending;
  assert.equal(await title.textContent(), "Called the example clinic");
  assert.equal(await title.evaluate((node) => node === document.activeElement), true);

  releaseSecondDetail();
  await exact.getByLabel("Note", { exact: true }).waitFor();
  await page.waitForFunction(() => {
    const field = document.querySelector<HTMLTextAreaElement>("#activityNoteForm textarea");
    return Boolean(field && !field.disabled);
  });
  assert.equal(await title.evaluate((node) => node === document.activeElement), true);
  assert.equal(detailCalls, 2);
});

test("#1730 selecting text in an authorized Deal Activity email quotes exact raw text to Doc and dismisses on click-away", async (t) => {
  const authorizedEmailId = "00000000-0000-4000-8000-00000000e101";
  const unauthorizedEmailId = "00000000-0000-4000-8000-00000000e102";
  const rawBody = "AT&amp;T&#39;s floor plan is attached.\n\nWest door opens at 8 AM.";
  const detail = {
    ...many(),
    correspondence: [
      {
        kind: "email",
        activity_id: authorizedEmailId,
        subject: "Suite floor plan",
        sender_name: "Example Broker",
        happened_at: "2026-11-17T21:00:00Z",
      },
      {
        kind: "email",
        activity_id: unauthorizedEmailId,
        subject: "Private partner mail",
        sender_name: "Other Broker",
        happened_at: "2026-11-16T21:00:00Z",
      },
    ],
  };
  const env = {
    GIT_SHA: "0".repeat(40),
    APP_ENV: "fixture",
    ENGINE_ROUTING: { get: async () => "on" },
    CARR: { fetch: async () => Response.json(session) },
    ENGINE: {
      async fetch(request: Request) {
        const { pathname } = new URL(request.url);
        if (pathname === "/api/engine/deals")
          return Response.json({ schema_version: "local-deals-board.v2", actor: "joe", deals: [detail] });
        if (pathname === `/api/engine/deals/${dealId}`) return Response.json(detail);
        if (pathname === `/api/engine/deals/${dealId}/emails/${authorizedEmailId}`) {
          return Response.json({
            thread: [
              {
                activity_id: authorizedEmailId,
                sender_name: "Example Broker",
                happened_at: "2026-11-17T21:00:00Z",
                body: rawBody,
                folded: null,
                send_outcome: null,
              },
            ],
          });
        }
        if (pathname === `/api/engine/deals/${dealId}/emails/${unauthorizedEmailId}`) {
          return Response.json({ thread: [] });
        }
        return Response.json({ error: "not_found" }, { status: 404 });
      },
    },
  };
  const server = await startWorkerFixture({ assets: await appAssetSnapshot(), env });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  t.after(() => page.close());
  page.setDefaultTimeout(10_000);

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

  await page.goto(`${server.origin}/deals?mode=live&deal=${dealId}&tab=activity&email=${authorizedEmailId}`);
  const pane = page.locator(".activity-pane");
  await pane.getByText("AT&T's floor plan is attached.", { exact: true }).waitFor();

  await page.evaluate(
    ({ emailId, target }) => {
      const el = document.querySelector(`[data-email-quote-source="${emailId}"]`);
      if (!el) throw new Error("Missing data-email-quote-source in Deal Activity");
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      let node: Text | null = null;
      let start = -1;
      while (walker.nextNode()) {
        const current = walker.currentNode;
        if (!(current instanceof Text)) continue;
        const idx = (current.nodeValue ?? "").indexOf(target);
        if (idx !== -1) {
          node = current;
          start = idx;
          break;
        }
      }
      if (!node || start === -1) throw new Error(`Substring not found: ${target}`);
      const range = document.createRange();
      range.setStart(node, start);
      range.setEnd(node, start + target.length);
      const sel = window.getSelection();
      if (!sel) throw new Error("No selection");
      sel.removeAllRanges();
      sel.addRange(range);
      document.dispatchEvent(new Event("selectionchange"));
      el.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    },
    { emailId: authorizedEmailId, target: "AT&T's floor plan" },
  );

  const toolbar = pane.getByRole("region", { name: "Selected email quote", exact: true });
  await toolbar.waitFor();
  const askDoc = toolbar.getByRole("link", { name: "Ask Doc about this", exact: true });
  const href = await askDoc.getAttribute("href");
  assert.ok(href);
  const parsed = new URL(href, server.origin);
  assert.equal(parsed.pathname, "/doc-chats");
  assert.equal(parsed.searchParams.get("email"), authorizedEmailId);
  assert.equal(parsed.searchParams.get("deal"), dealId);
  const hash = new URLSearchParams(parsed.hash.slice(1));
  assert.equal(hash.get("quote"), "AT&amp;T&#39;s floor plan");
  assert.equal(rawBody.includes(hash.get("quote") ?? ""), true);
  assert.equal(hash.get("source_href"), `/deals?deal=${dealId}&tab=activity&email=${authorizedEmailId}`);

  // Clicking away dismisses the toolbar cleanly.
  await page.evaluate(() => {
    window.getSelection()?.removeAllRanges();
    document.dispatchEvent(new Event("selectionchange"));
  });
  await toolbar.waitFor({ state: "detached" });

  // Unauthorized email renders no quote toolbar.
  await page
    .locator(".deal-activity")
    .getByRole("button", { name: /Private partner mail/ })
    .click();
  await pane.getByText("This email's text isn't in your mailbox.").waitFor();
  assert.equal(await pane.locator("[data-email-quote-source]").count(), 0);
});
