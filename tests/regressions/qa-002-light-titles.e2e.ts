import { expect } from 'e2e';
import { reproTest, textContrast } from './support.mjs';

const test = reproTest();
test('QA-002 light Home reminder titles have readable contrast', { tags: ['regression'], requires: ['browser'], retries: 0 }, async ({ app, browser, screen }) => {
  await app.open('/');
  const title = '.home-slice [data-inbox-row] h3 a';
  await expect(browser.locator(title).first()).toBeVisible();
  await screen.getByRole('button', /account and settings/i).tap();
  const theme = browser.locator('[data-pref="theme"]');
  if (await theme.getAttribute('aria-pressed') === 'true') await theme.tap();
  await expect(browser.locator('[data-pref="theme"]')).toHaveAttribute('aria-pressed', 'false');
  await browser.keyboard.press('Escape');
  const reminder = await textContrast(browser, title);
  expect(reminder.ratio, JSON.stringify(reminder)).toBeGreaterThanOrEqual(4.5);
});
