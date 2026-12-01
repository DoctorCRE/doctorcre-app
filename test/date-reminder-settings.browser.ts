import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { expect } from "@playwright/test";
import { build } from "esbuild";
import type { Page } from "playwright";
import { appAssetSnapshot } from "../scripts/fixture-app-assets.mjs";
import { startWorkerFixture } from "../scripts/fixture-http.mjs";
import { chromium } from "./browser-harness.mjs";

const PREFERENCES_PATH = "/api/engine/preferences/contract-date-warnings";
const MORNING_SUMMARY_PATH = "/api/engine/preferences/morning-summary";

type WarningState = {
  offsets: {
    option_notice: number[];
    lease_end: number[];
    loi_expiry: number[];
    other: number[];
  };
  delivery_time: string;
  push_enabled: boolean;
  push_to_device: boolean;
  effective_from: string | null;
  base_version: number;
};

type SaveBody = {
  idempotency_key: string;
  base_version: number;
  offsets: WarningState["offsets"];
  delivery_time: string;
  push_enabled: boolean;
};

type MorningSummaryState = {
  enabled: boolean;
  delivery_time: string;
  cutoff_time: string;
  effective_from: string | null;
  revision: number;
  push_to_device: boolean;
  quiet_from: string | null;
  quiet_until: string | null;
  time_zone: string;
};

type MorningSaveBody = {
  idempotency_key: string;
  enabled: boolean;
  delivery_time: string;
  expected_revision: number;
};

function defaultState(): WarningState {
  return {
    offsets: {
      option_notice: [180, 90, 30],
      lease_end: [365, 180, 90],
      loi_expiry: [3, 1],
      other: [7],
    },
    delivery_time: "08:00",
    push_enabled: true,
    push_to_device: false,
    effective_from: null,
    base_version: 0,
  };
}

function defaultMorningSummaryState(): MorningSummaryState {
  return {
    enabled: false,
    delivery_time: "07:30",
    cutoff_time: "12:00",
    effective_from: null,
    revision: 0,
    push_to_device: false,
    quiet_from: null,
    quiet_until: null,
    time_zone: "America/Chicago",
  };
}

let cachedBundle: Buffer | undefined;
async function settingsBundle() {
  if (!cachedBundle) {
    const built = await build({
      entryPoints: ["src/ui/date-reminder-settings.tsx"],
      bundle: true,
      write: false,
      format: "esm",
      platform: "browser",
      target: "es2022",
      jsx: "automatic",
      define: { "process.env.NODE_ENV": '"production"' },
    });
    const output = built.outputFiles[0];
    assert.ok(output, "expected browser bundle output");
    cachedBundle = Buffer.from(output.contents);
  }
  return cachedBundle;
}

async function mountHostPage(
  t: TestContext,
  options: {
    width: number;
    theme: "light" | "dark";
    partnerName?: "Joe" | "Dell";
    includePrefForm?: boolean;
    onRequest: (method: string, body: unknown) => Promise<{ status: number; json: unknown }>;
    onMorningSummaryRequest?: (method: string, body: unknown) => Promise<{ status: number; json: unknown }>;
    consoleErrors?: string[];
  },
) {
  const server = await startWorkerFixture({
    assets: await appAssetSnapshot(),
    env: { APP_ENV: "fixture", CARR: { fetch: async () => new Response("synthetic") } },
  });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({
    viewport: { width: options.width, height: 900 },
    colorScheme: options.theme,
    hasTouch: options.width === 390,
  });
  t.after(() => page.close());

  if (options.consoleErrors) {
    const errors = options.consoleErrors;
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(msg.text());
    });
    page.on("pageerror", (error) => {
      errors.push(error.message);
    });
  }

  const bundle = await settingsBundle();
  const prefFormMarkup = options.includePrefForm
    ? `<section class="settings-group" id="quietHoursBlock" aria-labelledby="quietHoursTitle">
      <h2 id="quietHoursTitle">Notifications</h2>
      <form class="pref-form" id="prefForm" data-disabled="false" novalidate></form>
    </section>`
    : "";
  await page.route("**/date-reminders-host.html", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: `<!doctype html>
<html lang="en" data-theme="${options.theme}" data-density="comfortable" data-motion="full">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>Settings · Contract-date warnings</title>
  <link rel="stylesheet" href="/css/tokens.css">
  <link rel="stylesheet" href="/css/system.css">
  <link rel="stylesheet" href="/css/settings.css">
  <link rel="stylesheet" href="/css/date-reminder-settings.css">
</head>
<body>
  <main id="main" class="shell settings">
    <h1 class="sr-only">Settings</h1>
    ${prefFormMarkup}
    <div id="dateReminderSettings"></div>
  </main>
  <script type="module" src="/ui-date-reminder-settings-boot.js"></script>
</body>
</html>`,
    }),
  );
  await page.route("**/ui-date-reminder-settings.test.js", (route) =>
    route.fulfill({ contentType: "application/javascript", body: bundle }),
  );
  await page.route("**/ui-date-reminder-settings-boot.js", (route) =>
    route.fulfill({
      contentType: "application/javascript",
      body: `import { mountDateReminderSettings } from "/ui-date-reminder-settings.test.js";
const root = document.querySelector("#dateReminderSettings");
if (!root) throw Error("Missing mount container");
const request = (path, init) => fetch(path, init);
const partnerName = ${JSON.stringify(options.partnerName ?? null)};
window.reminderSettingsHandle = mountDateReminderSettings(root, partnerName ? { request, partnerName } : { request });`,
    }),
  );
  await page.route(`**${PREFERENCES_PATH}`, async (route) => {
    const request = route.request();
    const method = request.method();
    const raw = request.postData();
    const body: unknown = raw ? JSON.parse(raw) : undefined;
    const reply = await options.onRequest(method, body);
    await route.fulfill({ status: reply.status, json: reply.json });
  });
  const onMorning =
    options.onMorningSummaryRequest ?? (async () => ({ status: 200, json: defaultMorningSummaryState() }));
  await page.route(`**${MORNING_SUMMARY_PATH}`, async (route) => {
    const request = route.request();
    const method = request.method();
    const raw = request.postData();
    const body: unknown = raw ? JSON.parse(raw) : undefined;
    const reply = await onMorning(method, body);
    await route.fulfill({ status: reply.status, json: reply.json });
  });

  await page.goto(`${server.origin}/date-reminders-host.html`);
  await page.waitForFunction(() => Boolean(Reflect.get(window, "reminderSettingsHandle")));
  return page;
}

async function axeViolations(page: Page) {
  await page.addScriptTag({ path: "node_modules/axe-core/axe.min.js" });
  return page.evaluate(async () => {
    const axe: unknown = Reflect.get(window, "axe");
    if (typeof axe !== "object" || axe === null || !("run" in axe) || typeof axe.run !== "function") {
      throw Error("axe unavailable");
    }
    const result: { violations: { id: string; description: string }[] } = await axe.run(document.body);
    return result.violations.map((v) => `${v.id}: ${v.description}`);
  });
}

test("loads all date kinds in plain English, validates invalid offsets, and saves with base_version", async (t) => {
  let state = defaultState();
  const saves: SaveBody[] = [];

  const page = await mountHostPage(t, {
    width: 1440,
    theme: "dark",
    partnerName: "Joe",
    onRequest: async (method, body) => {
      if (method === "GET") return { status: 200, json: state };
      assert.equal(method, "POST");
      // Synthetic fixture server parses the POST payload shaped by the browser under test.
      const save = body as SaveBody;
      saves.push(save);
      state = {
        offsets: {
          option_notice: [...save.offsets.option_notice].sort((a, b) => b - a),
          lease_end: [...save.offsets.lease_end].sort((a, b) => b - a),
          loi_expiry: [...save.offsets.loi_expiry].sort((a, b) => b - a),
          other: [...save.offsets.other].sort((a, b) => b - a),
        },
        delivery_time: save.delivery_time,
        push_enabled: save.push_enabled,
        push_to_device: state.push_to_device,
        effective_from: "2026-12-01T14:30:00.000Z",
        base_version: state.base_version + 1,
      };
      return { status: 200, json: { ok: true, ...state } };
    },
  });

  const section = page.getByRole("region", { name: "Contract-date warnings" });
  await expect(section.getByLabel("Option notice")).toHaveValue("180, 90, 30");
  await expect(section.getByLabel("Lease end")).toHaveValue("365, 180, 90");
  await expect(section.getByLabel("LOI expiry")).toHaveValue("3, 1");
  await expect(section.getByLabel("Other critical dates")).toHaveValue("7");
  await expect(section.getByLabel("Delivery time (Central)")).toHaveValue("08:00");
  await expect(section.getByRole("switch", { name: "Phone push for date warnings" })).toBeChecked();

  const text = (await section.textContent()) ?? "";
  assert.doesNotMatch(text, /\b(option_notice|lease_end|loi_expiry)\b/);
  assert.match(text, /future warning dates only/i);
  assert.match(text, /not sent retroactively/i);
  assert.match(text, /Joe/);

  await section.getByLabel("Option notice").fill("0, 90");
  await section.getByRole("button", { name: "Save warning settings" }).click();
  await expect(section.getByLabel("Option notice")).toHaveAttribute("aria-invalid", "true");
  await expect(section.getByRole("alert")).toContainText(/1 to 3650/i);
  assert.equal(saves.length, 0);

  await section.getByLabel("Option notice").fill("90, 90");
  await section.getByRole("button", { name: "Save warning settings" }).click();
  await expect(section.getByRole("alert")).toContainText(/duplicate/i);
  assert.equal(saves.length, 0);

  await section.getByLabel("Option notice").fill("60/120/15");
  await section.getByLabel("Other critical dates").fill("14, 3");
  await section.getByLabel("Delivery time (Central)").fill("09:30");
  await section.getByRole("switch", { name: "Phone push for date warnings" }).click();
  await section.getByRole("button", { name: "Save warning settings" }).click();

  await expect(section.getByRole("status")).toContainText(/saved/i);
  await expect(section.getByLabel("Option notice")).toHaveValue("120, 60, 15");
  await expect(section.getByLabel("Other critical dates")).toHaveValue("14, 3");
  await expect(section.getByLabel("Delivery time (Central)")).toHaveValue("09:30");
  await expect(section.getByRole("switch", { name: "Phone push for date warnings" })).not.toBeChecked();

  assert.equal(saves.length, 1);
  const firstSave = saves[0];
  assert.ok(firstSave);
  assert.match(firstSave.idempotency_key, /^[0-9a-f-]{36}$/i);
  assert.equal(firstSave.base_version, 0);
  assert.deepEqual(firstSave.offsets, {
    option_notice: [120, 60, 15],
    lease_end: [365, 180, 90],
    loi_expiry: [3, 1],
    other: [14, 3],
  });
  assert.equal(firstSave.delivery_time, "09:30");
  assert.equal(firstSave.push_enabled, false);

  await section.getByLabel("LOI expiry").fill("5, 2");
  await section.getByRole("button", { name: "Save warning settings" }).click();
  await expect(section.getByLabel("LOI expiry")).toHaveValue("5, 2");
  assert.equal(saves.length, 2);
  assert.equal(saves[1]?.base_version, 1);
  assert.notEqual(saves[1]?.idempotency_key, firstSave.idempotency_key);
});

test("handles 409 version conflict by reloading fresh settings instead of overwriting", async (t) => {
  let state = defaultState();
  let getCount = 0;
  let postCount = 0;
  const versionsSent: number[] = [];

  const page = await mountHostPage(t, {
    width: 1440,
    theme: "light",
    partnerName: "Dell",
    onRequest: async (method, body) => {
      if (method === "GET") {
        getCount++;
        return { status: 200, json: state };
      }
      postCount++;
      // Synthetic fixture server inspects the POST payload sent by the component.
      const save = body as SaveBody;
      versionsSent.push(save.base_version);
      if (postCount === 1) {
        state = {
          ...state,
          offsets: { ...state.offsets, lease_end: [270, 120, 60] },
          delivery_time: "07:15",
          base_version: 4,
        };
        return { status: 409, json: { error: "version_conflict", current_version: 4 } };
      }
      assert.equal(save.base_version, 4);
      state = { ...state, offsets: save.offsets, delivery_time: save.delivery_time, base_version: 5 };
      return { status: 200, json: { ok: true, ...state } };
    },
  });

  const section = page.getByRole("region", { name: "Contract-date warnings" });
  await expect(section.getByLabel("Lease end")).toHaveValue("365, 180, 90");

  await section.getByLabel("Lease end").fill("200, 100");
  await section.getByRole("button", { name: "Save warning settings" }).click();

  await expect(section.getByRole("status")).toContainText(/changed/i);
  await expect(section.getByLabel("Lease end")).toHaveValue("270, 120, 60");
  await expect(section.getByLabel("Delivery time (Central)")).toHaveValue("07:15");
  assert.equal(getCount, 2);

  await section.getByLabel("Lease end").fill("270, 90, 30");
  await section.getByRole("button", { name: "Save warning settings" }).click();
  await expect(section.getByRole("status")).toContainText(/saved/i);
  await expect(section.getByLabel("Lease end")).toHaveValue("270, 90, 30");
  assert.deepEqual(versionsSent, [0, 4]);
});

test("handles load failure retry, save 500 retry with same idempotency_key, and session expiry cleanup", async (t) => {
  let state = defaultState();
  let getAttempts = 0;
  let postAttempts = 0;
  const keys: string[] = [];

  const page = await mountHostPage(t, {
    width: 390,
    theme: "dark",
    onRequest: async (method, body) => {
      if (method === "GET") {
        getAttempts++;
        if (getAttempts === 1) return { status: 500, json: { error: "database_unavailable" } };
        return { status: 200, json: state };
      }
      postAttempts++;
      // Synthetic fixture server inspects the POST payload sent by the component.
      const save = body as SaveBody;
      keys.push(save.idempotency_key);
      if (postAttempts === 1) return { status: 500, json: { error: "database_unavailable" } };
      state = { ...state, offsets: save.offsets, base_version: 1 };
      return { status: 200, json: { ok: true, ...state } };
    },
  });

  const section = page.getByRole("region", { name: "Contract-date warnings" });
  await expect(section.getByRole("status")).toContainText(/couldn’t load/i);
  await section.getByRole("button", { name: "Retry" }).click();
  await expect(section.getByLabel("Option notice")).toHaveValue("180, 90, 30");

  await section.getByLabel("Other critical dates").fill("10, 5");
  await section.getByRole("button", { name: "Save warning settings" }).click();
  await expect(section.getByRole("status")).toContainText(/couldn’t save/i);
  await expect(section.getByLabel("Other critical dates")).toHaveValue("10, 5");

  await section.getByRole("button", { name: "Try again" }).click();
  await expect(section.getByRole("status")).toContainText(/saved/i);
  assert.equal(keys.length, 2);
  assert.equal(keys[0], keys[1]);

  await page.evaluate(() => window.dispatchEvent(new Event("doctorcre-session-invalidated")));
  await expect(section.getByText(/session ended/i)).toBeVisible();
  await expect(section.getByLabel("Option notice")).toHaveCount(0);
  const morningSection = page.getByRole("region", { name: "Morning phone summary" });
  await expect(morningSection.getByText(/session ended/i)).toBeVisible();
  await expect(morningSection.getByLabel("Morning delivery time (Central)")).toHaveCount(0);

  await page.evaluate(() => {
    const handle: { dispose?: () => void } | undefined = Reflect.get(window, "reminderSettingsHandle");
    handle?.dispose?.();
  });
  assert.equal(await page.locator("#dateReminderSettings").innerHTML(), "");
});

test("fits 390px and 1440px in light and dark themes with zero axe violations and keyboard control", async (t) => {
  for (const width of [390, 1440]) {
    for (const theme of ["light", "dark"] as const) {
      await t.test(`${width}px ${theme}`, async (t) => {
        const consoleErrors: string[] = [];
        const state = { ...defaultState(), push_to_device: true };
        const morningState: MorningSummaryState = {
          ...defaultMorningSummaryState(),
          push_to_device: true,
          quiet_from: "22:00",
          quiet_until: "07:00",
          effective_from: "2026-12-01T13:30:00.000Z",
        };
        const page = await mountHostPage(t, {
          width,
          theme,
          consoleErrors,
          onRequest: async () => ({ status: 200, json: state }),
          onMorningSummaryRequest: async () => ({ status: 200, json: morningState }),
        });
        const section = page.getByRole("region", { name: "Contract-date warnings" });
        await expect(section.getByLabel("Option notice")).toHaveValue("180, 90, 30");

        const morningSection = page.getByRole("region", { name: "Morning phone summary" });
        await expect(morningSection.getByLabel("Morning delivery time (Central)")).toHaveValue("07:30");

        const fit = await page.evaluate(() => {
          const sections = [...document.querySelectorAll("section.settings-group")];
          return {
            docFits: document.documentElement.scrollWidth <= window.innerWidth,
            sectionsFit: sections.every((node) => node.scrollWidth <= node.clientWidth),
          };
        });
        assert.equal(fit.docFits, true, `document overflow at ${width}px ${theme}`);
        assert.equal(fit.sectionsFit, true, `section overflow at ${width}px ${theme}`);

        if (width === 390) {
          const heights = await morningSection.evaluate((node) => {
            const label = node.querySelector('label[for="morning-summary-enabled"]');
            const timeInput = node.querySelector("#morning-summary-delivery-time");
            const saveButton = node.querySelector('button[type="submit"]');
            return {
              toggleRow: label?.getBoundingClientRect().height ?? 0,
              timeInput: timeInput?.getBoundingClientRect().height ?? 0,
              saveButton: saveButton?.getBoundingClientRect().height ?? 0,
            };
          });
          assert.ok(heights.toggleRow >= 44, `phone toggle row height >= 44px: ${heights.toggleRow}`);
          assert.ok(heights.timeInput >= 44, `phone time input height >= 44px: ${heights.timeInput}`);
          assert.ok(heights.saveButton >= 44, `phone save button height >= 44px: ${heights.saveButton}`);
        }

        const pushSwitch = section.getByRole("switch", { name: "Phone push for date warnings" });
        await pushSwitch.focus();
        await page.keyboard.press("Space");
        await expect(pushSwitch).not.toBeChecked();

        const morningSwitch = morningSection.getByRole("switch", { name: "Send a morning summary to my phone" });
        await morningSwitch.focus();
        await page.keyboard.press("Space");
        await expect(morningSwitch).toBeChecked();

        assert.deepEqual(await axeViolations(page), [], `axe violations at ${width}px ${theme}`);
        assert.deepEqual(consoleErrors, [], `console errors at ${width}px ${theme}`);
      });
    }
  }
});

test("morning summary starts off, shows plain-English guidance, saves morning time, and persists across reload", async (t) => {
  const consoleErrors: string[] = [];
  let morningState: MorningSummaryState = {
    ...defaultMorningSummaryState(),
    push_to_device: false,
    quiet_from: "22:00",
    quiet_until: "07:00",
  };
  const saves: MorningSaveBody[] = [];

  const page = await mountHostPage(t, {
    width: 1440,
    theme: "dark",
    partnerName: "Joe",
    consoleErrors,
    onRequest: async () => ({ status: 200, json: defaultState() }),
    onMorningSummaryRequest: async (method, body) => {
      if (method === "GET") return { status: 200, json: morningState };
      assert.equal(method, "POST");
      // Synthetic fixture server inspects the POST payload sent by the morning summary form.
      const save = body as MorningSaveBody;
      saves.push(save);
      morningState = {
        ...morningState,
        enabled: save.enabled,
        delivery_time: save.delivery_time,
        effective_from: "2026-12-01T14:15:00.000Z",
        revision: morningState.revision + 1,
      };
      return { status: 200, json: { ok: true, ...morningState } };
    },
  });

  const section = page.getByRole("region", { name: "Morning phone summary" });
  const toggle = section.getByRole("switch", { name: "Send a morning summary to my phone" });
  const timeInput = section.getByLabel("Morning delivery time (Central)");

  await expect(toggle).not.toBeChecked();
  await expect(timeInput).toHaveValue("07:30");
  await expect(timeInput).toHaveAttribute("max", "11:59");

  const text = (await section.textContent()) ?? "";
  assert.doesNotMatch(text, /\b(push_to_device|cutoff_time|effective_from|expected_revision|delivery_time)\b/);
  assert.match(text, /Joe/);
  assert.match(text, /Home/);
  assert.match(text, /contract-date warnings/i);
  assert.match(text, /10:00 PM to 7:00 AM/);
  assert.match(text, /noon Central/i);
  assert.match(text, /afternoon/i);
  assert.match(text, /future mornings only/i);
  assert.match(text, /Device push under Notifications above/i);

  await toggle.click();
  await timeInput.fill("08:15");
  await section.getByRole("button", { name: "Save morning summary" }).click();

  await expect(section.getByRole("status")).toContainText(/saved/i);
  await expect(section).toContainText(/active since/i);
  await expect(section).toContainText(/Central/i);
  assert.equal(saves.length, 1);
  const firstSave = saves[0];
  assert.ok(firstSave);
  assert.match(firstSave.idempotency_key, /^[0-9a-f-]{36}$/i);
  assert.equal(firstSave.enabled, true);
  assert.equal(firstSave.delivery_time, "08:15");
  assert.equal(firstSave.expected_revision, 0);

  await page.reload();
  await page.waitForFunction(() => Boolean(Reflect.get(window, "reminderSettingsHandle")));
  const reloadedSection = page.getByRole("region", { name: "Morning phone summary" });
  await expect(reloadedSection.getByRole("switch", { name: "Send a morning summary to my phone" })).toBeChecked();
  await expect(reloadedSection.getByLabel("Morning delivery time (Central)")).toHaveValue("08:15");
  await expect(reloadedSection).toContainText(/active since/i);
  assert.deepEqual(consoleErrors, []);
});

test("morning summary rejects 12:00 and afternoon times client-side with no POST sent", async (t) => {
  const saves: MorningSaveBody[] = [];
  let morningState = defaultMorningSummaryState();

  const page = await mountHostPage(t, {
    width: 1440,
    theme: "light",
    onRequest: async () => ({ status: 200, json: defaultState() }),
    onMorningSummaryRequest: async (method, body) => {
      if (method === "GET") return { status: 200, json: morningState };
      // Synthetic fixture server inspects valid morning summary POST payloads.
      const save = body as MorningSaveBody;
      saves.push(save);
      morningState = {
        ...morningState,
        enabled: save.enabled,
        delivery_time: save.delivery_time,
        revision: morningState.revision + 1,
      };
      return { status: 200, json: { ok: true, ...morningState } };
    },
  });

  const section = page.getByRole("region", { name: "Morning phone summary" });
  const timeInput = section.getByLabel("Morning delivery time (Central)");
  const saveButton = section.getByRole("button", { name: "Save morning summary" });

  await section.getByRole("switch", { name: "Send a morning summary to my phone" }).click();

  await timeInput.fill("12:00");
  await saveButton.click();
  await expect(timeInput).toHaveAttribute("aria-invalid", "true");
  await expect(section.getByRole("alert")).toContainText(/before 12:00 PM/i);
  assert.equal(saves.length, 0);

  await timeInput.fill("13:15");
  await saveButton.click();
  await expect(timeInput).toHaveAttribute("aria-invalid", "true");
  await expect(section.getByRole("alert")).toContainText(/afternoon/i);
  assert.equal(saves.length, 0);

  await timeInput.fill("11:59");
  await saveButton.click();
  await expect(section.getByRole("status")).toContainText(/saved/i);
  assert.equal(saves.length, 1);
  assert.equal(saves[0]?.delivery_time, "11:59");
});

test("morning summary handles 409 conflict with Reload, 500 stable key retry, 401 draft retention, card independence, and Notifications sync", async (t) => {
  let morningState: MorningSummaryState = {
    ...defaultMorningSummaryState(),
    push_to_device: false,
    quiet_from: null,
    quiet_until: null,
  };
  let getCount = 0;
  let postCount = 0;
  const posts: MorningSaveBody[] = [];

  const page = await mountHostPage(t, {
    width: 390,
    theme: "dark",
    partnerName: "Dell",
    includePrefForm: true,
    // Contract-date warnings fails to load, proving Morning phone summary stays independent.
    onRequest: async () => ({ status: 500, json: { error: "database_unavailable" } }),
    onMorningSummaryRequest: async (method, body) => {
      if (method === "GET") {
        getCount++;
        if (getCount === 1) return { status: 500, json: { error: "database_unavailable" } };
        return { status: 200, json: morningState };
      }
      postCount++;
      // Synthetic fixture server captures POST payloads to verify revision and idempotency keys.
      const save = body as MorningSaveBody;
      posts.push(save);
      if (postCount === 1) {
        morningState = {
          ...morningState,
          enabled: true,
          delivery_time: "06:45",
          revision: 3,
        };
        return { status: 409, json: { error: "version_conflict", current_revision: 3 } };
      }
      if (postCount === 2) {
        return { status: 500, json: { error: "database_unavailable" } };
      }
      if (postCount === 3) {
        morningState = {
          ...morningState,
          enabled: save.enabled,
          delivery_time: save.delivery_time,
          effective_from: "2026-12-01T13:00:00.000Z",
          revision: 4,
        };
        return { status: 200, json: { ok: true, ...morningState } };
      }
      return { status: 401, json: { error: "session_expired" } };
    },
  });

  const warningSection = page.getByRole("region", { name: "Contract-date warnings" });
  await expect(warningSection.getByRole("status")).toContainText(/couldn’t load/i);

  const section = page.getByRole("region", { name: "Morning phone summary" });
  await expect(section.getByRole("status")).toContainText(/couldn’t load/i);
  await section.getByRole("button", { name: "Retry" }).click();

  const toggle = section.getByRole("switch", { name: "Send a morning summary to my phone" });
  const timeInput = section.getByLabel("Morning delivery time (Central)");
  await expect(timeInput).toHaveValue("07:30");
  await expect(section).toContainText(/Device push under Notifications above/i);

  // Edit draft before Notifications save completes to verify status sync keeps unsaved edits.
  await toggle.click();
  await timeInput.fill("08:00");

  // Simulate saving general Notifications preferences above (push_to_device + quiet hours enabled).
  morningState = {
    ...morningState,
    push_to_device: true,
    quiet_from: "21:30",
    quiet_until: "06:30",
  };
  await page.evaluate(() => {
    const form = document.getElementById("prefForm");
    form?.setAttribute("data-disabled", "true");
    form?.setAttribute("data-disabled", "false");
  });
  await expect(section).toContainText(/9:30 PM to 6:30 AM/);
  await expect(section).not.toContainText(/Device push under Notifications above/i);
  await expect(toggle).toBeChecked();
  await expect(timeInput).toHaveValue("08:00");

  // Trigger 409 version_conflict and verify Reload recovery.
  await section.getByRole("button", { name: "Save morning summary" }).click();

  await expect(section.getByRole("alert")).toContainText(/changed in another session/i);
  await expect(timeInput).toHaveValue("08:00");
  const reloadButton = section.getByRole("button", { name: "Reload" });
  await expect(reloadButton).toBeVisible();
  await reloadButton.click();

  await expect(timeInput).toHaveValue("06:45");
  await expect(toggle).toBeChecked();
  await expect(section.getByRole("status")).toContainText(/latest/i);
  assert.ok(getCount >= 3);

  // Trigger 500 error and verify Try again reuses the exact same idempotency_key with expected_revision 3.
  await timeInput.fill("07:00");
  await section.getByRole("button", { name: "Save morning summary" }).click();
  await expect(section.getByRole("status")).toContainText(/couldn’t save/i);
  await expect(timeInput).toHaveValue("07:00");
  await section.getByRole("button", { name: "Try again" }).click();
  await expect(section.getByRole("status")).toContainText(/saved/i);

  assert.equal(posts.length, 3);
  assert.equal(posts[0]?.expected_revision, 0);
  assert.equal(posts[1]?.expected_revision, 3);
  assert.equal(posts[2]?.expected_revision, 3);
  assert.equal(posts[1]?.idempotency_key, posts[2]?.idempotency_key);
  assert.notEqual(posts[0]?.idempotency_key, posts[1]?.idempotency_key);

  // Trigger 401 on save and verify unsaved intent is kept cleanly.
  await timeInput.fill("07:15");
  await section.getByRole("button", { name: "Save morning summary" }).click();
  await expect(section.getByRole("status")).toContainText(/session ended/i);
  await expect(timeInput).toHaveValue("07:15");
});
