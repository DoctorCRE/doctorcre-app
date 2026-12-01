import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import test from "node:test";
import type { Page } from "playwright";
import { appAssetSnapshot } from "../scripts/fixture-app-assets.mjs";
import { startWorkerFixture } from "../scripts/fixture-http.mjs";
import worker from "../src/worker.js";
import { chromium, pausedClock, settles } from "./browser-harness.mjs";

const party = "00000000-0000-4000-8000-000000000001";
const note = { activity_id: party, by: "dell", at: "2026-11-18T15:40:00Z", summary: "First line\nSecond line" };

function wordsSplitAcrossLines(elements: Element[]) {
  return elements.flatMap((element) => {
    const text = element.firstChild;
    if (!text?.textContent) return [];
    return [...text.textContent.matchAll(/\S+/g)].flatMap((word) => {
      const range = document.createRange();
      range.setStart(text, word.index);
      range.setEnd(text, word.index + word[0].length);
      return new Set([...range.getClientRects()].map((rect) => rect.top)).size > 1 ? [word[0]] : [];
    });
  });
}

async function routeWorker(page: Page, env: Parameters<typeof worker.fetch>[1]) {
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
}

test("partners see and manage prospects from Deals", async (t) => {
  const actor = "joe";
  const session = { actor: { slug: actor }, csrf_token: "synthetic-csrf" };
  const CARR = { fetch: async () => Response.json(session) };
  const server = await startWorkerFixture({ assets: await appAssetSnapshot(), env: { CARR } });
  t.after(() => server.close());
  await mkdir("out/test-artifacts/name-matches", { recursive: true });
  const browser = await chromium.launch();
  t.after(() => browser.close());

  for (const width of [1440, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    try {
      await page.clock.setFixedTime(new Date("2026-11-18T17:00:00Z"));
      let notes = [note];
      const step = { next_step_id: party, owner: actor, what: "Call again", due_on: "2026-11-19", change_id: 8 };
      const prospect = {
        party_id: party,
        name: "Example Elm Practice",
        how_found: "referral",
        owner: null,
        needs_attention: true,
        follow_ups: [step],
        latest_note: note,
        change_id: 12,
      };
      const birchProspect = {
        ...prospect,
        party_id: "00000000-0000-4000-8000-000000000006",
        name: "Example Birch Practice",
        owner: "dell",
        how_found: "not_recorded",
        needs_attention: false,
        latest_note: { ...note, by: "agent" },
        follow_ups: [{ ...step, owner: "dell", due_on: "2026-11-12" }],
      };
      const known = { id: "00000000-0000-4000-8000-000000000002", display_name: "Known Example", kind: "person" };
      const matchedClient = {
        id: "00000000-0000-4000-8000-000000000004",
        display_name: "Client Example",
        kind: "company",
        city: "Austin",
        deal_count: 3,
        is_national_account: true,
      };
      const renewalLease = {
        lease_id: "00000000-0000-4000-8000-000000000010",
        address: "10 Example Road",
        expiration_on: "2031-06-01",
        renewed_by: { deal_id: party, name: "Example Prior Renewal" },
      };
      const storedParty = {
        ...matchedClient,
        id: "00000000-0000-4000-8000-000000000007",
        kind: "person",
        city: null,
        deal_count: 1,
        is_national_account: false,
      };
      const storedTwin = { ...storedParty, id: "00000000-0000-4000-8000-000000000009", city: "Waco", deal_count: 0 };
      const missingHowFound = {
        ...storedParty,
        id: "00000000-0000-4000-8000-000000000008",
        display_name: "Example Outside Practice",
      };
      const dealId = "00000000-0000-4000-8000-000000000003";
      const newName = "Example Pine Prospect";
      let prospects = [prospect, birchProspect];
      const convertedNotes: { kind: string; text: string }[] = [];
      let conversionAttempts = 0;
      type CreatedDeal = { id: string; name: string; owner: string; phase: string; client_name: string };
      let converted: CreatedDeal | undefined;
      let conversionKey: string | undefined;
      let refuseConversion = true;
      const existingDeal = {
        id: "00000000-0000-4000-8000-000000000011",
        name: "Example Maple Deal",
        owner: actor,
        phase: "pending",
        client_name: "Example Maple",
      };
      const deals: CreatedDeal[] = [existingDeal];
      const board = { schema_version: "local-deals-board.v2", actor, deals };
      let enabled = false;
      let savesEnabled = false,
        prospectsDown = false,
        firstNote = true;
      const writeKeys: string[] = [];
      const env = {
        GIT_SHA: "0".repeat(40),
        APP_ENV: "fixture",
        ENGINE_ROUTING: {
          get: async (key: string) => (enabled && (key === "deals-from-engine" || savesEnabled) ? "on" : null),
        },
        CARR: {
          fetch: async (request: Request) => {
            if (new URL(request.url).pathname !== "/mcp") return Response.json(session);
            const { id, params } = await request.json();
            assert.notEqual(params.name, "new-deal", "a conversion must never reach the legacy writer");
            return Response.json({
              jsonrpc: "2.0",
              id,
              result: {
                content: [{ type: "text", text: JSON.stringify(params.name === "deal-room-board" ? board : {}) }],
              },
            });
          },
        },
        ENGINE: {
          fetch: async (request: Request) => {
            const path = new URL(request.url).pathname;
            if (request.method === "POST") {
              const body = await request.json();
              assert.equal(request.headers.get("x-carr-csrf"), session.csrf_token);
              assert.match(body.idempotency_key, /^[\da-f-]{36}$/);
              if (path === "/api/engine/prospects") {
                if (body.party_id === known.id)
                  return Response.json(
                    { error: "not_a_prospect", party_id: known.id, deal_ids: [dealId] },
                    { status: 409 },
                  );
                if (body.party_id === matchedClient.id)
                  return Response.json({ error: "already_client", party_id: matchedClient.id }, { status: 409 });
                assert.partialDeepStrictEqual(body, {
                  name: newName,
                  kind: "company",
                  how_found: "referral",
                  note: "First conversation",
                });
                const party_id = "00000000-0000-4000-8000-000000000005";
                prospects.push({ ...prospect, party_id, name: newName, needs_attention: false });
                return Response.json({ party_id }, { status: 201 });
              }
              if (path.endsWith("/changes")) {
                assert.equal(body.seen_change_id, prospect.change_id++);
                Object.assign(prospect, body.fields);
                return Response.json({ party_id: party, change_id: prospect.change_id });
              }
              if (path.endsWith("/drop")) {
                assert.equal(body.reason, "No longer looking");
                prospects = prospects.filter((row) => row.party_id !== party);
                return Response.json({ party_id: party, stage: "archived" });
              }
              if (path === "/api/engine/deals") {
                conversionAttempts++;
                if (body.client_id === missingHowFound.id)
                  return Response.json(
                    { error: "database_refused_the_statement", rule: "lead_or_client_how_found" },
                    { status: 422 },
                  );
                assert.deepEqual(body, {
                  idempotency_key: body.idempotency_key,
                  prospect_id: birchProspect.party_id,
                  client_id: width === 1440 ? matchedClient.id : storedParty.id,
                  name: "Example Edited Deal",
                  owner: "joe",
                  phase: "research",
                  kind: "lease",
                  ...(width === 1440
                    ? { reason: "renewal", renews_lease_id: renewalLease.lease_id }
                    : { reason: "start_up" }),
                });
                if (refuseConversion) {
                  refuseConversion = false;
                  return Response.json({ error: "not_a_prospect" }, { status: 409 });
                }
                const replay = body.idempotency_key === conversionKey;
                assert.ok(replay || !converted, "a retry must keep the original key");
                if (!replay) {
                  conversionKey = body.idempotency_key;
                  converted = {
                    id: dealId,
                    name: body.name,
                    owner: body.owner,
                    phase: body.phase,
                    client_name: matchedClient.display_name,
                  };
                  board.deals.push(converted);
                  prospects = prospects.filter((row) => row.party_id !== birchProspect.party_id);
                  if (width === 1440) return Response.json({ error: "engine_unavailable" }, { status: 503 });
                }
                return Response.json(
                  { deal_id: dealId, change_id: 24, phase_changed_at: note.at, ...(replay && { replayed: true }) },
                  { status: replay ? 200 : 201 },
                );
              }
              if (path.endsWith("/activities")) {
                if (body.about[0].deal_id) {
                  assert.deepEqual(body.about, [{ deal_id: dealId }]);
                  assert.equal(body.summary, "Edited before saving");
                  convertedNotes.push({ kind: "note", text: body.summary });
                  return Response.json({ activity_id: party }, { status: 201 });
                }
                assert.deepEqual(body.about, [{ party_id: party }]);
                assert.equal(body.kind, "note");
                if (body.summary === "Save refused for account")
                  return Response.json({ error: "actor_not_provisioned" }, { status: 422 });
                if (body.summary === "Save refused for data")
                  return Response.json({ error: "database_refused_the_statement" }, { status: 422 });
                if (!writeKeys.includes(body.idempotency_key))
                  notes = [{ ...note, activity_id: crypto.randomUUID(), summary: body.summary, by: actor }, ...notes];
                writeKeys.push(body.idempotency_key);
                if (firstNote) {
                  firstNote = false;
                  return Response.json({ error: "engine_unavailable" }, { status: 503 });
                }
                return Response.json({ activity_id: party }, { status: 201 });
              }
              assert.equal(path, "/api/engine/next-steps");
              assert.equal(body.replaces, "current");
              assert.equal(body.party_id, party);
              assert.equal(body.seen_current_step.next_step_id, step.next_step_id);
              if (body.seen_current_step.change_id !== step.change_id)
                return Response.json({ error: "version_conflict" }, { status: 409 });
              Object.assign(step, { what: body.what, due_on: body.due_on });
              return Response.json({ next_step_id: party }, { status: 201 });
            }
            if (path.endsWith("/leases"))
              return Response.json(path === `/api/engine/clients/${matchedClient.id}/leases` ? [renewalLease] : []);
            if (path.endsWith("/parties/search")) {
              const params = new URL(request.url).searchParams;
              const query = params.get("query");
              assert.equal(params.has("role"), false);
              if (query === "Knownx") return Response.json({ error: "engine_unavailable" }, { status: 503 });
              return Response.json({
                parties: [known, matchedClient, storedParty, storedTwin, missingHowFound].filter((match) =>
                  match.display_name.startsWith(query ?? ""),
                ),
              });
            }
            if (path === `/api/engine/deals/${dealId}`)
              return Response.json({ ...converted, deal_id: dealId, email_follow_ups: [], thread: convertedNotes });
            if (path.endsWith("/prospects")) {
              return savesEnabled && !prospectsDown
                ? Response.json({ count: prospects.length, prospects })
                : Response.json({ error: "engine_unavailable" }, { status: 503 });
            }
            if (path.endsWith(birchProspect.party_id))
              return converted
                ? new Response(null, { status: 404 })
                : Response.json({
                    ...birchProspect,
                    notes: [birchProspect.latest_note, { ...note, activity_id: birchProspect.party_id, by: null }],
                  });
            if (path.endsWith(party)) return Response.json({ ...prospect, notes });
            return Response.json(board);
          },
        },
      };
      assert.equal((await worker.fetch(new Request(`${server.origin}/api/engine/prospects`), env)).status, 404);
      enabled = true;
      const blocked = await worker.fetch(
        new Request(`${server.origin}/api/engine/prospects/note`, { method: "POST" }),
        env,
      );
      assert.equal(blocked.status, 404);
      await routeWorker(page, env);
      const birchName = page.getByRole("button", { name: birchProspect.name, exact: true });
      const birchDetail = page.getByRole("dialog", { name: birchProspect.name });
      const turn = birchDetail.getByRole("button", { name: "Turn into deal" });
      await page.goto(`${server.origin}/deals?mode=live`);
      await page
        .locator("#boardAsOf")
        .filter({ hasText: /^Updated / })
        .waitFor();
      const lane = page.locator("#prospectsLane");
      const loadError = page.getByRole("alert").filter({ hasText: "Could not load prospects." });
      assert.equal(await lane.count(), 0, `Prospects lane should be absent at ${width}px before the switch`);
      assert.equal(await loadError.count(), 0);
      assert.equal(await turn.count(), 0);
      for (const suffix of ["", `/${party}`, "/search?query=Example"]) {
        const response = await worker.fetch(new Request(`${server.origin}/api/engine/prospects${suffix}`), env);
        assert.equal(response.status, 404);
        assert.deepEqual(await response.json(), { error: "not_found" });
      }

      const blockedConversion = await worker.fetch(
        new Request(`${server.origin}/mcp`, {
          method: "POST",
          headers: { "content-type": "application/json", "x-carr-csrf": session.csrf_token },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: {
              name: "new-deal",
              arguments: { prospect_id: birchProspect.party_id },
            },
          }),
        }),
        env,
      );
      const { result } = await blockedConversion.json();
      assert.equal(JSON.parse(result.content[0].text).error, "reload_deals");

      savesEnabled = true;
      await page.reload();
      const open = page.getByRole("button", { name: "Example Elm Practice" });
      await open.waitFor();
      assert.equal(await open.count(), 1);
      assert.equal(await loadError.count(), 0);
      assert.equal(
        await page
          .locator("#kanban")
          .evaluate((element) => getComputedStyle(element).gridTemplateColumns.split(" ").length),
        width === 390 ? 1 : 8,
      );
      if (width === 1440) {
        await page.setViewportSize({ width: 1280, height: 900 });
        const kanban = page.locator("#kanban");
        assert.equal(await page.locator("#appTodayToggle").count(), 0);
        assert.equal(await page.locator("#appToday").isVisible(), false);
        const columnsKeepWidth = () =>
          kanban
            .locator(".kanban-column[data-column]")
            .evaluateAll((columns) => columns.every((column) => column.getBoundingClientRect().width >= 119.5));
        assert.equal(await columnsKeepWidth(), true, "columns keep their minimum width at 1280px");
        const longName = "Example Electroencephalographyassociates";
        deals.push(
          ...["pending", "research", "site_selection", "negotiation", "legal", "due_diligence", "closing"].flatMap(
            (phase, p) =>
              Array.from({ length: 12 }, (_, i) => ({
                ...existingDeal,
                id: `00000000-0000-4000-8000-0000000${p + 1}${String(i).padStart(4, "0")}`,
                name: `Example Sonography Garabadian ${i}`,
                phase,
              })),
          ),
          { ...existingDeal, id: "00000000-0000-4000-8000-000000080000", name: longName, phase: "research" },
        );
        await page.reload();
        await open.waitFor();
        const headings = kanban.locator(".kanban-column > h3");
        for (const narrow of [1400, 1280, 1024]) {
          await page.setViewportSize({ width: narrow, height: 900 });
          assert.match((await headings.allTextContents()).join(" "), /Negotiating\s*12/);
          if (narrow === 1280)
            assert.equal(await columnsKeepWidth(), true, "columns with a two-digit count keep their width at 1280px");
          assert.deepEqual(
            await headings.locator("button > span").evaluateAll(wordsSplitAcrossLines),
            [],
            `no phase name breaks inside a word at ${narrow}px`,
          );
          if (narrow !== 1024)
            assert.deepEqual(
              await kanban.locator(".kanban-column[data-column] .card-open").evaluateAll(wordsSplitAcrossLines),
              [longName.split(" ")[1]],
              `only a word wider than its card breaks at ${narrow}px`,
            );
          assert.deepEqual(
            await kanban
              .locator(".kanban-card")
              .evaluateAll((cards) =>
                cards.filter((card) => card.scrollWidth > card.clientWidth).map((card) => card.textContent),
              ),
            [],
            `card contents stay inside their cards at ${narrow}px`,
          );
          assert.equal(
            new Set(await headings.evaluateAll((nodes) => nodes.map((node) => node.getBoundingClientRect().height)))
              .size,
            1,
            `phase headings keep one height at ${narrow}px`,
          );
        }
        deals.splice(1);
        await page.setViewportSize({ width: 1280, height: 900 });
        prospectsDown = true;
        await page.reload();
        const retry = lane.getByRole("button", { name: "Try again" });
        await retry.waitFor();
        assert.equal(await columnsKeepWidth(), true);
        for (const narrow of [1280, 1100]) {
          await page.setViewportSize({ width: narrow, height: 900 });
          const [laneBox, retryBox] = await Promise.all([lane.boundingBox(), retry.boundingBox()]);
          assert.ok(
            laneBox && retryBox && retryBox.x + retryBox.width <= laneBox.x + laneBox.width,
            `Try again stays inside the lane at ${narrow}px`,
          );
        }
        prospectsDown = false;
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.reload();
        await open.waitFor();
      }
      assert.match((await lane.textContent()) ?? "", /Unclaimed[\s\S]*Needs attention[\s\S]*Thu, Nov 19/);
      assert.equal(
        await lane
          .locator(".work-card-meta")
          .first()
          .evaluate((element) => element.clientWidth > (element.parentElement?.clientWidth ?? 0) / 2),
        true,
      );
      if (width === 1440) {
        const headline = page.locator("#boardLive");
        const chips = page.locator("#boardChips");
        const birch = lane.getByRole("button", { name: "Example Birch Practice" });
        await birch.waitFor();
        await settles(async () => assert.match((await headline.textContent()) ?? "", / · 2 prospects$/));
        assert.match((await lane.textContent()) ?? "", /Dell · Due Thu, Nov 12 \(6 days late\)/);
        assert.match((await lane.textContent()) ?? "", /Written by the assistant · Wed, Nov 18(?:,| at) 9:40 AM/);
        await chips.getByRole("button", { name: "Joe", exact: true }).click();
        await birch.waitFor({ state: "detached" });
        await open.waitFor();
        await settles(async () => assert.match((await headline.textContent()) ?? "", / · 1 prospect$/));
        await chips.getByRole("button", { name: "Dell", exact: true }).click();
        await birch.waitFor();
        await open.waitFor();
        await settles(async () => assert.match((await headline.textContent()) ?? "", / · 2 prospects$/));
        await birch.click();
        const claimedDetail = page.getByRole("dialog", { name: "Example Birch Practice" });
        await claimedDetail.getByText("Claimed by Dell", { exact: true }).waitFor();
        await claimedDetail.getByText("How found · Not recorded", { exact: true }).waitFor();
        await claimedDetail.getByText(/^Author not recorded ·/).waitFor();
        await page.goto(`${server.origin}/deals?mode=live&filter=flagged`);
        await open.waitFor();
        assert.equal(await birch.count(), 0);
        await settles(async () => assert.match((await headline.textContent()) ?? "", / · 1 prospect$/));
        await page.goto(`${server.origin}/deals?mode=live`);
        await open.waitFor();
      }
      const prospectNames = [prospect.name, birchProspect.name];
      const entries = lane.getByRole("article");
      const deal = page.getByRole("button", { name: existingDeal.name, exact: true });
      await deal.waitFor();
      assert.equal(
        await deal.evaluate((button) => button.closest("[data-column]")?.previousElementSibling?.id),
        "prospectsLane",
      );
      const titles = () => entries.getByRole("heading").allTextContents();
      assert.deepEqual(await titles(), prospectNames);
      const tileRadius = await entries.first().evaluate((entry) => getComputedStyle(entry).borderRadius);
      assert.notEqual(tileRadius, "0px");
      const tileText = await entries.allTextContents();
      await page.screenshot({ path: `out/test-artifacts/prospect-list-rows/board-${width}.png` });

      const list = page.getByRole("button", { name: "List", exact: true });
      await list.click();
      await settles(async () =>
        assert.equal(await entries.first().evaluate((entry) => getComputedStyle(entry).borderRadius), "0px"),
      );
      assert.deepEqual(await titles(), prospectNames);
      assert.deepEqual(await entries.allTextContents(), tileText);
      const dealBox = await deal.boundingBox();
      const prospectBox = await entries.first().boundingBox();
      assert.ok(dealBox && prospectBox && dealBox.y + dealBox.height <= prospectBox.y);
      const titleBox = await open.boundingBox();
      const noteBox = await entries.first().getByText("First line", { exact: true }).boundingBox();
      assert.ok(titleBox && noteBox);
      if (width === 1440) {
        const row = entries.first();
        const columns = page.locator(".deal-list-head");
        const followUp = await row.getByText("Joe · Due Thu, Nov 19", { exact: true }).boundingBox();
        const author = await row.getByText(/^Dell · Wed, Nov 18/).boundingBox();
        const claimant = await row.locator(".work-card-meta").boundingBox();
        const nextStep = await columns.getByText("Next step", { exact: true }).boundingBox();
        const owner = await columns.getByText("Owner", { exact: true }).boundingBox();
        assert.ok(followUp && author && claimant && nextStep && owner);
        assert.equal(followUp.x, noteBox.x, "the follow-up aligns with the note");
        assert.equal(author.x, noteBox.x, "the author aligns with the note");
        assert.equal(noteBox.x, nextStep.x, "prospect details align with Next step");
        assert.equal(claimant.x, owner.x, "the claimant aligns with Owner");
      } else {
        assert.ok(noteBox.y >= titleBox.y + titleBox.height);
      }
      if (width === 390) await entries.first().evaluate((entry) => entry.scrollIntoView({ block: "center" }));
      await page.screenshot({ path: `out/test-artifacts/prospect-list-rows/list-${width}.png` });
      await birchName.click();
      await birchDetail.getByText("Claimed by Dell", { exact: true }).waitFor();
      await birchDetail.getByRole("button", { name: "Back to Deals" }).click();
      await open.click();
      const dialog = page.getByRole("dialog", { name: "Example Elm Practice" });
      await dialog.waitFor();
      assert.match((await dialog.textContent()) ?? "", /Referral[\s\S]*Call again[\s\S]*First line/);
      await dialog.getByRole("button", { name: "Back to Deals" }).click();
      await page.getByRole("button", { name: "Board", exact: true }).click();
      await settles(async () =>
        assert.equal(await entries.first().evaluate((entry) => getComputedStyle(entry).borderRadius), tileRadius),
      );
      assert.deepEqual(await titles(), prospectNames);
      await list.click();
      await open.click();
      await dialog.getByRole("button", { name: "Turn into deal" }).click();
      const unclaimedForm = page.getByRole("dialog", { name: "Add deal" });
      const unclaimedOwner = unclaimedForm.getByLabel("Owner");
      assert.equal(await unclaimedOwner.inputValue(), "");
      assert.equal(await unclaimedOwner.evaluate((control) => control.matches(":invalid")), true);
      await unclaimedForm.getByRole("button", { name: "Cancel" }).click();
      await dialog.waitFor();
      notes = [{ ...note, activity_id: crypto.randomUUID(), summary: "Other partner update" }, ...notes];
      await dialog.getByRole("button", { name: "Reload prospect" }).click();
      await dialog.getByText("Other partner update", { exact: true }).waitFor();
      const summary = dialog.getByRole("textbox", { name: "Your follow-up", exact: true });
      const date = dialog.getByLabel("Follow-up date");
      const saveFollowUp = dialog.getByRole("button", { name: "Set your follow-up" });
      await summary.fill("Send the details");
      assert.equal(await date.evaluate((input) => input.matches(":invalid")), true);
      await date.fill("   ");
      await saveFollowUp.click();
      assert.equal(await date.getAttribute("aria-invalid"), "true", "a spaces-only required date is rejected");
      await dialog.getByText("Enter a date.", { exact: true }).waitFor();
      assert.equal(await date.and(page.locator(":focus")).count(), 1);

      const input = dialog.getByRole("textbox", { name: "Add note" });
      await input.fill("- Ask about parking");
      await input.press("End");
      await input.press("Shift+Enter");
      assert.equal(await input.inputValue(), "- Ask about parking\n- ", "a prospect note continues dash bullets");
      await page.keyboard.insertText("Check access");
      const multiline = "- Ask about parking\n- Check access";
      assert.equal(await dialog.getByRole("button", { name: "Save note", exact: true }).count(), 0);
      await input.press("Enter");
      const checkOutcome = dialog.getByRole("button", { name: "Check outcome" });
      await checkOutcome.waitFor();
      if (width === 1440) {
        await dialog.getByRole("button", { name: "Back to Deals" }).click();
        await open.click();
        await input.fill("New draft");
        await input.press("Enter");
        await checkOutcome.click();
        await settles(async () => assert.equal(await input.isEnabled(), true));
        assert.equal(await input.inputValue(), "New draft");
        assert.equal(writeKeys.length, 2);
        assert.equal(writeKeys[0], writeKeys[1]);
        assert.equal(notes[0]?.summary, multiline);
        await input.press("Enter");
        await dialog.getByText("New draft", { exact: true }).waitFor();
        assert.notEqual(writeKeys[2], writeKeys[1]);
        await input.fill("Save refused for account");
        await input.press("Enter");
        await dialog.getByText("Your account is not set up to save prospects. Ask the app administrator.").waitFor();
        await input.fill("Save refused for data");
        await input.press("Enter");
        await dialog.getByText("The change was refused. Reload the prospect, then try again.").waitFor();
        await summary.fill("Send the details");
        await date.fill("2026-11-20");
        assert.equal(await date.getAttribute("aria-invalid"), "false");
        step.change_id++;
        step.what = "Other follow-up";
        await dialog.getByRole("button", { name: "Reload prospect", exact: true }).click();
        await dialog.getByText(/Other follow-up/).waitFor();
        await saveFollowUp.click();
        await dialog.getByText("This prospect changed while you were editing.").waitFor();
        assert.equal(await summary.inputValue(), "Send the details");
        await dialog.getByRole("button", { name: "Reload changes", exact: true }).click();
        await dialog.getByText(/Other follow-up/).waitFor();
        await saveFollowUp.click();
        await dialog.getByText(/Send the details · Due Fri, Nov 20/).waitFor();
      } else {
        await checkOutcome.click();
        await dialog.getByText(/Check access/).waitFor();
        assert.equal(notes[0]?.summary, multiline);
      }

      const claim = dialog.getByRole("button", { name: "Claim", exact: true });
      const reason = dialog.getByLabel("Reason", { exact: true });
      const drop = dialog.getByRole("button", { name: "Drop prospect", exact: true });
      const background = (button: HTMLElement) => getComputedStyle(button).backgroundColor;
      await settles(async () => assert.equal(await drop.evaluate(background), await claim.evaluate(background)));
      assert.equal(await reason.isVisible(), false);
      await claim.click();
      await dialog.getByRole("button", { name: "Hand off to Dell" }).click();
      await dialog.getByText(/^Claimed by Dell/).waitFor();
      await dialog.getByRole("button", { name: "Unclaim" }).click();
      await claim.waitFor();
      await dialog.getByRole("button", { name: "Clear needs attention" }).click();
      await dialog.getByRole("button", { name: "Mark needs attention" }).click();
      await dialog.getByRole("button", { name: "Clear needs attention" }).waitFor();
      await drop.click();
      await reason.fill("No longer looking");
      await dialog.getByRole("button", { name: "Confirm drop" }).click();
      await open.waitFor({ state: "detached" });

      await lane.getByRole("button", { name: "Add prospect", exact: true }).click();
      const name = lane.getByRole("textbox", { name: "Prospect name" });
      const noteInput = lane.getByRole("textbox", { name: "Optional first note" });
      if (width === 1440) {
        const known = lane.getByRole("button", { name: "Known Example · person" });
        await name.fill("Known");
        await known.waitFor();
        const failedSearch = page.waitForResponse((response) => response.url().includes("query=Knownx"));
        await name.fill("Knownx");
        assert.equal((await failedSearch).status(), 503);
        await known.waitFor({ state: "hidden" });
        await name.fill("Known");
        await known.click();
        await noteInput.fill("First conversation");
        await noteInput.press("Enter");
        const deal = lane.getByRole("link", { name: "Open deal" });
        await deal.waitFor();
        assert.equal(await deal.getAttribute("href"), `/deals?deal=${dealId}`);
        assert.equal(await name.inputValue(), "Known Example");
        assert.equal(await noteInput.inputValue(), "First conversation");
        await name.fill("Client");
        await lane.getByRole("button", { name: "Client Example · company" }).click();
        await noteInput.press("Enter");
        await lane.getByRole("button", { name: "Add deal" }).click();
        const addDeal = page.getByRole("dialog", { name: "Add deal" });
        assert.equal(
          await addDeal.getByRole("textbox", { name: "Client", exact: true }).inputValue(),
          "Client Example",
        );
        assert.equal(await addDeal.getByLabel("Deal name").inputValue(), "Client Example");
        await addDeal.getByLabel("Phase", { exact: true }).waitFor();
        await addDeal.getByLabel("Deal kind", { exact: true }).waitFor();
        await addDeal
          .getByLabel("Deal reason", { exact: true })
          .locator("option")
          .filter({ hasText: /^Start-up$/ })
          .waitFor({ state: "attached" });
        await addDeal.getByRole("button", { name: "Cancel" }).click();
      }
      await name.fill(newName);
      await noteInput.fill("First conversation");
      const person = lane.getByRole("button", { name: "Person", exact: true });
      const company = lane.getByRole("button", { name: "Company", exact: true });
      const add = lane.getByRole("button", { name: "Save prospect", exact: true });
      assert.equal((await name.boundingBox())?.y === (await add.boundingBox())?.y, width === 1440);
      await person.click();
      assert.equal(await person.getAttribute("aria-pressed"), "true");
      await company.click();
      assert.equal(await person.getAttribute("aria-pressed"), "false");
      const howFound = lane.getByLabel("How found");
      await howFound.selectOption("referral");
      await noteInput.press("Enter");
      await lane.getByRole("button", { name: newName }).waitFor();
      const saved = lane.getByText("Prospect saved", { exact: true });
      await saved.waitFor();
      await name.focus();
      await saved.waitFor({ state: "hidden" });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      await page.getByRole("button", { name: "All", exact: true }).click();
      await birchName.click();
      await birchDetail.getByRole("heading", { name: "Notes" }).waitFor();
      assert.equal(await birchDetail.getByText("First line Second line", { exact: true }).count(), 2);
      assert.equal(await turn.isVisible(), true);
      await turn.click();
      const form = page.getByRole("dialog", { name: "Add deal" });
      const nameField = form.getByLabel("Deal name");
      const clientField = form.getByRole("textbox", { name: "Client", exact: true });
      const ownerField = form.getByLabel("Owner");
      const phaseField = form.getByLabel("Phase");
      const notesField = form.getByLabel("Notes");
      const dealKind = form.getByLabel("Deal kind", { exact: true });
      const dealReason = form.getByLabel("Deal reason", { exact: true });
      await dealKind.waitFor();
      await dealReason
        .locator("option")
        .filter({ hasText: /^Start-up$/ })
        .waitFor({ state: "attached" });
      assert.equal(await form.getByLabel("Type", { exact: true }).isVisible(), false);
      const save = form.getByRole("button", { name: "Create deal" });
      assert.equal(await nameField.inputValue(), birchProspect.name);
      assert.equal(await notesField.inputValue(), note.summary);
      assert.equal(await ownerField.inputValue(), "dell");
      assert.equal(await phaseField.inputValue(), "");
      assert.equal(await clientField.inputValue(), "");
      assert.equal(await form.evaluate((element) => element.getBoundingClientRect().width <= innerWidth), true);
      await nameField.fill("Example Edited Deal");
      await notesField.fill("Edited before saving");
      await ownerField.selectOption("joe");
      await dealKind.selectOption("lease");
      if (width === 1440) {
        assert.equal(
          await form.evaluate((dialog) => {
            const body = dialog.querySelector(".dialog-body");
            const fields = dialog.querySelector("fieldset");
            if (!body || !fields) return false;
            const offset = fields.getBoundingClientRect().top - body.getBoundingClientRect().top + body.scrollTop;
            return Math.abs(offset - Number.parseFloat(getComputedStyle(body).paddingTop)) < 1;
          }),
          true,
          "an empty alert leaves no gap above the form",
        );
        await dealReason.selectOption("renewal");
        await form.getByRole("button", { name: `Use ${birchProspect.name} as client` }).click();
        await form.getByText("No leases found for this client.").waitFor();
        await clientField.fill("Client Ex");
        const company = form.getByRole("button", { name: "Client Example · Company · Austin · 3 deals", exact: true });
        await company.waitFor();
        await form.screenshot({ path: `out/test-artifacts/name-matches/prospect-${width}.png` });
        await company.click();
        const lease = form.getByLabel("Lease to renew");
        await lease
          .locator("option")
          .filter({ hasText: "10 Example Road · Expires Sun, Jun 1, 2031 · already renewed by Example Prior Renewal" })
          .waitFor({
            state: "attached",
          });
        await phaseField.selectOption("Research");
        await save.click();
        assert.equal(conversionAttempts, 0, "a renewal must name a lease");
        await lease.selectOption(renewalLease.lease_id);
        await phaseField.selectOption("");
      } else {
        await dealReason.selectOption("start_up");
        await clientField.fill("Clint Example");
        await form.getByText("No matching people or companies.").waitFor({ timeout: 5000 });
        await clientField.fill("Client Ex");
        await form
          .getByRole("button", { name: "Client Example · Company · Austin · 3 deals" })
          .waitFor({ timeout: 5000 });
        const openAccount = form.getByRole("link", { name: "Open account", exact: true });
        assert.equal(
          await openAccount.getAttribute("href"),
          `/deals?view=national&account=${matchedClient.id}&mode=live`,
        );
        assert.equal(await form.getByText(storedTwin.id, { exact: false }).count(), 0);
        await form.getByRole("button", { name: "Client Example · Person · Waco · 0 deals", exact: true }).waitFor();
        assert.equal(
          await form.getByRole("list", { name: "Matching people and companies" }).evaluate((list) => {
            const right = list.closest("dialog")?.getBoundingClientRect().right ?? 0;
            return [...list.querySelectorAll("button")].every(
              (button) => button.getBoundingClientRect().right <= right,
            );
          }),
          true,
          "each client match fits inside the dialog",
        );
        await form.screenshot({ path: `out/test-artifacts/name-matches/prospect-${width}.png` });
        await form
          .getByRole("button", { name: "Client Example · Person · No city recorded · 1 deal", exact: true })
          .click();
        assert.equal(await clientField.inputValue(), storedParty.display_name);
      }
      await save.click();
      assert.equal(conversionAttempts, 0, "phase must be chosen");
      await phaseField.selectOption("Research");

      savesEnabled = false;
      await save.click();
      await form.getByText("Reload Deals before adding a deal.").waitFor();
      assert.equal(conversionAttempts, 0);
      savesEnabled = true;
      if (width === 390) {
        await clientField.fill("Example Outside");
        await form.getByRole("button", { name: "Example Outside Practice · Person" }).click();
        await save.click();
        await form.getByText("Record how you found this person or company before using them as a client.").waitFor();
        await clientField.fill("Client Ex");
        await save.click();
        await form.getByText("Choose a client from the matches.").waitFor();
        assert.equal(conversionAttempts, 1, "typing a name does not pick a client");
        await form
          .getByRole("button", { name: "Client Example · Person · No city recorded · 1 deal", exact: true })
          .click();
      }
      await save.click();
      await form.getByText("This person or company is no longer a prospect.").waitFor();
      assert.equal(await nameField.inputValue(), "Example Edited Deal");
      assert.equal(await notesField.inputValue(), "Edited before saving");
      await save.click();
      if (width === 1440) await form.getByRole("button", { name: "Check creation outcome" }).click();
      await page.getByRole("heading", { name: "Example Edited Deal", exact: true }).waitFor();
      assert.equal(new URL(page.url()).searchParams.get("deal"), dealId);
      await page.locator("#workspaceFacts").getByText(matchedClient.display_name).waitFor();
      assert.equal(await birchDetail.count(), 0);
      await page.getByRole("tab", { name: "Activity" }).click();
      const dealNote = page
        .getByRole("tabpanel", { name: "Activity" })
        .getByText("Edited before saving", { exact: true });
      await dealNote.waitFor();
      assert.equal(await dealNote.count(), 1);
      assert.equal(conversionAttempts, 3);
      assert.equal(convertedNotes.length, 1);
      await page.getByRole("button", { name: "Back to deals" }).click();
      await page
        .locator("#boardLive")
        .getByText(/ · 1 prospect$/)
        .waitFor();
      assert.equal(await birchName.count(), 0);
      assert.equal(await lane.getByRole("heading", { name: "Prospects 1" }).count(), 1);
    } finally {
      await page.close();
    }
  }
});

test("an open prospect shows a partner's new note without disturbing the draft or focus", async (t) => {
  const session = { actor: { slug: "joe" }, csrf_token: "synthetic-csrf" };
  const CARR = { fetch: async () => Response.json(session) };
  const server = await startWorkerFixture({ assets: await appAssetSnapshot(), env: { CARR } });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());

  for (const width of [1440, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    try {
      await pausedClock(page, new Date("2026-11-18T17:00:00Z").getTime());
      const oldNote = { ...note, summary: "Asked about the second location" };
      const newNote = { ...note, activity_id: "second-note", summary: "Sent the floor plan" };
      const prospect = {
        party_id: party,
        name: "Example Elm Practice",
        how_found: "referral",
        owner: null,
        needs_attention: false,
        follow_ups: [],
        latest_note: oldNote,
        change_id: 12,
      };
      const path = `/api/engine/prospects/${party}`;
      await page.addInitScript((path) => {
        let count = 0;
        Object.defineProperty(window, "prospectDetailFetchCount", { get: () => count });
        const fetch = window.fetch.bind(window);
        window.fetch = (input, init) => {
          const url = input instanceof Request ? input.url : input;
          if (new URL(url, location.href).pathname === path) count++;
          return fetch(input, init);
        };
      }, path);
      const detailFetchCount = () =>
        page.evaluate(() => {
          const count: unknown = Reflect.get(window, "prospectDetailFetchCount");
          if (typeof count !== "number") throw Error("Missing prospect detail fetch count");
          return count;
        });
      const tags: (string | null)[] = [];
      let notes = [oldNote];
      const env = {
        GIT_SHA: "0".repeat(40),
        APP_ENV: "fixture",
        CARR,
        ENGINE_ROUTING: { get: async () => "on" },
        ENGINE: {
          fetch: async (request: Request) => {
            const route = new URL(request.url).pathname;
            if (route === path) {
              const etag = `"${notes.length}"`;
              const condition = request.headers.get("if-none-match");
              tags.push(condition);
              const headers = { etag };
              return condition === etag
                ? new Response(null, { status: 304, headers })
                : Response.json({ ...prospect, latest_note: notes[0], notes }, { headers });
            }
            if (route === "/api/engine/prospects") return Response.json({ prospects: [prospect], count: 1 });
            return Response.json({ schema_version: "local-deals-board.v2", actor: "joe", deals: [] });
          },
        },
      };
      await routeWorker(page, env);
      await page.goto(`${server.origin}/deals?mode=live&prospect=${party}&focus=follow-up`);
      const dialog = page.getByRole("dialog", { name: prospect.name });
      const followUps = dialog.getByRole("heading", { name: "Follow-ups" });
      await settles(async () => assert.equal(await followUps.evaluate((el) => el === document.activeElement), true));
      const draft = dialog.getByRole("textbox", { name: "Add note" });
      await draft.fill("Draft about next week");
      await draft.evaluate((input) => {
        if (input instanceof HTMLTextAreaElement) input.setSelectionRange(6, 6);
      });
      const checkDraft = async () => {
        assert.equal(await draft.inputValue(), "Draft about next week");
        assert.equal(await draft.evaluate((el) => el === document.activeElement), true);
        assert.equal(await draft.evaluate((el) => el instanceof HTMLTextAreaElement && el.selectionStart), 6);
      };
      const detailResponse = (status: number) =>
        page.waitForResponse((response) => new URL(response.url()).pathname === path && response.status() === status, {
          timeout: 5000,
        });
      const visibility = (value: DocumentVisibilityState) =>
        page.evaluate((value) => {
          Object.defineProperty(document, "visibilityState", { configurable: true, value });
          document.dispatchEvent(new Event("visibilitychange"));
        }, value);

      await Promise.all([detailResponse(304), page.clock.fastForward(5000)]);
      await checkDraft();
      assert.equal(await dialog.getByText(oldNote.summary, { exact: true }).count(), 1);

      notes = [newNote, oldNote];
      await Promise.all([detailResponse(200), page.clock.fastForward(5000)]);
      await dialog.getByText(newNote.summary, { exact: true }).waitFor();
      assert.match((await dialog.textContent()) ?? "", /Sent the floor plan[\s\S]*Asked about the second location/);
      await checkDraft();

      await visibility("hidden");
      await page.clock.fastForward(15_000);
      assert.equal(await detailFetchCount(), 3, "the hidden tab starts no prospect detail fetches");
      await Promise.all([detailResponse(304), visibility("visible")]);
      assert.deepEqual(tags, [null, '"1"', '"1"', '"2"']);
      await dialog.getByRole("button", { name: "Back to Deals" }).click();
      await page.locator("dialog.prospect-dialog").waitFor({ state: "detached" });
      await page.clock.fastForward(15_000);
      assert.equal(await detailFetchCount(), 4, "closing the dialog stops prospect detail fetches");
    } finally {
      await page.close();
    }
  }
});

test("an automatic check-in on a prospect says who to check in with", async (t) => {
  const session = { actor: { slug: "joe" }, csrf_token: "synthetic-csrf" };
  const CARR = { fetch: async () => Response.json(session) };
  const server = await startWorkerFixture({ assets: await appAssetSnapshot(), env: { CARR } });
  t.after(() => server.close());
  await mkdir("out/test-artifacts/prospect-check-in", { recursive: true });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const stored = "Relationship touch — Example Person. 45-day client cadence.";
  const checkIn = "Check in with Example Person (client)";
  const step = (id: string, owner: string, what: string, display_title?: string) => ({
    next_step_id: `00000000-0000-4000-8000-00000000002${id}`,
    owner,
    what,
    ...(display_title && { display_title }),
    due_on: "2026-11-20",
    change_id: 3,
  });
  const prospect = {
    party_id: party,
    name: "Example Elm Practice",
    how_found: "referral",
    owner: "joe",
    needs_attention: false,
    follow_ups: [step("1", "joe", stored, checkIn), step("2", "dell", "Call about the lease")],
    latest_note: null,
    change_id: 12,
  };
  const completed = step(
    "3",
    "joe",
    "Relationship touch — Example Other. 90-day lead cadence.",
    "Check in with Example Other (lead)",
  );
  const env = {
    GIT_SHA: "0".repeat(40),
    APP_ENV: "fixture",
    CARR,
    ENGINE_ROUTING: { get: async () => "on" },
    ENGINE: {
      fetch: async (request: Request) => {
        const route = new URL(request.url).pathname;
        if (route === `/api/engine/prospects/${party}`)
          return Response.json({ ...prospect, notes: [], completed_follow_up: completed });
        if (route === "/api/engine/prospects") return Response.json({ prospects: [prospect], count: 1 });
        return Response.json({ schema_version: "local-deals-board.v2", actor: "joe", deals: [] });
      },
    },
  };

  for (const width of [1280, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    try {
      await pausedClock(page, new Date("2026-11-18T17:00:00Z").getTime());
      await routeWorker(page, env);
      await page.goto(`${server.origin}/deals?mode=live`);
      const card = page.locator("#prospectsLane").getByRole("article");
      await card.getByText(checkIn, { exact: true }).waitFor();
      await card.getByText("Joe · Due Fri, Nov 20", { exact: true }).waitFor();
      await page.screenshot({ path: `out/test-artifacts/prospect-check-in/lane-${width}.png` });
      await card.getByRole("button", { name: prospect.name }).click();
      const dialog = page.getByRole("dialog", { name: prospect.name });
      await dialog.getByText(`Joe · ${checkIn} · Due Fri, Nov 20`).waitFor();
      await dialog.getByText("Joe · Check in with Example Other (lead) · Done").waitFor();
      await dialog.getByText("Dell · Call about the lease · Due Fri, Nov 20").waitFor();
      assert.doesNotMatch((await page.locator("body").textContent()) ?? "", /Relationship touch|cadence/);
      assert.equal(await dialog.getByLabel("Your follow-up").inputValue(), "");
      await page.screenshot({ path: `out/test-artifacts/prospect-check-in/detail-${width}.png` });
    } finally {
      await page.close();
    }
  }
});

test("a follow-up with a blank display title shows its stored wording on the lane card", async (t) => {
  const session = { actor: { slug: "joe" }, csrf_token: "synthetic-csrf" };
  const CARR = { fetch: async () => Response.json(session) };
  const server = await startWorkerFixture({ assets: await appAssetSnapshot(), env: { CARR } });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const step = {
    next_step_id: "00000000-0000-4000-8000-000000000031",
    owner: "dell",
    what: "Call about the lease",
    display_title: " ",
    due_on: "2026-11-20",
    change_id: 3,
  };
  const prospect = {
    party_id: party,
    name: "Example Elm Practice",
    how_found: "referral",
    owner: null,
    needs_attention: false,
    follow_ups: [step],
    latest_note: null,
    change_id: 1,
  };
  const env = {
    GIT_SHA: "0".repeat(40),
    APP_ENV: "fixture",
    CARR,
    ENGINE_ROUTING: { get: async () => "on" },
    ENGINE: {
      fetch: async (request: Request) =>
        new URL(request.url).pathname === "/api/engine/prospects"
          ? Response.json({ prospects: [prospect], count: 1 })
          : Response.json({ schema_version: "local-deals-board.v2", actor: "joe", deals: [] }),
    },
  };
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  t.after(() => page.close());
  await routeWorker(page, env);
  await page.goto(`${server.origin}/deals?mode=live`);
  const card = page.locator("#prospectsLane").getByRole("article");
  await card.getByText(step.what, { exact: true }).waitFor();
});
