import test from 'node:test';
import assert from 'node:assert/strict';
import {chromium} from './browser-harness.mjs';
import {routeLeads} from './leads-browser-fixture.mjs';

test('Leads removed the reasons strip and its report request', async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  const reads = [];
  await routeLeads(page, {getReasons: args => { reads.push(args); return {}; }});
  await page.goto('http://localhost/leads#contactReasons');
  await page.locator('.lead-card').first().waitFor();
  assert.equal(await page.getByText('Reasons to reach out', {exact:true}).count(), 0);
  assert.equal(await page.locator('#contactReasons').count(), 0);
  assert.deepEqual(reads, []);
});
