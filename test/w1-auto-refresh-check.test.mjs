import test from 'node:test';
import assert from 'node:assert/strict';
import { mountAutoRefresh, mountLiveRefresh, updatedLabel } from '../js/auto-refresh.mjs';
import { readFile } from 'node:fs/promises';
import { createLiveClient } from '../js/live-client.js';

function clock() {
 const document=new EventTarget();document.visibilityState='visible';
 const window=new EventTarget(),pending=new Map();let next=0,time=0;
 window.setTimeout=(fn,ms)=>{pending.set(++next,{fn,at:time+ms});return next};
 window.clearTimeout=id=>pending.delete(id);
 return {document,window,now:()=>time,
  tick(){const at=Math.min(...[...pending.values()].map(job=>job.at));if(!Number.isFinite(at))return;time=at;for(const [id,job]of [...pending])if(job.at<=time){pending.delete(id);job.fn();}},
  get count(){return pending.size},get delays(){return [...pending.values()].map(job=>job.at-time)},
  hide(){document.visibilityState='hidden';document.dispatchEvent(new Event('visibilitychange'))},
  show(){document.visibilityState='visible';document.dispatchEvent(new Event('visibilitychange'))}};
}
const settle = async () => { for (let i = 0; i < 30; ++i) await Promise.resolve(); };

test('polling preserves detail; resume and reconnect invalidate before reading', async () => {
  const c=clock();let polls=0,resumes=0;
  const handle=mountAutoRefresh({...c,onResume:()=>{resumes++;},refresh:()=>{polls++;}});
  c.tick();await settle();assert.equal(polls,1);assert.equal(resumes,0);
  c.hide();c.show();await settle();assert.equal(polls,2);assert.equal(resumes,1);
  c.window.dispatchEvent(new Event('online'));await settle();assert.equal(polls,3);assert.equal(resumes,2);
  handle.dispose();c.window.dispatchEvent(new Event('online'));await settle();assert.equal(resumes,2);
});
test('resume invalidation cancels a hanging read and starts a fresh authorized read', async () => {
  const c=clock();let firstSignal,resumes=0,reads=0;
  const handle=mountAutoRefresh({...c,onResume:()=>{resumes++;},refresh:({signal})=>{reads++;if(reads===1){firstSignal=signal;return new Promise(()=>{});}}});
  c.tick();await settle();c.hide();c.show();await settle();await settle();
  assert.equal(firstSignal.aborted,true);assert.equal(reads,1);
  c.tick();await settle();assert.equal(resumes,1);assert.equal(reads,2);handle.dispose();
});

test('background refresh recovers after failure, does not overlap, sleeps hidden and disposes', async () => {
  const c = clock(); let reads = 0, release;
  const refresh = mountAutoRefresh({ ...c, refresh: () => { reads++; if (reads === 1) throw Error('synthetic outage'); return new Promise(resolve => { release = resolve; }); } });
  assert.equal(reads, 0); assert.equal(c.count, 1);
  c.tick(); await settle(); assert.equal(reads, 1); assert.equal(c.count, 1);
  c.tick(); await settle(); assert.equal(reads, 2);
  const same = refresh.refresh(); c.window.dispatchEvent(new Event('online')); await settle(); assert.equal(reads, 2);
  release(); await same; await settle(); assert.equal(c.count, 1);
  c.hide(); assert.equal(c.count, 0); c.tick(); assert.equal(reads, 2);
  c.show(); await settle(); assert.equal(reads, 3); release(); await settle();
  refresh.dispose(); assert.equal(c.count, 0); c.window.dispatchEvent(new Event('online')); c.hide(); c.show(); await settle(); assert.equal(reads, 3);
});
test('live notices coalesce behind a fallback read and unload cancels an outstanding read', async () => {
  const { document, window } = clock();
  document.defaultView = window;
  const reads = [];
  let notify, unsubscribed = false;
  const live = mountLiveRefresh({
    document, keys: ['calendar'],
    subscribe(_document, _keys, read) {
      notify = read;
      return () => { unsubscribed = true; };
    },
    refresh({ signal }) {
      const { promise, resolve } = Promise.withResolvers();
      reads.push({ signal, resolve });
      return promise;
    },
  });

  const first = live.refresh();
  await settle();
  void notify();
  void notify();
  await settle();
  assert.equal(reads.length, 1);
  reads[0].resolve();
  await first;
  await settle();
  assert.equal(reads.length, 2);

  const fallback = live.refresh();
  await settle();
  assert.equal(reads.length, 2);

  live.invalidate();
  assert.equal(reads[1].signal.aborted, true);
  const replacement = live.refresh();
  assert.equal(reads.length, 3);
  reads[1].resolve();
  await settle();
  void notify();
  await settle();
  assert.equal(reads.length, 3, 'a late canceled read cannot release the current read');
  window.dispatchEvent(Object.assign(new Event('pagehide'), { persisted: true }));
  assert.equal(unsubscribed, false);
  window.dispatchEvent(new Event('pagehide'));
  assert.equal(unsubscribed, true);
  assert.equal(reads[2].signal.aborted, true);
  reads[2].resolve();
  await Promise.all([fallback, replacement]);
  assert.equal(reads.length, 3);
});
test('read eligibility preserves a draft while polling resumes after the draft closes', async () => {
  const c = clock(); let draft = true, reads = 0;
  const handle = mountAutoRefresh({ ...c, shouldRefresh: () => !draft, refresh: () => { reads++; } });
  c.tick(); await settle(); assert.equal(reads, 0); assert.equal(c.count, 1);
  draft = false; c.tick(); await settle(); assert.equal(reads, 1); handle.dispose();
});
test('PR119 finding 8: a never-settling callback expires, cancels and lets recovery run', async () => {
 const c=clock();let reads=0,firstSignal;
 const handle=mountAutoRefresh({...c,timeoutMs:10,refresh:({signal}={})=>{reads++;if(reads===1){firstSignal=signal;return new Promise(()=>{});}}});
 c.tick();await settle();assert.equal(reads,1);
 c.tick();await settle();assert.equal(firstSignal?.aborted,true);
 c.window.dispatchEvent(new Event('online'));await settle();assert.equal(reads,1);c.tick();await settle();assert.equal(reads,2);handle.dispose();
});
for (const phase of ['request','body']) test('PR119 finding 8: ordinary MCP '+phase+' hangs are bounded and cancelled',async()=>{
 let signal;
 const client=createLiveClient({readTimeoutMs:10,fetchImpl:async(_path,init)=>{signal=init.signal;if(phase==='request')return new Promise(()=>{});return {ok:true,json:()=>new Promise(()=>{})};}});
 let timer;
 const guard=new Promise((_,reject)=>timer=setTimeout(()=>reject(Error('read did not settle')),100));
 try { await assert.rejects(Promise.race([client.morningBrief(),guard]),/timed out/i);assert.equal(signal?.aborted,true); }
 finally{clearTimeout(timer);}
});
test('HTTP client read has a deadline',async()=>{
 let signal;const options={readTimeoutMs:10,fetchImpl:async(_path,init)=>{signal=init.signal;return new Promise(()=>{});}};
 const client=createLiveClient(options);
 let timer;const guard=new Promise((_,reject)=>timer=setTimeout(()=>reject(Error('read did not settle')),100));
 try{await assert.rejects(Promise.race([client.commandCenter(),guard]),/timed out/i);assert.equal(signal?.aborted,true);}finally{clearTimeout(timer);}
});
test('update timestamps use a human clock and missing clocks never look current', () => {
  assert.match(updatedLabel('2026-10-01T15:00:00Z'), /^Updated \d{1,2}:\d{2} (AM|PM)$/);
  assert.equal(updatedLabel(undefined), 'Updating…');
  assert.equal(updatedLabel(null), 'Updating…');
  assert.equal(updatedLabel('invalid'), 'Updating…');
});
for(const method of ['readDocConversation','listDocConversations'])test('PR119 finding 8: aggregate cancellation reaches '+method+' transport',async()=>{
 let transportSignal;
 const client=createLiveClient({readTimeoutMs:10,fetchImpl:async(_path,init)=>{transportSignal=init.signal;return new Promise(()=>{});}});
 const controller=new AbortController();
 const pending=client[method]({}, {signal:controller.signal});
 const rejected=assert.rejects(pending,/timed out|cancelled/i);
 controller.abort();
 assert.equal(transportSignal.aborted,true,'caller abort reaches the underlying MCP request');
 await rejected;
});
test('every data surface mounts background refresh or the existing board coordinator', async () => {
  for (const name of ['workspace-business','leads-workspace-app','calendar','notifications','conversations','charts','search','status']) {
    assert.match(await readFile(new URL(`../js/${name}.js`, import.meta.url), 'utf8'), /mountAutoRefresh\(/, name);
  }
  assert.match(await readFile(new URL('../tours/app.js', import.meta.url), 'utf8'), /mountAutoRefresh\(/);
  assert.match(await readFile(new URL('../js/app.js', import.meta.url), 'utf8'), /refreshBoard/);
});

test('R1 resume invalidation fires before a coalesced in-flight read and never for polling',async()=>{
 const c=clock();let release,invalidated=0;
 const handle=mountAutoRefresh({...c,onResume:()=>{invalidated++;},refresh:()=>new Promise(resolve=>{release=resolve;})});
 handle.refresh();await settle();assert.equal(invalidated,0);c.hide();c.show();await settle();assert.equal(invalidated,1);
 release();await settle();c.tick();await settle();assert.equal(invalidated,1);release();await settle();handle.dispose();
});
test('failed reads use capped exponential backoff before recovering', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const document = new EventTarget(); document.visibilityState = 'visible';
  const window = new EventTarget();
  window.setTimeout = setTimeout; window.clearTimeout = clearTimeout;
  let reads = 0;
  const handle = mountAutoRefresh({ document, window, intervalMs: 1_000, refresh: () => {
    reads++;
    if (reads <= 3) throw Error('synthetic outage');
  } });
  t.after(() => handle.dispose());
  t.mock.timers.tick(60_000); await settle();
  assert.equal(reads, 1);
  for (const [expected, delay] of [[2, 120_000], [3, 240_000], [4, 480_000], [5, 60_000]]) {
    t.mock.timers.tick(delay - 1); await settle();
    assert.equal(reads, expected - 1, 'no background read before its backoff delay');
    t.mock.timers.tick(1); await settle();
    assert.equal(reads, expected, 'background reads recover after the backoff delay');
  }
});
test('a hanging read without a resume invalidation waits for its deadline and failure backoff', async () => {
 const c=clock();let reads=0;
 const handle=mountAutoRefresh({...c,timeoutMs:5000,refresh:()=>{if(++reads===1)return new Promise(()=>{});throw Error('synthetic outage')}});
 c.tick();await settle();c.hide();c.show();await settle();assert.equal(reads,1);
 c.tick();await settle();assert.equal(reads,1);assert.deepEqual(c.delays,[120_000]);
 c.tick();await settle();assert.equal(reads,2);assert.deepEqual(c.delays,[240_000]);handle.dispose();
});
