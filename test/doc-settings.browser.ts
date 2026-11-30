import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { expect } from "@playwright/test";
import { appAssetSnapshot } from "../scripts/fixture-app-assets.mjs";
import { startWorkerFixture } from "../scripts/fixture-http.mjs";
import { chromium } from "./browser-harness.mjs";
import { FixtureHtmlRewriter } from "./fixtures/worker-html.ts";

Object.defineProperty(globalThis, "HTMLRewriter", { configurable: true, value: FixtureHtmlRewriter });

const standingPath = "/api/engine/doc/standing-jobs";
const chatId = "00000000-0000-4000-8000-000000000011";
const jobId = "00000000-0000-4000-8000-000000000012";
const runId = "00000000-0000-4000-8000-000000000013";
const at = "2026-11-27T15:00:00Z";
const resultChatId = "00000000-0000-4000-8000-000000000014";

async function settingsFixture(
  t: TestContext,
  width: number,
  respond: (request: Request) => Promise<Response>,
  actor: () => "joe" | "dell" = () => "joe",
) {
  const server = await startWorkerFixture({
    assets: await appAssetSnapshot(),
    env: {
      PARTNER_SIGN_IN: "engine",
      WORKSPACE_COMMAND_CENTER_READ_ENABLED: "true",
      PARTNER_APP: {
        async fetch(request: Request) {
          if (new URL(request.url).pathname === "/auth/session") {
            const slug = actor();
            return Response.json({ actor: { slug }, csrf_token: `${slug}-test` });
          }
          return respond(request);
        },
      },
    },
  });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width, height: 900 } });
  await page.goto(`${server.origin}/settings?mode=live`);
  return page;
}

test("Standing jobs saves, pauses and runs the exact schedule and chat at desktop and phone widths", async (t) => {
  for (const width of [1440, 390]) {
    await t.test(`${width}px`, async (t) => {
      const instruction = "Summarize the example deal";
      const weekly = {
        instruction,
        schedule: { kind: "weekly", weekdays: [1, 5], time: "09:00" },
        destination: { kind: "existing_chat", conversation_id: chatId },
        paused: false,
      };
      const once = {
        ...weekly,
        schedule: { kind: "once", start_on: "2026-12-01", start_time: "10:30" },
        destination: { kind: "new_chat" },
        paused: true,
      };
      const completed = {
        id: runId,
        job_version: 1,
        instruction,
        destination: weekly.destination,
        scheduled_for: at,
        skipped: 2,
        queued_at: at,
        finished_at: at,
        result_conversation_id: chatId,
        state: "completed",
      };
      const queued = {
        ...completed,
        job_version: 3,
        destination: once.destination,
        scheduled_for: null,
        skipped: 0,
        finished_at: null,
        result_conversation_id: null,
        state: "queued",
      };
      let jobs: unknown[] = [];
      const changes: unknown[] = [];
      const manualRuns: unknown[] = [];
      const page = await settingsFixture(t, width, async (request) => {
        const { pathname, searchParams } = new URL(request.url);
        switch (pathname) {
          case "/api/engine/doc/link":
            return Response.json({ status: "not_set_up", backend: null });
          case "/api/engine/doc/conversations":
            return Response.json(
              searchParams.get("before") === resultChatId
                ? { conversations: [{ id: chatId, title: "Example planning", created_at: at }], next_before: null }
                : {
                    conversations: [{ id: resultChatId, title: "Example notes", created_at: at }],
                    next_before: resultChatId,
                  },
            );
          case standingPath:
            if (request.method === "GET") return Response.json({ jobs });
            assert.equal(request.method, "POST");
            assert.equal(request.headers.get("x-carr-csrf"), "joe-test");
            changes.push(await request.json());
            jobs = [{ ...weekly, id: jobId, version: 1, last_run: completed }];
            return Response.json({ job: jobs[0] });
          case `${standingPath}/${jobId}`: {
            assert.equal(request.method, "POST");
            assert.equal(request.headers.get("x-carr-csrf"), "joe-test");
            changes.push(await request.json());
            if (changes.length === 4) {
              jobs = [
                { ...once, instruction: "Check tomorrow’s appointments", id: jobId, version: 4, last_run: completed },
              ];
              return Response.json({}, { status: 409 });
            }
            jobs = [
              changes.length === 2
                ? { ...weekly, paused: true, id: jobId, version: 2, last_run: completed }
                : { ...once, id: jobId, version: 3, last_run: completed },
            ];
            return Response.json({ job: jobs[0] });
          }
          case `${standingPath}/${jobId}/run-now`:
            assert.equal(request.method, "POST");
            assert.equal(request.headers.get("x-carr-csrf"), "joe-test");
            manualRuns.push(await request.json());
            jobs = [{ ...once, id: jobId, version: 3, last_run: queued }];
            if (manualRuns.length === 1) return Response.json({}, { status: 503 });
            return Response.json({ occurrence: queued });
          default:
            return Response.json({}, { status: 404 });
        }
      });
      const jobsSection = page.getByRole("region", { name: "Standing jobs" });
      const openOn = page.getByRole("combobox", { name: "Open on", exact: true });
      await openOn.selectOption("/calendar");
      await expect(jobsSection.getByText("No standing jobs.")).toBeVisible({ timeout: 4000 });
      await expect(page.getByRole("button", { name: "Make link code" })).toBeVisible();
      await expect(page.getByRole("heading", { name: "Notifications" })).toBeVisible();
      await jobsSection.getByRole("button", { name: "Add standing job" }).click();
      await jobsSection.getByLabel("Instruction").fill(instruction);
      await jobsSection.getByLabel("Schedule").selectOption("weekly");
      await jobsSection.getByLabel("Time (Central)").fill("09:00");
      await jobsSection.getByRole("button", { name: "Save job" }).click();
      await expect(jobsSection.getByRole("alert")).toHaveText("Choose at least one day.");
      assert.equal(changes.length, 0);
      await jobsSection.getByLabel("Monday").check();
      await jobsSection.getByLabel("Friday").check();
      await jobsSection.getByLabel("Time (Central)").fill("09:00");
      await jobsSection.getByLabel("Deliver to").selectOption("existing_chat");
      await jobsSection.getByRole("button", { name: "More chats" }).click();
      await jobsSection.getByLabel("Choose a chat").selectOption(chatId);
      await jobsSection.getByRole("button", { name: "Save job" }).click();
      await expect(jobsSection.getByText("2 missed runs skipped")).toBeVisible();
      await expect(jobsSection.getByRole("link", { name: "Open last result" })).toHaveAttribute(
        "href",
        `/doc-chats?chat=${chatId}`,
      );
      await jobsSection.getByRole("button", { name: "Pause" }).click();
      await expect(jobsSection.getByRole("button", { name: "Resume" })).toBeVisible();
      await jobsSection.getByRole("button", { name: "Edit" }).click();
      await expect(jobsSection.getByLabel("Choose a chat")).toHaveValue(chatId);
      await jobsSection.getByLabel("Schedule").selectOption("once");
      await jobsSection.getByLabel("Date (Central)").fill("2026-12-01");
      await jobsSection.getByLabel("Time (Central)").fill("10:30");
      await jobsSection.getByLabel("Deliver to").selectOption("new_chat");
      await jobsSection.getByRole("button", { name: "Save job" }).click();
      await expect(jobsSection.getByText(/Dec 1, 2026/)).toBeVisible();
      assert.deepEqual(changes, [weekly, { ...weekly, version: 1, paused: true }, { ...once, version: 2 }]);

      const runNow = jobsSection.getByRole("button", { name: "Run now" });
      await runNow.click();
      await expect(jobsSection.getByRole("status")).toContainText("Try again");
      await runNow.click();
      await expect(jobsSection.getByText(/Last run · Queued/)).toBeVisible();
      await expect(runNow).toBeDisabled();
      assert.equal(manualRuns.length, 2);
      assert.match(JSON.stringify(manualRuns[0]), /^\{"idempotency_key":"[0-9a-f-]{36}"\}$/);
      assert.deepEqual(manualRuns[0], manualRuns[1]);

      jobs = [
        {
          ...once,
          id: jobId,
          version: 3,
          last_run: { ...queued, state: "completed", finished_at: at, result_conversation_id: resultChatId },
        },
      ];
      await page.reload();
      await expect(openOn).toHaveValue("/calendar");
      await expect(runNow).toBeEnabled();
      await expect(jobsSection.getByRole("link", { name: "Open last result" })).toHaveAttribute(
        "href",
        `/doc-chats?chat=${resultChatId}`,
      );
      await jobsSection.getByRole("button", { name: "Edit" }).click();
      await jobsSection.getByLabel("Instruction").fill("Try a stale edit");
      await jobsSection.getByRole("button", { name: "Save job" }).click();
      await expect(jobsSection.getByRole("status")).toHaveText("This job changed. Open it again to edit.");
      await expect(jobsSection.getByText("Check tomorrow’s appointments")).toBeVisible();
      assert.equal(await jobsSection.evaluate((node) => node.scrollWidth <= node.clientWidth), true);
    });
  }
});

test("Assistant saves personal action choices and reads owner locks for both partners at both widths", async (t) => {
  for (const width of [1440, 390]) {
    await t.test(`${width}px`, async (t) => {
      const path = "/api/engine/doc/action-preferences";
      let actor: "joe" | "dell" = "joe";
      let joeFiling = "current_rules";
      let nextStepLocked = false;
      const writes: unknown[] = [];
      const page = await settingsFixture(
        t,
        width,
        async (request) => {
          switch (new URL(request.url).pathname) {
            case standingPath:
              return Response.json({ jobs: [] });
            case "/api/engine/doc/preferences":
              return Response.json({
                preferences: [
                  {
                    key: "draft_length",
                    label: "Draft length",
                    scope: "personal",
                    value: "standard",
                    default_value: "standard",
                    saved: false,
                    options: [{ value: "standard", label: "Standard" }],
                  },
                ],
              });
            case path:
              if (request.method === "GET") {
                return Response.json({
                  preferences: [
                    {
                      action_kind: "filing",
                      choice: actor === "joe" ? joeFiling : "current_rules",
                      locked: false,
                      fixed: false,
                    },
                    {
                      action_kind: "next_step",
                      choice: nextStepLocked ? "always_ask" : "current_rules",
                      locked: nextStepLocked,
                      fixed: false,
                    },
                    { action_kind: "send_email", choice: "always_ask", locked: false, fixed: true },
                  ],
                });
              }
              assert.equal(request.method, "POST");
              assert.equal(request.headers.get("x-carr-csrf"), `${actor}-test`);
              {
                const edit = await request.json();
                writes.push(edit);
                if (edit.action_kind === "next_step") {
                  nextStepLocked = true;
                  return Response.json({ error: "locked" }, { status: 409 });
                }
                joeFiling = edit.choice;
                return Response.json({ ok: true });
              }
            default:
              return Response.json({}, { status: 404 });
          }
        },
        () => actor,
      );
      const section = page.getByRole("region", { name: "Assistant", exact: true });
      const openOn = page.getByRole("combobox", { name: "Open on", exact: true });
      const filing = section.getByRole("combobox", { name: "Filing", exact: true });
      const nextSteps = section.getByRole("combobox", { name: "Next steps", exact: true });
      const send = section.getByRole("group", { name: "Sending email", exact: true });
      await openOn.selectOption("/deals");
      await expect(filing).toHaveValue("current_rules", { timeout: 4000 });
      await expect(nextSteps).toHaveValue("current_rules");
      await expect(send.getByText("Always ask", { exact: true })).toBeVisible();
      await expect(send.getByRole("combobox")).toHaveCount(0);
      await expect(send.getByRole("button")).toHaveCount(0);
      await expect(page.getByRole("combobox", { name: "Draft length" })).toHaveValue("standard");

      await filing.selectOption("always_ask");
      assert.equal(writes.length, 0);
      await section.getByRole("button", { name: "Save filing" }).click();
      await expect(section.getByRole("status")).toHaveText("Preference saved.");
      await page.reload();
      await expect(filing).toHaveValue("always_ask");
      await expect(openOn).toHaveValue("/deals");
      await expect(page.getByRole("region", { name: "Standing jobs" })).toBeVisible();

      await nextSteps.selectOption("always_ask");
      await section.getByRole("button", { name: "Save next steps" }).click();
      const locked = section.getByRole("group", { name: "Next steps", exact: true });
      await expect(locked.getByText("Locked by owner")).toBeVisible();
      await expect(locked.getByText("Always ask", { exact: true })).toBeVisible();
      await expect(nextSteps).toHaveCount(0);
      await expect(section.getByRole("status")).toHaveText("Couldn’t save this choice.");
      assert.deepEqual(writes, [
        { action_kind: "filing", choice: "always_ask" },
        { action_kind: "next_step", choice: "always_ask" },
      ]);

      actor = "dell";
      await page.reload();
      await expect(page.getByRole("button", { name: "Dell: account and settings" })).toBeVisible();
      await expect(filing).toHaveValue("current_rules");
      await expect(locked.getByText("Locked by owner")).toBeVisible();
      await expect(locked.getByText("Always ask", { exact: true })).toBeVisible();
      await expect(nextSteps).toHaveCount(0);
      await expect(send.getByText("Always ask", { exact: true })).toBeVisible();
      await expect(openOn).toHaveValue("/deals");
      assert.equal(await section.evaluate((node) => node.scrollWidth <= node.clientWidth), true);
    });
  }
});

test("Standing jobs confirms deletion and uses the latest version after a conflict", async (t) => {
  let version = 3;
  let deleted = false;
  const attempts: unknown[] = [];
  const page = await settingsFixture(t, 390, async (request) => {
    const { pathname } = new URL(request.url);
    if (pathname === standingPath)
      return Response.json({
        jobs: deleted
          ? []
          : [
              {
                id: jobId,
                version,
                last_run: null,
                instruction: "Check the example record",
                schedule: { kind: "weekly", weekdays: [1], time: "09:00" },
                destination: { kind: "new_chat" },
                paused: true,
              },
            ],
      });
    if (pathname === `${standingPath}/${jobId}`) {
      assert.equal(request.method, "DELETE");
      assert.equal(request.headers.get("x-carr-csrf"), "joe-test");
      attempts.push(await request.json());
      if (version === 3) {
        version++;
        return Response.json({ error: "version_conflict" }, { status: 409 });
      }
      deleted = true;
      return new Response(null, { status: 204 });
    }
    return Response.json({}, { status: 404 });
  });
  const jobs = page.getByRole("region", { name: "Standing jobs" });
  const remove = jobs.getByRole("button", { name: "Delete", exact: true });
  const confirm = jobs.getByRole("button", { name: "Delete job", exact: true });
  await remove.click({ timeout: 5000 });
  await jobs.getByRole("button", { name: "Cancel", exact: true }).click();
  assert.deepEqual(attempts, []);
  await remove.click();
  await confirm.click();
  await expect(jobs.getByRole("status")).toContainText("This job changed");
  await remove.click();
  await confirm.click();
  await expect(jobs.getByText("No standing jobs.")).toBeVisible();
  assert.deepEqual(attempts, [{ version: 3 }, { version: 4 }]);
});
