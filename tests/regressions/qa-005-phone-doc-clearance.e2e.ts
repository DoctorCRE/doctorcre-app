import { expect } from "e2e";
import { reproTest } from "./support.mjs";

const test = reproTest();
test("QA-005 the Opportunity card can be opened above the phone controls", {
  tags: ["regression"],
  requires: ["browser"],
  retries: 0,
}, async ({ app, browser, screen }) => {
  await browser.setViewport({ width: 390, height: 844 });
  await app.open("/leads");
  await expect(browser.locator("#leadBoard")).toHaveAttribute("aria-busy", "false");
  await screen.getByLabel("Board stage", { exact: true }).selectOption({ value: "opportunity" });
  const opener = screen.getByRole("button", "Dr. Demo 12", { exact: true });
  await expect(opener).toBeVisible();
  await opener.scrollIntoView();
  const unobstructed = await browser.evaluate(() => {
    const button = Array.from(document.querySelectorAll("#leadBoard .lead-open")).find(
      (candidate) => candidate.textContent.trim() === "Dr. Demo 12",
    );
    if (!button) return false;
    const { left, top, width, height } = button.getBoundingClientRect();
    // The control size follows the pointer: 44px on touch, 32px with a mouse.
    const floor = Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--touch"));
    const hit = document.elementFromPoint(left + width / 2, top + height / 2);
    return width >= floor && height >= floor && button.contains(hit);
  });
  expect(unobstructed).toBe(true);
  await opener.click();
  await expect(browser.locator("#detailTitle")).toHaveText("Dr. Demo 12");
});
