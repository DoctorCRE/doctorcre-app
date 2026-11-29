// Journey 2, file a call and see the deal update (WR629). The call is filed
// through the real Call Mode path into the real record layer; nothing the app
// reads here is stubbed.
import { expect, type FiledCall, test } from "./harness.ts";

test.describe.configure({ mode: "serial" });

const BAYSIDE = "Synthetic Bayside Dental Relocation";

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-10-27T15:00:00Z"));
});

// The companion's capture and post-call logs travel with any failure.
async function filed(call: FiledCall) {
  await test.info().attach("call-mode logs", { body: call.logs(), contentType: "text/plain" });
  return call;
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
  await filed(await carr.fileCall());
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
