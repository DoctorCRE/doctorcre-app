import assert from "node:assert/strict";
import { join } from "node:path";
import test, { after, before } from "node:test";
import { expect } from "@playwright/test";
import type { Page } from "playwright";
import { buildArtifact } from "../scripts/artifact.mjs";
import { temporaryDirectory } from "../scripts/temp-directory.mjs";
import { chromium } from "./browser-harness.mjs";
import { ownedFixtureServer } from "./fixture-probe.ts";
import { directoryFixture } from "./fixtures/vendor-directory.synthetic.mjs";
import { detail, emptyQuietFollowUps, lead, workspace } from "./leads-workspace-fixture.mjs";

let server: Awaited<ReturnType<typeof ownedFixtureServer>>;
let browser: Awaited<ReturnType<typeof chromium.launch>>;
before(async () => {
  const outDir = temporaryDirectory("partner-asks-");
  await buildArtifact({ root: process.cwd(), outDir });
  server = await ownedFixtureServer({ root: join(outDir, "site") });
  browser = await chromium.launch();
});
after(async () => {
  await browser?.close();
  await server?.close();
});

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const partners = { joe: id(98), dell: id(99) };
const date = "2026-11-25T16:00:00.000Z";
const dealId = id(10);
const leadId = id(20);
const vendorId = id(1);
const leadPartyId = id(120);
const leadRow = lead(20, { id: leadId, party_id: leadPartyId });
const dashboardPath = "/api/engine/home/inbox?view=dashboard&contract=home-inbox.v6";
const group = (items: unknown[] = []) => ({ count: items.length, items });
const dashboard = (items: unknown[] = []) => ({
  ok: true,
  schema_version: "home-inbox.v6",
  reminders: group(),
  inbox: group(items),
  waiting: group(),
});

function ask(n: number, title: string, kind: "deal" | "lead" | "vendor", assignment = false) {
  const notice = id(n);
  const target = { kind, id: { deal: dealId, lead: leadPartyId, vendor: vendorId }[kind] };
  const recordUrl = {
    deal: `/deals?deal=${target.id}`,
    lead: `/leads?lead=${target.id}`,
    vendor: `/relationships?node=party:${target.id}`,
  }[kind];
  const activityId = id(100 + n);
  const openUrl = assignment ? `${recordUrl}&step=${activityId}` : `${recordUrl}&activity=${activityId}`;
  const itemId = `partner_ask:${notice}`;
  return {
    item_id: itemId,
    card_id: itemId,
    source_type: "notification",
    kind: "partner_ask",
    source_id: notice,
    source_version: "0",
    source_state: "needs_attention",
    base_version: "0:0:inbox",
    title,
    context_label: "Example Practice",
    activity_at: date,
    completed_at: null,
    open_url: openUrl,
    disposition: "inbox",
    section: "inbox",
    tile: "inbox",
    kind_label: "Update",
    unseen: true,
    due_on: null,
    hold_until: null,
    snoozed_until: null,
    action_id: null,
    action_version: null,
    deal_id: kind === "deal" ? target.id : null,
    merged_source_ids: [notice],
    waiting_version: 0,
    waiting_on: null,
    partner_ask: {
      id: notice,
      author_id: partners.dell,
      recipient_id: partners.joe,
      target,
      source: assignment
        ? { kind: "assignment", next_step_id: activityId, change_id: 101 }
        : { kind: "note", activity_id: activityId },
      first_read_at: null,
      resolution: null,
      destination: {
        target,
        ...(assignment ? { next_step_id: activityId } : { activity_id: activityId }),
        open_url: openUrl,
      },
    },
  };
}

async function signIn(page: Page, theme: "light" | "dark", actor: keyof typeof partners = "joe") {
  await page.addInitScript(
    ({ theme, actor }) =>
      localStorage.setItem(
        "doctorcre.visual-preferences",
        JSON.stringify({ theme, walkthroughSeen: { [actor]: true } }),
      ),
    { theme, actor },
  );
  await page.route("**/auth/session", (route) =>
    route.fulfill({
      headers: { "x-doctorcre-partner-sign-in": "engine" },
      json: { actor: { slug: actor }, csrf_token: "synthetic" },
    }),
  );
  await page.route(`**${dashboardPath}&cover=other`, (route) =>
    route.fulfill({
      json: {
        ...dashboard(),
        cover: { user_id: partners[actor === "joe" ? "dell" : "joe"], name: actor === "joe" ? "Dell" : "Joe" },
      },
    }),
  );
}

async function pageFlags(page: Page, path: string, flags: string) {
  await page.route(
    (url) => url.pathname === path,
    async (route) => {
      const response = await route.fetch();
      await route.fulfill({ response, body: (await response.text()).replace("<html ", `<html ${flags} `) });
    },
  );
}

for (const width of [390, 1440]) {
  for (const theme of ["light", "dark"] as const) {
    for (const kind of ["deal", "lead", "vendor"] as const) {
      test(`${kind} notes address only a confirmed mention at ${width}px in ${theme} mode`, async (t) => {
        const actor = kind === "lead" ? "dell" : "joe";
        const name = actor === "joe" ? "Dell" : "Joe";
        const page = await browser.newPage({
          viewport: { width, height: 900 },
          colorScheme: theme,
          permissions: ["clipboard-read", "clipboard-write"],
        });
        t.after(() => page.close());
        page.setDefaultTimeout(3500);
        await signIn(page, theme, actor);
        const writes: unknown[] = [];
        await page.route("**/api/engine/activities", async (route) => {
          const body = route.request().postDataJSON();
          writes.push(body);
          if (writes.length === 1) return route.fulfill({ status: 503, json: { error: "unavailable" } });
          await route.fulfill({
            status: 201,
            json: { activity_id: id(50), ...(body.addressed_partner_id && { partner_ask_id: id(51) }) },
          });
        });
        if (kind === "deal") {
          const deal = { id: dealId, deal_id: dealId, name: "Example Deal", phase: "legal", owner: actor };
          await pageFlags(
            page,
            "/deals",
            "data-home-today-from-engine data-deals-from-engine data-deals-saves-from-engine",
          );
          await page.route("**/mcp", (route) => {
            const request = route.request().postDataJSON();
            const value =
              request.params.name === "get-deal-room"
                ? { ...deal, thread: [], correspondence: [], email_follow_ups: [], next_deal_saves: true }
                : { board_from_engine: true, next_deal_saves: true, actor, deals: [deal] };
            return route.fulfill({
              json: {
                jsonrpc: "2.0",
                id: request.id,
                result: { content: [{ type: "text", text: JSON.stringify(value) }] },
              },
            });
          });
          await page.goto(`${server.origin}/deals?mode=live&deal=${dealId}`);
          await page.getByRole("tab", { name: "Activity" }).click();
        } else if (kind === "lead") {
          await pageFlags(page, "/leads", "data-home-today-from-engine data-deals-saves-from-engine");
          await page.route("**/mcp", (route) => {
            const request = route.request().postDataJSON();
            const board = { ...workspace(), leads: [leadRow] };
            const value =
              request.params.name === "lead-board"
                ? { ...board, ...(request.params.arguments?.lead_id && { detail: detail(leadRow) }) }
                : emptyQuietFollowUps();
            return route.fulfill({
              json: {
                jsonrpc: "2.0",
                id: request.id,
                result: { content: [{ type: "text", text: JSON.stringify(value) }] },
              },
            });
          });
          await page.goto(`${server.origin}/leads?mode=live&lead=${leadId}`);
        } else {
          await pageFlags(
            page,
            "/vendors",
            "data-home-today-from-engine data-clients-vendors-from-engine data-deals-saves-from-engine",
          );
          await page.route("**/api/v1/business/**", (route) =>
            route.fulfill({ json: directoryFixture(route.request().url()) }),
          );
          await page.goto(`${server.origin}/vendors?mode=live&all=true&record=${vendorId}`);
        }
        const note = page.getByRole("textbox", { name: "Note", exact: true });
        await expect(note).toBeEnabled();
        await note.pressSequentially(`@${name}`);
        await page.getByRole("button", { name: `Ask ${name}`, exact: true }).click();
        await note.pressSequentially(" please check the floor plan");
        const confirm = page.waitForResponse("**/api/engine/activities");
        await page.getByRole("button", { name: "Add note", exact: true }).click();
        await confirm;
        await expect(note).toHaveValue(`@${name} please check the floor plan`);
        await expect(note.locator("xpath=ancestor::form").getByRole("status")).toHaveText(
          "Note couldn’t be confirmed. Retry to check the save.",
        );
        if (kind === "deal") {
          await page.locator("#panelClose").click();
          await page.getByRole("button", { name: "Example Deal", exact: true }).click();
          await page.getByRole("tab", { name: "Activity" }).click();
          await expect(note).toHaveValue(`@${name} please check the floor plan`);
          await expect(note.locator("xpath=ancestor::form").getByRole("status")).toHaveText(
            "Note couldn’t be confirmed. Retry to check the save.",
          );
        }
        const replay = page.waitForResponse("**/api/engine/activities");
        await page.getByRole("button", { name: "Add note", exact: true }).click();
        await replay;
        assert.deepEqual(writes[0], writes[1], "an uncertain save retries the same request and key");
        await expect(note).toHaveValue("");
        await page.evaluate((text) => navigator.clipboard.writeText(text), `@${name} see the other plan`);
        await note.press(process.platform === "darwin" ? "Meta+v" : "Control+v");
        await expect(note).toHaveValue(`@${name} see the other plan`);
        const plain = page.waitForResponse("**/api/engine/activities");
        await page.getByRole("button", { name: "Add note", exact: true }).click();
        await plain;
        assert.deepEqual(
          writes.slice(1).map((value) => {
            assert.ok(value && typeof value === "object" && "idempotency_key" in value);
            assert.match(String(value.idempotency_key), /^[a-f0-9-]{36}$/);
            const { idempotency_key: _, ...body } = value;
            return body;
          }),
          [
            {
              kind: "note",
              summary: `@${name} please check the floor plan`,
              target: { kind, id: { deal: dealId, lead: leadPartyId, vendor: vendorId }[kind] },
              addressed_partner_id: partners[actor === "joe" ? "dell" : "joe"],
            },
            {
              kind: "note",
              summary: `@${name} see the other plan`,
              target: { kind, id: { deal: dealId, lead: leadPartyId, vendor: vendorId }[kind] },
            },
          ],
        );
      });
    }

    for (const kind of ["lead", "vendor"] as const) {
      for (const entry of ["activity", "step"] as const) {
        test(`Home opens the exact ${kind} ${entry} at ${width}px in ${theme} mode`, async (t) => {
          const page = await browser.newPage({ viewport: { width, height: 900 }, colorScheme: theme });
          t.after(() => page.close());
          await signIn(page, theme);
          await pageFlags(page, "/", "data-home-today-from-engine");
          const isStep = entry === "step";
          const card = ask(5, "Check the floor plan", kind, isStep);
          const entryId = id(105);
          const partyId = card.partner_ask.target.id;
          const summary = isStep ? "Call about the floor plan" : "The original floor plan is ready.";
          const note = {
            id: entryId,
            summary: "The original floor plan is ready.",
            occurred_at: date,
            author_name: "Dell",
          };
          const latestNote = {
            ...note,
            id: id(106),
            summary: "The revised plan arrived.",
            occurred_at: "2026-11-26T16:00:00Z",
          };
          const step = { id: entryId, party_id: partyId, what: summary, status: "open" };
          await page.route(`**${dashboardPath}`, (route) => route.fulfill({ json: dashboard([card]) }));
          await page.route("**/api/engine/home/cards/*", (route) => route.fulfill({ json: card }));
          await page.route("**/mcp", (route) => {
            const request = route.request().postDataJSON();
            const leadRef = request.params.arguments?.lead_id;
            const board = { ...workspace(), leads: [leadRow] };
            const value =
              request.params.name === "lead-board"
                ? {
                    ...board,
                    ...(leadRef && {
                      detail: {
                        ...detail(leadRow),
                        id: leadRef,
                        notes: latestNote.summary,
                        plans: latestNote.summary,
                        note_entries: [latestNote, note],
                      },
                    }),
                  }
                : emptyQuietFollowUps();
            return route.fulfill({
              json: {
                jsonrpc: "2.0",
                id: request.id,
                result: { content: [{ type: "text", text: JSON.stringify(value) }] },
              },
            });
          });
          if (kind === "vendor") {
            // The local server requires an explicit opt-in to use the live adapter with intercepted reads.
            await page.route(
              (url) => url.pathname === "/relationships" && !url.searchParams.has("mode"),
              (route) => {
                const url = new URL(route.request().url());
                url.searchParams.set("mode", "live");
                return route.fulfill({ status: 302, headers: { location: url.href } });
              },
            );
          }
          const reads: URLSearchParams[] = [];
          await page.route("**/api/v1/business/relationships?**", (route) => {
            const params = new URL(route.request().url()).searchParams;
            reads.push(params);
            return route.fulfill({
              json: {
                schema: "carr-relationship-network.v1",
                observed_at: new Date().toISOString(),
                valid_until: new Date(Date.now() + 60_000).toISOString(),
                nodes: [{ id: `party:${vendorId}`, name: "Example Vendor", kind: "vendor", verticals: [] }],
                edges: [],
                referrals: [],
                suggestions: [],
                ...(params.has("activity") && {
                  focused_activity:
                    params.get("activity") === entryId ? { ...note, kind: "note", party_id: vendorId } : null,
                }),
                ...(params.has("step") && { focused_step: params.get("step") === entryId ? step : null }),
              },
            });
          });

          await page.goto(`${server.origin}/?mode=live`);
          await page.getByRole("link", { name: card.title, exact: true }).click();
          await page.getByRole("link", { name: isStep ? "Open assigned step" : "Open source note" }).click();

          const dialog = page.getByRole("dialog", { name: kind === "lead" ? "Dr. Example 20" : "Example Vendor" });
          const focusedEntry = dialog.locator(":focus");
          await expect(focusedEntry).toContainText(summary, { timeout: 3500 });
          await expect(focusedEntry).toBeInViewport();
          await expect(focusedEntry).toHaveCSS("outline-style", "solid");
          await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
          if (kind === "lead") await expect(dialog.getByText(latestNote.summary)).toBeVisible();
          if (kind === "vendor" || isStep) assert.equal(reads[0]?.get(entry), entryId);
          else assert.equal(reads.length, 0);
          assert.equal(await dialog.evaluate((node) => node.scrollWidth > node.clientWidth), false);
        });
      }
    }

    test(`Home reads and resolves exact asks at ${width}px in ${theme} mode`, async (t) => {
      const page = await browser.newPage({ viewport: { width, height: 900 }, colorScheme: theme });
      t.after(() => page.close());
      page.setDefaultTimeout(4500);
      await signIn(page, theme);
      await pageFlags(page, "/", "data-home-today-from-engine");
      const note = ask(1, "@Joe check the floor plan", "deal");
      const assignment = ask(2, "Call the practice", "lead", true);
      const step = ask(3, "@Joe check the quote", "vendor");
      const race = ask(4, "@Joe send the schedule", "lead");
      const cards = [note, assignment, step, race];
      const active = new Set(cards.map((card) => card.item_id));
      const read = new Set<string>();
      const posted: { path: string; body: unknown }[] = [];
      let conflict = true;
      const stateOf = (card: typeof note) =>
        read.has(card.item_id)
          ? { ...card, unseen: false, partner_ask: { ...card.partner_ask, first_read_at: date } }
          : card;
      await page.route(`**${dashboardPath}`, (route) =>
        route.fulfill({ json: dashboard(cards.filter((card) => active.has(card.item_id)).map(stateOf)) }),
      );
      await page.route("**/api/engine/home/cards/*", (route) => {
        const itemId = decodeURIComponent(new URL(route.request().url()).pathname.split("/").at(-1) ?? "");
        const card = cards.find((row) => row.item_id === itemId);
        return card ? route.fulfill({ json: stateOf(card) }) : route.fulfill({ status: 404 });
      });
      await page.route("**/api/engine/home/partner-asks/**", async (route) => {
        const path = new URL(route.request().url()).pathname;
        const [, notice, action] = /\/([^/]+)\/([^/]+)$/.exec(path) ?? [];
        const card = cards.find((row) => row.partner_ask.id === notice);
        assert.ok(card);
        posted.push({ path, body: route.request().postDataJSON() });
        if (action === "read") {
          read.add(card.item_id);
          if (card === assignment) active.delete(card.item_id);
          return route.fulfill({ json: { notice_id: notice, first_read_at: date } });
        }
        if (card === step && conflict) {
          conflict = false;
          return route.fulfill({ status: 409, json: { error: "open_step_exists", next_step_id: id(77) } });
        }
        active.delete(card.item_id);
        const activity_id = id(78);
        const next_step_id = id(79);
        const isReply = card === note || card === race;
        return route.fulfill({
          status: card === race ? 409 : 200,
          json: {
            ...(card === race && { error: "already_decided" }),
            notice_id: notice,
            first_read_at: date,
            resolution: isReply ? { kind: "reply", activity_id } : { kind: "step", next_step_id, change_id: 12 },
            destination: {
              target: card.partner_ask.target,
              ...(isReply ? { activity_id } : { next_step_id }),
              open_url: card.open_url.replace(
                /&activity=[^&]+$/,
                isReply ? `&activity=${activity_id}` : `&step=${next_step_id}`,
              ),
            },
          },
        });
      });
      await page.goto(`${server.origin}/?mode=live`);
      const exact = async (card: typeof note) => {
        const response = page.waitForResponse(
          (answer) => decodeURIComponent(new URL(answer.url()).pathname) === `/api/engine/home/cards/${card.item_id}`,
        );
        await page.getByRole("link", { name: card.title, exact: true }).click();
        await response;
      };
      const button = (name: string) => page.getByRole("button", { name, exact: true });
      const close = async () => button(width === 390 ? "Back" : "Close").click();
      await exact(note);
      assert.equal(posted.length, 0);
      await expect(page.getByText("Note from Dell", { exact: true })).toBeVisible();
      await expect(page.getByRole("link", { name: "Open source note" })).toHaveAttribute("href", note.open_url);
      await expect(page.getByRole("link", { name: "Example Practice" })).toHaveAttribute(
        "href",
        `/deals?deal=${dealId}`,
      );
      await button("Mark read").click();
      await expect(button("Mark read")).toHaveCount(0);
      await expect(button("Reply")).toBeEnabled();
      await close();
      await exact(note);
      await button("Reply").click();
      await page.getByRole("textbox", { name: "Reply" }).fill("The floor plan is ready.");
      await button("Save reply").click();
      await expect(
        page.locator(".home-partner-ask").getByRole("status").filter({ hasText: "Reply saved." }),
      ).toBeVisible();
      await expect(page.getByRole("link", { name: "Open reply" })).toHaveAttribute(
        "href",
        `/deals?deal=${dealId}&activity=${id(78)}`,
      );
      await close();

      await exact(assignment);
      await expect(page.getByText("Step assigned by Dell", { exact: true })).toBeVisible();
      await expect(button("Reply")).toHaveCount(0);
      await expect(button("Make it my step")).toHaveCount(0);
      await button("Mark read").click();
      await expect(page.locator(`[data-inbox-row="${assignment.item_id}"]`)).toHaveCount(0);

      await exact(step);
      await button("Make it my step").click();
      await page.getByRole("textbox", { name: "Step" }).fill("Review the quote");
      await page.getByLabel("Due date").fill("2026-12-04");
      await button("Save step").click();
      await expect(page.getByRole("alert")).toContainText("You already have an open step on this record.");
      await expect(button("Save step")).toBeEnabled();
      await expect(page.getByRole("link", { name: "Open existing step" })).toHaveAttribute(
        "href",
        `/relationships?node=party:${vendorId}&step=${id(77)}`,
      );
      await button("Save step").click();
      await expect(
        page.locator(".home-partner-ask").getByRole("status").filter({ hasText: "Step saved." }),
      ).toBeVisible();
      await expect(page.getByRole("link", { name: "Open step" })).toHaveAttribute(
        "href",
        `/relationships?node=party:${vendorId}&step=${id(79)}`,
      );
      await close();

      await exact(race);
      await button("Make it my step").click();
      await page.getByRole("textbox", { name: "Step" }).fill("Send the schedule");
      await page.getByLabel("Due date").fill("2026-12-05");
      await button("Save step").click();
      await expect(
        page.locator(".home-partner-ask").getByRole("status").filter({ hasText: "A reply was already saved." }),
      ).toBeVisible();
      await expect(page.getByRole("link", { name: "Open reply" })).toHaveAttribute(
        "href",
        `/leads?lead=${leadPartyId}&activity=${id(78)}`,
      );
      const keys = new Set();
      assert.deepEqual(
        posted.map(({ path, body }) => {
          assert.ok(body && typeof body === "object" && "idempotency_key" in body);
          const { idempotency_key, ...rest } = body;
          assert.match(String(idempotency_key), /^[a-f0-9-]{36}$/);
          keys.add(idempotency_key);
          return [path.split("/").slice(-2).join("/"), rest];
        }),
        [
          [`${id(1)}/read`, {}],
          [`${id(1)}/reply`, { target: note.partner_ask.target, summary: "The floor plan is ready." }],
          [`${id(2)}/read`, {}],
          [`${id(3)}/make-step`, { target: step.partner_ask.target, what: "Review the quote", due_on: "2026-12-04" }],
          [`${id(3)}/make-step`, { target: step.partner_ask.target, what: "Review the quote", due_on: "2026-12-04" }],
          [`${id(4)}/make-step`, { target: race.partner_ask.target, what: "Send the schedule", due_on: "2026-12-05" }],
        ],
      );
      assert.equal(keys.size, posted.length);
    });
  }
}

test("vendor shared note survives async panel redraws while typing and confirming a mention", async (t) => {
  const page = await browser.newPage({ viewport: { width: 390, height: 900 }, colorScheme: "dark" });
  t.after(() => page.close());
  page.setDefaultTimeout(3500);
  await signIn(page, "dark", "joe");
  await pageFlags(
    page,
    "/vendors",
    "data-home-today-from-engine data-clients-vendors-from-engine data-deals-saves-from-engine",
  );
  await page.route("**/api/v1/business/**", (route) =>
    route.fulfill({ json: directoryFixture(route.request().url()) }),
  );
  const editorGate = Promise.withResolvers<void>();
  const roleGate = Promise.withResolvers<void>();
  await page.route("**/ui-party-editor.generated.js", async (route) => {
    await editorGate.promise;
    await route.continue();
  });
  await page.route(`**/api/engine/parties/${vendorId}`, async (route) => {
    await roleGate.promise;
    await route.fulfill({ status: 404, json: { error: "not_found" } });
  });

  await page.goto(`${server.origin}/vendors?mode=live&all=true&record=${vendorId}`);
  const note = page.getByRole("textbox", { name: "Note", exact: true });
  await expect(note).toBeEnabled();

  await note.pressSequentially("@De");
  const roleRequested = page.waitForRequest(`**/api/engine/parties/${vendorId}`);
  editorGate.resolve();
  await roleRequested;
  await page.keyboard.type("ll");

  const askDell = page.getByRole("button", { name: "Ask Dell", exact: true });
  await expect(askDell).toBeVisible();
  roleGate.resolve();
  await expect(page.getByText("Could not load the relationship.")).toBeVisible();
  await expect(askDell).toBeVisible();
  await askDell.click();
  await page.keyboard.type(" please check the floor plan");
  await expect(note).toHaveValue("@Dell please check the floor plan");
});
