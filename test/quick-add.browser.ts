import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";
import { chromium, componentDocument } from "./browser-harness.mjs";
import { ownedServer } from "./fixture-probe.ts";

// Register all cases before waiting for the fixture server.
let server: Awaited<ReturnType<typeof ownedServer>>;
test.before(async () => {
  server = await ownedServer();
});
test.after(() => server?.stop());

const fixture = `
  import { mountQuickAdd } from "./src/ui/quick-add.ts";
  const page = document.querySelector("main");
  const trigger = document.getElementById("plus");
  const deal = { kind: "deal", id: "deal-exact", label: "Example lease" };
  const lead = { kind: "lead", id: "lead-exact", label: "Example prospect" };
  const vendor = { kind: "vendor", id: "vendor-exact", label: "Example vendor" };
  const records = { deal, lead, vendor };
  const form = document.getElementById("form");
  const picker = mountQuickAdd(trigger, {
    disabledReason: (kind) => page.dataset.freeze === kind ? "Step saves are unavailable." : null,
    activeRecord: () => records[page.dataset.record] ?? null,
    canTarget: (action, target) => action !== "critical-date" || target.kind === "deal",
    targets: () => [deal, lead, vendor],
    openForm: (request) => {
      document.getElementById("action").textContent = request.kind;
      document.getElementById("target").textContent = request.target?.label ?? "";
      form.dataset.target = request.target?.id ?? "";
      form.showModal();
      return true;
    },
  });
  page.addEventListener("dispose", picker.dispose);
  window.addEventListener("keydown", (event) => {
    picker.handleShortcut(event, page.dataset.sequence === "g");
  });
  document.getElementById("new-deal").onclick = (event) => picker.newDeal(event.currentTarget);
  document.getElementById("navigate").onclick = () => picker.dismiss();
`;

for (const width of [390, 1440]) {
  test(`Quick Add uses exact compatible targets and shared forms at ${width}px`, async (t) => {
    const built = await build({
      stdin: { contents: fixture, resolveDir: process.cwd() },
      bundle: true,
      write: false,
      format: "iife",
    });
    const script = built.outputFiles[0]?.text;
    assert.ok(script);
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    await componentDocument(page, "http://localhost", {
      dispose: async (page) => {
        await page.locator("main").dispatchEvent("dispose");
      },
      html: `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
        <style>@media(width < 800px){ #plus{position:fixed;bottom:12px;left:10px;min-height:44px;min-width:44px} }</style>
        <main><button id="plus" aria-label="Add a record">+</button>
        <input aria-label="Existing editor"><button id="new-deal">New deal</button>
        <button id="navigate">Navigate</button>
        <div popover="manual" role="dialog" aria-label="Example popover">Example popover</div>
        <dialog id="form" aria-label="Existing form"><h2 id="action"></h2><p id="target"></p>
        <form method="dialog"><button>Close form</button></form></dialog></main>`,
    });
    await page.addScriptTag({ content: script });
    const plus = page.getByRole("button", { name: "Add a record" });
    const picker = page.getByRole("dialog", { name: "Add a record" });
    const form = page.getByRole("dialog", { name: "Existing form" });
    const place = (record: string) =>
      page.locator("main").evaluate((main, kind) => (main.dataset.record = kind), record);
    const checkForm = async (action: string, target: string, name = "") => {
      await form.waitFor();
      assert.equal(await form.getByRole("heading").textContent(), action);
      assert.equal(await form.locator("#target").textContent(), name);
      assert.equal(await form.getAttribute("data-target"), target);
      await page.keyboard.press("n");
      assert.equal(await picker.count(), 0);
      await form.getByRole("button", { name: "Close form" }).click();
    };

    if (width === 390) await plus.tap();
    else await plus.click();
    assert.deepEqual(await picker.getByRole("button").allTextContents(), [
      "Step",
      "Note",
      "Prospect",
      "Deal",
      "Critical date",
      "Cancel",
    ]);
    await picker.getByRole("button", { name: "Note" }).click();
    await picker.getByRole("button", { name: "Example lease" }).click();
    await checkForm("note", "deal-exact", "Example lease");

    await place("vendor");
    await plus.click();
    await picker.getByRole("button", { name: "Step" }).click();
    await checkForm("step", "vendor-exact", "Example vendor");

    await place("lead");
    await plus.click();
    await picker.getByRole("button", { name: "Critical date" }).click();
    assert.equal(await picker.getByRole("button", { name: "Example prospect" }).count(), 0);
    await picker.getByRole("button", { name: "Example lease" }).click();
    await checkForm("critical-date", "deal-exact", "Example lease");

    await plus.click();
    await picker.getByRole("button", { name: "Prospect" }).click();
    await checkForm("prospect", "");
    await plus.click();
    await picker.getByRole("button", { name: "Deal", exact: true }).click();
    await checkForm("deal", "");
    await page.locator("[popover]").evaluate((node: HTMLElement) => node.showPopover());
    const popover = page.getByRole("dialog", { name: "Example popover" });
    assert.equal(await popover.isVisible(), true);
    await page.getByRole("button", { name: "New deal" }).click();
    assert.equal(await popover.isVisible(), false);
    await checkForm("deal", "");

    const editor = page.getByRole("textbox", { name: "Existing editor" });
    await editor.press("n");
    assert.equal(await editor.inputValue(), "n");
    assert.equal(await picker.count(), 0);
    const navigate = page.getByRole("button", { name: "Navigate" });
    await navigate.focus();
    await page.locator("main").evaluate((node) => (node.dataset.sequence = "g"));
    await page.keyboard.press("n");
    assert.equal(await picker.count(), 0);
    await page.locator("main").evaluate((node) => {
      delete node.dataset.sequence;
      node.dataset.freeze = "step";
    });
    await page.keyboard.press("n");
    await picker.waitFor();
    assert.equal(await picker.getByRole("button", { name: "Step" }).isDisabled(), true);
    assert.equal(await picker.getByText("Step saves are unavailable.").isVisible(), true);
    await page.keyboard.press("Escape");
    await picker.waitFor({ state: "detached" });
    assert.equal(await navigate.evaluate((node) => node === document.activeElement), true);

    await plus.click();
    await navigate.evaluate((node) => {
      if (node instanceof HTMLElement) node.click();
    });
    await picker.waitFor({ state: "detached" });
    assert.equal(await plus.evaluate((node) => node === document.activeElement), true);

    await navigate.focus();
    await page.keyboard.press("n");
    await picker.waitFor();
    await navigate.evaluate((node) => node.remove());
    await page.keyboard.press("Escape");
    await picker.waitFor({ state: "detached" });
    assert.equal(await plus.evaluate((node) => node === document.activeElement), true);
  });
}

for (const [width, height] of [
  [1440, 900],
  [390, 844],
] as const) {
  for (const theme of ["light", "dark"]) {
    test(`Home Quick add works at ${width}px in ${theme} mode`, async (t) => {
      const browser = await chromium.launch();
      const page = await browser.newPage({ viewport: { width, height } });
      t.after(() => browser.close());
      await page.addInitScript((theme) => {
        localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme, walkthroughSeen: { joe: true } }));
      }, theme);
      await page.goto(server.url);
      const plus = page.getByRole("button", { name: "Quick add", exact: true });
      const picker = page.getByRole("dialog", { name: "Add a record" });
      await page.getByRole("button", { name: "Quick switcher" }).waitFor();
      assert.equal(await plus.count(), 1);
      await page.locator(`html[data-theme=${theme}]`).waitFor();
      if (width === 390) {
        const box = await plus.boundingBox();
        assert.ok(box && box.width >= 44 && box.height >= 44 && box.y + box.height <= height);
        await plus.tap();
      } else await plus.click();
      const labels = await picker.getByRole("button").allTextContents();
      assert.deepEqual(labels, ["Step", "Note", "Prospect", "Deal", "Critical date", "Cancel"]);
      await page.keyboard.press("Escape");
      await picker.waitFor({ state: "detached" });
      assert.equal(await plus.evaluate((node) => node === document.activeElement), true);

      await page.evaluate(() => history.pushState(null, "", "#quick-add-test"));
      const opener = page.getByRole("button", { name: "Quick switcher" });
      await opener.focus();
      await page.keyboard.press("g");
      await page.keyboard.press("n");
      assert.equal(await picker.count(), 0);
      await page.keyboard.press("n");
      await picker.waitFor();
      assert.deepEqual(await picker.getByRole("button").allTextContents(), labels);

      await page.goBack();
      await picker.waitFor({ state: "detached" });
      assert.equal(await opener.evaluate((node) => node === document.activeElement), true);

      await plus.click();
      assert.equal(await picker.getByRole("button", { name: "Prospect" }).isDisabled(), true);
      assert.equal(await picker.getByText("Prospect creation is unavailable.").isVisible(), true);
      await picker.getByRole("button", { name: "Deal", exact: true }).click();
      await page.waitForURL("**/deals");
      await page.getByRole("dialog", { name: "Add deal", exact: true }).waitFor();
    });
  }
}
