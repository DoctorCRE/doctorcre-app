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

async function settingsFixture(t: TestContext, width: number, respond: (request: Request) => Promise<Response>) {
  const server = await startWorkerFixture({
    assets: await appAssetSnapshot(),
    env: {
      PARTNER_SIGN_IN: "engine",
      WORKSPACE_COMMAND_CENTER_READ_ENABLED: "true",
      PARTNER_APP: {
        async fetch(request: Request) {
          if (new URL(request.url).pathname === "/auth/session") {
            return Response.json({ actor: { slug: "joe" }, csrf_token: "joe-test" });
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
