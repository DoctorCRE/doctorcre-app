import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";
import { chromium, componentDocument } from "./browser-harness.mjs";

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
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    await componentDocument(page, "http://localhost", {
      owner: "Directory selection",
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
