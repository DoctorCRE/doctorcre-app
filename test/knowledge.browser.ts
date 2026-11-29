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
    localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme }));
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
  });
}

const clientId = (sequence: number) => `00000000-0000-4000-8000-${String(sequence).padStart(12, "0")}`;
const clientCard = (origin: string, sequence: number) => `${origin}/clients?all=true&record=${clientId(sequence)}`;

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

test("a live review pins the revision and surfaces version and private-row conflicts", async (t) => {
  const { page, origin } = await openApp(t);
  const item = clientId(911);
  const api = `/api/engine/knowledge/${item}`;
  let status = "proposed";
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
    saves.push({ body: route.request().postDataJSON(), csrf: route.request().headers()["x-carr-csrf"] });
    return route.fulfill({ status: 409, json: { error: "hidden_rows" } });
  });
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
  const second = saves[1];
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
  assert.equal(await page.getByLabel("Amount", { exact: true }).inputValue(), "125000");
});
