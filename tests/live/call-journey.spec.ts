// Journey 2, file a call and see the deal update (WR629). The call is filed
// through the real Call Mode path into the real record layer; nothing the app
// reads here is stubbed.
import assert from "node:assert/strict";
import type { Page } from "@playwright/test";
import { expect, type FiledCall, test } from "./harness.ts";

test.describe.configure({ mode: "serial" });

const BAYSIDE = "Synthetic Bayside Dental Relocation";
let guideCall: FiledCall | undefined;

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-10-27T15:00:00Z"));
});

// The companion's capture and post-call logs travel with any failure.
async function filed(call: FiledCall) {
  await test.info().attach("call-mode logs", { body: call.logs(), contentType: "text/plain" });
  return call;
}

async function openCallMode(page: Page) {
  await page.getByRole("button", { name: /account and settings/i }).click();
  await page.getByRole("button", { name: "Check call recorder status" }).click();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Call mode", exact: true }).click();
  return page.getByRole("dialog", { name: "Call Mode" }).getByRole("region", { name: "Review this call" });
}

test("Call Mode reports a failed filing", async ({ signedIn: page, carr, companion }) => {
  await companion(await filed(await carr.fileCall({ distiller: "failing" })));
  await page.goto("/?mode=live");
  await page.getByRole("button", { name: /account and settings/i }).click();
  await expect(page.locator("#callModeAvailability")).toHaveText("Call recorder not connected");
  await expect(page.locator("#callModeAvailability")).toBeVisible();
  await page.getByRole("button", { name: "Check call recorder status" }).click();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Call mode" }).click();
  const status = page.locator("#postCallStatus");
  await expect(status).toContainText("The post-call report needs attention.");
  await expect(status).toContainText("Local processing stopped: local post-call distiller failed");
});

test("a filed call updates the deal and its activity", async ({ signedIn: page, carr }) => {
  guideCall = await filed(await carr.fileCall());
  await page.goto(`/deals?deal=${carr.deals[BAYSIDE]}&mode=live`);
  const fact = (term: string) =>
    page
      .locator("#workspaceFacts div")
      .filter({ has: page.locator("dt", { hasText: term }) })
      .locator("dd");
  await expect(fact("Phase")).toHaveText("Negotiating");
  await expect(
    page.locator(".deal-current-action").getByRole("button", { name: "Send the lease draft", exact: true }),
  ).toBeVisible();
  await page.getByRole("tab", { name: "Activity" }).click();
  const activity = page.locator("#workspace-activity");
  await expect(activity).toContainText("patch deal field · phase → Negotiation");
  await expect(activity).toContainText("set next step · next_step → Send the lease draft to the landlord");
});

test("the filed action follows its due date in Chicago on any runner date", async ({ signedIn: page, carr }) => {
  const today = new Date();
  const chicagoDay = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago" }).format(today);
  const cases = [
    { name: "before the due date", at: new Date("2026-11-05T18:00:00Z"), label: "Next action" },
    { name: "on the due date", at: new Date("2026-11-06T18:00:00Z"), label: "Next action" },
    { name: "after the due date", at: new Date("2026-11-07T18:00:00Z"), label: "Overdue action" },
    { name: "the runner date", at: today, label: chicagoDay > "2026-11-06" ? "Overdue action" : "Next action" },
  ];
  for (const { name, at, label } of cases) {
    await test.step(`${name} (${at.toISOString()})`, async () => {
      await page.clock.setFixedTime(at);
      await page.goto(`/deals?deal=${carr.deals[BAYSIDE]}&mode=live`);
      await expect(page.locator(".deal-current-action")).toHaveText(
        `${label}: Send the lease draft · Due Fri, Nov 6, 2026`,
      );
    });
  }
});

test("Call Mode keeps the pending item when a filed call is reopened", async ({ signedIn: page, companion }) => {
  assert.ok(guideCall, "The filed-call journey must run first");
  await companion(guideCall);
  await page.goto("/?mode=live");
  const guide = await openCallMode(page);
  await expect(guide.getByRole("heading", { name: BAYSIDE, exact: true })).toBeVisible();
  await expect(guide.getByText("Before", { exact: true })).toBeVisible();
  await expect(guide.getByText("From this call", { exact: true })).toBeVisible();
  await expect(guide.locator("blockquote")).toContainText("Bayside moves to negotiation");
  const complete = guide.getByRole("button", { name: "Complete call review" });
  await expect(complete).toBeDisabled();

  const reviewed = guide.getByRole("button", { name: "Reviewed", exact: true });
  await reviewed.click();
  await guide.getByRole("button", { name: "Back", exact: true }).click();
  await expect(reviewed).toBeDisabled();
  await guide.getByRole("button", { name: "Next", exact: true }).click();
  await reviewed.click();
  await expect(guide.getByText("Needs your decision", { exact: true })).toBeVisible();
  const proposal = await guide.locator("dd").last().textContent();
  assert.ok(proposal);
  await page.getByRole("button", { name: "Close Call Mode", exact: true }).click();
  await expect(guide).toBeHidden();
  await page.getByRole("button", { name: "Call mode", exact: true }).click();
  await expect(guide.getByText("Needs your decision", { exact: true })).toBeVisible();
  await expect(guide.locator("dd").last()).toHaveText(proposal);

  await guide.getByRole("button", { name: "Approve or fix this item" }).click();
  const decision = guide.getByRole("region", { name: "Decide this item" });
  await expect(decision).toContainText("Email proposals create drafts only.");
  await expect(complete).toBeDisabled();
  await decision.getByRole("button", { name: "Approve item", exact: true }).click();
  await expect(guide.getByText("No longer pending", { exact: true })).toBeVisible();
  await expect(guide.locator("dd").last()).toHaveText(proposal);
  await expect(complete).toBeDisabled();
});

test("Call Mode completes a filed call after its pending proposals are resolved", async ({
  signedIn: page,
  carr,
  companion,
}) => {
  assert.ok(guideCall, "The filed-call journey must run first");
  await companion(guideCall);
  const outcomes = await carr.mcp("read-call-outcomes");
  assert.ok(outcomes && typeof outcomes === "object" && "calls" in outcomes && Array.isArray(outcomes.calls));
  assert.equal(outcomes.calls.length, 1);
  const call: unknown = outcomes.calls[0];
  assert.ok(call && typeof call === "object" && "open_cards" in call && Array.isArray(call.open_cards));
  const cards: unknown[] = call.open_cards;
  assert.ok(cards.length > 0);
  for (const item of cards) {
    assert.ok(item && typeof item === "object" && "resolver" in item && typeof item.resolver === "string");
    assert.ok("candidate_id" in item && typeof item.candidate_id === "string");
    await carr.mcp(item.resolver, { candidate_id: item.candidate_id, accept: false });
  }

  await page.goto("/?mode=live");
  const guide = await openCallMode(page);
  const progress = guide.getByRole("progressbar", { name: "Call review progress" });
  await expect(progress).toBeVisible();
  const count = Number(await progress.getAttribute("max"));
  for (let index = 0; index < count; index++) {
    await guide.getByRole("button", { name: "Reviewed", exact: true }).click();
  }
  const complete = guide.getByRole("button", { name: "Complete call review" });
  await expect(complete).toBeEnabled();
  await complete.click();
  await expect(guide.getByText("Call review complete.", { exact: true })).toBeVisible();

  await page.reload();
  const reopened = await openCallMode(page);
  await expect(reopened.getByText("No call items to review.", { exact: true })).toBeVisible();
});
