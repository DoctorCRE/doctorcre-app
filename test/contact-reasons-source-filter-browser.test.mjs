import test from 'node:test';
import assert from 'node:assert/strict';
import {componentDocument, chromium} from './browser-harness.mjs';
import {routeLeads} from './leads-browser-fixture.mjs';
import {exerciseSourceFilter} from '../scripts/prove-contact-reasons-source-filter.mjs';

for(const width of [390,1280]) for(const theme of ['light','dark']) test(`source filter lifecycle ${width}px ${theme}`,async t=>{
  const browser=await chromium.launch();t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width,height:1000},colorScheme:theme});
  await routeLeads(page);
  await componentDocument(page,'http://localhost',{owner:'source filter'});
  const assertions=await exerciseSourceFilter(page,'http://localhost/js/contact-reasons.mjs');
  assert.equal(assertions.length,9);
});
