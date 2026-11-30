import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test, { type TestContext } from "node:test";
import { expect } from "@playwright/test";
import { build } from "esbuild";
import type { Page } from "playwright";
import { chromium } from "./browser-harness.mjs";
import type { RecordPanelFixture } from "./fixtures/record-panel.ts";

const origin = "http://127.0.0.1:8961";
const board = "/deals?view=board&owner=joe";
const leads = "/leads?view=map&sort=name";
const asset = build({ entryPoints: ["test/fixtures/record-panel.ts"], bundle: true, write: false });
const css = () => readFile(new URL("../css/record-panel.css", import.meta.url), "utf8");

async function open(t: TestContext, width: number, path = board) {
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width, height: 800 } });
  t.after(() => context.close());
  const page = await context.newPage();
  const [bundle, style] = await Promise.all([asset, css()]);
  assert.ok(bundle.outputFiles[0]);
  await page.route(`${origin}/**`, async (route) => {
    if (new URL(route.request().url()).pathname === "/outside") {
      await route.fulfill({ contentType: "text/html", body: "<h1>Another document</h1>" });
      return;
    }
    await route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
        <style>${style}
        body { margin: 0; }
        #frame { display: flex; align-items: start; }
        main { flex: 1; min-width: 0; }
        #rows { overflow: auto; block-size: 130px; }
        #extent { block-size: 600px; }
        </style>
        <div id="frame">
          <main>
            <h1 id="host-title" tabindex="-1"></h1>
            <button id="board">Deals board</button>
            <button id="leads">Leads map</button>
            <button id="modal">Open another dialog</button>
            <button id="reopen">Reopen last record</button>
            <input id="draft" aria-label="Draft">
            <button id="lead">Open exact lead beside</button>
            <div id="rows"><div id="deal-row" tabindex="-1"><button id="deal">Open deal beside</button></div>
              <button id="another">Open another deal beside</button>
              <div id="extent"></div></div>
            <a id="exit" href="/outside">Leave document</a>
          </main>
          <dialog id="record"></dialog>
        </div>
        <dialog id="other-dialog"><button id="dismiss">Dismiss</button></dialog>
        <script>${bundle.outputFiles[0]?.text}</script>`,
    });
  });
  await page.goto(origin + path);
  return page;
}

const title = (page: Page) => page.locator("#record").getByRole("heading");
const click = (page: Page, id: string) => page.locator(`#${id}`).click();
const reopen = (page: Page) => page.getByRole("button", { name: "Reopen last record" });
const close = (page: Page) => page.getByRole("button", { name: "Close record" }).click();

function reopenShortcut(page: Page, id: string) {
  return page
    .locator(`#${id}`)
    .evaluate((control) =>
      control.dispatchEvent(
        new KeyboardEvent("keydown", { key: "T", metaKey: true, shiftKey: true, bubbles: true, cancelable: true }),
      ),
    );
}

type Action = {
  [Name in keyof RecordPanelFixture]: [Name, ...Parameters<RecordPanelFixture[Name]>];
}[keyof RecordPanelFixture];

function fixture(page: Page, ...action: Action) {
  return page.evaluate(([name, ...args]) => {
    const controls: unknown = Reflect.get(window, "recordPanelFixture");
    if (typeof controls !== "object" || !controls) throw new Error("Record panel fixture did not mount");
    const method: unknown = Reflect.get(controls, name);
    if (typeof method !== "function") throw new Error(`Unknown record panel fixture action ${name}`);
    const result: unknown = Reflect.apply(method, controls, args);
    return result;
  }, action);
}

async function returnToOldestRetainedEntry(page: Page) {
  for (let visit = 0; visit < 49; visit++) {
    await fixture(page, "leaveForBoard");
  }
  await page.evaluate(() => history.go(-49));
}

for (const width of [390, 1440]) {
  test(`${width}px restores the exact source, host position, and focus across expansion and close`, async (t) => {
    const filtered = `${board}&search=Example%20Suite`;
    const page = await open(t, width, filtered);
    await page.locator("#deal").focus();
    await page.locator("#rows").evaluate((list) => {
      list.scrollTop = 47;
    });
    await fixture(page, "step");
    const beside = `${origin + board}&search=Example+Suite&beside=deal%3Adeal-one&beside-source=next_step%3Astep-one`;
    await expect(page).toHaveURL(beside);
    await expect(title(page)).toHaveText("Example deal");
    await expect(title(page)).toBeFocused();
    assert.equal(await page.locator("#record").evaluate((node) => node.matches(":modal")), width === 390);
    const box = await page.locator("#record").boundingBox();
    assert.ok(box);
    if (width === 390) {
      assert.equal(box.width, 390);
      assert.equal(box.height, 800);
      await page.locator("#draft").evaluate((field) => field.focus());
      await expect(title(page)).toBeFocused();
    } else {
      assert.ok(box.width >= 340 && box.width <= 420);
      await page.locator("#draft").focus();
      await expect(page.locator("#draft")).toBeFocused();
    }
    await page.getByRole("button", { name: "Open as page" }).click();
    await expect(page).toHaveURL(`${origin}/deals?deal=deal-one`);
    await expect(page.locator("#record:modal")).toHaveCount(0);
    await page.reload();
    await expect(title(page)).toHaveText("Example deal");
    await fixture(page, "movePosition");
    await page.getByRole("button", { name: "Return beside" }).click();
    await expect(page).toHaveURL(beside);
    await expect(title(page)).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(page).toHaveURL(origin + filtered);
    await expect(page.locator("#deal")).toBeFocused();
    assert.deepEqual(await fixture(page, "position"), {
      folds: ["Legal"],
      loadedExtent: 30,
      scroll: 47,
    });
  });

  for (const action of ["Close record", "Return beside"]) {
    test(`${width}px ${action} still works after Chromium evicts the preceding entry`, async (t) => {
      const page = await open(t, width);
      await click(page, "deal");
      await expect(title(page)).toHaveText("Example deal");
      const beside = page.url();
      if (action === "Return beside") {
        await page.getByRole("button", { name: "Open as page" }).click();
        await expect(page).toHaveURL(`${origin}/deals?deal=deal-one`);
      }
      const record = page.url();

      await returnToOldestRetainedEntry(page);
      await expect(page).toHaveURL(record);
      await expect(title(page)).toHaveText("Example deal");
      assert.equal(await page.evaluate(() => navigation.currentEntry?.index), 0);

      await page.getByRole("button", { name: action }).click();
      await expect(page).toHaveURL(action === "Return beside" ? beside : origin + board);
      assert.equal(await page.evaluate(() => navigation.currentEntry?.index), 0);
      assert.equal(await page.evaluate(() => history.length), 50);
      if (action === "Return beside") {
        await expect(title(page)).toHaveText("Example deal");
        await close(page);
      }
      await expect(title(page)).toBeHidden();
      await expect(page.locator("#deal")).toBeFocused();
      await expect(reopen(page)).toBeVisible();
      await click(page, "another");
      await expect(page).toHaveURL(`${origin + board}&beside=deal%3Adeal-two`);
    });
  }

  for (const editor of ["clean", "dirty"]) {
    test(`${width}px legacy Close after eviction keeps Forward independent with a ${editor} editor`, async (t) => {
      const page = await open(t, width);
      await page.addInitScript(() => Object.defineProperty(window, "navigation", { value: undefined }));
      await page.reload();
      await fixture(page, "unmanageHost");
      await page.locator("#rows").evaluate((list) => {
        list.scrollTop = 47;
      });
      await fixture(page, "step");
      const beside = page.url();
      await returnToOldestRetainedEntry(page);
      await expect(page).toHaveURL(beside);
      await expect(title(page)).toHaveText("Example deal");
      await page.goForward();
      await expect(title(page)).toBeHidden();
      await page.evaluate(() => history.replaceState({ laterBoard: true }, ""));
      await page.goBack();
      await expect(title(page)).toHaveText("Example deal");

      const browser = await page.context().newCDPSession(page);
      const before = await browser.send("Page.getNavigationHistory");
      assert.equal(before.currentIndex, 0);
      assert.equal(before.entries.length, 50);
      await fixture(page, "movePosition");
      await close(page);
      const closed = {
        url: page.url(),
        focus: await page.evaluate(() => document.activeElement?.id),
        position: await fixture(page, "position"),
        state: await page.evaluate(() => history.state),
        reopen: await reopen(page).isVisible(),
        index: (await browser.send("Page.getNavigationHistory")).currentIndex,
      };
      await fixture(page, "movePosition");

      if (editor === "dirty") {
        const draft = page.locator("#record[open] input, body:not(:has(#record[open])) #draft");
        await draft.fill("Keep this edit");
        await draft.blur();
        await page.goForward();
        await expect(draft).toBeFocused();
        await expect(draft).toHaveValue("Keep this edit");
        assert.equal(await page.evaluate(() => history.state?.laterBoard), true);
      } else {
        await page.goForward();
        await expect(page).toHaveURL(origin + board);
        await expect(title(page)).toBeHidden();
        assert.deepEqual(await fixture(page, "position"), { folds: [], loadedExtent: 5, scroll: 0 });
        assert.deepEqual(await page.evaluate(() => history.state), { laterBoard: true });
      }
      assert.deepEqual(closed, {
        url: origin + board,
        focus: "deal",
        position: { folds: ["Legal"], loadedExtent: 30, scroll: 47 },
        state: { host: true },
        reopen: true,
        index: 0,
      });
    });
  }

  test(`${width}px closes in place when the browser rejects the history traversal`, async (t) => {
    const page = await open(t, width);
    await click(page, "deal");
    await page.evaluate(() => {
      navigation.addEventListener("navigate", (event) => event.preventDefault(), { once: true });
    });

    await close(page);
    await expect(page).toHaveURL(origin + board);
    assert.equal(await page.evaluate(() => navigation.currentEntry?.index), 1);
    await expect(reopen(page)).toBeVisible();
    await reopen(page).click();
    await expect(title(page)).toHaveText("Example deal");
  });

  test(`${width}px returns focus to the row or host heading when the opener disappears`, async (t) => {
    const page = await open(t, width);
    await click(page, "deal");
    await expect(title(page)).toHaveText("Example deal");
    await page.locator("#deal").evaluate((control) => control.remove());
    await close(page);
    await expect(page.locator("#deal-row")).toBeFocused();
    await fixture(page, "step");
    await expect(title(page)).toHaveText("Example deal");
    await page.locator("#deal-row").evaluate((row) => row.remove());
    await close(page);
    await expect(page.locator("#host-title")).toBeFocused();
  });

  for (const attribute of ["disabled", "aria-disabled", "hidden"]) {
    test(`${width}px returns focus to the row when the opener has ${attribute}`, async (t) => {
      const page = await open(t, width);
      await click(page, "deal");
      await expect(title(page)).toHaveText("Example deal");
      await page.locator("#deal").evaluate((control, attribute) => control.setAttribute(attribute, "true"), attribute);
      await close(page);
      await expect(page.locator("#deal-row")).toBeFocused();
    });
  }

  test(`${width}px returns focus to the row when the opener becomes a non-focusable element`, async (t) => {
    const page = await open(t, width);
    await click(page, "deal");
    await expect(title(page)).toHaveText("Example deal");
    await page.locator("#deal").evaluate((control) => {
      const replacement = document.createElement("span");
      replacement.id = control.id;
      replacement.textContent = control.textContent;
      control.replaceWith(replacement);
    });
    await close(page);
    await expect(page.locator("#deal-row")).toBeFocused();
  });

  test(`${width}px uses exact readers, native precedence, and refusal or retry without stale content`, async (t) => {
    const page = await open(t, width, leads);
    await click(page, "lead");
    await expect(title(page)).toHaveText("Exact-only lead");
    assert.equal(await fixture(page, "visits"), 0);
    await page.getByRole("button", { name: "Open as page" }).click();
    await expect(title(page)).toHaveText("Exact-only lead");
    assert.equal(await fixture(page, "visits"), 1);
    await page.goto(`${origin + leads}&lead=legacy-lead&beside=lead%3Alead-only`);
    await expect(title(page)).toHaveText("Original legacy lead");
    await expect(page.getByRole("button", { name: "Return beside" })).toHaveCount(0);
    await close(page);
    await expect(page).toHaveURL(origin + leads);
    await expect(page.locator("#host-title")).toBeFocused();
    await fixture(page, "fail");
    await click(page, "lead");
    await expect(page.getByRole("button", { name: "Retry" })).toBeVisible();
    await page.getByRole("button", { name: "Retry" }).click();
    await expect(title(page)).toHaveText("Exact-only lead");
    await page.goto(
      `${origin + board}&beside=deal%3Adeal-one&beside-source=next_step%3Astep-one&beside-item=next_step%3Awrong`,
    );
    await expect(title(page)).toHaveText("Record unavailable");
    await expect(page.getByText("Example deal details")).toHaveCount(0);
    await close(page);
    await expect(page).toHaveURL(origin + board);
  });

  test(`${width}px keeps an editor through cancelled Back and Forward, and refuses to leave a pending save`, async (t) => {
    const page = await open(t, width);
    await click(page, "deal");
    await expect(title(page)).toHaveText("Example deal");
    const beside = page.url();
    const recordDraft = page.getByRole("textbox", { name: "Record draft" });
    await recordDraft.fill("Keep this edit");
    await page.goBack();
    await expect(page).toHaveURL(beside);
    await expect(recordDraft).toBeFocused();
    await expect(recordDraft).toHaveValue("Keep this edit");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await close(page);
    await expect(title(page)).toHaveText("Example deal");
    await expect(page.locator("#save-outcome")).toHaveText("Saving");
    await fixture(page, "refuseSave");
    await close(page);
    await expect(recordDraft).toBeFocused();
    await expect(recordDraft).toHaveValue("Keep this edit");
    await expect(page.locator("#save-outcome")).toHaveText("Save refused. Try again.");
    await fixture(page, "discard");
    await page.goBack();
    await expect(page).toHaveURL(origin + board);
    await expect(page.locator("#deal")).toBeFocused();
    await page.reload();
    await page.locator("#draft").fill("Keep this host edit");
    await page.goForward();
    await expect(page).toHaveURL(origin + board);
    await expect(page.locator("#draft")).toBeFocused();
    await expect(page.locator("#draft")).toHaveValue("Keep this host edit");
  });

  test(`${width}px preserves an unmanaged host entry after cancelling dirty Back`, async (t) => {
    const page = await open(t, width);
    await fixture(page, "unmanageHost");
    await click(page, "deal");
    const beside = page.url();
    const recordDraft = page.getByRole("textbox", { name: "Record draft" });
    await recordDraft.fill("Keep this edit");

    await page.goBack();
    await expect(page).toHaveURL(beside);
    await expect(recordDraft).toBeFocused();
    await expect(recordDraft).toHaveValue("Keep this edit");
    await fixture(page, "discard");
    await page.goBack();
    await expect(page).toHaveURL(origin + board);
    await expect(page.locator("#deal")).toBeFocused();
    await page.goForward();
    await expect(page).toHaveURL(beside);
    await expect(title(page)).toHaveText("Example deal");
    await expect(recordDraft).toHaveValue("");
    await page.goBack();
    await expect(page).toHaveURL(origin + board);
    await expect(page.locator("#deal")).toBeFocused();
  });

  test(`${width}px reopens beside after jumping back from the expanded page to an unmanaged host`, async (t) => {
    const page = await open(t, width, leads);
    await click(page, "board");
    await expect(page).toHaveURL(origin + board);
    await fixture(page, "unmanageHost");
    await click(page, "deal");
    const beside = `${origin + board}&beside=deal%3Adeal-one&beside-source=next_step%3Astep-one`;
    await expect(page).toHaveURL(beside);
    await page.getByRole("button", { name: "Open as page" }).click();
    await expect(page).toHaveURL(`${origin}/deals?deal=deal-one`);

    await page.evaluate(() => history.go(-2));
    await expect(page).toHaveURL(origin + board);
    await expect(title(page)).toBeHidden();
    await expect(reopen(page)).toBeHidden();

    await page.goForward();
    await expect(page).toHaveURL(beside);
    await expect(title(page)).toHaveText("Example deal");
    await expect(title(page)).toBeFocused();
    await expect(reopen(page)).toBeHidden();
    await close(page);
    await expect(page).toHaveURL(origin + board);
    await expect(page.locator("#deal")).toBeFocused();
    await expect(reopen(page)).toBeVisible();
  });

  test(`${width}px returns to the exact beside record after cancelling a dirty two-entry Back`, async (t) => {
    const page = await open(t, width);
    await fixture(page, "unmanageHost");
    await click(page, "deal");
    const beside = `${origin + board}&beside=deal%3Adeal-one&beside-source=next_step%3Astep-one`;
    await expect(page).toHaveURL(beside);
    await page.getByRole("button", { name: "Open as page" }).click();
    const expanded = `${origin}/deals?deal=deal-one`;
    await expect(page).toHaveURL(expanded);
    const recordDraft = page.getByRole("textbox", { name: "Record draft" });
    await recordDraft.fill("Keep this edit");
    await title(page).focus();

    await page.evaluate(
      () =>
        new Promise<void>((resolve) => {
          window.addEventListener("popstate", () => resolve(), { once: true });
          history.go(-2);
        }),
    );
    await expect(recordDraft).toBeFocused();
    await expect(page).toHaveURL(expanded);
    await expect(recordDraft).toHaveValue("Keep this edit");

    await fixture(page, "discard");
    await page.getByRole("button", { name: "Return beside" }).click();
    await expect(page).toHaveURL(beside);
    await expect(title(page)).toHaveText("Example deal");
    await expect(title(page)).toBeFocused();
  });

  for (const historyMode of ["entry keys", "legacy history"]) {
    for (const scenario of ["discarding an edit", "reloading the Board"]) {
      test(`${width}px Forward from beside to a host-owned Board leaves Reopen hidden after ${scenario} (${historyMode})`, async (t) => {
        const page = await open(t, width);
        if (historyMode === "legacy history") {
          await page.addInitScript(() => Object.defineProperty(window, "navigation", { value: undefined }));
          await page.reload();
        }
        await click(page, "deal");
        await expect(title(page)).toHaveText("Example deal");
        const beside = page.url();
        await fixture(page, "leaveForBoard");
        await expect(page).toHaveURL(origin + board);
        await fixture(page, "unmanageHost");
        if (scenario === "reloading the Board") await page.reload();

        await page.goBack();
        await expect(page).toHaveURL(beside);
        await expect(title(page)).toHaveText("Example deal");
        if (scenario === "discarding an edit") {
          await page.getByRole("textbox", { name: "Record draft" }).fill("Discard this edit");
          await fixture(page, "discard");
        }
        await fixture(page, "movePosition");

        await page.goForward();
        await expect(page).toHaveURL(origin + board);
        await expect(title(page)).toBeHidden();
        assert.equal(await reopen(page).count(), 0, "Forward must leave Reopen last record hidden");
        assert.deepEqual(await fixture(page, "position"), { folds: [], loadedExtent: 5, scroll: 0 });
      });
    }

    test(`${width}px restores the expanded deal after discarding a dirty Forward and reloading Board (${historyMode})`, async (t) => {
      const page = await open(t, width);
      if (historyMode === "legacy history") {
        await page.addInitScript(() => Object.defineProperty(window, "navigation", { value: undefined }));
        await page.reload();
      }
      await click(page, "deal");
      await page.getByRole("button", { name: "Open as page" }).click();
      const expanded = `${origin}/deals?deal=deal-one`;
      await expect(page).toHaveURL(expanded);
      await fixture(page, "leaveForBoard");
      await expect(page).toHaveURL(origin + board);
      await fixture(page, "unmanageHost");
      await page.goBack();
      await expect(page).toHaveURL(expanded);
      await expect(title(page)).toHaveText("Example deal");

      const recordDraft = page.getByRole("textbox", { name: "Record draft" });
      await recordDraft.fill("Discard this edit");
      await fixture(page, "discard");
      await page.goForward();
      await expect(page).toHaveURL(origin + board);
      await expect(title(page)).toBeHidden();
      assert.deepEqual(await page.evaluate(() => history.state), { host: true });

      await page.reload();
      await expect(title(page)).toBeHidden();
      await page.goBack();
      await expect(page).toHaveURL(expanded);
      await expect(title(page)).toHaveText("Example deal");
      await expect(recordDraft).toHaveValue("");
    });

    test(`${width}px restores position and reopens after closing to the host-owned Board (${historyMode})`, async (t) => {
      const page = await open(t, width);
      if (historyMode === "legacy history") {
        await page.addInitScript(() => Object.defineProperty(window, "navigation", { value: undefined }));
        await page.reload();
      }
      await page.locator("#rows").evaluate((list) => {
        list.scrollTop = 47;
      });
      await fixture(page, "step");
      const beside = `${origin + board}&beside=deal%3Adeal-one&beside-source=next_step%3Astep-one`;
      await expect(page).toHaveURL(beside);
      await page.getByRole("button", { name: "Open as page" }).click();
      await expect(page).toHaveURL(`${origin}/deals?deal=deal-one`);

      await page.evaluate(() => history.go(-2));
      await expect(page).toHaveURL(origin + board);
      await expect(title(page)).toBeHidden();
      await fixture(page, "unmanageHost");
      await page.goForward();
      await expect(page).toHaveURL(beside);
      await expect(title(page)).toHaveText("Example deal");
      await fixture(page, "movePosition");

      const legacy = historyMode === "legacy history";
      if (legacy) await page.evaluate(() => history.replaceState({ ...history.state, currentHost: true }, ""));
      await close(page);
      await expect(page).toHaveURL(origin + board);
      await expect(title(page)).toBeHidden();
      assert.deepEqual(await page.evaluate(() => history.state), legacy ? { currentHost: true } : { host: true });
      assert.deepEqual(await fixture(page, "position"), { folds: ["Legal"], loadedExtent: 30, scroll: 47 });
      await expect(page.locator("#deal")).toBeFocused();
      await expect(reopen(page)).toBeVisible();
      await reopen(page).click();
      await expect(page).toHaveURL(beside);
      await expect(title(page)).toHaveText("Example deal");
    });

    for (const departure of ["Close record", "Back", "Back with managed state"]) {
      test(`${width}px ${departure} to the earlier reloaded Board (${historyMode})`, async (t) => {
        const page = await open(t, width);
        const legacy = historyMode === "legacy history";
        if (legacy) {
          await page.addInitScript(() => Object.defineProperty(window, "navigation", { value: undefined }));
          await page.reload();
        }
        await fixture(page, "unmanageHost");
        await page.locator("#rows").evaluate((list) => {
          list.scrollTop = 47;
        });
        await fixture(page, "step");
        await expect(title(page)).toHaveText("Example deal");
        const beside = page.url();

        await page.goBack();
        await expect(title(page)).toBeHidden();
        assert.equal(await page.evaluate(() => history.state?.host), true);
        if (departure !== "Back with managed state") await fixture(page, "unmanageHost");
        const hostState: unknown = await page.evaluate(() => history.state);
        await page.reload();
        assert.deepEqual(await page.evaluate(() => history.state), hostState);
        await page.goForward();
        await expect(page).toHaveURL(beside);
        await expect(title(page)).toHaveText("Example deal");
        await fixture(page, "movePosition");

        if (departure === "Close record") {
          await page.evaluate(() => history.replaceState({ ...history.state, currentHost: true }, ""));
          await close(page);
        } else await page.goBack();
        await expect(page).toHaveURL(origin + board);
        await expect(title(page)).toBeHidden();
        assert.deepEqual(
          await page.evaluate(() => history.state),
          legacy && departure === "Close record" ? { host: true, currentHost: true } : hostState,
        );
        if (legacy && departure === "Back") {
          assert.deepEqual(await fixture(page, "position"), { folds: [], loadedExtent: 5, scroll: 0 });
          await expect(reopen(page)).toBeHidden();
        } else {
          assert.deepEqual(await fixture(page, "position"), { folds: ["Legal"], loadedExtent: 30, scroll: 47 });
          await expect(page.locator("#deal")).toBeFocused();
          await expect(reopen(page)).toBeVisible();
          await reopen(page).click();
          await expect(page).toHaveURL(beside);
        }
      });
    }

    test(`${width}px keeps editing after Forward to an unmanaged entry with the original Board URL (${historyMode})`, async (t) => {
      const page = await open(t, width);
      if (historyMode === "legacy history") {
        await page.addInitScript(() => Object.defineProperty(window, "navigation", { value: undefined }));
        await page.reload();
      }
      await fixture(page, "unmanageHost");
      await click(page, "deal");
      const beside = `${origin + board}&beside=deal%3Adeal-one&beside-source=next_step%3Astep-one`;
      await expect(page).toHaveURL(beside);
      await page.getByRole("button", { name: "Open as page" }).click();
      const expanded = `${origin}/deals?deal=deal-one`;
      await expect(page).toHaveURL(expanded);
      await fixture(page, "leaveForBoard");
      await expect(page).toHaveURL(origin + board);
      await fixture(page, "unmanageHost");
      await page.goBack();
      await expect(title(page)).toHaveText("Example deal");
      await expect(page).toHaveURL(expanded);
      const historyLength = await page.evaluate(() => history.length);

      const recordDraft = page.getByRole("textbox", { name: "Record draft" });
      await recordDraft.fill("Keep this edit");
      await title(page).focus();
      await page.goForward();
      await expect(recordDraft).toBeFocused();
      await expect(page).toHaveURL(expanded);
      await expect(recordDraft).toHaveValue("Keep this edit");
      if (historyMode === "entry keys") assert.equal(await page.evaluate(() => history.length), historyLength);

      await fixture(page, "discard");
      await page.getByRole("button", { name: "Return beside" }).click();
      await expect(page).toHaveURL(beside);
      await expect(title(page)).toBeFocused();
      await close(page);
      await expect(page).toHaveURL(origin + board);
      await expect(page.locator("#deal")).toBeFocused();
      assert.equal(await page.evaluate(() => history.state?.host), true);
      if (historyMode === "legacy history") {
        await page.goBack();
        await expect(page).toHaveURL(origin + board);
        await page.goBack();
        await expect(page).toHaveURL(expanded);
        await expect(title(page)).toHaveText("Example deal");
      }
    });
  }

  test(`${width}px offers only the latest eligible close on its host and rereads it under current access`, async (t) => {
    const page = await open(t, width);
    await click(page, "deal");
    await expect(reopen(page)).toBeHidden();
    await page.getByRole("button", { name: "Open as page" }).click();
    await fixture(page, "leaveForBoard");
    await expect(page).toHaveURL(origin + board);
    await expect(reopen(page)).toBeHidden();
    await click(page, "deal");
    await expect(title(page)).toBeFocused();
    await close(page);
    await expect(reopen(page)).toBeVisible();
    await click(page, "leads");
    await expect(reopen(page)).toBeHidden();
    await click(page, "lead");
    await expect(title(page)).toHaveText("Exact-only lead");
    await page.goBack();
    await expect(reopen(page)).toBeVisible();
    await page.locator("#draft").focus();
    assert.equal(await reopenShortcut(page, "draft"), true);
    await click(page, "modal");
    await expect(reopen(page)).toBeHidden();
    await click(page, "dismiss");
    await expect(reopen(page)).toBeVisible();
    await click(page, "board");
    await expect(page).toHaveURL(origin + board);
    await expect(reopen(page)).toBeHidden();
    assert.equal(await reopenShortcut(page, "board"), true);
    await expect(title(page)).toBeHidden();
    await expect(page).toHaveURL(origin + board);
    await click(page, "leads");
    await expect(reopen(page)).toBeVisible();
    await fixture(page, "leadTitle", "Renamed exact-only lead");
    assert.equal(await reopenShortcut(page, "leads"), false);
    await expect(title(page)).toHaveText("Renamed exact-only lead");
    await expect(title(page)).toBeFocused();
    await expect(reopen(page)).toBeHidden();
    await close(page);
    await fixture(page, "leadTitle", null);
    await reopen(page).click();
    await expect(title(page)).toHaveText("Record unavailable");
    await expect(page.getByRole("button", { name: "Open as page" })).toHaveCount(0);
    await expect(page.getByText("Renamed exact-only lead details")).toHaveCount(0);
    await close(page);
    await expect(reopen(page)).toBeVisible();
    await page.evaluate(() => {
      window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
      window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
    });
    await expect(reopen(page)).toBeHidden();
    await click(page, "lead");
    await expect(title(page)).toHaveText("Record unavailable");
    await close(page);
    await expect(reopen(page)).toBeVisible();
    await click(page, "exit");
    await expect(page.getByRole("heading", { name: "Another document" })).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL(origin + leads);
    await expect(reopen(page)).toBeHidden();
  });

  test(`${width}px ignores a replaced read and clears selection and reopen slots when the viewer changes`, async (t) => {
    const page = await open(t, width);
    await fixture(page, "hold");
    await click(page, "another");
    await expect(title(page)).toHaveText("Loading record");
    await fixture(page, "step");
    await expect(title(page)).toHaveText("Example deal");
    await fixture(page, "release");
    await expect(title(page)).toHaveText("Example deal");
    await close(page);
    await expect(reopen(page)).toBeVisible();
    await fixture(page, "partner", "dell");
    await expect(reopen(page)).toBeHidden();
    await click(page, "deal");
    await expect(title(page)).toHaveText("Deal read by Dell");
    await fixture(page, "partner", null);
    await expect(title(page)).toBeHidden();
    await expect(reopen(page)).toBeHidden();
  });

  test(`${width}px isolates record history across partner changes and sign-in`, async (t) => {
    const page = await open(t, width);
    await click(page, "deal");
    await page.getByRole("button", { name: "Open as page" }).click();
    await fixture(page, "leaveForBoard");
    await expect(page).toHaveURL(origin + board);

    await fixture(page, "partner", "dell");
    await page.goBack();
    await expect(page).toHaveURL(`${origin}/deals`);
    await expect(title(page)).toBeHidden();

    await fixture(page, "partner", null);
    await fixture(page, "partner", "joe");
    await page.goBack();
    await expect(page).toHaveURL(origin + board);
    await expect(title(page)).toBeHidden();
  });

  test(`${width}px keeps shared panel styles separate from directory sheets`, async (t) => {
    const page = await open(t, width);
    await page.addStyleTag({ path: "css/workspace-business.css" });
    await page.evaluate(() => {
      const sheet = document.createElement("section");
      sheet.className = "record-panel";
      sheet.hidden = true;
      const body = document.createElement("div");
      body.className = "record-panel-body";
      sheet.append(body);
      document.body.append(sheet);
    });
    await click(page, "deal");
    await expect(page.locator("#record")).toHaveCSS("position", width === 390 ? "fixed" : "relative");
    await expect(page.getByRole("textbox", { name: "Record draft" }).locator("..")).toHaveCSS("display", "block");
    await expect(page.locator("section.record-panel")).toHaveCSS("position", "fixed");
    await expect(page.locator("section .record-panel-body")).toHaveCSS("display", "grid");
  });
}
