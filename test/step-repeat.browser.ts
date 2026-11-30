import assert from "node:assert/strict";
import test from "node:test";
import { appAssetSnapshot } from "../scripts/fixture-app-assets.mjs";
import { startWorkerFixture } from "../scripts/fixture-http.mjs";
import { chromium } from "./browser-harness.mjs";
import { directoryFixture, vendorRoster } from "./fixtures/vendor-directory.synthetic.mjs";
import { detail, emptyQuietFollowUps, id, lead, workspace } from "./leads-workspace-fixture.mjs";

const dealId = "00000000-0000-4000-8000-000000000301";
const directoryId = "00000000-0000-4000-8000-000000000001";
const stepId = "00000000-0000-4000-8000-000000000302";
const successorId = "00000000-0000-4000-8000-000000000303";
const leadRow = lead(1);
const due = "2026-11-25";
const later = "2027-11-25";
const cadence = [
  ["every_week", "Every week"],
  ["every_2_weeks", "Every 2 weeks"],
  ["every_month", "Every month"],
  ["every_quarter", "Every quarter"],
  ["every_year", "Every year"],
] as const;
const assets = appAssetSnapshot();
const session = { actor: { slug: "joe" }, csrf_token: "synthetic-csrf" };

for (const [width, height] of [
  [1440, 900],
  [390, 844],
] as const)
  for (const theme of ["light", "dark"] as const)
    test(`Repeat step editors and direct Undo at ${width}x${height} in ${theme}`, async (t) => {
      const browser = await chromium.launch();
      t.after(() => browser.close());
      const page = await browser.newPage({ viewport: { width, height }, reducedMotion: "reduce" });
      page.setDefaultTimeout(5000);
      await page.clock.setFixedTime(new Date("2026-11-25T17:00:00Z"));
      await page.addInitScript(
        (theme) => localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme })),
        theme,
      );
      const assetMap = await assets;
      for (const screen of ["deals", "leads", "clients", "vendors"] as const) {
        await t.test(screen, async (t) => {
          const party = screen === "leads" ? id(101) : directoryId;
          const target = screen === "deals" ? { deal_id: dealId } : { party_id: party };
          const url =
            screen === "deals"
              ? `/deals?deal=${dealId}`
              : screen === "leads"
                ? `/leads?lead=${leadRow.id}`
                : `/${screen}?record=${directoryId}`;
          type Step = { id: string; what: string; due_on: string; repeat_cadence: string | null; change_id: number };
          let current: Step | null = null;
          let done: Step | null = null;
          let linkedCall = false;
          let change = 3;
          const writes: [string, Record<string, unknown>][] = [];
          const base = "/api/engine/next-steps";
          const exact = `${base}/${stepId}`;
          const deal = () => ({
            id: dealId,
            deal_id: dealId,
            name: "Sample Dental Lease",
            phase: "negotiating",
            owner: "joe",
            seen: 4,
            kind: "lease",
            next_deal_saves: true,
            critical_dates: [],
            vendors: [],
            correspondence: [],
            documents: [],
            email_follow_ups: [],
            activities: done
              ? [
                  {
                    id: successorId,
                    kind: "note",
                    occurred_at: "2026-11-25T17:00:00Z",
                    summary: `Next repeating step due ${later}: Call the sample office`,
                  },
                ]
              : [],
            next_actions: [current && { ...current, status: "open" }, done && { ...done, status: "done" }].flatMap(
              (step) =>
                step
                  ? [{ ...step, description: step.what, owner: "joe", ...(linkedCall && { set_from: "call" }) }]
                  : [],
            ),
          });
          const engine = async (request: Request) => {
            const path = new URL(request.url).pathname;
            if (path === "/auth/session") return Response.json(session);
            if (path.startsWith(base) && request.method === "POST") {
              const { idempotency_key: key, ...fields } = await request.json();
              assert.match(key, /^[a-f0-9-]{36}$/i);
              writes.push([path, fields]);
              if (path === `${exact}/end` && current) {
                done = { ...current, change_id: ++change };
                current = { ...current, id: successorId, due_on: later, change_id: ++change };
                return Response.json({
                  next_step_id: stepId,
                  status: "done",
                  change_id: done.change_id,
                  successor: { next_step_id: successorId, due_on: later, activity_id: successorId },
                });
              }
              if (path === `${exact}/reopen` && done) {
                current = { ...done, change_id: ++change };
                done = null;
                return Response.json({ next_step_id: stepId, status: "open" });
              }
              if (path === base || path === `${exact}/changes`) {
                current = {
                  id: stepId,
                  what: fields.what ?? current?.what,
                  due_on: fields.due_on ?? current?.due_on,
                  repeat_cadence: fields.repeat_cadence,
                  change_id: ++change,
                };
                return Response.json({ next_step_id: stepId, change_id: current.change_id });
              }
            }
            if (path === "/api/engine/deals")
              return Response.json({ schema_version: "local-deals-board.v2", actor: "joe", deals: [deal()] });
            if (path === `/api/engine/deals/${dealId}`) return Response.json(deal());
            if (path === "/api/engine/leads") return Response.json({ ...workspace(), detail: detail(leadRow) });
            if (path === "/api/engine/quiet-follow-ups") return Response.json(emptyQuietFollowUps());
            if (path === "/api/engine/home/inbox")
              return Response.json({
                ok: true,
                schema_version: "home-inbox.v5",
                truncated: false,
                limit: 1000,
                working_collapsed: true,
                items: current
                  ? [
                      {
                        item_id: `next_action:${current.id}`,
                        source_type: "next_action",
                        source_state: "needs_attention",
                        ...(screen === "vendors" && current.repeat_cadence === "every_week"
                          ? {
                              open_url: `/deals?deal=${dealId}&focus=next-step&step=${id(80)}`,
                              action_id: id(80),
                              covers: [{ action_id: id(80) }, { action_id: current.id }],
                            }
                          : {
                              open_url: `/relationships?node=party:${party}&step=${current.id}`,
                              action_id: current.id,
                            }),
                        action_version: current.change_id,
                      },
                    ]
                  : [],
              });
            if (path === "/api/engine/relationships")
              return Response.json({
                focused_step:
                  current && new URL(request.url).searchParams.get("step") === current.id
                    ? { ...current, party_id: party, status: "open" }
                    : null,
              });
            return Response.json({ error: "not_found" }, { status: 404 });
          };
          const server = await startWorkerFixture({
            assets: assetMap,
            env: {
              PARTNER_SIGN_IN: "engine",
              WORKSPACE_COMMAND_CENTER_READ_ENABLED: "true",
              GIT_SHA: "0".repeat(40),
              ENGINE_ROUTING: { get: async () => "on" },
              PARTNER_APP: { fetch: engine },
            },
          });
          t.after(() => server.close());
          await page.route("**/*", (route) =>
            route.request().url().startsWith(server.origin) ? route.continue() : route.abort(),
          );
          if (screen === "clients" || screen === "vendors") {
            const now = Date.parse("2026-11-25T17:00:00Z");
            const roster = vendorRoster();
            await page.route("**/api/v1/business/**", (route) =>
              route.fulfill({ json: directoryFixture(route.request().url(), { now, roster }) }),
            );
          }
          const failed: string[] = [];
          const watchResponse = (response: import("playwright").Response) => {
            if (response.status() >= 400) failed.push(`${response.status()} ${new URL(response.url()).pathname}`);
          };
          page.on("response", watchResponse);
          const recordUrl = `${server.origin}${url}&mode=live`;
          try {
            const navigation = await page.goto(recordUrl);
            assert.equal(navigation?.status(), 200);
            const panel =
              screen === "deals"
                ? page.getByRole("region", { name: "Next steps", exact: true })
                : page.locator(screen === "leads" ? "#leadDetail" : "#recordPanel");
            if (screen === "leads") await panel.getByRole("heading", { name: "Dr. Example 1" }).waitFor();
            if (screen === "clients" || screen === "vendors")
              await panel
                .getByRole("heading", { name: screen === "clients" ? "Demo Practice 01" : "Demo Partner 01" })
                .waitFor();
            await panel.getByText("Add step", { exact: true }).click();
            const repeat = panel.getByLabel("Repeat", { exact: true });
            assert.deepEqual(await repeat.locator("option").allTextContents(), [
              "Does not repeat",
              ...cadence.map(([, label]) => label),
            ]);
            assert.equal(await page.locator("html").getAttribute("data-theme"), theme);
            await panel.getByLabel("Your next step", { exact: true }).fill("Call the sample office");
            await repeat.selectOption("every_week");
            await panel.getByRole("button", { name: "Save next step" }).click();
            await panel.getByText("Choose a due date for a repeating step.").waitFor();
            assert.equal(writes.length, 0);
            await panel.getByLabel("Next date", { exact: true }).fill(due);
            await panel.getByRole("button", { name: "Save next step" }).click();
            for (const [index, [value, label]] of cadence.entries()) {
              if (index > 0) {
                await panel.getByText("Edit step", { exact: true }).click();
                assert.equal(await repeat.inputValue(), cadence[index - 1]?.[0]);
                await repeat.selectOption(value);
                await panel.getByRole("button", { name: "Save next step" }).click();
              }
              await panel.getByText(`Repeats · ${label}`, { exact: true }).waitFor();
              const box = await panel.getByText(`Repeats · ${label}`, { exact: true }).boundingBox();
              assert.ok(box && box.x >= 0 && box.x + box.width <= width);
              const [path, payload] = writes[index] ?? [];
              assert.equal(path, index === 0 ? base : `${exact}/changes`);
              assert.equal(payload?.repeat_cadence, value);
              if (index === 0) {
                assert.equal(payload?.what, "Call the sample office");
                assert.equal(payload?.due_on, due);
                assert.equal(payload?.[screen === "deals" ? "deal_id" : "party_id"], Object.values(target)[0]);
              } else assert.equal(payload?.seen_change_id, 3 + index);
            }

            await page.goto(recordUrl);
            await panel.getByText("Repeats · Every year", { exact: true }).waitFor();
            await panel.getByRole("button", { name: "Done", exact: true }).click();
            await panel.getByText("Repeats · Every year", { exact: true }).waitFor();
            await panel.locator(`time[datetime="${later}"]`).waitFor();
            assert.deepEqual(writes.at(-1), [`${exact}/end`, { resolution: "done", base_version: 8 }]);
            if (screen === "deals") {
              await page.getByRole("tab", { name: "Activity", exact: true }).click();
              const note = page
                .getByRole("tabpanel", { name: "Activity" })
                .getByText(`Next repeating step due ${later}: Call the sample office`, { exact: true });
              await note.waitFor();
              assert.equal(await note.count(), 1);
              await page.getByRole("tab", { name: "Overview", exact: true }).click();
            }
            await page.getByRole("button", { name: "Undo", exact: true }).click();
            await panel.locator(`time[datetime="${due}"]`).waitFor();
            assert.deepEqual(writes.at(-1), [`${exact}/reopen`, { base_version: 9 }]);
            await panel.getByText("Edit step", { exact: true }).click();
            await repeat.selectOption("");
            await panel.getByRole("button", { name: "Save next step" }).click();
            await panel.getByText("Repeats · Every year", { exact: true }).waitFor({ state: "hidden" });
            assert.equal(writes.at(-1)?.[1].repeat_cadence, null);
            if (screen === "deals") {
              linkedCall = true;
              await page.goto(recordUrl);
              await panel.getByText("Edit step", { exact: true }).click();
              assert.equal(await repeat.isVisible(), false);
            }
          } catch (error) {
            throw new Error(
              `${(await page.locator("body").textContent())?.trim().slice(0, 1000)}\n${failed.join("\n")}`,
              {
                cause: error,
              },
            );
          } finally {
            page.off("response", watchResponse);
            await page.unrouteAll({ behavior: "wait" });
          }
        });
      }
    });
