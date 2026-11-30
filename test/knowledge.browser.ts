import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { chromium } from "./browser-harness.mjs";
import { ownedServer } from "./fixture-probe.ts";
import { directoryFixture } from "./fixtures/vendor-directory.synthetic.mjs";

async function openApp(t: TestContext, colorScheme: "light" | "dark" = "light") {
  const server = await ownedServer();
  t.after(() => server.stop());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, colorScheme });
  page.setDefaultTimeout(4500);
  await page.addInitScript((theme) => {
    localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme, walkthroughSeen: { joe: true } }));
  }, colorScheme);
  await page.route(/\/api\/v1\/business\/vendors(?:[/?]|$)/, (route) => {
    const body = directoryFixture(route.request().url());
    return route.fulfill({
      json: body.record
        ? {
            ...body,
            record: { ...body.record, loan_programs: ["Example Equipment Loan", "Example Bridge Loan"] },
          }
        : body,
    });
  });
  await page.route("https://**", (route) => route.abort());
  return { page, origin: server.url };
}

const filedTermPath = "/api/engine/documents/00000000-0000-4000-8000-00000000b005";

for (const theme of ["light", "dark"] as const) {
  test(`review an exact lender term and reopen the vendor program at 390px in ${theme}`, async (t) => {
    const { page, origin } = await openApp(t, theme);
    await page.goto(`${origin}/knowledge`);
    await page.getByRole("button", { name: "Filter" }).click();
    await page.getByLabel("Practice type", { exact: true }).fill("dental");
    await page.getByRole("button", { name: "Apply filters" }).click();
    const term = page.getByRole("button", { name: /Example equipment financing/ });
    await term.click();
    await page.getByText("Example program sheet", { exact: true }).waitFor();
    const sources = page.getByRole("region", { name: "Sources", exact: true });
    const document = sources.getByRole("link", { name: "Filed document", exact: true });
    await document.waitFor({ timeout: 4000 });
    assert.equal(await document.getAttribute("href"), filedTermPath);
    assert.equal(await sources.getByRole("link").count(), 1);
    assert.ok(
      await page
        .getByRole("button", { name: "Approve", exact: true })
        .evaluate((node) => node.getBoundingClientRect().height >= 44),
    );
    await page.getByLabel("Effective on").fill("2026-11-20");
    await page.getByLabel("Last checked on").fill("2026-11-20");
    await page.getByRole("button", { name: "Approve", exact: true }).click();
    await page.getByText("Approved.", { exact: true }).waitFor();
    assert.ok(await page.locator("body").evaluate((node) => node.scrollWidth <= innerWidth));
    await page.getByRole("link", { name: "Open vendor" }).click();
    const panel = page.locator("#recordPanel");
    await panel.getByText("Example Equipment Loan", { exact: true }).click();
    await panel.getByText("Example equipment financing", { exact: true }).waitFor();
    await panel.getByText("$100,000", { exact: true }).waitFor();
    await panel.getByText("3 deals chosen · 2 closed", { exact: true }).waitFor();
    await panel.getByText("Example Bridge Loan", { exact: true }).click();
    await panel.getByText("No sourced terms yet.", { exact: true }).waitFor();
    const vendorSources = panel.getByRole("list", { name: "Sources", exact: true });
    const vendorDocument = vendorSources.getByRole("link", { name: "Filed document", exact: true });
    assert.equal(await vendorDocument.getAttribute("href"), filedTermPath);
    assert.equal(await vendorSources.getByRole("link").count(), 1);
    await page.route(`${origin}${filedTermPath}`, (route) =>
      route.fulfill({ contentType: "text/plain", body: "Example filed lender evidence" }),
    );
    await vendorDocument.click();
    await page.getByText("Example filed lender evidence", { exact: true }).waitFor();
  });
}

const clientId = (sequence: number) => `00000000-0000-4000-8000-${String(sequence).padStart(12, "0")}`;
const clientCard = (origin: string, sequence: number) => `${origin}/clients?all=true&record=${clientId(sequence)}`;

const exampleWorkflowId = "00000000-0000-4000-8000-00000000b011";
const exampleTownId = clientId(901);
const revisionCardId = clientId(900);
const observationId = clientId(904);
const observationTitle = "Example metro vacancy";
const observationPath = `/knowledge?item=${observationId}&version=1`;
const observationReviewPath = `/api/engine/knowledge/${observationId}/1`;
const checkedOn = "2026-11-19";
const dueOn = "2026-11-24";
const reviews = [
  {
    id: revisionCardId,
    title: "Recheck Example lease workflow",
    path: `/knowledge?item=${exampleWorkflowId}&version=1`,
    reviewPath: `/api/engine/knowledge/${exampleWorkflowId}/1`,
    heading: "Example lease workflow",
    detail: "Example workflow notes",
    reason: "Review due",
    review: { kind: "knowledge_revision", item_id: exampleWorkflowId, version: 1, stale_reasons: ["check_due"] },
  },
  {
    id: exampleTownId,
    title: "Recheck the town for Example office park",
    path: `/knowledge?confirmation=${exampleTownId}`,
    reviewPath: `/api/engine/home/cards/town_confirmation:${exampleTownId}`,
    heading: "Recheck the town for Example office park",
    detail: "Example town map",
    reason: "Property geography changed",
    review: {
      kind: "town_confirmation",
      property_id: clientId(902),
      market_id: clientId(903),
      city: "Example town",
      source_locator: "Example town map",
      stale_reasons: ["geography_changed"],
    },
  },
];

for (const theme of ["light", "dark"] as const) {
  test(`Recheck reviews open exact records and use Home marks at 390px in ${theme}`, async (t) => {
    const { page, origin } = await openApp(t, theme);
    await page.clock.setFixedTime(new Date("2026-11-25T16:00:00Z"));
    await page.route("**/auth/session", (route) =>
      route.fulfill({ json: { actor: { slug: "joe" }, csrf_token: "synthetic" } }),
    );
    await page.route(`${origin}/?mode=live`, async (route) => {
      const response = await route.fetch();
      await route.fulfill({
        response,
        body: (await response.text()).replace("<html ", "<html data-home-today-from-engine "),
      });
    });
    const sectionAction = (section: string) => (section === "snoozed" ? null : "Open");
    let cards = reviews.map(({ id, title, path, reviewPath, reason, review }) => ({
      item_id: `${review.kind}:${id}`,
      card_id: `${review.kind}:${id}`,
      source_type: "notification",
      source_id: id,
      source_state: "needs_attention",
      source_version: "1",
      title,
      why: `Last checked November 19, 2026 · ${reason}`,
      primary_action: sectionAction("inbox"),
      base_version: "1:0:inbox",
      activity_at: "2026-11-19T15:00:00.000Z",
      disposition: "inbox",
      section: "inbox",
      due_on: dueOn,
      completed_at: null,
      hold_until: null,
      snoozed_until: null,
      unseen: false,
      context_label: null,
      open_url: path,
      review_path: reviewPath,
      knowledge_review: { ...review, last_checked_on: checkedOn, due_on: dueOn },
      deal_id: null,
      kind_label: "Update",
      action_id: null,
      action_version: null,
      merged_source_ids: [],
      waiting_version: 0,
      waiting_on: null,
    }));
    const recheckCard = cards[0];
    assert.ok(recheckCard);
    const townReads: string[] = [];
    await page.route(`**/api/engine/home/cards/town_confirmation:${exampleTownId}`, (route) => {
      townReads.push(new URL(route.request().url()).pathname);
      return route.fulfill({ json: cards.find((card) => card.item_id === `town_confirmation:${exampleTownId}`) });
    });
    const group = (items: typeof cards) => ({ count: items.length, items });
    await page.route("**/api/engine/home/inbox?view=dashboard&contract=home-inbox.v6", (route) =>
      route.fulfill({
        json: {
          ok: true,
          schema_version: "home-inbox.v6",
          home_mark_drop: true,
          reminders: group([]),
          inbox: group(cards.filter((card) => card.section === "inbox")),
          waiting: group(cards.filter((card) => card.section === "snoozed")),
        },
      }),
    );
    await page.route("**/api/engine/home/today", (route) =>
      route.fulfill({
        json: {
          ok: true,
          schema_version: "home-today.v1",
          today: "2026-11-25",
          viewer: "joe",
          meetings: { state: "empty", items: [] },
        },
      }),
    );
    const writes: unknown[] = [];
    await page.route("**/mcp", (route) => {
      const { id, params } = route.request().postDataJSON();
      let payload: unknown = { items: [] };
      if (params.name === "save-engine-home-mark") {
        const { item_id, action, until, base_version, reason } = params.arguments;
        writes.push({ item_id, action, base_version, ...(until && { until }), ...(reason && { reason }) });
        const card = cards.find((entry) => entry.item_id === item_id);
        if (card && card.base_version === base_version) {
          const section = action === "snooze" ? "snoozed" : "inbox";
          const version = action === "snooze" ? "1:1:snoozed" : "1:2:inbox";
          payload = {
            ok: true,
            item_id,
            base_version: version,
            previous: {
              disposition: card.section === "snoozed" ? "snoozed" : null,
              snoozed_until: card.snoozed_until,
            },
          };
          cards =
            action === "drop"
              ? cards.filter((entry) => entry !== card)
              : cards.map((entry) =>
                  entry === card
                    ? {
                        ...card,
                        section,
                        disposition: section,
                        base_version: version,
                        snoozed_until: until ?? null,
                        primary_action: sectionAction(section),
                      }
                    : entry,
                );
        }
      }
      return route.fulfill({
        json: { jsonrpc: "2.0", id, result: { content: [{ type: "text", text: JSON.stringify(payload) }] } },
      });
    });
    await page.goto(`${origin}/?mode=live`);
    const queue = page.getByRole("region", { name: "Action Queue", exact: true });
    const queued = queue.getByRole("article").and(queue.locator(":scope > article"));
    const waiting = page.getByRole("region", { name: "In motion and waiting", exact: true });
    for (const { id, title, path, heading, detail, reason, review } of reviews) {
      const titleLink = page.getByRole("link", { name: title, exact: true });
      const queueRow = queued.filter({ has: titleLink });
      const waitingRow = waiting.getByRole("article").filter({ has: titleLink });
      const queuedLink = queueRow.getByRole("link", { name: title, exact: true });
      await queuedLink.waitFor();
      assert.equal(await page.getByRole("link", { name: title, exact: true }).count(), 1);
      await queueRow.getByText(`Last checked November 19, 2026 · ${reason}`, { exact: true }).waitFor();
      await queueRow.getByText("Due Nov 24, 2026", { exact: true }).waitFor();
      assert.equal(await queueRow.getByRole("button", { name: /done/ }).count(), 0);
      assert.ok(await page.locator("body").evaluate((body) => body.scrollWidth <= innerWidth));
      await queuedLink.click();
      await page.waitForURL(`${origin}${path}`);
      await page.getByRole("heading", { name: heading, exact: true }).waitFor();
      await page.getByText(detail, { exact: true }).waitFor();
      if (review.kind === "knowledge_revision") {
        await page.getByText("Version 1 · Current", { exact: true }).waitFor();
      } else {
        await page.goto(`${origin}${path}&mode=live`);
        await page.getByRole("heading", { name: heading, exact: true }).waitFor();
        await page.getByText(detail, { exact: true }).waitFor();
        assert.deepEqual(townReads, [`/api/engine/home/cards/town_confirmation:${id}`]);
      }
      await page.goto(`${origin}/?mode=live`);
      await queueRow.getByRole("button", { name: "Snooze", exact: true }).click();
      await page
        .getByRole("dialog", { name: "Snooze cards" })
        .getByRole("button", { name: /Tomorrow/ })
        .click();
      await waitingRow.getByRole("link", { name: title, exact: true }).waitFor();
      assert.equal(await queuedLink.count(), 0);
      const item_id = `${review.kind}:${id}`;
      assert.deepEqual(writes.at(-1), {
        item_id,
        action: "snooze",
        base_version: "1:0:inbox",
        until: "2026-11-26T14:00:00.000Z",
      });
      await waitingRow.getByRole("button", { name: "Wake", exact: true }).click();
      await queuedLink.waitFor();
      assert.deepEqual(writes.at(-1), { item_id, action: "unsnooze", base_version: "1:1:snoozed" });
      await queueRow.getByRole("button", { name: "Drop", exact: true }).click();
      const prompt = page.getByRole("dialog", { name: "Drop with a reason" });
      await prompt.getByLabel("Reason for dropping").fill("Checked against the sample source");
      await prompt.getByRole("button", { name: "Drop", exact: true }).click();
      await queuedLink.waitFor({ state: "detached" });
      assert.deepEqual(writes.at(-1), {
        item_id,
        action: "drop",
        base_version: "1:2:inbox",
        reason: "Checked against the sample source",
      });
    }

    if (theme === "light") {
      const card = {
        ...recheckCard,
        item_id: `knowledge_revision:${observationId}`,
        card_id: `knowledge_revision:${observationId}`,
        source_id: observationId,
        title: `Recheck ${observationTitle}`,
        open_url: observationPath,
        review_path: observationReviewPath,
        knowledge_review: {
          kind: "knowledge_revision",
          item_id: observationId,
          version: 1,
          last_checked_on: checkedOn,
          due_on: dueOn,
          stale_reasons: ["check_due"],
        },
      };
      cards = [card];
      const revision = {
        item_id: observationId,
        version: 1,
        kind: "market_observation",
        title: observationTitle,
        status: "approved",
        current: true,
        private: false,
        measure: "vacant_area",
        amount: "2000",
        denominator: "10000",
        denominator_unit: "square_feet",
        unit: "square_feet",
        effective_on: checkedOn,
        last_checked_on: checkedOn,
        due_on: dueOn,
        stale_reasons: ["check_due"],
        topics: [{ topic: "market" }],
        scopes: [{ id: clientId(905), market_id: clientId(906) }],
        sources: [{ id: clientId(907), locator: "Example September survey", observed_on: checkedOn }],
        steps: [],
      };
      let versionTwo: typeof revision | null = null;
      let versionThree: typeof revision | null = null;
      await page.route(`**${observationReviewPath}`, (route) =>
        route.fulfill({
          json: {
            revision: { ...revision, current: versionTwo?.status !== "approved", latest_version: versionTwo ? 2 : 1 },
          },
        }),
      );
      await page.route(`**/api/engine/knowledge/${observationId}/revisions`, (route) => {
        const body = route.request().postDataJSON();
        assert.equal(body.version, versionTwo ? 2 : 1);
        if (versionTwo?.status === "proposed")
          return route.fulfill({ status: 409, json: { error: "version_conflict" } });
        if (versionTwo?.status === "approved") {
          assert.equal(body.revision.amount, 1500);
          versionThree = { ...versionTwo, version: 3, current: false, status: "draft" };
          return route.fulfill({ status: 201, json: { item_id: observationId, version: 3 } });
        }
        assert.equal(body.revision.amount, 1500);
        assert.equal("steps" in body, false);
        assert.deepEqual(body.sources, [{ locator: "Example November survey", observed_on: "2026-11-24" }]);
        versionTwo = {
          ...revision,
          version: 2,
          status: "draft",
          current: false,
          amount: "1500",
          due_on: "",
          stale_reasons: [],
          sources: [{ id: clientId(908), ...body.sources[0] }],
        };
        return route.fulfill({ status: 201, json: { item_id: observationId, version: 2 } });
      });
      await page.route(`**/api/engine/knowledge/${observationId}/2`, (route) => {
        assert.ok(versionTwo);
        return route.fulfill({ json: { revision: { ...versionTwo, latest_version: 2 } } });
      });
      await page.route(`**/api/engine/knowledge/${observationId}/3`, (route) => {
        assert.ok(versionThree);
        return route.fulfill({ json: { revision: { ...versionThree, latest_version: 3 } } });
      });
      await page.route(`**/api/engine/knowledge/${observationId}/2/decision`, (route) => {
        assert.ok(versionTwo);
        const { decision } = route.request().postDataJSON();
        if (versionTwo.status === "draft" && decision === "submit") versionTwo.status = "proposed";
        else if (versionTwo.status === "proposed" && decision === "approve") {
          versionTwo.status = "approved";
          versionTwo.current = true;
          cards = [];
        } else assert.fail(`Unexpected decision ${decision}`);
        return route.fulfill({ json: { item_id: observationId, version: 2, status: versionTwo.status } });
      });
      const liveObservation = `${observationPath}&mode=live`;
      await page.route(`${origin}${observationPath}`, (route) =>
        route.fulfill({ status: 307, headers: { location: liveObservation } }),
      );
      await page.goto(`${origin}/?mode=live`);
      const recheck = queued.getByRole("link", { name: card.title, exact: true });
      await recheck.waitFor();
      await recheck.click();
      await page.waitForURL(`${origin}${liveObservation}`);
      await page.getByRole("heading", { name: observationTitle }).waitFor();
      await page.getByRole("button", { name: "Start revision" }).click();
      await page.getByLabel("Amount", { exact: true }).fill("1500");
      await page.getByRole("group", { name: "Edit draft" }).getByText("Sources", { exact: true }).click();
      await page.getByLabel("Source name or link").fill("Example November survey");
      await page.getByLabel("Observed on").fill("2026-11-24");
      await page.getByRole("button", { name: "Save draft" }).click();
      await page.getByText("Version 2 · Draft").waitFor();
      await page.getByRole("button", { name: "Submit for approval" }).click();
      await page.getByText("Version 2 · Proposed").waitFor();
      await page.goto(`${origin}${liveObservation}`);
      await page.getByRole("button", { name: "Start revision" }).click();
      const editor = page.getByRole("group", { name: "Edit draft" });
      assert.equal(await editor.getByLabel("Amount", { exact: true }).inputValue(), "1500");
      await editor.getByRole("button", { name: "Save draft" }).click();
      await page.getByRole("status").getByRole("link", { name: "Reopen on the latest revision" }).waitFor();
      assert.equal(await editor.isVisible(), true);

      await page.goto(`${origin}/knowledge?item=${observationId}&version=2&mode=live`);
      await page.getByRole("button", { name: "Approve", exact: true }).click();
      await page.getByText("Version 2 · Current").waitFor();
      const cleared = page.waitForResponse((response) => response.url().includes("contract=home-inbox.v6"));
      await page.goto(`${origin}/?mode=live`);
      assert.deepEqual((await (await cleared).json()).inbox.items, []);
      assert.equal(await recheck.count(), 0);
      await page.goto(`${origin}${liveObservation}`);
      await page.getByText("Version 1 · Approved").waitFor();
      await page.getByRole("button", { name: "Start revision" }).click();
      await editor.getByRole("button", { name: "Save draft" }).click();
      await page.getByText("Version 3 · Draft").waitFor();
    }
  });

  test(`Plan shows to-do history in audit order at 390px in ${theme}`, async (t) => {
    const { page, origin } = await openApp(t, theme);
    await page.clock.setFixedTime(new Date("2026-11-25T02:30:00Z"));
    await page.goto(`${origin}/deals?deal=${clientId(101)}`);
    await page.getByRole("tab", { name: "Plan" }).click();
    const plan = page.getByRole("tabpanel", { name: "Plan" });
    await plan.getByRole("button", { name: "Example space estimate", exact: true }).click();
    await plan.getByRole("button", { name: "Guidance and actions" }).click();
    const dialog = page.getByRole("dialog", { name: "Example space estimate" });
    const history = dialog.getByRole("region", { name: "To-do history" });
    await history.getByText("Dell completed this to-do · November 19, 2026 at 9:30 PM", { exact: true }).waitFor();
    await dialog.getByRole("button", { name: "Mark complete" }).click();
    await history.getByText(/Joe completed this to-do/).waitFor();
    await dialog.getByRole("button", { name: "Reopen to-do" }).click();
    await history.getByText(/Joe reopened this to-do/).waitFor();
    await dialog.getByRole("button", { name: "Skip to-do" }).click();
    await dialog.getByLabel("Reason for skipping").fill("The sample estimate is already documented");
    await dialog.getByRole("button", { name: "Save skip" }).click();
    await history.getByText(/Joe skipped this to-do/).waitFor();
    assert.deepEqual(await history.getByRole("listitem").allTextContents(), [
      "Joe skipped this to-do · November 24, 2026 at 8:30 PM · The sample estimate is already documented",
      "Joe reopened this to-do · November 24, 2026 at 8:30 PM",
      "Joe completed this to-do · November 24, 2026 at 8:30 PM",
      "Dell reopened this to-do · November 20, 2026 at 9:30 PM",
      "Dell completed this to-do · November 19, 2026 at 9:30 PM",
    ]);
    await dialog.getByRole("button", { name: "Reopen to-do" }).click();
    await dialog.getByText("To-do reopened.", { exact: true }).waitFor();
    assert.equal(await dialog.getByText(/Skip reason/).count(), 0);
    assert.equal(await plan.getByRole("list", { name: "Plan items" }).getByText("Skipped", { exact: true }).count(), 0);
    assert.equal(
      await history.getByRole("listitem").first().textContent(),
      "Joe reopened this to-do · November 24, 2026 at 8:30 PM",
    );
    assert.ok(await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth));
  });
}

const latestObservation = {
  item_id: observationId,
  version: 2,
  latest_version: 2,
  kind: "market_observation",
  title: observationTitle,
  status: "approved",
  current: false,
  private: false,
  measure: "vacant_area",
  amount: "1500",
  unit: "square_feet",
  effective_on: "2027-01-01",
  last_checked_on: checkedOn,
  stale_reasons: [],
  topics: [],
  scopes: [],
  sources: [{ id: clientId(908), locator: "Example November survey", observed_on: checkedOn }],
  steps: [],
};

test("an older review starts a draft from the latest future-effective approval", async (t) => {
  const { page, origin } = await openApp(t);
  await page.clock.setFixedTime(new Date("2026-11-25T17:00:00Z"));
  await page.route("**/auth/session", (route) =>
    route.fulfill({ json: { actor: { slug: "joe" }, csrf_token: "synthetic" } }),
  );
  const revision = latestObservation;
  const listRequests: string[] = [];
  let latestVisible = false;
  await page.route(/\/api\/engine\/knowledge(?:\?|$)/, (route) => {
    listRequests.push(route.request().url());
    return route.fulfill({ status: 503 });
  });
  await page.route(`**${observationReviewPath}`, (route) =>
    route.fulfill({
      json: {
        revision: {
          ...revision,
          version: 1,
          current: true,
          amount: "2000",
          effective_on: checkedOn,
        },
      },
    }),
  );
  await page.route(`**/api/engine/knowledge/${observationId}/2`, (route) =>
    route.fulfill(latestVisible ? { json: { revision } } : { status: 404, json: { error: "not_found" } }),
  );
  await page.route(`**/api/engine/knowledge/${observationId}/revisions`, (route) => {
    assert.equal(route.request().postDataJSON().version, 2);
    return route.fulfill({ status: 201, json: { item_id: observationId, version: 3 } });
  });
  await page.route(`**/api/engine/knowledge/${observationId}/3`, (route) =>
    route.fulfill({
      json: { revision: { ...revision, version: 3, latest_version: 3, status: "draft", effective_on: null } },
    }),
  );

  const exact = `${origin}${observationPath}&mode=live`;
  await page.goto(exact);
  await page.getByText("Version 1 · Current").waitFor();
  const editor = page.getByRole("group", { name: "Edit draft" });
  await page.getByRole("button", { name: "Start revision" }).click();
  await page.getByText("The latest revision is unavailable.").waitFor();
  assert.equal(await editor.count(), 0);
  await page.getByText("Version 1 · Current").waitFor();

  latestVisible = true;
  await page.getByRole("button", { name: "Start revision" }).click();
  assert.equal(await editor.getByLabel("Amount", { exact: true }).inputValue(), "1500");
  await editor.getByRole("button", { name: "Cancel" }).click();
  await page.getByText("Version 1 · Current").waitFor();
  await page.goto(`${exact}&edit=1`);
  assert.equal(await editor.getByLabel("Amount", { exact: true }).inputValue(), "1500");
  await editor.getByRole("button", { name: "Save draft" }).click();
  await page.getByText("Version 3 · Draft").waitFor();
  assert.deepEqual(listRequests, []);
});

test("a failed latest revision read keeps the exact revision visible", async (t) => {
  const { page, origin } = await openApp(t);
  let historicalReads = 0;
  await page.route("**/auth/session", (route) =>
    route.fulfill({ json: { actor: { slug: "joe" }, csrf_token: "synthetic" } }),
  );
  await page.route(`**${observationReviewPath}`, (route) => {
    historicalReads++;
    return route.fulfill({
      json: { revision: { ...latestObservation, version: 1, current: true, amount: "2000" } },
    });
  });
  await page.route(`**/api/engine/knowledge/${observationId}/2`, (route) => route.fulfill({ status: 503 }));

  await page.goto(`${origin}${observationPath}&mode=live`);
  const historical = page.getByText("Version 1 · Current");
  await historical.waitFor();
  await page.getByRole("button", { name: "Start revision" }).click();
  await page.getByText("The latest revision is unavailable.").waitFor();
  assert.equal(await historical.isVisible(), true);
  assert.equal(await page.getByRole("group", { name: "Edit draft" }).count(), 0);
  assert.equal(historicalReads, 1);
});

test("a save conflict lets the partner reopen the editor on the newest revision", async (t) => {
  const { page, origin } = await openApp(t);
  let latestVersion = 2;
  const api = `/api/engine/knowledge/${observationId}`;
  await page.route("**/auth/session", (route) =>
    route.fulfill({ json: { actor: { slug: "joe" }, csrf_token: "synthetic" } }),
  );
  await page.route(`**${observationReviewPath}`, (route) =>
    route.fulfill({ json: { revision: { ...latestObservation, version: 1, latest_version: latestVersion } } }),
  );
  await page.route(`**${api}/2`, (route) => route.fulfill({ json: { revision: latestObservation } }));
  await page.route(`**${api}/3`, (route) =>
    route.fulfill({ json: { revision: { ...latestObservation, version: 3, latest_version: 3, amount: "1200" } } }),
  );
  await page.route(`**${api}/revisions`, (route) => {
    assert.equal(route.request().postDataJSON().version, 2);
    assert.equal(latestVersion, 3);
    return route.fulfill({ status: 409, json: { error: "version_conflict" } });
  });

  await page.goto(`${origin}${observationPath}&mode=live`);
  await page.getByRole("button", { name: "Start revision" }).click();
  const editor = page.getByRole("group", { name: "Edit draft" });
  const amount = editor.getByLabel("Amount", { exact: true });
  assert.equal(await amount.inputValue(), "1500");
  latestVersion = 3;
  await editor.getByRole("button", { name: "Save draft" }).click();
  await page.getByRole("status").getByRole("link", { name: "Reopen on the latest revision" }).click();
  assert.equal(await amount.inputValue(), "1200");
  await page.getByText("Version 3 · Approved").waitFor();
});

test("client deals share approved additions and client values, with one deal exception", async (t) => {
  const { page, origin } = await openApp(t);
  await page.route(/\/api\/v1\/business\/clients(?:[/?]|$)/, (route) => {
    const body = directoryFixture(route.request().url());
    if (body.record) Object.assign(body.record, { practice_type: "dental", practice_stage: "starting" });
    return route.fulfill({ json: body });
  });
  const dialog = page.getByRole("dialog", { name: /Client workflow|Example space estimate/ });
  const first = "Example first office";
  const second = "Example second office";
  const other = "Example third office";
  const common = "Example fourth office";
  async function clientWorkflow(sequence: number, deal: string) {
    await page.goto(clientCard(origin, sequence));
    await page
      .locator("article.client-deal")
      .filter({ hasText: deal })
      .getByRole("button", { name: "Client workflow" })
      .click();
  }
  async function value(scope: "client" | "deal", replacement: string, reason: string) {
    await page.getByRole("button", { name: `Use a ${scope} value` }).click();
    await page.getByLabel("Replacement value").fill(replacement);
    await page.getByLabel("Reason", { exact: true }).fill(reason);
    await page.getByRole("button", { name: "Save value" }).click();
    await page.getByText(scope === "client" ? "Client value saved." : "Deal value saved.", { exact: true }).waitFor();
  }
  async function addition(sequence: number, deal: string) {
    await clientWorkflow(sequence, deal);
    await page.getByRole("button", { name: "Add a to-do for this client" }).click();
    await page.getByLabel("To-do name").fill("Example readiness");
    await page.getByLabel("Phase", { exact: true }).selectOption("research");
    await page.getByLabel("Reason", { exact: true }).fill("Confirm readiness for this client");
    await page.getByRole("button", { name: "Save to-do draft" }).click();
    await page.getByRole("link", { name: "Open draft in Knowledge" }).click();
    await page
      .getByRole("region", { name: "Workflow to-dos" })
      .getByText("Example readiness", { exact: true })
      .waitFor();
    await page.getByRole("button", { name: "Submit for approval" }).click();
    await page.getByRole("button", { name: "Approve", exact: true }).click();
    await page.getByText("Approved.", { exact: true }).waitFor();
  }
  async function openDeal(sequence: number, name: string) {
    await page.goto(clientCard(origin, sequence));
    await page.getByRole("link", { name, exact: true }).click();
    await page.getByRole("tab", { name: "Overview" }).waitFor();
  }
  async function guidance() {
    await page.getByRole("button", { name: "Example space estimate", exact: true }).click();
    await page.getByText("Example space study", { exact: true }).waitFor();
  }

  await clientWorkflow(1, first);
  await dialog.getByLabel("To-do").selectOption({ label: "Example space estimate" });
  await value("client", "105", "Example client reason");
  await addition(1, first);
  await addition(2, other);

  await openDeal(1, first);
  assert.deepEqual(await page.locator('[data-phase="research"] button[data-workflow-todo]').allTextContents(), [
    "Example space estimate",
    "Example readiness",
  ]);
  await guidance();
  await page
    .getByText("Client value · 105 square feet per operatory · Example client reason", { exact: true })
    .waitFor();
  await value("deal", "110", "Example deal reason");
  await page.getByRole("button", { name: "Close workflow details" }).click();
  await page.getByRole("button", { name: "Example readiness", exact: true }).click();
  await page.getByRole("button", { name: "Skip to-do" }).click();
  await page.getByLabel("Reason for skipping").fill("Already reviewed outside this deal");
  await page.getByRole("button", { name: "Save skip" }).click();
  await page.getByText("Skip reason · Already reviewed outside this deal", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Close workflow details" }).click();
  await page.getByRole("tab", { name: "Plan" }).click();
  const plan = page.getByRole("tabpanel", { name: "Plan" });
  const rows = plan.getByRole("list", { name: "Plan items" });
  assert.deepEqual(await rows.getByRole("button").allTextContents(), ["Example space estimate", "Example readiness"]);
  await rows.getByText("Skipped", { exact: true }).waitFor();
  await rows.getByRole("button", { name: "Example readiness", exact: true }).click();
  await plan.getByRole("button", { name: "Guidance and actions" }).click();
  await page.getByText("Skip reason · Already reviewed outside this deal", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Reopen to-do" }).click();
  await page.getByText("To-do reopened.", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Mark complete" }).click();
  await page.getByText("Partner checked", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Close workflow details" }).click();
  await rows.getByRole("button", { name: "Example space estimate", exact: true }).click();
  await plan.getByRole("button", { name: "Guidance and actions" }).click();
  await page.getByText("Deal value · 110 square feet per operatory · Example deal reason", { exact: true }).waitFor();

  await openDeal(1, second);
  await guidance();
  await page
    .getByText("Client value · 105 square feet per operatory · Example client reason", { exact: true })
    .waitFor();
  await openDeal(2, other);
  assert.deepEqual(await page.locator('[data-phase="research"] button[data-workflow-todo]').allTextContents(), [
    "Example space estimate",
    "Example readiness",
  ]);
  await openDeal(3, common);
  assert.deepEqual(await page.locator('[data-phase="research"] button[data-workflow-todo]').allTextContents(), [
    "Example space estimate",
  ]);
});

test("an unconfigured deal keeps all eleven fallback to-dos with the existing disclosures", async (t) => {
  const { page, origin } = await openApp(t);
  await page.goto(`${origin}/deals?deal=${clientId(105)}`);
  const path = page.getByRole("region", { name: "Deal path" });
  await path.locator('[data-phase="research"]').getByText("Signed representation agreement").waitFor();
  assert.equal(await path.locator("[data-todo] > details > summary").count(), 11);
  assert.equal(await path.locator("button[data-workflow-todo]").count(), 0);
});

test("a lender edit omits empty steps and preserves version and hidden-row conflicts", async (t) => {
  const { page, origin } = await openApp(t);
  const item = clientId(911);
  const api = `/api/engine/knowledge/${item}`;
  let status = "proposed";
  let hidden = true;
  const saves: { body: unknown; csrf: string | undefined }[] = [];
  await page.route("**/auth/session", (route) =>
    route.fulfill({ json: { actor: { slug: "joe" }, csrf_token: "synthetic" } }),
  );
  await page.route(`**${api}/1`, (route) =>
    route.fulfill({
      json: {
        revision: {
          item_id: item,
          version: 1,
          latest_version: 1,
          title: "Example equipment amount",
          kind: "lender_term",
          status,
          current: status === "approved",
          private: false,
          measure: "loan_amount",
          unit: "usd",
          amount: "100000",
          changed_by: "dell",
          changed_at: "2026-11-19T15:00:00Z",
          approved_by: status === "approved" ? "joe" : null,
          approved_at: status === "approved" ? "2026-11-20T15:00:00Z" : null,
          vendor_party_id: clientId(1),
          loan_program: "Example Equipment Loan",
          steps: [],
          scopes: [],
          topics: [],
          sources: [
            {
              id: clientId(912),
              locator: "Example evidence",
              observed_on: "2026-11-19",
              document_id: null,
              activity_id: null,
              deal_id: null,
            },
          ],
        },
      },
    }),
  );
  await page.route(`**${api}/1/decision`, (route) => {
    saves.push({ body: route.request().postDataJSON(), csrf: route.request().headers()["x-carr-csrf"] });
    return route.fulfill({ status: 409, json: { error: "version_conflict" } });
  });
  await page.route(`**${api}/revisions`, (route) => {
    const body = route.request().postDataJSON();
    saves.push({ body, csrf: route.request().headers()["x-carr-csrf"] });
    if (hidden) return route.fulfill({ status: 409, json: { error: "hidden_rows" } });
    if ("steps" in body)
      return route.fulfill({ status: 400, json: { error: "invalid_field_value", fields: ["steps"] } });
    return route.fulfill({ status: 201, json: { item_id: item, version: 2 } });
  });
  await page.route(`**${api}/2`, (route) =>
    route.fulfill({
      json: {
        revision: {
          item_id: item,
          version: 2,
          latest_version: 2,
          title: "Example equipment amount",
          kind: "lender_term",
          status: "draft",
          current: false,
          private: false,
          amount: "125000",
          unit: "usd",
          sources: [],
          topics: [],
          scopes: [],
          steps: [],
        },
      },
    }),
  );
  const exact = `${origin}/knowledge?mode=live&item=${item}&version=1`;
  await page.goto(exact);
  await page.getByText(/Changed by Dell/).waitFor();
  await page.getByLabel("Effective on").fill("2026-11-20");
  await page.getByLabel("Last checked on").fill("2026-11-19");
  await page.getByRole("button", { name: "Approve", exact: true }).click();
  await page.getByText("This revision changed. Reopen it before trying again.", { exact: true }).waitFor();
  const first = saves[0];
  assert.ok(first?.body && typeof first.body === "object" && "idempotency_key" in first.body);
  assert.match(String(first.body.idempotency_key), /^[a-f0-9-]{36}$/);
  assert.deepEqual(first, {
    body: {
      decision: "approve",
      effective_on: "2026-11-20",
      last_checked_on: "2026-11-19",
      idempotency_key: first.body.idempotency_key,
    },
    csrf: "synthetic",
  });

  status = "approved";
  await page.goto(exact);
  await page.getByText(/Approved by Joe/).waitFor();
  await page.getByRole("button", { name: "Propose term edit" }).click();
  await page.getByLabel("Amount", { exact: true }).fill("125000");
  await page.getByRole("button", { name: "Save draft" }).click();
  await page.getByText("This item has private rows. Ask the other partner to review it.", { exact: true }).waitFor();
  hidden = false;
  await page.getByRole("button", { name: "Save draft" }).click();
  await page.getByText("Version 2 · Draft", { exact: true }).waitFor();
  await page.getByText("Draft saved.", { exact: true }).waitFor();
  const second = saves[2];
  assert.ok(second?.body && typeof second.body === "object" && "idempotency_key" in second.body);
  assert.deepEqual(second, {
    body: {
      version: 1,
      idempotency_key: second.body.idempotency_key,
      revision: {
        title: "Example equipment amount",
        measure: "loan_amount",
        unit: "usd",
        amount: 125000,
        vendor_party_id: clientId(1),
        loan_program: "Example Equipment Loan",
      },
      scopes: [],
      topics: [],
      sources: [{ locator: "Example evidence", observed_on: "2026-11-19" }],
    },
    csrf: "synthetic",
  });
});

test("lesson drafts and workflow proposals offer only their valid decisions", async (t) => {
  const { page, origin } = await openApp(t);
  await page.route("**/auth/session", (route) =>
    route.fulfill({ json: { actor: { slug: "joe" }, csrf_token: "synthetic" } }),
  );
  for (const [kind, status, valid, invalid] of [
    ["lesson", "draft", ["Keep as reference"], "Submit for approval"],
    ["workflow", "proposed", ["Approve", "Decline"], "Retire"],
  ] as const) {
    const id = kind === "lesson" ? clientId(921) : clientId(922);
    await page.route(`**/api/engine/knowledge/${id}/1`, (route) =>
      route.fulfill({
        json: {
          revision: {
            item_id: id,
            version: 1,
            title: `Example ${kind}`,
            kind,
            status,
            current: false,
            private: false,
            sources: [],
            scopes: [],
            topics: [],
            steps: [],
          },
        },
      }),
    );
    await page.goto(`${origin}/knowledge?mode=live&item=${id}&version=1`);
    for (const name of valid) await page.getByRole("button", { name, exact: true }).waitFor();
    assert.equal(await page.getByRole("button", { name: invalid, exact: true }).count(), 0, kind);
  }
});
