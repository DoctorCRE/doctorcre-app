import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir } from "node:fs/promises";
import test, { type TestContext } from "node:test";
import type { Page } from "playwright";
import { appAssetSnapshot } from "../scripts/fixture-app-assets.mjs";
import { startWorkerFixture } from "../scripts/fixture-http.mjs";
import { chromium } from "./browser-harness.mjs";

const shots = "out/test-artifacts/page-panels";
const today = {
  ok: true,
  schema_version: "home-today.v1",
  viewer: "joe",
  partners: [
    { slug: "joe", name: "Joe" },
    { slug: "dell", name: "Dell" },
  ],
  today: "2026-11-19",
  meetings: { state: "ready", observed_at: "2026-11-19T15:00:00Z", items: [], follow_up_reviews: [] },
  reminders: {
    state: "ready",
    late: [],
    upcoming: [{ kind: "step", owner: "joe", title: "Send the sample floor plan", due_on: "2026-11-19" }],
  },
};
const board = {
  schema_version: "local-deals-board.v2",
  actor: "joe",
  deals: [
    {
      id: "00000000-0000-4000-8000-000000000001",
      name: "Example Dental Expansion",
      owner: "dell",
      phase: "research",
      operating_state: "active",
      open_actions: [],
    },
  ],
  closed_deals: [],
  lost_deals: [],
  accounts: [],
};
const prospects = {
  count: 1,
  prospects: [
    {
      party_id: "00000000-0000-4000-8000-000000000002",
      name: "Example Prospect Clinic",
      how_found: "referral",
      owner: null,
      needs_attention: false,
      follow_ups: [],
      change_id: 1,
      latest_note: null,
    },
  ],
};

// A browser already bound to this session keeps its saved panel choices instead of clearing them on first sign-in.
const binding = createHash("sha256")
  .update(JSON.stringify(["joe", "synthetic"]))
  .digest("hex");
let assets: ReturnType<typeof appAssetSnapshot> | undefined;

async function open(
  t: TestContext,
  path: string,
  width: number,
  saved: Record<string, string> = {},
  { height = 800, theme }: { height?: number; theme?: "light" | "dark" } = {},
) {
  assets ??= appAssetSnapshot();
  const server = await startWorkerFixture({
    assets: await assets,
    env: {
      PARTNER_SIGN_IN: "engine",
      WORKSPACE_COMMAND_CENTER_READ_ENABLED: "true",
      ENGINE_ROUTING: { get: async () => "on" },
      PARTNER_APP: {
        async fetch(request: Request) {
          const route = new URL(request.url).pathname;
          if (route === "/auth/session") return Response.json({ actor: { slug: "joe" }, csrf_token: "synthetic" });
          if (route === "/api/engine/home/today") return Response.json(today);
          if (route === "/api/engine/doc/conversations") return Response.json({ conversations: [], next_before: null });
          if (route.endsWith("/prospects")) return Response.json(prospects);
          return Response.json(board);
        },
      },
    },
  });
  t.after(() => server.close());
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width, height } });
  t.after(() => context.close());
  await context.addInitScript(
    (saved) => {
      for (const [key, value] of Object.entries(saved)) localStorage.setItem(key, value);
      const seen: string[] = [];
      Reflect.set(globalThis, "__firstTodaySeen", seen);
      new MutationObserver(() => {
        const value = document.documentElement?.getAttribute("data-first-today");
        if (value !== null && value !== undefined) seen.push(value);
      }).observe(document, { subtree: true, attributes: true, attributeFilter: ["data-first-today"] });
    },
    {
      "doctorcre-session-binding-v1": binding,
      ...(theme ? { "doctorcre.visual-preferences": JSON.stringify({ theme, walkthroughSeen: { joe: true } }) } : {}),
      ...saved,
    },
  );
  const page = await context.newPage();
  await page.goto(`${server.origin}${path}${path.includes("?") ? "&" : "?"}mode=live`);
  await page.locator("#appLayout").waitFor();
  return { page, origin: server.origin };
}

const todayState = (page: Page) => page.locator("#appLayout").getAttribute("data-today");
// Every top bar and tab row control shows whole inside its own row, and no title or tab strip hides part of itself.
const clipped = (page: Page) =>
  page.evaluate(() => {
    const rows = [...document.querySelectorAll<HTMLElement>("#appTopbar, .app-layout-tabbar")];
    const controls = rows.flatMap((row) => {
      const edge = row.getBoundingClientRect();
      return [...row.querySelectorAll<HTMLElement>("a, button")]
        .filter((node) => node.getClientRects().length)
        .flatMap((node) => {
          const box = node.getBoundingClientRect();
          const whole = box.top >= edge.top - 1 && box.bottom <= edge.bottom + 1 && box.right <= edge.right + 1;
          return whole ? [] : [node.textContent?.trim()];
        });
    });
    const strips = [...document.querySelectorAll<HTMLElement>(".app-layout-title, #appTabsSlot")]
      .filter((node) => node.scrollWidth > node.clientWidth + 1)
      .map((node) => node.textContent?.trim().slice(0, 30));
    return [...controls, ...strips];
  });
const noSidewaysScroll = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
const drawnPagesWithoutToday = [
  "/deals",
  "/deals?view=national",
  "/deals?view=review",
  "/clients",
  "/leads",
  "/vendors",
  "/updates",
  "/settings",
  "/doc-chats",
];
const pagesWithToday = ["/relationships", "/status"];

for (const width of [360, 390])
  test(`each Deals page's name shows whole in the phone top bar at ${width}px`, async (t) => {
    for (const [path, name] of [
      ["/deals", "Local Deals"],
      ["/deals?view=national", "National Accounts"],
    ] as const) {
      const { page } = await open(t, path, width);
      const current = page.getByRole("navigation", { name: "Deals pages" }).locator("[aria-current=page]");
      assert.equal(await current.textContent(), name);
      assert.deepEqual(await clipped(page), [], `${path} shows every control whole`);
    }
  });

for (const [width, height] of [
  [1280, 640],
  [1440, 900],
  [390, 844],
  [1920, 1080],
] as const) {
  test(`drawn pages omit generic Today even with an old saved preference at ${width}x${height} in light and dark`, async (t) => {
    assets ??= appAssetSnapshot();
    const server = await startWorkerFixture({
      assets: await assets,
      env: {
        PARTNER_SIGN_IN: "engine",
        WORKSPACE_COMMAND_CENTER_READ_ENABLED: "true",
        ENGINE_ROUTING: { get: async () => "on" },
        PARTNER_APP: {
          async fetch(request: Request) {
            const route = new URL(request.url).pathname;
            if (route === "/auth/session") return Response.json({ actor: { slug: "joe" }, csrf_token: "synthetic" });
            if (route === "/api/engine/home/today") return Response.json(today);
            if (route === "/api/engine/doc/conversations")
              return Response.json({ conversations: [], next_before: null });
            if (route.endsWith("/prospects")) return Response.json(prospects);
            return Response.json(board);
          },
        },
      },
    });
    t.after(() => server.close());
    const browser = await chromium.launch();
    t.after(() => browser.close());
    for (const theme of ["light", "dark"] as const) {
      const context = await browser.newContext({ viewport: { width, height } });
      await context.addInitScript(
        ({ binding, theme, paths }) => {
          localStorage.setItem("doctorcre-session-binding-v1", binding);
          localStorage.setItem(
            "doctorcre.visual-preferences",
            JSON.stringify({ theme, walkthroughSeen: { joe: true } }),
          );
          for (const path of paths) localStorage.setItem(`doctorcre:today:${path}`, "open");
        },
        { binding, theme, paths: drawnPagesWithoutToday },
      );
      const page = await context.newPage();
      for (const path of drawnPagesWithoutToday) {
        await page.goto(`${server.origin}${path}${path.includes("?") ? "&" : "?"}mode=live`);
        await page.locator("#appLayout").waitFor();
        assert.equal(await page.locator("html").getAttribute("data-theme"), theme);
        assert.equal(await page.locator("#appTodayToggle").count(), 0, `${path} has no Today toggle`);
        assert.equal(
          await page.getByRole("complementary", { name: "Today", exact: true }).count(),
          0,
          `${path} has no Today landmark`,
        );
        assert.equal(await page.locator("#appToday").isVisible(), false, `${path} hides #appToday`);
        await page.evaluate(() => document.dispatchEvent(new Event("doctorcre:open-today")));
        assert.equal(await page.locator("#appToday").isVisible(), false, `${path} ignores doctorcre:open-today`);
        assert.equal(await todayState(page), "closed", `${path} keeps data-today closed`);
        assert.equal(await noSidewaysScroll(page), true, `${path} does not scroll sideways`);
      }
      await context.close();
    }
  });
}

test("desktop workspace mounts on drawn pages without generic Today, and legacy Recent changes opens its Deal dialog", async (t) => {
  const { page } = await open(t, "/deals?ui=react", 1440, { "doctorcre:today:/deals": "open" }, { height: 900 });
  await page.locator("#appLayout.is-react-workspace").waitFor({ timeout: 5000 });
  assert.equal(await page.locator("#appTodayToggle").count(), 0);
  assert.equal(await page.locator("#appToday").isVisible(), false);

  const server = await startWorkerFixture({
    assets: await appAssetSnapshot(),
    env: {
      ENGINE_ROUTING: { get: async () => null },
      CARR: { fetch: async () => Response.json({ actor: { slug: "joe" }, csrf_token: "synthetic" }) },
    },
  });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const legacyPage = await browser.newPage({ viewport: { width: 1280, height: 640 } });
  await legacyPage.addInitScript(() => localStorage.setItem("doctorcre:today:/deals", "open"));
  await legacyPage.goto(`${server.origin}/deals?mode=fixture`);
  await legacyPage.locator("#receiptsOpen").waitFor();
  assert.equal(await legacyPage.locator("#appTodayToggle").count(), 0);
  assert.equal(await legacyPage.locator("#appToday").isVisible(), false);
  await legacyPage.locator("#receiptsOpen").click();
  const dialog = legacyPage.getByRole("dialog", { name: "Recent changes", exact: true });
  await dialog.waitFor();
  assert.equal(await legacyPage.locator("#appToday").isVisible(), false, "Recent changes never reopens Today");
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  assert.equal(await dialog.isVisible(), false);
});

for (const width of [1280, 1440]) {
  test(`Relationships and non-drawn pages keep Today closed by default and remember each page's choice at ${width}px`, async (t) => {
    for (const path of pagesWithToday) {
      const { page } = await open(t, path, width);
      assert.equal(await todayState(page), "closed", `Today starts closed on ${path}`);
      assert.equal(await noSidewaysScroll(page), true, `${path} does not scroll sideways`);
    }
    const relationships = await open(t, "/relationships", width, { "doctorcre:today:/relationships": "open" });
    assert.equal(await todayState(relationships.page), "open", "Relationships remembers its own open Today");
    await relationships.page.getByRole("button", { name: "Today sidebar", exact: true }).click();
    assert.equal(
      await relationships.page.evaluate(() => localStorage.getItem("doctorcre:today:/relationships")),
      "closed",
    );
    const status = await open(t, "/status", width, { "doctorcre:today:/relationships": "open" });
    assert.equal(await todayState(status.page), "closed", "another page keeps its own choice");
  });

  test(`the Deals top bar shows every control whole without generic Today at ${width}px`, async (t) => {
    for (const path of ["/deals", "/deals?view=national"]) {
      const { page } = await open(t, path, width, { [`doctorcre:today:${path}`]: "open" });
      await page.getByRole("link", { name: "National Accounts" }).waitFor();
      if (path === "/deals") await page.getByRole("button", { name: "Parked", exact: true }).waitFor();
      assert.equal(await todayState(page), "closed");
      assert.equal(await page.locator("#appTodayToggle").count(), 0);
      assert.deepEqual(await clipped(page), [], `${path} shows every control whole`);
      await mkdir(shots, { recursive: true });
      await page.screenshot({
        path: `${shots}/deals-top-bar-${path.slice(7) || "local"}-${width}.png`,
      });
      if (path !== "/deals") continue;
      const space = await page.getByRole("link", { name: "National Accounts" }).evaluate((link) => {
        const words = link.querySelector(".wide-only")?.firstChild;
        if (!words?.textContent?.startsWith(" ")) throw Error("no space before Accounts");
        const range = document.createRange();
        range.setStart(words, 0);
        range.setEnd(words, 1);
        return range.getBoundingClientRect().width;
      });
      assert.ok(space > 0, "the link reads National Accounts with its space");
    }
  });

  test(`National Accounts names itself once at ${width}px`, async (t) => {
    const { page } = await open(t, "/deals?view=national", width);
    await page.getByText("No national accounts yet", { exact: false }).waitFor();
    const names = await page
      .getByText("National Accounts", { exact: true })
      .evaluateAll((nodes) => nodes.filter((node) => node.getBoundingClientRect().height > 1).length);
    assert.equal(names, 1, "National Accounts shows once");
    const pages = page.getByRole("region", { name: "App controls" }).getByRole("navigation", { name: "Deals pages" });
    assert.equal(await pages.getByRole("link", { name: "Local Deals" }).isVisible(), true);
    assert.equal(await page.getByRole("heading", { level: 1, name: "National Accounts" }).count(), 1);
  });

  test(`Today's partner filters sit on one row on Relationships at ${width}px`, async (t) => {
    const { page } = await open(t, "/relationships", width, { "doctorcre:today:/relationships": "open" });
    const owners = page.getByRole("group", { name: "Reminders for" });
    await owners.getByRole("button", { name: "Dell" }).waitFor();
    // A computer with a mouse shows a classic scrollbar, which takes about 15px of a long Today panel.
    await page.locator("#appToday").evaluate((rail) => {
      rail.style.paddingRight = "15px";
    });
    const tops = await owners
      .getByRole("button")
      .evaluateAll((buttons) => buttons.map((button) => Math.round(button.getBoundingClientRect().top)));
    assert.equal(tops.length, 3);
    assert.equal(new Set(tops).size, 1, "Both, Joe and Dell share one row");
    await mkdir(shots, { recursive: true });
    await page.locator("#appToday").screenshot({ path: `${shots}/today-${width}.png` });
  });

  test(`Deals names itself once and lists prospects under one Add prospect control at ${width}px`, async (t) => {
    const { page } = await open(t, "/deals", width);
    const lane = page.locator("#prospectsLane");
    await lane.getByRole("button", { name: "Example Prospect Clinic" }).waitFor();
    const titles = await page
      .getByText("Local Deals", { exact: true })
      .filter({ visible: true })
      .evaluateAll((nodes) => nodes.filter((node) => node.getBoundingClientRect().height > 1).length);
    assert.equal(titles, 1, "Local Deals shows once");
    const topBar = page.getByRole("region", { name: "App controls" });
    assert.equal(await topBar.getByRole("link", { name: "National Accounts" }).isVisible(), true);
    assert.equal(await lane.getByRole("textbox", { name: "Prospect name" }).count(), 0, "no open add form");
    const add = lane.getByRole("button", { name: "Add prospect", exact: true });
    assert.equal(await add.count(), 1);
    await add.click();
    const name = lane.getByRole("textbox", { name: "Prospect name" });
    assert.equal(await name.evaluate((input) => input === document.activeElement), true, "quick add takes focus");
    await name.fill("Example New Prospect");
    await lane.getByRole("button", { name: "Person", exact: true }).waitFor();
    await lane.getByLabel("How found").waitFor();
    assert.equal(await add.count(), 0, "the form takes the Add prospect control's place");
    assert.equal(await noSidewaysScroll(page), true);
    await mkdir(shots, { recursive: true });
    await page.screenshot({ path: `${shots}/deals-${width}.png` });
    await name.press("Escape");
    assert.equal(await name.count(), 0, "Esc closes the quick add");
    assert.equal(
      await add.evaluate((button) => button === document.activeElement),
      true,
      "focus returns to Add prospect",
    );
    await add.click();
    await lane.getByRole("button", { name: "Cancel", exact: true }).click();
    assert.equal(await name.count(), 0, "Cancel closes the quick add");
    assert.equal(await add.count(), 1);
  });

  test(`the Prospects header lines up with the phase headers at ${width}px`, async (t) => {
    const { page } = await open(t, "/deals", width);
    await page.locator("#prospectsLane").getByRole("button", { name: "Example Prospect Clinic" }).waitFor();
    const tops = await page.evaluate(() => {
      const text = (node: Node | null | undefined) => {
        if (!node) throw Error("no header text");
        const range = document.createRange();
        range.selectNodeContents(node);
        return Math.round(range.getBoundingClientRect().top);
      };
      return {
        prospects: text(document.getElementById("prospects-title")?.firstChild),
        phase: text(document.querySelector(".kanban-column[data-column] > h3 button > span")),
      };
    });
    assert.ok(Math.abs(tops.prospects - tops.phase) <= 1, `Prospects at ${tops.prospects}, phases at ${tops.phase}`);
  });

  test(`Ask Doc's question box shares the conversation column, right of the chats at ${width}px`, async (t) => {
    const { page } = await open(t, "/doc-chats", width, { "doctorcre:today:/doc-chats": "open" });
    await page.getByLabel("Question for Doc").waitFor();
    const [box, conversation, chats] = await Promise.all([
      page.locator(".doc-chat__composer").boundingBox(),
      page.locator(".doc-chat__turns").boundingBox(),
      page.getByRole("complementary", { name: "Chats" }).boundingBox(),
    ]);
    assert.ok(box && conversation && chats);
    assert.ok(
      Math.abs(box.x - conversation.x) <= 1 && Math.abs(box.width - conversation.width) <= 1,
      `question box spans ${box.x}+${box.width}, conversation ${conversation.x}+${conversation.width}`,
    );
    assert.ok(chats.x + chats.width <= box.x, `chats end at ${chats.x + chats.width}, question box starts at ${box.x}`);
    await mkdir(shots, { recursive: true });
    await page.screenshot({ path: `${shots}/ask-doc-${width}.png` });
  });
}

test("drawn pages never flash data-first-today during boot with stale preferences", async (t) => {
  for (const path of ["/deals", "/clients"]) {
    const { page } = await open(t, path, 1280, { [`doctorcre:today:${path}`]: "open" });
    const seen = await page.evaluate(() => {
      const recorded: unknown = Reflect.get(globalThis, "__firstTodaySeen");
      return Array.isArray(recorded) ? recorded : [];
    });
    assert.deepEqual(seen, [], `${path} never sets data-first-today during boot`);
  }
});
