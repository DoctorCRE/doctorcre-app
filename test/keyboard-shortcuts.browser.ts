import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import test, { type TestContext } from "node:test";
import type { Locator, Page } from "playwright";
import { createQaServer } from "../scripts/qa-fixture-server.mjs";
import { chromium } from "./browser-harness.mjs";

const captures = "out/test-artifacts/keyboard-shortcuts";
const server = await (await createQaServer()).start();
const browser = await chromium.launch();
test.after(async () => {
  await browser.close();
  await server.close();
});

type Open = { width?: number; theme?: "light" | "dark"; before?: (page: Page) => Promise<void> };
async function open(t: TestContext, path: string, { width = 1280, theme = "light", before }: Open = {}): Promise<Page> {
  const page = await browser.newPage({
    viewport: { width, height: width === 390 ? 844 : 900 },
    reducedMotion: "reduce",
  });
  t.after(() => page.close());
  await before?.(page);
  await page.addInitScript((theme) => {
    localStorage.setItem(
      "doctorcre.visual-preferences",
      JSON.stringify({ theme, walkthroughSeen: { joe: true, dell: true } }),
    );
  }, theme);
  await page.route("https://fonts.googleapis.com/**", (route) => route.fulfill({ contentType: "text/css", body: "" }));
  await page.request.post(`${server.origin}/api/test/seed`, {
    data: { namespace: `shortcuts-${width}-${theme}`, viewer: "joe", reset: true },
  });
  await page.goto(`${server.origin}${path}`);
  await page.locator(".quick-switcher-toggle").waitFor();
  return page;
}

const pathOf = (page: Page) => {
  const url = new URL(page.url());
  return `${url.pathname}${url.search}`;
};
const helpDialog = (page: Page) => page.getByRole("dialog", { name: "Keyboard shortcuts" });
const switcher = (page: Page) => page.getByRole("dialog", { name: "Quick switcher" });

async function stays(page: Page, path: string) {
  const navigations: string[] = [];
  page.on("framenavigated", (frame) => {
    if (frame === page.mainFrame()) navigations.push(frame.url());
  });
  await page.waitForTimeout(400);
  assert.deepEqual(navigations, []);
  assert.equal(pathOf(page), path);
}

for (const [key, from, to] of [
  ["h", "/leads", "/"],
  ["d", "/", "/deals"],
  ["l", "/", "/leads"],
  ["c", "/", "/calendar"],
  ["v", "/", "/vendors"],
] as const)
  test(`g ${key} goes from ${from} to ${to}`, async (t) => {
    const page = await open(t, from);
    await page.keyboard.press("g");
    await page.keyboard.press(key);
    await page.waitForURL((url) => url.origin === server.origin && url.pathname === to);
  });

test("g x h and a timed-out g do not navigate", async (t) => {
  const page = await open(t, "/leads");
  await page.keyboard.press("g");
  await page.keyboard.press("x");
  await page.keyboard.press("h");
  await stays(page, "/leads");
  await page.keyboard.press("g");
  await page.waitForTimeout(1100);
  await page.keyboard.press("h");
  await stays(page, "/leads");
});

test("'/' on Home opens the quick switcher", async (t) => {
  const page = await open(t, "/");
  await page.keyboard.press("/");
  const jump = switcher(page).getByRole("combobox", { name: "Jump to" });
  await jump.waitFor();
  assert.equal(await jump.evaluate((node) => node === document.activeElement), true);
  assert.equal(await jump.inputValue(), "");
});

test("'/' on the national accounts page focuses its search", async (t) => {
  const page = await open(t, "/deals?view=national");
  await page.locator("#accountGrid [data-account]").first().waitFor();
  await page.keyboard.press("/");
  assert.equal(await page.locator("#search").evaluate((node) => node === document.activeElement), true);
  assert.equal(await page.locator("#search").inputValue(), "");
  assert.equal(await switcher(page).count(), 0);
});

async function contrast(page: Page): Promise<number> {
  return helpDialog(page).evaluate((dialog) => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 1;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) throw Error("no canvas");
    const luminance = (color: string) => {
      context.clearRect(0, 0, 1, 1);
      context.fillStyle = color;
      context.fillRect(0, 0, 1, 1);
      const [r = 0, g = 0, b = 0] = Array.from(context.getImageData(0, 0, 1, 1).data).map((value) => {
        const channel = value / 255;
        return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const style = getComputedStyle(dialog);
    const [light, dark] = [luminance(style.color), luminance(style.backgroundColor)].sort((a, b) => b - a);
    return ((light ?? 0) + 0.05) / ((dark ?? 0) + 0.05);
  });
}

for (const width of [390, 1440])
  for (const theme of ["light", "dark"] as const)
    test(`'?' lists shortcuts at ${width}px in ${theme} and Escape restores focus`, async (t) => {
      const page = await open(t, "/", { width, theme });
      await page.keyboard.press("?");
      const dialog = helpDialog(page);
      await dialog.waitFor();
      assert.equal(await page.locator("html").getAttribute("data-theme"), theme);
      assert.equal(await dialog.getByRole("heading", { level: 2, name: "Keyboard shortcuts" }).isVisible(), true);
      const rows = dialog.getByRole("row");
      assert.deepEqual(await rows.evaluateAll((nodes) => nodes.map((node) => node.textContent)), [
        "g then hGo to Home",
        "g then dGo to Deals",
        "g then lGo to Leads",
        "g then cGo to Calendar",
        "g then vGo to Vendors",
        "/Search this page, or open the quick switcher",
        "NQuick add",
        "?Show keyboard shortcuts",
        "⌘/Ctrl + KOpen search",
        "⌘/Ctrl + Shift + TReopen last record",
        "j or ↓Next card (Home, Deals)",
        "k or ↑Previous card (Home, Deals)",
        "EnterOpen the selected card",
        "EDone (Home)",
        "SSnooze (Home)",
      ]);
      assert.equal(await dialog.locator("tr td:first-child kbd").first().textContent(), "g");
      assert.equal(await dialog.evaluate((node) => node.matches(":modal")), true);
      assert.ok((await contrast(page)) >= 4.5, "help text is readable against its surface");
      assert.equal(
        await dialog.evaluate(
          (node) => node.scrollWidth <= node.clientWidth && document.documentElement.scrollWidth <= innerWidth,
        ),
        true,
      );
      const box = await dialog.boundingBox();
      assert.ok(box && box.x >= 0 && box.x + box.width <= width);
      await mkdir(captures, { recursive: true });
      await page.screenshot({ path: `${captures}/help-${width}-${theme}.png` });
      await page.keyboard.press("?");
      assert.equal(await page.locator("dialog.keyboard-shortcuts").count(), 1);
      await page.keyboard.press("Escape");
      // The dialog leaves the accessibility tree before its close handler removes it.
      await page.locator("dialog.keyboard-shortcuts").waitFor({ state: "detached" });
      assert.equal(await page.locator("dialog.keyboard-shortcuts").count(), 0);
      assert.equal(
        await page.locator(".quick-switcher-toggle").evaluate((node) => node === document.activeElement),
        true,
        "focus falls back to the Search toggle when nothing was focused",
      );
    });

test("closing the shortcut list returns focus to the element that had it", async (t) => {
  const page = await open(t, "/");
  const home = page.getByRole("navigation", { name: "Primary navigation" }).locator(":scope > a").first();
  await home.focus();
  await page.keyboard.press("?");
  await helpDialog(page).getByRole("button", { name: "Close keyboard shortcuts" }).click();
  await helpDialog(page).waitFor({ state: "detached" });
  assert.equal(await home.evaluate((node) => node === document.activeElement), true);
  await page.keyboard.press("?");
  await page.keyboard.press("Escape");
  await helpDialog(page).waitFor({ state: "detached" });
  assert.equal(await home.evaluate((node) => node === document.activeElement), true);
});

for (const width of [390, 1440]) {
  test(`Cmd+K Escape leaves Keyboard shortcuts focused at ${width}px`, async (t) => {
    const page = await open(t, "/", { width, before: useMacShortcuts });
    await page.keyboard.press("?");
    const close = helpDialog(page).getByRole("button", { name: "Close keyboard shortcuts" });
    await close.waitFor();
    await close.focus();

    await page.keyboard.press("Meta+k");
    const search = switcher(page);
    await search.getByRole("combobox", { name: "Jump to" }).waitFor();
    await page.keyboard.press("Escape");
    await search.waitFor({ state: "detached" });
    assert.equal(await helpDialog(page).isVisible(), true);
    assert.equal(await isFocused(close), true);
  });

  test(`Cmd+K New deal replaces Keyboard shortcuts at ${width}px`, async (t) => {
    const page = await open(t, "/", { width, before: useMacShortcuts });
    await page.keyboard.press("?");
    const help = helpDialog(page);
    await help.waitFor();

    await page.keyboard.press("Meta+k");
    const search = switcher(page);
    await search.getByRole("option", { name: "New deal", exact: true }).click();
    await search.waitFor({ state: "detached" });
    assert.equal(await help.isVisible(), false);
    const name = page.getByRole("dialog", { name: "Add deal" }).getByRole("textbox", { name: "Deal name" });
    await name.waitFor();
    assert.equal(await isFocused(name), true);
  });

  test(`Cmd+K New deal preserves the open Add deal draft at ${width}px`, async (t) => {
    const page = await open(t, "/deals", { width, before: useMacShortcuts });
    await page.getByRole("button", { name: "Add deal", exact: true }).first().click();
    const editor = page.getByRole("dialog", { name: "Add deal" });
    const name = editor.getByRole("textbox", { name: "Deal name" });
    const draft = "Draft Deal for Example Practice";
    await name.fill(draft);

    await page.keyboard.press("Meta+k");
    const search = switcher(page);
    const jump = search.getByRole("combobox", { name: "Jump to" });
    await jump.fill("new deal");
    await jump.press("Enter");

    await search.waitFor({ state: "detached" });
    await editor.waitFor();
    assert.equal(await name.inputValue(), draft);
    assert.equal(await isFocused(name), true);
  });
}

test("Cmd+K New deal closes the modal Vendor card at 390px", async (t) => {
  const page = await open(t, "/vendors?mode=live&all=true", {
    width: 390,
    before: async (page) => {
      await useMacShortcuts(page);
      await page.route("**/vendors?mode=live**", async (route) => {
        const response = await route.fetch();
        const html = await response.text();
        await route.fulfill({ response, body: html.replace("<html", "<html data-clients-vendors-from-engine") });
      });
    },
  });
  await page.locator(".record-row[data-record-id]").first().click();
  const close = page.getByRole("button", { name: "Close record" });
  await close.waitFor();
  await close.focus();

  await page.keyboard.press("Meta+k");
  const search = switcher(page);
  await search.getByRole("option", { name: "New deal", exact: true }).click();
  await search.waitFor({ state: "detached" });
  assert.equal(await close.isVisible(), false);
  await page.getByRole("dialog", { name: "Add deal" }).getByRole("textbox", { name: "Deal name" }).waitFor();

  await page.goBack();
  await page.waitForURL((url) => url.pathname === "/vendors" && !url.searchParams.has("record"));
  assert.equal(await close.isVisible(), false);
});

async function useMacShortcuts(page: Page) {
  await page.addInitScript(() => Object.defineProperty(navigator, "platform", { get: () => "MacIntel" }));
}

test("? lists Go to Calendar", async (t) => {
  const page = await open(t, "/");
  await page.keyboard.press("?");
  const dialog = helpDialog(page);
  await dialog.waitFor();
  const rows = await dialog.getByRole("row").evaluateAll((nodes) => nodes.map((node) => node.textContent ?? ""));
  assert.equal(rows.includes("g then cGo to Calendar"), true);
});

test("typing in a field never fires a shortcut", async (t) => {
  const page = await open(t, "/leads");
  const field = page.locator("#leadSearch");
  await field.focus();
  await page.keyboard.type("gd/?jk");
  assert.equal(await field.inputValue(), "gd/?jk");
  assert.equal(await field.evaluate((node) => node === document.activeElement), true);
  await stays(page, "/leads");
  assert.equal(await page.locator("dialog[open]").count(), 0);

  await page.evaluate(() => {
    const note = document.createElement("div");
    note.id = "shortcutNote";
    note.contentEditable = "true";
    note.textContent = "";
    document.body.append(note);
  });
  const note = page.locator("#shortcutNote");
  await note.focus();
  await page.keyboard.type("gd/?jk");
  assert.equal(await note.textContent(), "gd/?jk");
  assert.equal(await note.evaluate((node) => node === document.activeElement), true);
  await stays(page, "/leads");
  assert.equal(await page.locator("dialog[open]").count(), 0);
});

test("composing and Ctrl+'/' are not handled", async (t) => {
  const page = await open(t, "/");
  const prevented = await page.evaluate(() =>
    [
      { key: "/", isComposing: true },
      { key: "/", keyCode: 229 },
      { key: "/", ctrlKey: true },
      { key: "?", shiftKey: true, isComposing: true },
    ].map((init) => {
      const event = new KeyboardEvent("keydown", { ...init, bubbles: true, cancelable: true });
      document.body.dispatchEvent(event);
      return event.defaultPrevented;
    }),
  );
  assert.deepEqual(prevented, [false, false, false, false]);
  await page.waitForTimeout(200);
  assert.equal(await page.locator("dialog[open]").count(), 0);
});

const endSession = (page: Page) =>
  page.evaluate(() => window.dispatchEvent(new Event("doctorcre-session-invalidated")));

test("a pending g does not survive the end of the session", async (t) => {
  const page = await open(t, "/");
  await page.keyboard.press("g");
  await endSession(page);
  await page.keyboard.press("d");
  await stays(page, "/");
});

test("no shortcut fires after the session ends", async (t) => {
  const page = await open(t, "/");
  await page.keyboard.press("?");
  await helpDialog(page).waitFor();
  await endSession(page);
  assert.equal(await page.locator("dialog.keyboard-shortcuts").count(), 0);
  assert.equal(await page.evaluate(() => document.querySelector("dialog:modal") === null), true);
  const prevented = await page.evaluate(() =>
    ["/", "?"].map((key) => {
      const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
      document.body.dispatchEvent(event);
      return event.defaultPrevented;
    }),
  );
  assert.deepEqual(prevented, [false, false]);
  await page.keyboard.press("g");
  await page.keyboard.press("l");
  await stays(page, "/");
  assert.equal(await page.locator("dialog[open]").count(), 0);
});

const focused = (page: Page) => page.evaluate(() => document.activeElement?.textContent?.trim() ?? "");
const isFocused = (locator: Locator) => locator.evaluate((node) => node === document.activeElement);

test("j and k move between Home cards without wrapping, and Enter opens the selected card", async (t) => {
  const page = await open(t, "/");
  const titles = page.locator("[data-inbox-row] h3 a:visible");
  await titles.first().waitFor();
  const names = await titles.allTextContents();
  assert.ok(names.length >= 2, "Home shows at least two cards");
  await page.keyboard.press("j");
  assert.equal(await focused(page), names[0]);
  await page.keyboard.press("j");
  assert.equal(await focused(page), names[1]);
  await page.keyboard.press("k");
  assert.equal(await focused(page), names[0]);
  await page.keyboard.press("k");
  assert.equal(await focused(page), names[0], "k on the first card stays");
  await stays(page, "/");

  const first = titles.first();
  assert.equal(await isFocused(first), true);
  const expanded = await first.getAttribute("aria-expanded");
  const href = await first.getAttribute("href");
  await page.keyboard.press("Enter");
  if (expanded === null) await page.waitForURL((url) => `${url.pathname}${url.search}` === href);
  else
    await page.waitForFunction((name) => {
      const link = Array.from(document.querySelectorAll("[data-inbox-row] h3 a")).find(
        (node) => node.textContent?.trim() === name,
      );
      return link?.getAttribute("aria-expanded") === "true";
    }, names[0]);
});

test("ArrowDown and ArrowUp move between Home cards without wrapping", async (t) => {
  const page = await open(t, "/");
  const titles = page.locator("[data-inbox-row] h3 a:visible");
  await titles.first().waitFor();
  const names = await titles.allTextContents();
  assert.ok(names.length >= 2, "Home shows at least two cards");
  await page.keyboard.press("ArrowDown");
  assert.equal(await focused(page), names[0]);
  await page.keyboard.press("ArrowDown");
  assert.equal(await focused(page), names[1]);
  await page.keyboard.press("ArrowUp");
  assert.equal(await focused(page), names[0]);
  await page.keyboard.press("ArrowUp");
  assert.equal(await focused(page), names[0], "ArrowUp on the first card stays");
  await stays(page, "/");
});

test("ArrowDown and ArrowUp are ignored inside a focused text input", async (t) => {
  const page = await open(t, "/");
  await page.locator("[data-inbox-row] h3 a:visible").first().waitFor();
  await page.evaluate(() => {
    const field = document.createElement("input");
    field.id = "shortcutArrowField";
    field.type = "text";
    field.value = "sample";
    document.body.append(field);
  });
  const field = page.locator("#shortcutArrowField");
  await field.focus();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowUp");
  assert.equal(await field.evaluate((node) => node === document.activeElement), true);
  assert.equal(await page.evaluate(() => Boolean(document.activeElement?.closest("[data-shortcut-card]"))), false);
  await stays(page, "/");
});

// Synthetic prospects only; no real records.
const prospectRows = ["Example Prospect Alder", "Example Prospect Beech"].map((name, index) => ({
  party_id: `00000000-0000-4000-8000-00000000010${index}`,
  name,
  how_found: "referral",
  owner: null,
  needs_attention: false,
  follow_ups: [],
  latest_note: null,
  change_id: index + 1,
}));

// The seeded board, with the Prospects lane turned on and fed synthetic rows.
async function withProspects(page: Page, nextDealSaves = false) {
  await page.route("**/mcp", async (route) => {
    const request = route.request();
    const call = request.method() === "POST" ? request.postDataJSON() : null;
    if (call?.params?.name !== "deal-room-board") return route.continue();
    const response = await route.fetch();
    const envelope = await response.json();
    const content = envelope?.result?.content?.[0];
    if (content?.type === "text")
      content.text = JSON.stringify({
        ...JSON.parse(content.text),
        engine_prospects: true,
        ...(nextDealSaves && { next_deal_saves: true }),
      });
    return route.fulfill({ response, json: envelope });
  });
  await page.route("**/api/engine/prospects**", (route) => {
    const id = new URL(route.request().url()).pathname.split("/").at(-1);
    const row = prospectRows.find((prospect) => prospect.party_id === id);
    return route.fulfill({
      json: row ? { ...row, notes: [] } : { prospects: prospectRows, count: prospectRows.length },
    });
  });
}

// Visible board cards, column by column, as data-id lists (empty columns dropped).
const boardColumns = (page: Page) =>
  page.locator("#kanban > section.kanban-column[data-column]").evaluateAll((columns) =>
    columns
      .map((column) =>
        Array.from(column.querySelectorAll<HTMLElement>(".kanban-card"))
          .filter((card) => (card.querySelector(".card-open")?.getClientRects().length ?? 0) > 0)
          .map((card) => card.dataset.id ?? ""),
      )
      .filter((ids) => ids.length > 0),
  );

async function openBoard(t: TestContext) {
  const page = await open(t, "/deals?mode=live", { before: withProspects });
  await page
    .locator("#prospectsLane .card-open")
    .nth(prospectRows.length - 1)
    .waitFor();
  await page.locator("#kanban [data-column] .kanban-card").first().waitFor();
  return page;
}
const tileOpen = (page: Page, id: string) =>
  page.locator(`#kanban [data-column] .kanban-card[data-id="${id}"] .card-open`);

test("j and k walk the Prospects lane then each phase column, and Enter opens the deal", async (t) => {
  const page = await openBoard(t);
  const lane = page.locator("#prospectsLane .card-open");
  const columns = await boardColumns(page);
  assert.ok(columns.length >= 2, "the seeded board fills at least two phase columns");
  const [firstColumn = [], secondColumn = []] = columns;
  const lastId = columns.at(-1)?.at(-1) ?? "";
  const path = pathOf(page);

  await page.keyboard.press("j");
  assert.equal(await isFocused(lane.first()), true, "with nothing selected, j starts at the first card");
  await page.keyboard.press("j");
  assert.equal(await isFocused(lane.last()), true);
  await page.keyboard.press("j");
  assert.equal(await isFocused(tileOpen(page, firstColumn[0] ?? "")), true, "j leaves Prospects for the first phase");
  await page.keyboard.press("k");
  assert.equal(await isFocused(lane.last()), true);

  await tileOpen(page, firstColumn.at(-1) ?? "").focus();
  await page.keyboard.press("j");
  assert.equal(await isFocused(tileOpen(page, secondColumn[0] ?? "")), true, "j crosses into the next phase column");

  await tileOpen(page, lastId).focus();
  await page.keyboard.press("j");
  assert.equal(await isFocused(tileOpen(page, lastId)), true, "j on the last card stays");
  await stays(page, path);
  assert.equal(await page.locator('#kanban [data-lifted="true"]').count(), 0);

  const target = tileOpen(page, firstColumn[0] ?? "");
  const name = (await target.textContent())?.trim() ?? "";
  await target.focus();
  await page.keyboard.press("Enter");
  await page.locator("#main").waitFor({ state: "hidden" });
  await page.waitForFunction((name) => document.getElementById("panelTitle")?.textContent?.trim() === name, name);
  await page.keyboard.press("j");
  assert.equal(
    await page.evaluate(() => Boolean(document.activeElement?.closest("#kanban"))),
    false,
    "board cards behind the deal workspace are out of reach",
  );
});

test("j and k move between rows in the Deals list", async (t) => {
  const page = await openBoard(t);
  await page.locator("#listView").click();
  const rows = page.locator("#kanban .deal-row");
  await rows.nth(1).waitFor();
  const ids = await rows.evaluateAll((nodes) =>
    nodes
      .filter((node) => (node.querySelector(".card-open")?.getClientRects().length ?? 0) > 0)
      .map((node) => node.getAttribute("data-id") ?? ""),
  );
  const rowOpen = (id: string) => page.locator(`#kanban .deal-row[data-id="${id}"] .card-open`);
  await rowOpen(ids[0] ?? "").focus();
  await page.keyboard.press("j");
  assert.equal(await isFocused(rowOpen(ids[1] ?? "")), true);
  await page.keyboard.press("k");
  assert.equal(await isFocused(rowOpen(ids[0] ?? "")), true);
});

test("a lifted card keeps its lift and focus when j or k is pressed", async (t) => {
  const page = await openBoard(t);
  const [column = []] = await boardColumns(page);
  const card = page.locator(`#kanban [data-column] .kanban-card[data-id="${column[0] ?? ""}"]`);
  await card.focus();
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => /lifted from/.test(document.getElementById("dragLive")?.textContent ?? ""));
  const announced = await page.locator("#dragLive").textContent();
  const target = await page.locator('#kanban [data-drop="true"]').getAttribute("data-column");
  for (const key of ["j", "k"]) {
    await page.keyboard.press(key);
    assert.equal(await isFocused(card), true, `${key} leaves focus on the lifted card`);
    assert.equal(await card.getAttribute("data-lifted"), "true");
    assert.equal(await page.locator('#kanban [data-drop="true"]').getAttribute("data-column"), target);
    assert.equal(await page.locator("#dragLive").textContent(), announced);
  }
  const openControl = card.locator("[data-shortcut-open]");
  await openControl.focus();
  await page.keyboard.press("j");
  assert.equal(await isFocused(openControl), true, "j leaves focus on the lifted card's own open control");
  assert.equal(await card.getAttribute("data-lifted"), "true");
  assert.equal(await page.locator('#kanban [data-drop="true"]').getAttribute("data-column"), target);
  await card.focus();
  await page.keyboard.press("Escape");
  assert.equal(await page.locator('#kanban [data-lifted="true"]').count(), 0);
});

test("ArrowDown and ArrowUp leave a lifted card's own open control alone", async (t) => {
  const page = await openBoard(t);
  const [column = []] = await boardColumns(page);
  const card = page.locator(`#kanban [data-column] .kanban-card[data-id="${column[0] ?? ""}"]`);
  await card.focus();
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => /lifted from/.test(document.getElementById("dragLive")?.textContent ?? ""));
  const openControl = card.locator("[data-shortcut-open]");
  await openControl.focus();
  for (const key of ["ArrowDown", "ArrowUp"]) {
    await page.keyboard.press(key);
    assert.equal(await isFocused(openControl), true, `${key} leaves focus on the lifted card's open control`);
    assert.equal(await card.getAttribute("data-lifted"), "true");
  }
});

// A key press that bubbles from the focused control; true means something handled it.
const arrowsHandled = (control: Locator) =>
  control.evaluate((node) =>
    ["ArrowDown", "ArrowUp"].map((key) => {
      const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
      node.dispatchEvent(event);
      return event.defaultPrevented;
    }),
  );

async function keepsArrows(control: Locator, name: string) {
  await control.waitFor();
  await control.focus();
  assert.equal(await isFocused(control), true, `${name} takes focus`);
  assert.deepEqual(await arrowsHandled(control), [false, false], `${name} keeps its arrow keys`);
  assert.equal(await isFocused(control), true, `${name} keeps focus`);
}

test("ArrowDown and ArrowUp stay with the More list, the account menu and an open Home item", async (t) => {
  const page = await open(t, "/");
  await page.locator("[data-inbox-row] h3 a:visible").first().waitFor();
  await page.evaluate(() => {
    const review = document.createElement("div");
    review.className = "home-inline-review";
    review.innerHTML = '<button id="shortcutReviewButton" type="button">Send</button>';
    document.querySelector("[data-inbox-row]")?.append(review);
  });
  await page.locator(".app-shell-more-toggle").click();
  await keepsArrows(page.locator(".app-shell-more-list a").locator("visible=true").first(), "the More list");
  await page.locator("#selfAvatar").click();
  await keepsArrows(
    page.locator("#accountMenu button, #accountMenu a").locator("visible=true").first(),
    "the account menu",
  );
  await keepsArrows(page.locator("#shortcutReviewButton"), "an open Home item");
});

test("ArrowDown and ArrowUp stay with the Today drawer on the Deals board", async (t) => {
  const page = await open(t, "/deals?mode=live", {
    before: async (page) => {
      await withProspects(page);
      await page.addInitScript(() => localStorage.setItem("doctorcre:today:/deals", "open"));
    },
  });
  await page.locator("#kanban [data-column] .kanban-card").first().waitFor();
  await keepsArrows(page.locator("#appToday button, #appToday a").locator("visible=true").first(), "the Today drawer");
});

test("j and k do nothing on a page without cards", async (t) => {
  const page = await open(t, "/leads");
  const home = page.getByRole("navigation", { name: "Primary navigation" }).locator(":scope > a").first();
  await home.focus();
  const prevented = await page.evaluate(() =>
    ["j", "k"].map((key) => {
      const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
      document.activeElement?.dispatchEvent(event);
      return event.defaultPrevented;
    }),
  );
  assert.deepEqual(prevented, [false, false]);
  await page.keyboard.press("j");
  await page.keyboard.press("k");
  assert.equal(await isFocused(home), true);
  await stays(page, "/leads");
});

test("j and k do nothing while the shortcut list is open", async (t) => {
  const page = await open(t, "/");
  await page.locator("[data-inbox-row] h3 a:visible").first().waitFor();
  await page.keyboard.press("?");
  const dialog = helpDialog(page);
  await dialog.waitFor();
  const before = await page.evaluate(() => document.activeElement?.outerHTML);
  await page.keyboard.press("j");
  await page.keyboard.press("k");
  assert.equal(await page.evaluate(() => document.activeElement?.outerHTML), before);
  assert.equal(await page.evaluate(() => Boolean(document.activeElement?.closest("[data-shortcut-card]"))), false);
  assert.equal(await dialog.isVisible(), true);
});

test("E on a focused Home row sends the Done save", async (t) => {
  const page = await open(t, "/");
  const titles = page.locator("[data-inbox-row] h3 a:visible");
  await titles.first().waitFor();
  const name = (await titles.first().textContent())?.trim() ?? "";
  assert.ok(name, "Home shows a card");
  await page.keyboard.press("j");
  assert.equal(await focused(page), name);
  await page.keyboard.press("e");
  const toast = page.locator(".toast").filter({ hasText: `Marked done: ${name}.` });
  await toast.getByRole("button", { name: "Undo", exact: true }).waitFor();
});

test("S on a focused Home row opens the Snooze menu", async (t) => {
  const page = await open(t, "/");
  const titles = page.locator("[data-inbox-row] h3 a:visible");
  await titles.first().waitFor();
  const name = (await titles.first().textContent())?.trim() ?? "";
  await page.keyboard.press("j");
  assert.equal(await focused(page), name);
  await page.keyboard.press("s");
  const menu = page.getByRole("dialog", { name: "Snooze cards" });
  await menu.waitFor();
  assert.equal(await menu.evaluate((node) => node.matches(":modal")), true);
  assert.equal(
    await menu.evaluate((node) => Boolean(document.activeElement && node.contains(document.activeElement))),
    true,
    "focus is inside the Snooze menu",
  );
});

test("E and S do nothing in a text box or an open item", async (t) => {
  const page = await open(t, "/");
  const titles = page.locator("[data-inbox-row] h3 a:visible");
  await titles.first().waitFor();
  const name = (await titles.first().textContent())?.trim() ?? "";
  const doneToast = () => page.locator(".toast").filter({ hasText: `Marked done: ${name}.` });
  const snooze = () => page.getByRole("dialog", { name: "Snooze cards" });

  await page.evaluate(() => {
    const field = document.createElement("input");
    field.id = "shortcutHomeField";
    field.type = "text";
    document.body.append(field);
  });
  const field = page.locator("#shortcutHomeField");
  await field.focus();
  await page.keyboard.type("es");
  assert.equal(await field.inputValue(), "es");
  assert.equal(await field.evaluate((node) => node === document.activeElement), true);
  assert.equal(await doneToast().count(), 0);
  assert.equal(await snooze().count(), 0);

  await field.evaluate((node) => node.blur());
  await page.keyboard.press("j");
  assert.equal(await focused(page), name);
  await page.keyboard.press("Enter");
  await page.waitForFunction((title) => {
    const link = Array.from(document.querySelectorAll("[data-inbox-row] h3 a")).find(
      (node) => node.textContent?.trim() === title,
    );
    return link?.getAttribute("aria-expanded") === "true";
  }, name);
  await page.keyboard.press("e");
  await page.keyboard.press("s");
  await page.waitForTimeout(400);
  assert.equal(await doneToast().count(), 0);
  assert.equal(await snooze().count(), 0);
  assert.equal(await page.locator("[data-inbox-row] h3 a:visible").first().getAttribute("aria-expanded"), "true");
});

test("? lists E Done (Home) and S Snooze (Home)", async (t) => {
  const page = await open(t, "/");
  await page.keyboard.press("?");
  const dialog = helpDialog(page);
  await dialog.waitFor();
  const rows = await dialog.getByRole("row").evaluateAll((nodes) => nodes.map((node) => node.textContent ?? ""));
  assert.equal(rows.includes("EDone (Home)"), true);
  assert.equal(rows.includes("SSnooze (Home)"), true);
});

test("E and S do nothing on another row while an item is open", async (t) => {
  const page = await open(t, "/");
  const titles = page.locator("[data-inbox-row] h3 a:visible");
  await titles.first().waitFor();
  const names = await titles.allTextContents();
  assert.ok(names.length >= 2, "Home shows at least two cards");
  await page.keyboard.press("j");
  await page.keyboard.press("Enter");
  await page.locator(".home-inline-review").waitFor();
  await page.keyboard.press("j");
  assert.equal(await page.evaluate(() => document.activeElement?.closest("[data-inbox-row]") !== null), true);
  await page.keyboard.press("e");
  await page.keyboard.press("s");
  await page.waitForTimeout(400);
  assert.equal(await page.locator(".toast").filter({ hasText: "Marked done" }).count(), 0);
  assert.equal(await page.getByRole("dialog", { name: "Snooze cards" }).count(), 0);
});

test("E and S do nothing on a focused row whose buttons are hidden", async (t) => {
  const page = await open(t, "/", { width: 390 });
  const titles = page.locator("[data-inbox-row] h3 a:visible");
  await titles.first().waitFor();
  await page.keyboard.press("j");
  await page.evaluate(() => {
    for (const button of document.querySelectorAll<HTMLElement>("[data-inbox-row] button")) button.hidden = true;
  });
  await page.keyboard.press("e");
  await page.keyboard.press("s");
  await page.waitForTimeout(400);
  assert.equal(await page.locator(".toast").filter({ hasText: "Marked done" }).count(), 0);
  assert.equal(await page.getByRole("dialog", { name: "Snooze cards" }).count(), 0);
});

test("g then e or s is swallowed and acts on no row", async (t) => {
  const page = await open(t, "/");
  await page.locator("[data-inbox-row] h3 a:visible").first().waitFor();
  await page.keyboard.press("j");
  for (const key of ["e", "s"]) {
    await page.keyboard.press("g");
    await page.keyboard.press(key);
  }
  await page.waitForTimeout(400);
  assert.equal(await page.locator(".toast").filter({ hasText: "Marked done" }).count(), 0);
  assert.equal(await page.getByRole("dialog", { name: "Snooze cards" }).count(), 0);
  await stays(page, "/");
});

test("Escape after S returns focus to the row so j, E and S keep working", async (t) => {
  const page = await open(t, "/");
  const titles = page.locator("[data-inbox-row] h3 a:visible");
  await titles.first().waitFor();
  const names = await titles.allTextContents();
  await page.keyboard.press("j");
  await page.keyboard.press("s");
  const menu = page.getByRole("dialog", { name: "Snooze cards" });
  await menu.waitFor();
  await page.keyboard.press("Escape");
  await menu.waitFor({ state: "detached" });
  assert.equal(await focused(page), names[0]?.trim());
  await page.keyboard.press("j");
  assert.equal(await focused(page), names[1]?.trim());
  await page.keyboard.press("s");
  await menu.waitFor();
});

test("N leaves an existing editor and shortcut dialog in control", async (t) => {
  const page = await open(t, "/leads");
  const field = page.locator("#leadSearch");
  await field.press("n");
  assert.equal(await field.inputValue(), "n");
  assert.equal(await isFocused(field), true);
  const picker = page.getByRole("dialog", { name: "Add a record" });
  assert.equal(await picker.count(), 0);
  await page.locator(".quick-switcher-toggle").focus();
  await page.keyboard.press("?");
  const help = helpDialog(page);
  await help.waitFor();
  await help.getByRole("row", { name: "N Quick add" }).waitFor();
  await page.keyboard.press("n");
  assert.equal(await picker.count(), 0);
  assert.equal(await help.isVisible(), true);
});

async function openCalendarDay(t: TestContext, width: number) {
  const page = await open(t, "/calendar?view=month&d=2026-10-01", { width });
  const day = page.locator('[data-select-day="2026-10-01"]');
  await day.click();
  const panel = page.locator("#dayPanel");
  await panel.waitFor();
  const plus = page.getByRole("button", { name: "Quick add", exact: true });
  const chord = await page.locator(".quick-switcher-toggle").getAttribute("aria-keyshortcuts");
  assert.ok(chord);
  return { page, day, panel, plus, chord, close: panel.getByRole("button", { name: "Close day" }) };
}

for (const action of ["+", "N", "Cmd+K"]) {
  test(`Calendar at 1440×900 leaves ${action} available with a day open`, async (t) => {
    const { page, day, panel, plus, chord, close } = await openCalendarDay(t, 1440);
    assert.equal(await panel.evaluate((node) => node.matches(":modal")), false);

    if (action === "+") {
      assert.equal(
        await plus.evaluate((node) => {
          const { x, y, width, height } = node.getBoundingClientRect();
          return node.contains(document.elementFromPoint(x + width / 2, y + height / 2));
        }),
        true,
        "the center of + must receive clicks",
      );
      await plus.click();
    } else {
      await day.focus();
      await page.keyboard.press(action === "N" ? "n" : chord);
    }

    const dialog = action === "Cmd+K" ? switcher(page) : page.getByRole("dialog", { name: "Add a record" });
    if (action === "Cmd+K") await dialog.getByRole("combobox", { name: "Jump to" }).waitFor();
    else assert.equal(await dialog.isVisible(), true, `${action} must open Quick add`);
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    assert.equal(await isFocused(action === "+" ? plus : day), true);
    assert.equal(await panel.isVisible(), true);
    await close.click();
    await panel.waitFor({ state: "hidden" });
  });
}

test("Calendar at 390×844 blocks bare N and restores modal day focus after Cmd+K", async (t) => {
  const { page, panel, plus, chord, close } = await openCalendarDay(t, 390);
  assert.equal(await panel.evaluate((node) => node.matches(":modal")), true);
  const picker = page.getByRole("dialog", { name: "Add a record" });
  await close.focus();
  await page.keyboard.press("n");
  assert.equal(await picker.count(), 0);
  assert.equal(await isFocused(close), true);
  await page.keyboard.press(chord);
  const search = switcher(page);
  await search.getByRole("combobox", { name: "Jump to" }).waitFor();
  await page.keyboard.press("Escape");
  await search.waitFor({ state: "detached" });
  assert.equal(await panel.isVisible(), true);
  assert.equal(await isFocused(close), true);
  await close.click();
  await panel.waitFor({ state: "hidden" });

  await plus.click();
  await picker.waitFor();
  await page.keyboard.press("Escape");
  await picker.waitFor({ state: "detached" });
  assert.equal(await isFocused(plus), true);
});

test("Calendar at 390×844 opens Add deal from Cmd+K and closes the day", async (t) => {
  const { page, panel, chord } = await openCalendarDay(t, 390);
  assert.equal(await panel.evaluate((node) => node.matches(":modal")), true);
  await page.keyboard.press(chord);
  await switcher(page).getByRole("option", { name: "New deal", exact: true }).click();
  await page.getByRole("dialog", { name: "Add deal" }).getByRole("textbox", { name: "Deal name" }).waitFor();

  await page.goBack();
  await page.waitForURL("**/calendar?view=month&d=2026-10-01");
  await panel.waitFor({ state: "hidden" });
});

const leadDrawerId = "30000000-0000-0000-0000-000000000001";
const leadPartyId = "30000000-0000-0000-0000-000000001000";
const vendorDrawerId = "00000000-0000-4000-8000-000000000001";
const vendorPartyId = "00000000-0000-4000-8000-000000000501";
const savedId = "00000000-0000-4000-8000-000000000601";

for (const width of [390, 1440]) {
  for (const theme of ["light", "dark"] as const) {
    for (const kind of ["Lead", "Vendor"] as const) {
      for (const entry of ["direct link", "list drawer"]) {
        test(`Quick add saves Step and Note for the open ${kind} from a ${entry} at ${width}px in ${theme}`, async (t) => {
          const lead = kind === "Lead";
          const path = lead ? "/leads?mode=live" : "/vendors?mode=live&all=true";
          const record = lead ? `&lead=${leadDrawerId}` : `&record=${vendorDrawerId}`;
          const checkNote = lead && entry === "direct link" && width === 1440 && theme === "light";
          const writes: unknown[] = [];
          const noteKeys: string[] = [];
          const page = await open(t, path + (entry === "direct link" ? record : ""), {
            width,
            theme,
            before: async (page) => {
              await page.route("**/api/engine/next-steps", async (route) => {
                const { party_id, what, owner, idempotency_key } = route.request().postDataJSON();
                assert.ok(idempotency_key);
                assert.equal(route.request().method(), "POST");
                assert.equal(await route.request().headerValue("x-carr-csrf"), "synthetic-qa-joe");
                writes.push({ party_id, what, owner });
                await route.fulfill({ status: 201, json: { next_step_id: savedId } });
              });
              await page.route("**/api/engine/activities", async (route) => {
                const { about, kind, summary, idempotency_key } = route.request().postDataJSON();
                assert.ok(idempotency_key);
                assert.equal(route.request().method(), "POST");
                assert.equal(await route.request().headerValue("x-carr-csrf"), "synthetic-qa-joe");
                noteKeys.push(idempotency_key);
                if (checkNote && noteKeys.length === 1) {
                  await route.fulfill({ status: 502, json: { error: "carr_unavailable" } });
                  return;
                }
                writes.push({ about, kind, summary });
                await route.fulfill({ status: 201, json: { activity_id: savedId } });
              });
              if (lead) return;
              await page.route("**/vendors?mode=live**", async (route) => {
                const response = await route.fetch();
                const html = await response.text();
                await route.fulfill({
                  response,
                  body: html.replace("<html", "<html data-clients-vendors-from-engine"),
                });
              });
              await page.route(`**/api/v1/business/vendors/${vendorDrawerId}**`, async (route) => {
                const response = await route.fetch();
                const body = await response.json();
                if (body.record) body.record.party_id = vendorPartyId;
                await route.fulfill({ response, json: body });
              });
            },
          });
          page.setDefaultTimeout(5000);
          const detail = page.locator(lead ? "#leadDetail[open]" : "#recordPanel");
          if (entry === "list drawer") {
            const row = lead
              ? page.locator(`[data-lead-id="${leadDrawerId}"] .lead-open`)
              : page.locator(`.record-row[data-record-id="${vendorDrawerId}"]`);
            await row.click();
          }
          await detail.getByRole("heading", { name: lead ? "Contact" : "Conversations", exact: true }).waitFor();
          const plus = (lead || width === 390 ? detail : page).getByRole("button", { name: "Quick add" });
          const title = (await detail.locator(lead ? "#detailTitle" : "#recordTitle").textContent())?.trim() ?? "";
          assert.ok(title);
          for (const action of ["Step", "Note"]) {
            await plus.click();
            const picker = page.getByRole("dialog", { name: "Add a record" });
            assert.equal(await picker.getByRole("button", { name: "Critical date", exact: true }).isDisabled(), true);
            await picker.getByText("Critical date saves are unavailable.", { exact: true }).waitFor();
            await picker.getByRole("button", { name: action, exact: true }).click();
            const editor = page.getByRole("dialog", { name: `Add ${action.toLowerCase()}` });
            await editor.getByText(title, { exact: true }).waitFor();
            const field = editor.getByRole("textbox", { name: action, exact: true });
            assert.equal(await isFocused(field), true);
            await field.fill(`Example ${action.toLowerCase()}`);
            await editor.getByRole("button", { name: `Save ${action.toLowerCase()}` }).click();
            if (checkNote && action === "Note") {
              await editor
                .getByRole("status")
                .getByText("The save could not be confirmed.", { exact: false })
                .waitFor();
              await editor.getByRole("button", { name: "Check outcome" }).click();
              await editor.getByText("Note saved.", { exact: true }).waitFor();
              assert.deepEqual(noteKeys, [noteKeys[0], noteKeys[0]]);
            }
            await editor.getByRole("status").getByText(`${action} saved.`, { exact: true }).waitFor();
            await editor.getByRole("button", { name: "Done" }).click();
            assert.equal(await isFocused(plus), true);
            assert.equal(await detail.isVisible(), true);
          }
          const party_id = lead ? leadPartyId : vendorPartyId;
          assert.deepEqual(writes, [
            { party_id, what: "Example step", owner: "joe" },
            { about: [{ party_id }], kind: "note", summary: "Example note" },
          ]);
        });
      }
    }
    test(`legacy Deals explain why Quick add Step is unavailable at ${width}px in ${theme}`, async (t) => {
      const page = await open(t, "/deals?mode=live&deal=qa-deal-1", { width, theme });
      await page.getByRole("button", { name: "Add update", exact: true }).waitFor();
      await page.getByRole("button", { name: "Quick add" }).click();
      const picker = page.getByRole("dialog", { name: "Add a record" });
      assert.equal(await picker.getByRole("button", { name: "Step", exact: true }).isDisabled(), true);
      await picker.getByText("This Deals view requires an update to save a step.", { exact: true }).waitFor();
      assert.equal(await picker.getByRole("button", { name: "Note", exact: true }).isEnabled(), true);
    });
  }
}

test("Quick add Prospect opens the existing form on the Deals list", async (t) => {
  const page = await open(t, "/deals?mode=live&view=list", {
    before: async (page) => {
      await withProspects(page, true);
    },
  });
  await page.getByRole("button", { name: "Add prospect" }).waitFor();
  await page.keyboard.press("n");
  const picker = page.getByRole("dialog", { name: "Add a record" });
  await picker.getByRole("button", { name: "Prospect" }).click();
  const name = page.getByRole("textbox", { name: "Prospect name" });
  await name.waitFor();
  assert.equal(await isFocused(name), true);
  await name.press("Escape");
  await name.waitFor({ state: "detached" });
});

function dispatchReopenShortcut(page: Page, selector = "body") {
  return page.locator(selector).evaluate((target) => {
    const event = new KeyboardEvent("keydown", {
      key: "T",
      metaKey: true,
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    });
    target.dispatchEvent(event);
    return event.defaultPrevented;
  });
}

for (const width of [1440, 390]) {
  test(`Reopen last record on Clients/Vendors rereads live data, handles denial, suppresses in inputs/modals, and clears on reload at ${width}px`, async (t) => {
    let renamed: string | null = null;
    let denyStatus: number | null = null;
    let detailReads = 0;
    const page = await open(t, "/vendors?all=true", {
      width,
      before: async (page) => {
        await useMacShortcuts(page);
        await page.route("**/api/v1/business/vendors/*", async (route) => {
          const url = new URL(route.request().url());
          if (url.pathname.endsWith("/summary")) return route.continue();
          detailReads++;
          if (denyStatus !== null) {
            return route.fulfill({
              status: denyStatus,
              json: { error: denyStatus === 404 ? "RECORD_NOT_FOUND" : "AUTHORIZATION_REFUSED" },
            });
          }
          const response = await route.fetch();
          const body = await response.json();
          if (renamed && body?.record) body.record.name = renamed;
          return route.fulfill({ response, json: body });
        });
      },
    });
    const rows = page.locator(".record-row[data-record-id]");
    await rows.nth(1).waitFor();
    const firstId = await rows.nth(0).getAttribute("data-record-id");
    const secondId = await rows.nth(1).getAttribute("data-record-id");
    assert.ok(firstId && secondId);

    const reopenBtn = page.getByRole("button", { name: "Reopen last record", exact: true });
    assert.equal(await reopenBtn.isVisible(), false, "no slot before a close");
    assert.equal(await dispatchReopenShortcut(page), false, "shortcut does nothing with empty slot");

    // Close A then open & close B: latest eligible close is B.
    await rows.nth(0).click();
    await page.locator("#recordTitle").waitFor();
    await page.waitForFunction(() => document.querySelector("#recordTitle")?.textContent !== "Opening…");
    assert.equal(await reopenBtn.isVisible(), false, "hidden while record is open");
    assert.equal(await dispatchReopenShortcut(page), false, "suppressed while panel is open");
    await page.locator("#recordClose").click();
    await page.locator("#recordPanel").waitFor({ state: "hidden" });
    await reopenBtn.waitFor({ state: "visible" });

    await rows.nth(1).click();
    await page.waitForFunction(() => document.querySelector("#recordTitle")?.textContent !== "Opening…");
    assert.equal(await reopenBtn.isVisible(), false, "hidden while second record is open");
    await page.locator("#recordClose").click();
    await page.locator("#recordPanel").waitFor({ state: "hidden" });
    await reopenBtn.waitFor({ state: "visible" });

    // Suppressed inside inputs and while another modal is open.
    await page.locator("#searchInput").focus();
    assert.equal(await dispatchReopenShortcut(page, "#searchInput"), false, "suppressed inside search input");
    assert.equal(await page.locator("#recordPanel").isVisible(), false);
    await page.locator("#searchInput").blur();

    await page.keyboard.press("?");
    await helpDialog(page).waitFor();
    assert.equal(await reopenBtn.isVisible(), false, "hidden while modal dialog is open");
    assert.equal(await dispatchReopenShortcut(page), false, "suppressed while modal dialog is open");
    await page.keyboard.press("Escape");
    await page.locator("dialog.keyboard-shortcuts").waitFor({ state: "detached" });
    await reopenBtn.waitFor({ state: "visible" });

    // Host-scoped: switching to People worth meeting hides the Categories/list slot.
    await page.getByRole("button", { name: "People worth meeting", exact: true }).click();
    assert.equal(await reopenBtn.isVisible(), false, "hidden on another host view");
    assert.equal(await dispatchReopenShortcut(page), false, "suppressed on another host view");
    await page.getByRole("button", { name: "Categories", exact: true }).click();
    await reopenBtn.waitFor({ state: "visible" });

    // Fresh read on keyboard reopen: shows updated live data and moves focus to title.
    renamed = "Renamed Synthetic Vendor B";
    const readsBefore = detailReads;
    assert.equal(await dispatchReopenShortcut(page), true, "shortcut triggers reopen");
    await page.waitForURL((url) => url.searchParams.get("beside") === `vendor:${secondId}`);
    await page.waitForFunction((expected) => document.querySelector("#recordTitle")?.textContent === expected, renamed);
    assert.ok(detailReads > readsBefore, "reopen performs a fresh read");
    assert.equal(await isFocused(page.locator("#recordTitle")), true, "focus moves to reopened record title");
    assert.equal(await reopenBtn.isVisible(), false, "hidden once reopened");

    // Denial/not-found on visible button reopen shows clean unavailable state without stale data.
    await page.locator("#recordClose").click();
    await page.locator("#recordPanel").waitFor({ state: "hidden" });
    await reopenBtn.waitFor({ state: "visible" });
    denyStatus = 403;
    await reopenBtn.click();
    await page.waitForFunction(() => document.querySelector("#recordTitle")?.textContent === "Record unavailable");
    assert.equal(await isFocused(page.locator("#recordTitle")), true, "focus moves to title even when unavailable");
    assert.equal(await page.locator("#recordBody").getByText(renamed).count(), 0, "no stale fields remain");
    await page.locator("#recordClose").click();
    await page.locator("#recordPanel").waitFor({ state: "hidden" });

    // Slot does NOT survive reload (Q09).
    await page.reload();
    await page.locator("#directoryTiles, .record-row").first().waitFor();
    assert.equal(await reopenBtn.isVisible(), false, "slot clears on reload");
    assert.equal(await dispatchReopenShortcut(page), false, "shortcut inactive after reload");
  });

  test(`Reopen last record on Leads rereads live data, handles denial, suppresses in inputs/modals, and clears on reload at ${width}px`, async (t) => {
    let renamed: string | null = null;
    let missingLead = false;
    let detailReads = 0;
    const page = await open(t, "/leads?mode=live", {
      width,
      before: async (page) => {
        await useMacShortcuts(page);
        await page.route("**/mcp", async (route) => {
          const call = route.request().method() === "POST" ? route.request().postDataJSON() : null;
          if (call?.params?.name !== "lead-board" || !call?.params?.arguments?.lead_id) return route.continue();
          detailReads++;
          const response = await route.fetch();
          const envelope = await response.json();
          const content = envelope?.result?.content?.[0];
          if (content?.type === "text") {
            const payload = JSON.parse(content.text);
            if (missingLead) payload.detail = null;
            else if (renamed && payload?.detail) payload.detail.doctor_name = renamed;
            content.text = JSON.stringify(payload);
          }
          return route.fulfill({ response, json: envelope });
        });
      },
    });
    const cards = page.locator("#leadBoard .lead-card");
    await cards.nth(1).waitFor();
    const secondId = await cards.nth(1).getAttribute("data-lead-id");
    assert.ok(secondId);

    const reopenBtn = page.getByRole("button", { name: "Reopen last record", exact: true });
    assert.equal(await reopenBtn.isVisible(), false);

    // Close Lead A then open & close Lead B.
    await cards.nth(0).locator(".lead-open").click();
    await page.locator("#leadDetail[open] #detailStage").waitFor();
    assert.equal(await reopenBtn.isVisible(), false);
    assert.equal(await dispatchReopenShortcut(page), false);
    await page.locator("#closeDetail").click();
    await page.locator("#leadDetail").waitFor({ state: "hidden" });
    await reopenBtn.waitFor({ state: "visible" });

    await cards.nth(1).locator(".lead-open").click();
    await page.locator("#leadDetail[open] #detailStage").waitFor();
    await page.locator("#closeDetail").click();
    await page.locator("#leadDetail").waitFor({ state: "hidden" });
    await reopenBtn.waitFor({ state: "visible" });

    // Suppressed inside search input and while another modal is open.
    await page.locator("#leadSearch").focus();
    assert.equal(await dispatchReopenShortcut(page, "#leadSearch"), false);
    assert.equal(await page.locator("#leadDetail").isVisible(), false);
    await page.locator("#leadSearch").blur();

    await page.keyboard.press("?");
    await helpDialog(page).waitFor();
    assert.equal(await reopenBtn.isVisible(), false);
    assert.equal(await dispatchReopenShortcut(page), false);
    await page.keyboard.press("Escape");
    await page.locator("dialog.keyboard-shortcuts").waitFor({ state: "detached" });
    await reopenBtn.waitFor({ state: "visible" });

    // Fresh read on keyboard reopen shows updated data and moves focus to #detailTitle.
    renamed = "Renamed Synthetic Lead B";
    const readsBefore = detailReads;
    assert.equal(await dispatchReopenShortcut(page), true);
    await page.waitForURL((url) => url.searchParams.get("beside") === `lead:${secondId}`);
    await page.waitForFunction((expected) => document.querySelector("#detailTitle")?.textContent === expected, renamed);
    assert.ok(detailReads > readsBefore, "lead reopen performs a fresh read");
    assert.equal(
      await page.evaluate(() => document.activeElement?.id || document.activeElement?.outerHTML.slice(0, 120) || null),
      "detailTitle",
      "focus moves to reopened lead title",
    );
    assert.equal(await reopenBtn.isVisible(), false);

    // Denial/missing on visible Reopen button shows clean Record unavailable and clears stale body.
    await page.locator("#closeDetail").click();
    await page.locator("#leadDetail").waitFor({ state: "hidden" });
    await reopenBtn.waitFor({ state: "visible" });
    missingLead = true;
    await reopenBtn.click();
    await page.waitForFunction(() => document.querySelector("#detailTitle")?.textContent === "Record unavailable");
    assert.equal(await isFocused(page.locator("#detailTitle")), true);
    assert.equal(await page.locator("#detailBody #detailStage").count(), 0, "no stale lead controls remain");
    await page.locator("#closeDetail").click();
    await page.locator("#leadDetail").waitFor({ state: "hidden" });

    // Slot clears on reload (Q09).
    await page.reload();
    await cards.first().waitFor();
    assert.equal(await reopenBtn.isVisible(), false);
    assert.equal(await dispatchReopenShortcut(page), false);
  });
}
