import assert from "node:assert/strict";
import test from "node:test";
import { expect } from "@playwright/test";
import { build } from "esbuild";
import type { Page } from "playwright";
import { chromium, componentDocument } from "./browser-harness.mjs";
import { ownedServer } from "./fixture-probe.ts";
import { directoryFixture, vendorRoster } from "./fixtures/vendor-directory.synthetic.mjs";
import { routeLeads } from "./leads-browser-fixture.mjs";
import { id, lead, workspace } from "./leads-workspace-fixture.mjs";

const fixture = `
  import { mountDirectorySelection } from "./src/ui/directory-selection.ts";
  const records = [
    { id: "north", label: "Example North", revision: "north:17" },
    { id: "east", label: "Example East", revision: "east:4" },
    { id: "west", label: "Example West", revision: "west:2" },
    { id: "south", label: "Example South", revision: "south:4" },
  ];
  let count = 0;
  const selection = mountDirectorySelection(document.getElementById("selection"), {
    newKey: () => "intent-" + ++count,
    refresh: (id) => document.body.dataset.refreshed = id,
    send: async (intent) => {
      const response = await fetch("/fixture-change", { method: "POST", body: JSON.stringify(intent) });
      if (!response.ok) throw new Error("Unknown outcome");
      return response.json();
    },
  });
  document.getElementById("selection").addEventListener("dispose", () => selection.dispose(), { once: true });
  const list = document.getElementById("records");
  function show(rows) {
    list.replaceChildren();
    selection.bind(rows.map((record) => {
      const label = document.createElement("label");
      const control = document.createElement("input");
      control.type = "checkbox";
      label.append(control, record.label);
      list.append(label);
      return { record, control };
    }));
  }
  document.getElementById("filter").onclick = () => show(records.slice(0, 1));
  document.getElementById("page-two").onclick = () => show(records.slice(1));
  document.getElementById("all").onclick = () => show(records);
  document.getElementById("claim").onclick = (e) => selection.review({ kind: "claim" }, e.currentTarget);
  document.getElementById("relationship").onclick = (e) => selection.review(
    { kind: "set-relationship", relationship: "parked", reason: "Example reason" }, e.currentTarget);
  show(records);
`;
type Request = {
  kind: "save" | "undo";
  id: string;
  revision: string;
  key: string;
  saveKey?: string;
  action?: { kind: string; relationship?: string; reason?: string };
};

for (const width of [390, 1440]) {
  test(`Directory selection pins hidden rows and checks the same save or Undo at ${width}px`, async (t) => {
    const compiled = await build({
      stdin: { contents: fixture, resolveDir: process.cwd() },
      bundle: true,
      write: false,
      format: "iife",
    });
    const script = compiled.outputFiles[0]?.text;
    assert.ok(script);
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width, height: width === 390 ? 844 : 900 } });
    await componentDocument(page, "http://localhost", {
      dispose: async (page) => page.locator("#selection").dispatchEvent("dispose"),
      html: `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
        <button id="filter">Filter records</button><button id="page-two">Next page</button><button id="all">All records</button>
        <div id="records"></div><button id="claim">Claim</button><button id="relationship">Set relationship</button>
        <section id="selection"></section>`,
    });
    const receipts = new Map<string, { id: string; revision: string; undoable: boolean }>();
    const requestBodies: string[] = [];
    const written = new Map<string, string>();
    const applied: string[] = [];
    await page.route("**/fixture-change", async (route) => {
      const body = route.request().postData();
      assert.ok(body);
      requestBodies.push(body);
      const req: Request = JSON.parse(body);
      const existing = receipts.get(req.key);
      if (existing) return route.fulfill({ json: { status: "saved", ...existing } });
      if (req.id === "east")
        return route.fulfill({
          json: { status: "refused", message: "Open the lead to claim it and clear New from email." },
        });
      if (req.id === "south" || (req.id === "north" && req.kind === "undo"))
        return route.fulfill({ json: { status: "changed", message: "The record changed. Refresh and review." } });
      const revision = req.kind === "save" ? `${req.id}:saved` : `${req.id}:restored`;
      applied.push(req.id);
      written.set(req.id, revision);
      const receipt = { id: req.id, revision, undoable: req.kind === "save" && req.action?.kind === "claim" };
      receipts.set(req.key, receipt);
      if (req.id === "west" && applied.filter((id) => id === "west").length === (req.kind === "undo" ? 2 : 1))
        return route.abort("failed");
      return route.fulfill({ json: { status: "saved", ...receipt } });
    });

    await page.addScriptTag({ content: script });
    const check = (name: string) => page.getByRole("checkbox", { name: `Example ${name}` });
    for (const name of ["North", "East", "West", "South"]) {
      if (width === 390) await check(name).tap();
      else await check(name).check();
    }
    await page.getByRole("button", { name: "Next page" }).click();
    assert.equal(await page.getByText("4 selected", { exact: true }).isVisible(), true);
    assert.equal(await check("West").isChecked(), true);
    await page.getByRole("button", { name: "Filter records" }).click();
    assert.equal(await check("North").isChecked(), true);
    await page.getByRole("button", { name: "Claim", exact: true }).click();
    const review = page.getByRole("dialog", { name: "Review Claim" });
    assert.match((await review.textContent()) ?? "", /3 selected records are hidden/);
    assert.deepEqual(
      await review
        .getByRole("listitem")
        .evaluateAll((rows) => rows.map((row) => [row.dataset.recordId, row.dataset.revision])),
      [
        ["north", "north:17"],
        ["east", "east:4"],
        ["west", "west:2"],
        ["south", "south:4"],
      ],
    );
    await review.getByRole("button", { name: "Claim" }).click();

    const results = page.getByRole("list", { name: "Selection results" });
    const result = (name: string) => results.getByRole("listitem").filter({ hasText: `Example ${name}` });
    const west = result("West");
    const north = result("North");
    await west.getByRole("button", { name: "Check outcome" }).waitFor();
    await result("South").getByText("Changed", { exact: true }).waitFor();
    await north.getByText("Saved", { exact: true }).waitFor();
    await result("East").getByText("Refused", { exact: true }).waitFor();
    assert.match((await result("East").textContent()) ?? "", /Refused.*New from email/);
    assert.equal(await page.getByText("3 selected", { exact: true }).isVisible(), true);
    assert.equal(await check("North").isChecked(), false);
    assert.equal(written.get("west"), "west:saved");
    assert.equal(receipts.size, 2);
    const initialWest = requestBodies.find((body) => JSON.parse(body).id === "west");

    await west.getByRole("button", { name: "Check outcome" }).click();
    await west.getByRole("button", { name: "Undo", exact: true }).waitFor();
    assert.equal(requestBodies.at(-1), initialWest);
    assert.equal(receipts.size, 2, "the same receipt is replayed");
    assert.equal(applied.filter((id) => id === "west").length, 1, "checking a lost response commits once");
    assert.equal(await page.getByText("2 selected", { exact: true }).isVisible(), true);
    await page.getByRole("button", { name: "All records" }).click();
    assert.equal(await check("West").isChecked(), false);
    assert.equal(await check("East").isChecked(), true);
    assert.equal(await check("South").isChecked(), true);

    await north.getByRole("button", { name: "Undo", exact: true }).click();
    await north.getByText("Undo changed").waitFor();
    await north.getByRole("button", { name: "Refresh" }).click();
    assert.equal(await page.locator("body").getAttribute("data-refreshed"), "north");
    assert.equal(written.get("north"), "north:saved");

    await west.getByRole("button", { name: "Undo", exact: true }).click();
    const checkUndo = west.getByRole("button", { name: "Check Undo outcome" });
    await checkUndo.waitFor();
    const undo = requestBodies.at(-1);
    assert.ok(undo && initialWest);
    const intent: Request = JSON.parse(undo);
    assert.equal(intent.saveKey, JSON.parse(initialWest).key);
    assert.notEqual(intent.key, intent.saveKey);
    assert.equal(intent.revision, "west:saved");
    await checkUndo.click();
    await west.getByText("Undone", { exact: true }).waitFor();
    assert.equal(requestBodies.at(-1), undo);
    assert.equal(written.get("west"), "west:restored");
    assert.equal(applied.filter((id) => id === "west").length, 2, "checking Undo commits once");
    assert.match((await north.textContent()) ?? "", /Undo changed/);

    await check("East").uncheck();
    await check("South").uncheck();
    await check("North").check();
    await page.getByRole("button", { name: "Set relationship", exact: true }).click();
    const relationship = page.getByRole("dialog", { name: "Review Set relationship" });
    await relationship.getByRole("button", { name: "Set relationship" }).click();
    await north.getByText("Undo changed").waitFor({ state: "detached" });
    await north.getByText("Saved", { exact: true }).waitFor();
    assert.deepEqual(JSON.parse(requestBodies.at(-1) ?? "{}").action, {
      kind: "set-relationship",
      relationship: "parked",
      reason: "Example reason",
    });
    assert.equal(await north.getByRole("button", { name: "Undo", exact: true }).count(), 0);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  });
}

const token = "synthetic-test-token";
const vendorId = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

async function directoryPage(page: Page, theme: "light" | "dark", { territories = false } = {}) {
  await page.addInitScript(
    ({ theme, territories }) => {
      localStorage.setItem("dealroom-theme", theme);
      const observer = new MutationObserver(() => {
        if (!document.documentElement) return;
        if (location.pathname !== "/clients") document.documentElement.setAttribute("data-directory-selection", "");
        if (location.pathname !== "/leads")
          document.documentElement.setAttribute("data-clients-vendors-from-engine", "");
        if (territories) document.documentElement.setAttribute("data-vendor-territory-tiles", "");
        observer.disconnect();
      });
      observer.observe(document, { childList: true });
    },
    { theme, territories },
  );
}

async function returnToTab(page: Page) {
  await page.evaluate(() => {
    for (const value of ["hidden", "visible"]) {
      Object.defineProperty(document, "visibilityState", { configurable: true, value });
      document.dispatchEvent(new Event("visibilitychange"));
    }
  });
}

async function selectRecord(page: Page, name: string, width: number) {
  const checkbox = page.getByRole("checkbox", { name: `Select ${name}`, exact: true });
  if (width === 390) await checkbox.tap({ timeout: 5_000 });
  else {
    await checkbox.focus({ timeout: 5_000 });
    await checkbox.check();
  }
  assert.equal(await checkbox.isChecked(), true);
}

async function routeVendorResults(page: Page, roster = vendorRoster()) {
  await page.route("**/api/v1/business/vendors**", (route) => {
    const payload = directoryFixture(route.request().url(), { roster });
    if (Array.isArray(payload.rows)) {
      for (const row of payload.rows) row.revision = "11";
    }
    return route.fulfill({ json: payload });
  });
  await page.route("**/api/engine/vendors/selection", (route) => {
    const intent: Request = route.request().postDataJSON();
    return route.fulfill({ json: { status: "saved", id: intent.id, revision: "12", undoable: true } });
  });
}

for (const [width, theme] of [
  [390, "dark"],
  [1440, "light"],
  [390, "light"],
  [1440, "dark"],
] as const) {
  test(`Mounted Leads keeps the board usable after 20 Claims at ${width}px in ${theme}`, async (t) => {
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width, height: width === 390 ? 844 : 900 } });
    await directoryPage(page, theme);
    const rows: (ReturnType<typeof lead> & { revision: string; owner: string | null })[] = Array.from(
      { length: 20 },
      (_, i) => ({ ...lead(i + 1), revision: "11", owner: null }),
    );
    await routeLeads(page, { actor: "joe", getBoard: () => ({ ...workspace(), leads: rows }) });
    await page.route("**/api/engine/leads/selection", async (route) => {
      const intent: Request = route.request().postDataJSON();
      const row = rows.find(({ id }) => id === intent.id);
      assert.ok(row);
      row.owner = intent.kind === "save" ? "joe" : null;
      row.revision = intent.kind === "save" ? "12" : "13";
      await route.fulfill({ json: { status: "saved", id: row.id, revision: row.revision, undoable: true } });
    });
    await page.goto("http://localhost/leads?mode=live");
    const expand = page.getByRole("button", { name: /^Show all 20 .* leads$/ });
    await expand.waitFor();
    const board = page.locator("#leadBoard");
    const boardTop = () => board.evaluate((element) => element.getBoundingClientRect().top);
    const initialTop = await boardTop();
    await expand.click();
    for (let n = 1; n <= 20; n++) await selectRecord(page, `Dr. Example ${n}`, width);
    await page.getByRole("button", { name: "Claim selected leads" }).click();
    const review = page.getByRole("dialog", { name: "Review Claim" });
    assert.equal(await review.getByRole("listitem").count(), 20);
    await review.getByRole("button", { name: "Claim", exact: true }).click();

    const results = page.getByRole("list", { name: "Selection results" });
    const undo = results.getByRole("button", { name: "Undo", exact: true });
    await undo.nth(19).waitFor();
    await page
      .locator(`[data-lead-id="${id(20)}"]`)
      .getByText("Joe", { exact: true })
      .waitFor();
    assert.equal(await undo.count(), 20);
    if (width === 1440) {
      assert.equal(initialTop, 104);
      assert.equal(await boardTop(), initialTop);
      const main = await page.locator(".app-layout-main").evaluate((element) => ({
        overflow: element.scrollHeight - element.clientHeight,
        scrollTop: element.scrollTop,
      }));
      assert.deepEqual(main, { overflow: 0, scrollTop: 0 });
      assert.equal(
        await page.evaluate(() => {
          const root = document.documentElement;
          return root.scrollHeight <= root.clientHeight;
        }),
        true,
      );
    } else {
      const button = await undo.last().boundingBox();
      assert.ok(button && button.height >= 44);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    }
    if (width === 390) await undo.last().tap();
    else await undo.last().click();
    await results.getByText("Undone", { exact: true }).waitFor();
    assert.equal(await page.locator("html").getAttribute("data-theme"), theme);
  });

  test(`Mounted Leads keeps Check outcome through same-partner resume and clears it on invalidation at ${width}px in ${theme}`, async (t) => {
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width, height: width === 390 ? 844 : 900 } });
    await directoryPage(page, theme);
    const rows: (ReturnType<typeof lead> & { revision: string; owner: string | null })[] = [1, 2].map((n) => ({
      ...lead(n),
      revision: "11",
      owner: null,
    }));
    await routeLeads(page, { actor: "joe", getBoard: () => ({ ...workspace(), leads: rows }) });
    let actor = "joe";
    await page.route("**/auth/session", (route) =>
      actor ? route.fulfill({ json: { actor: { slug: actor }, csrf_token: token } }) : route.fulfill({ status: 401 }),
    );
    await page.route("**/api/engine/leads/selection", async (route) => {
      const intent: Request = route.request().postDataJSON();
      const row = rows.find(({ id }) => id === intent.id);
      assert.ok(row);
      if (row.owner)
        return route.fulfill({ json: { status: "saved", id: row.id, revision: row.revision, undoable: true } });
      row.owner = "joe";
      row.revision = "12";
      await route.abort("failed");
    });
    await page.goto("http://localhost/leads?mode=live");
    const claim = page.getByRole("button", { name: "Claim selected leads" });
    const apply = page.getByRole("dialog", { name: "Review Claim" }).getByRole("button", { name: "Claim" });
    await selectRecord(page, "Dr. Example 1", width);
    await claim.click();
    await apply.click();
    const check = page.getByRole("button", { name: "Check outcome", exact: true });
    await check.waitFor({ timeout: 3_000 });

    await returnToTab(page);
    const claimed = page.locator(`[data-lead-id="${id(1)}"]`);
    await claimed.getByText("Joe", { exact: true }).waitFor();
    assert.equal(await claimed.getByRole("checkbox").count(), 0);
    await check.waitFor({ timeout: 3_000 });
    assert.equal(await page.getByText("1 selected", { exact: true }).isVisible(), true, "the save is unconfirmed");
    assert.equal(await claim.isVisible(), true);
    assert.equal(await claim.isDisabled(), true);

    await check.click();
    await page.getByText("Saved", { exact: true }).waitFor();
    assert.equal(await page.getByText("0 selected", { exact: true }).isVisible(), true);
    assert.equal(await claim.isVisible(), false);

    await selectRecord(page, "Dr. Example 2", width);
    await claim.click();
    await apply.click();
    await check.waitFor({ timeout: 3_000 });
    actor = theme === "dark" ? "dell" : "";
    await returnToTab(page);
    await page.getByRole("heading", { name: "Session ended" }).waitFor({ timeout: 5_000 });
    assert.equal(await check.count(), 0);
    assert.equal(await page.getByRole("list", { name: "Selection results" }).count(), 0);
  });

  test(`Mounted Leads replays a dropped Claim and keeps card Claim at ${width}px in ${theme}`, async (t) => {
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width, height: width === 390 ? 844 : 900 } });
    await directoryPage(page, theme);
    type Lead = ReturnType<typeof lead> & { revision: string; owner: string | null; new_from_email: boolean };
    const claimed: Lead = { ...lead(1), revision: "10000000000000001", owner: null, new_from_email: false };
    const pendingLead: Lead = { ...lead(2), revision: "22", owner: null, new_from_email: true };
    const stale: Lead = { ...lead(3), revision: "31", owner: null, new_from_email: false };
    const rows = [claimed, pendingLead, stale];
    await routeLeads(page, { actor: "joe", getBoard: () => ({ ...workspace(), leads: rows }) });
    const writes: { body: string; csrf: string | null }[] = [];
    const receipts = new Map<string, { status: "saved"; id: string; revision: string; undoable: boolean }>();
    let commits = 0;
    await page.route("**/api/engine/leads/selection", async (route) => {
      const body = route.request().postData() ?? "";
      writes.push({ body, csrf: await route.request().headerValue("x-carr-csrf") });
      const intent: Request = JSON.parse(body);
      const receipt = receipts.get(intent.key);
      if (receipt) return route.fulfill({ json: { ...receipt, replayed: true } });
      const row = rows.find((row) => row.id === intent.id);
      if (!row || row.revision !== intent.revision)
        return route.fulfill({ json: { status: "changed", message: "Refresh and review." } });
      if (row.new_from_email)
        return route.fulfill({
          json: { status: "refused", message: "Open the lead to claim it and clear New from email." },
        });
      row.owner = intent.kind === "undo" ? null : "joe";
      row.revision = intent.kind === "undo" ? "10000000000000004" : "10000000000000003";
      commits++;
      receipts.set(intent.key, {
        status: "saved",
        id: row.id,
        revision: row.revision,
        undoable: intent.kind === "save",
      });
      if (intent.kind === "save") return route.abort("failed");
      return route.fulfill({ json: receipts.get(intent.key) });
    });
    const ordinary: string[] = [];
    await page.route("**/mcp", async (route) => {
      const { params } = route.request().postDataJSON();
      if (params?.name !== "claim-lead") return route.fallback();
      ordinary.push(params.arguments.lead_id);
      pendingLead.owner = "joe";
      pendingLead.new_from_email = false;
      await route.fallback();
    });
    await page.goto("http://localhost/leads?mode=live");
    for (const n of [1, 2, 3]) await selectRecord(page, `Dr. Example ${n}`, width);
    await page.locator("#leadSearch").fill("Dr. Example 1");
    await page.getByText("1 matching lead", { exact: true }).waitFor();
    await page.getByRole("button", { name: "Claim selected leads" }).click();
    const review = page.getByRole("dialog", { name: "Review Claim", includeHidden: true });
    await review.getByText("2 selected records are hidden").waitFor();
    assert.deepEqual(
      await review
        .getByRole("listitem")
        .evaluateAll((items) => items.map((item) => [item.dataset.recordId, item.dataset.revision])),
      [
        [id(1), "10000000000000001"],
        [id(2), "22"],
        [id(3), "31"],
      ],
    );
    const claimRequest = () =>
      page.waitForRequest(
        (request) =>
          new URL(request.url()).pathname === "/api/engine/leads/selection" && request.postDataJSON()?.id === id(1),
      );
    stale.revision = "32";
    const originalRequest = claimRequest();
    await review.getByRole("button", { name: "Claim", exact: true }).click();
    const posted = await originalRequest;
    assert.equal(posted.postDataJSON().revision, "10000000000000001");

    const results = page.getByRole("list", { name: "Selection results" });
    const result = (n: number) => results.getByRole("listitem").filter({ hasText: `Dr. Example ${n}` });
    const check = result(1).getByRole("button", { name: "Check outcome" });
    await check.waitFor();
    await result(2).getByText("Refused", { exact: true }).waitFor();
    await result(3).getByText("Changed", { exact: true }).waitFor();
    await page.getByText("3 selected", { exact: true }).waitFor();
    assert.equal(commits, 1);
    const first = writes.find(({ body }) => JSON.parse(body).id === id(1));
    assert.ok(first);
    assert.equal(first.csrf, token);
    assert.deepEqual(JSON.parse(first.body).action, { kind: "claim" });

    const replay = claimRequest();
    await check.click();
    assert.equal((await replay).postData(), posted.postData());
    const undo = result(1).getByRole("button", { name: "Undo", exact: true });
    await undo.waitFor();
    assert.deepEqual(writes.at(-1), first);
    assert.equal(commits, 1);
    await page.getByText("2 selected", { exact: true }).waitFor();
    await undo.click();
    await result(1).getByText("Undone", { exact: true }).waitFor();
    const inverse: Request = JSON.parse(writes.at(-1)?.body ?? "{}");
    assert.equal(inverse.revision, "10000000000000003");
    assert.equal(inverse.id, id(1));
    assert.equal(inverse.saveKey, JSON.parse(first.body).key);
    assert.notEqual(inverse.key, inverse.saveKey);
    assert.equal(claimed.owner, null);
    assert.equal(commits, 2);

    await page.getByRole("button", { name: "Claim selected leads" }).click();
    await review.getByRole("button", { name: "Remove Dr. Example 3" }).click({ timeout: 3_000 });
    await review.getByText("1 selected", { exact: true }).waitFor();
    await review.getByText("1 selected record is hidden", { exact: true }).waitFor();
    assert.equal(await review.getByRole("listitem").count(), 1);
    await review.getByRole("button", { name: "Cancel" }).click();
    await review.waitFor({ state: "detached" });
    await result(3).getByText("Changed", { exact: true }).waitFor();

    await page.locator("#leadSearch").fill("");
    const pending = page.locator(`[data-lead-id="${id(2)}"]`);
    await pending.getByText("New from email").waitFor();
    assert.equal(await page.getByRole("checkbox", { name: "Select Dr. Example 2", exact: true }).isChecked(), true);
    await pending.getByRole("button", { name: "Claim", exact: true }).click();
    await pending.getByText("Joe", { exact: true }).waitFor();
    assert.deepEqual(ordinary, [id(2)]);
    assert.equal(await pending.getByText("New from email").count(), 0);
    assert.equal(await pending.getByRole("checkbox").count(), 0);
    await result(2).getByText("Refused", { exact: true }).waitFor();
    assert.equal(await page.getByText("0 selected", { exact: true }).isVisible(), true);
    await selectRecord(page, "Dr. Example 3", width);
    await page.getByRole("button", { name: "Claim selected leads" }).click();
    const subsequent = writes.length;
    await review.getByRole("button", { name: "Claim", exact: true }).click();
    await result(3).getByRole("button", { name: "Check outcome" }).waitFor({ timeout: 3_000 });
    assert.deepEqual(
      writes.slice(subsequent).map(({ body }) => JSON.parse(body).id),
      [id(3)],
    );
    await result(2).getByText("Refused", { exact: true }).waitFor();
    assert.equal(await page.locator("html").getAttribute("data-theme"), theme);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  });

  test(`Mounted Vendors keeps the table usable after 20 results at ${width}px in ${theme}`, async (t) => {
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width, height: width === 390 ? 844 : 900 } });
    await directoryPage(page, theme);
    await routeLeads(page, { actor: "joe" });
    await routeVendorResults(page);

    await page.goto("http://localhost/vendors?all=true&sort=name&mode=live");
    const table = page.locator(".list-region");
    const tableTop = () =>
      table.evaluate(
        (element) =>
          element.getBoundingClientRect().top + (element.closest(".app-layout-main")?.scrollTop ?? 0) + window.scrollY,
      );
    await page.getByText("Demo Partner 01", { exact: true }).waitFor();
    const initialTop = await tableTop();
    for (let n = 1; n <= 20; n++) await selectRecord(page, `Demo Partner ${String(n).padStart(2, "0")}`, width);
    const toggle = page.getByRole("button", { name: "Group selection", exact: true });
    if (width === 390) await toggle.tap();
    else await toggle.click();
    await page.getByLabel("Relationship for selected vendors").selectOption("core");
    await page.getByRole("button", { name: "Set relationship for selected vendors" }).click();
    await page
      .getByRole("dialog", { name: "Review Set relationship" })
      .getByRole("button", { name: "Set relationship", exact: true })
      .click();

    const results = page.getByRole("list", { name: "Selection results" });
    const undo = results.getByRole("button", { name: "Undo", exact: true });
    await undo.nth(19).waitFor();
    await page.getByText("0 selected", { exact: true }).waitFor();
    assert.equal(await undo.count(), 20);
    if (width === 1440) {
      assert.equal(await tableTop(), initialTop);
    } else {
      await results.focus();
      await page.keyboard.press("Escape");
      await expect(toggle).toBeFocused();
      await expect(results).toBeHidden();
      const hitTarget = await toggle.boundingBox();
      assert.ok(hitTarget && hitTarget.height >= 44);
      await toggle.press("Enter");
      const button = await undo.last().boundingBox();
      assert.ok(button && button.height >= 44);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    }
    if (width === 390) await undo.last().tap();
    else await undo.last().click();
    await results.getByText("Undone", { exact: true }).waitFor();
  });

  test(`Mounted Vendors reviews paged selections and undoes a ruling at ${width}px in ${theme}`, async (t) => {
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width, height: width === 390 ? 844 : 900 } });
    await directoryPage(page, theme);
    await routeLeads(page, { actor: "joe" });
    const roster = vendorRoster();
    const first = roster.rows[0];
    assert.ok(first);
    first.recorded_disposition = "avoid";
    const prior = {
      level: first.relationship_level,
      ruling: first.recorded_disposition,
      reason: "Example prior reason",
    };
    let reason = prior.reason;
    let revision = "71";
    await page.route("**/api/v1/business/vendors**", (route) => {
      const payload = directoryFixture(route.request().url(), { roster });
      if (Array.isArray(payload.rows)) {
        for (const row of payload.rows) row.revision = row.id === first.id ? revision : "81";
      } else if (payload.record && typeof payload.record === "object") {
        Object.assign(payload.record, { revision, party_id: first.id });
      }
      return route.fulfill({ json: payload });
    });
    const ordinary: unknown[] = [];
    await page.route(`**/api/engine/parties/${first.id}`, (route) =>
      route.fulfill({
        json: {
          vendor: {
            relationship_level: first.relationship_level,
            disposition: first.recorded_disposition,
            disposition_reason: reason,
            is_target: first.is_target,
          },
        },
      }),
    );
    await page.route(`**/api/engine/vendors/${first.id}`, (route) => {
      const { idempotency_key: _key, ...body } = route.request().postDataJSON();
      ordinary.push(body);
      first.recorded_disposition = "active";
      first.relationship_level = 3;
      reason = "";
      revision = "74";
      return route.fulfill({ json: { party_id: first.id } });
    });
    const writes: Request[] = [];
    await page.route("**/api/engine/vendors/selection", async (route) => {
      assert.equal(await route.request().headerValue("x-carr-csrf"), token);
      const intent: Request = route.request().postDataJSON();
      writes.push(intent);
      if (intent.id !== first.id)
        return route.fulfill({ json: { status: "refused", message: "Use the vendor card." } });
      if (intent.revision !== revision)
        return route.fulfill({ json: { status: "changed", message: "Refresh and review." } });
      first.recorded_disposition = intent.kind === "undo" ? prior.ruling : "parked";
      first.relationship_level = prior.level;
      reason = intent.kind === "undo" ? prior.reason : (intent.action?.reason ?? "");
      revision = intent.kind === "undo" ? "73" : "72";
      return route.fulfill({ json: { status: "saved", id: first.id, revision, undoable: intent.kind === "save" } });
    });

    await page.goto("http://localhost/vendors?all=true&sort=name&mode=live");
    await selectRecord(page, "Demo Partner 01", width);
    await page.locator("#scrollSentinel").scrollIntoViewIfNeeded();
    await selectRecord(page, "Demo Partner 26", width);
    assert.equal(await page.getByRole("checkbox", { name: "Select Demo Partner 01", exact: true }).isChecked(), true);
    await page.locator("#searchInput").fill("Demo Partner 01");
    await page.getByText("1 vendor", { exact: false }).first().waitFor();
    const toggle = page.getByRole("button", { name: "Group selection", exact: true });
    await toggle.click();
    await page.getByLabel("Relationship for selected vendors").selectOption("parked");
    await page.getByLabel("Reason for selected vendors").fill("Example ruling reason");
    await page.getByRole("button", { name: "Set relationship for selected vendors" }).click();
    const review = page.getByRole("dialog", { name: "Review Set relationship" });
    await review.getByText("1 selected record is hidden").waitFor();
    assert.deepEqual(
      await review
        .getByRole("listitem")
        .evaluateAll((items) => items.map((item) => [item.dataset.recordId, item.dataset.revision])),
      [
        [vendorId(1), "71"],
        [vendorId(26), "81"],
      ],
    );
    await review.getByRole("button", { name: "Set relationship", exact: true }).click();
    const result = page.getByRole("list", { name: "Selection results" });
    const saved = result.getByRole("listitem").filter({ hasText: "Demo Partner 01" });
    const undo = saved.getByRole("button", { name: "Undo", exact: true });
    await undo.waitFor();
    await result.getByText("Refused", { exact: true }).waitFor();
    await page.getByText("1 selected", { exact: true }).waitFor();
    assert.equal(first.recorded_disposition, "parked");
    assert.equal(reason, "Example ruling reason");
    await page.locator(".row-name").getByText("Demo Partner 01", { exact: true }).waitFor();
    await page.locator(`[data-record-id="${first.id}"] .row-name[data-relationship="parked"]`).waitFor();
    await undo.click();
    await saved.getByText("Undone", { exact: true }).waitFor();
    const original = writes.find((write) => write.kind === "save" && write.id === first.id);
    assert.ok(original);
    assert.deepEqual(original.action, {
      kind: "set-relationship",
      relationship: "parked",
      reason: "Example ruling reason",
    });
    const inverse = writes.at(-1);
    assert.equal(inverse?.revision, "72");
    assert.equal(inverse?.id, first.id);
    assert.equal(inverse?.saveKey, original.key);
    assert.notEqual(inverse?.key, original.key);
    assert.deepEqual({ level: first.relationship_level, ruling: first.recorded_disposition, reason }, prior);
    await page.locator(`[data-record-id="${first.id}"] .row-name[data-relationship="avoid"]`).waitFor();
    await page
      .getByRole("dialog", { name: "Group selection" })
      .getByRole("button", { name: "Close", exact: true })
      .click();
    await expect(toggle).toBeFocused();
    await page.locator(`[data-record-id="${first.id}"]`).click();
    await page.locator("#recordTitle").getByText("Demo Partner 01", { exact: true }).waitFor();
    await page.locator(".rel-reason").getByText(prior.reason, { exact: true }).waitFor();
    await page.locator('.rel-button[data-relationship="avoid"]').click();
    await page.getByRole("button", { name: "Core", exact: true }).click();
    await page.locator(`[data-record-id="${first.id}"] .row-name[data-relationship="core"]`).waitFor();
    assert.deepEqual(ordinary, [
      {
        ...(prior.level !== 3 && { relationship_level: { from: prior.level, to: 3 } }),
        disposition: { from: "avoid", to: null },
        disposition_reason: { from: prior.reason, to: null },
      },
    ]);
    await page.keyboard.press("Escape");
    await page.locator("#recordPanel").waitFor({ state: "hidden" });
    assert.equal(await page.locator("html").getAttribute("data-theme"), theme);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  });
}

for (const theme of ["light", "dark"] as const) {
  test(`Banking keeps 11 whole vendor rows with three territory rows and 20 results in ${theme}`, async (t) => {
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1280, height: 640 } });
    await directoryPage(page, theme, { territories: true });
    await routeLeads(page, { actor: "joe" });
    const roster = vendorRoster({ markets: true });
    for (const row of roster.rows) row.territory ??= "Demo South";
    await routeVendorResults(page, roster);

    await page.goto("http://localhost/vendors?category=banker&sort=name&mode=live");
    const territories = page.getByRole("group", { name: "Territories" }).getByRole("button");
    await territories.last().waitFor();
    assert.equal(
      await territories.evaluateAll((tiles) => new Set(tiles.map((tile) => tile.getBoundingClientRect().top)).size),
      3,
    );
    const table = page.locator(".list-region");
    const wholeRows = () =>
      table.evaluate((element) => {
        const top = element.querySelector(".list-head")?.getBoundingClientRect().bottom ?? 0;
        const bottom = Math.min(element.getBoundingClientRect().bottom, innerHeight);
        return [...element.querySelectorAll(".record-row")].filter((row) => {
          const rect = row.getBoundingClientRect();
          return rect.top >= top && rect.bottom <= bottom;
        }).length;
      });
    const obscuredFacts = () =>
      table.evaluate((element) =>
        [...element.querySelectorAll(".record-row")].slice(0, 11).flatMap((row, index) =>
          ["Territory", "Location"].flatMap((fact) => {
            const value = row.querySelector(`[data-fact="${fact}"] .fact-value`);
            if (!value) return [`row ${index + 1} ${fact} is missing`];
            const text = document.createRange();
            text.selectNodeContents(value);
            const rect = text.getBoundingClientRect();
            const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
            return hit && value.closest(".row-fact")?.contains(hit) ? [] : [`row ${index + 1} ${fact}`];
          }),
        ),
      );
    await page.getByText("Demo Partner 01", { exact: true }).waitFor();
    const initialRows = await wholeRows();
    assert.ok(initialRows >= 11, `initial table shows ${initialRows} whole vendor rows`);
    const filters = territories.or(page.getByRole("group", { name: "Show only" }).getByRole("button"));
    const obscuredFilters = () =>
      filters.evaluateAll((buttons) =>
        buttons
          .filter((button) => {
            const { x, y, width, height } = button.getBoundingClientRect();
            return !button.contains(document.elementFromPoint(x + width / 2, y + height / 2));
          })
          .map((button) => button.textContent?.trim()),
      );
    await expect(filters).toHaveCount(30);
    await selectRecord(page, "Demo Partner 01", 1280);
    assert.deepEqual(await obscuredFilters(), [], "selecting a vendor keeps all 30 filters clickable");
    assert.deepEqual(await obscuredFacts(), [], "selecting a vendor keeps all 11 rows readable");

    const toggle = page.getByRole("button", { name: "Group selection", exact: true });
    const tray = page.getByRole("dialog", { name: "Group selection" });
    const relationship = tray.getByLabel("Relationship for selected vendors");
    const submit = tray.getByRole("button", { name: "Set relationship for selected vendors" });
    const review = page.getByRole("dialog", { name: "Review Set relationship" });
    await toggle.click();
    await relationship.selectOption("core");
    await submit.click();
    await review.getByRole("button", { name: "Cancel" }).click();
    await expect(submit).toBeFocused();
    await submit.click();
    await review.getByRole("button", { name: "Remove Demo Partner 01" }).click();
    await review.getByRole("button", { name: "Cancel" }).click({ timeout: 3_000 });
    await tray.getByRole("button", { name: "Close", exact: true }).click();
    await expect(toggle).toBeHidden();

    await selectRecord(page, "Demo Partner 01", 1280);
    for (let n = 3; n <= 39; n += 2) await selectRecord(page, `Demo Partner ${String(n).padStart(2, "0")}`, 1280);
    await table.evaluate((element) => {
      element.scrollTop = 0;
    });
    assert.deepEqual(await obscuredFilters(), [], "a full selection keeps all 30 filters clickable");
    assert.deepEqual(await obscuredFacts(), [], "a full selection keeps all 11 rows readable");

    await toggle.press("Space");
    await relationship.focus();
    for (const key of ["Shift+Tab", "Tab"]) {
      for (let n = 0; n < 8; n++) {
        await page.keyboard.press(key);
        assert.equal(
          await tray.evaluate(
            (dialog) => dialog.contains(document.activeElement) || document.activeElement === document.body,
          ),
          true,
          `${key} keeps focus off the workspace behind Group selection`,
        );
      }
    }
    await relationship.selectOption("core");
    await submit.click();
    await review.getByRole("button", { name: "Set relationship", exact: true }).click();

    const results = page.getByRole("list", { name: "Selection results" });
    await results.getByRole("button", { name: "Undo", exact: true }).nth(19).waitFor();
    await page.getByText("0 selected", { exact: true }).waitFor();
    await table.evaluate((element) => {
      element.scrollTop = 0;
    });
    assert.equal(await wholeRows(), initialRows, "the results tray takes no height from the table");
    await page.keyboard.press("Escape");
    await expect(tray).toBeHidden();
    await expect(toggle).toBeFocused();
    assert.deepEqual(await obscuredFilters(), [], "Escape restores access to all 30 filters");
    assert.deepEqual(await obscuredFacts(), [], "Escape reveals all 11 Territory and Location values");
    assert.equal(await wholeRows(), initialRows, "collapsing the results takes no height from the table");
    await toggle.press("Enter");
    const undo = results.getByRole("button", { name: "Undo", exact: true });
    await expect(undo).toHaveCount(20);
    await undo.last().focus();
    await page.keyboard.press("Enter");
    await expect(results.getByText("Undone", { exact: true })).toBeVisible();
    await tray.getByRole("button", { name: "Close", exact: true }).click();
    await expect(toggle).toBeFocused();
    assert.deepEqual(await obscuredFilters(), [], "Close restores access to all 30 filters");
    assert.deepEqual(await obscuredFacts(), [], "Close reveals all 11 Territory and Location values");
    await selectRecord(page, "Demo Partner 21", 1280);
    await expect(tray).toBeHidden();
    await toggle.click();
    await expect(tray.getByText("1 selected", { exact: true })).toBeVisible();
  });
}

test("Duplicate-email Open from Clients reaches the live Vendors table with group selection", async (t) => {
  const server = await ownedServer();
  t.after(() => server.stop());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await directoryPage(page, "light");
  await page.route("https://**", (route) => route.abort());
  await page.route("**/auth/session", (route) =>
    route.fulfill({ json: { actor: { slug: "joe" }, csrf_token: token } }),
  );
  await page.route("**/api/v1/business/**", (route) => {
    const payload = directoryFixture(route.request().url());
    if (Array.isArray(payload.rows)) {
      for (const row of payload.rows) row.revision = "11";
    }
    return route.fulfill({ json: payload });
  });
  const client = vendorId(2);
  const vendor = vendorId(1);
  await page.route(`**/api/engine/parties/${client}`, (route) =>
    route.request().method() === "GET"
      ? route.fulfill({ json: { name: "Demo Practice 02", client: { status: "roster" } } })
      : route.fulfill({
          status: 409,
          json: { error: "party_exists", candidates: [{ id: vendor, name: "Demo Partner 01" }] },
        }),
  );
  await page.route(`**/api/engine/parties/${vendor}`, (route) =>
    route.fulfill({ json: { name: "Demo Partner 01", vendor: { relationship_level: 3 } } }),
  );

  await page.goto(`${server.url}/clients?record=${client}&mode=live`);
  const panel = page.locator("#recordPanel");
  await panel.getByRole("button", { name: "Edit", exact: true }).click({ timeout: 5_000 });
  const editor = page.getByRole("dialog", { name: "Edit Demo Practice 02" });
  await editor.getByLabel("Email").fill("partner@example.test");
  await editor.getByRole("button", { name: "Save changes" }).click();
  await editor.getByRole("button", { name: "Open Demo Partner 01" }).click();
  await panel.getByRole("heading", { name: "Demo Partner 01" }).waitFor({ timeout: 5_000 });
  await page.locator("#recordClose").click();
  await page.getByRole("link", { name: /^All vendors/ }).click();

  const checkboxes = page.getByRole("checkbox", { name: /^Select Demo Partner/ });
  const rows = page.locator(".record-row");
  await expect(rows).toHaveCount(25);
  const fromClients = await checkboxes.count();
  await page.goto(`${server.url}/vendors?all=true&mode=live`);
  await expect(rows).toHaveCount(25);
  assert.equal(await checkboxes.count(), 25);
  assert.equal(fromClients, 25);
});
