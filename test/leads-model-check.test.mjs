import { ensureBrowserAssets } from './browser-assets.ts';
await ensureBrowserAssets();
import test from 'node:test';
import assert from 'node:assert/strict';
import { BOARD_STAGES,FILTER_STAGES,eligibleLead,leadTitle,visibleLeads,marketCounts,stageReview,undoReview } from '../js/leads-model.js';
import {marketFeatures,marketLocation} from '../js/leads-territory-map.js';
import {lead,leads,detail,workspace,id,emptyQuietFollowUps} from './leads-workspace-fixture.mjs';
import { readFile } from 'node:fs/promises';
import { JSDOM } from 'jsdom';
import { validateLeadWorkspace } from '../js/leads-client.js';
const { mountLeadsWorkspace } = await import('../js/leads-workspace-app.js');
const projectMarkets = (rows, places) => marketFeatures(marketCounts(rows, {}, row => marketLocation(row, places)));
test('six stages, filter-only archive, exact lifecycle exclusions, suppression everywhere',()=>{
 assert.deepEqual(BOARD_STAGES.map(x=>x[1]),['New','Qualified','Outreach Active','Engaged','Nurture','Opportunity']);
 assert.equal(FILTER_STAGES.length,7);
 for(const flag of ['suppressed','merged_into','deleted_at','client_id','linked_client','is_client','is_past_client','is_deal','deal_id']) assert.equal(eligibleLead(lead(1,{[flag]:true})),false,flag);
 assert.equal(visibleLeads(leads).length,14);assert.equal(visibleLeads(leads,{stage:'archived'}).length,1);assert.equal(visibleLeads(leads,{stage:'do_not_contact'}).length,0);
 assert.equal(visibleLeads([lead(1,{stage:'closed_lost'})])[0].id,lead(1).id);
 assert.equal(visibleLeads([lead(1,{stage:'closed_won'})]).length,0);
 assert.equal(eligibleLead(lead(1,{possible_clients:[{name:'Example'}]})),true);
});
test('All markets shows leads with a market and without one, as the engine sends them',()=>{
 const board=validateLeadWorkspace({...workspace(),leads:[lead(1,{market:{id:'example-market',name:'Example Market'}}),lead(2,{market:null,city:null,state:null})]});
 assert.equal(board.leads.length,2);
 assert.equal(visibleLeads(board.leads).length,2);
 assert.deepEqual(marketCounts(board.leads).map(g=>[g.key,g.count]).sort(),[['Example Market',1],['Leads without a market',1]]);
});
test('leads dropped by the client read and by the app read are counted together',()=>{
 const parseTiming=value=>{if(value==='bad')throw Object.assign(new Error('timing'),{code:'invalid_projection'})};
 const raw={...workspace(),leads:[lead(1),lead(2,{market:'x'}),lead(3,{opportunity_timing:'bad'})]};
 const afterClient=validateLeadWorkspace(raw);
 assert.equal(afterClient.left_out,1);
 assert.equal(validateLeadWorkspace(afterClient,parseTiming).left_out,2);
});
test('title priority and smart titles discard referral decorations',()=>{
 assert.equal(leadTitle(lead(1,{doctor_name:'Dr. Example (via referral)',practice_name:'Practice'})),'Dr. Example');
 assert.equal(leadTitle({practice_name:'Example Practice',entity_name:'Entity'}),'Example Practice');
 assert.equal(leadTitle({entity_name:'Example Entity'}),'Example Entity');
 assert.equal(leadTitle({specialty:'Dental',city:'Gulf Breeze'}),'Dental startup in Gulf Breeze');
});
test('a name stored in all capitals reads in title case; mixed case reads as stored', () => {
 for (const [stored, shown] of [
  ['ACME CARE PARTNERS LLC', 'Acme Care Partners LLC'],
  ['SAMPLE SMILES DDS, PLLC', 'Sample Smiles DDS, PLLC'],
  ['JANE EXAMPLE MD', 'Jane Example MD'],
  ['EXAMPLE FAMILY DENTISTRY, P.C.', 'Example Family Dentistry, P.C.'],
  ['US DENTAL CARE OF EXAMPLE', 'US Dental Care of Example'],
  ['THE EXAMPLE CENTER FOR SMILES', 'The Example Center for Smiles'],
  ['MCDONALD FAMILY DENTAL', 'McDonald Family Dental'],
  ['MCKAY-O\'BRIEN DDS', 'McKay-O\'Brien DDS'],
  ['MACDONALD ORTHODONTICS', 'MacDonald Orthodontics'],
  ['MACHADO PEDIATRICS', 'Machado Pediatrics'],
  ['O\'NEIL AND D\'ANGELO', 'O\'Neil and D\'Angelo'],
  ['SMITH\'S SMILES', 'Smith\'s Smiles'],
  ['ÉCOLE DENTAIRE ÅSE', 'École Dentaire Åse'],
  ['J EXAMPLE III', 'J Example III'],
  ['Example McKay Dental', 'Example McKay Dental'],
  ['ACME dental', 'ACME dental'],
 ]) assert.equal(leadTitle({ doctor_name: stored }), shown, stored);
});
test('Leads search finds the displayed name and the original stored name', () => {
 const row = lead(1, { doctor_name: 'Example (V-SUP-901) Clinic' });
 for (const search of ['Example Clinic', 'Example (V-SUP-901) Clinic']) {
  assert.deepEqual(visibleLeads([row], { search }), [row], search);
 }
});
test('filters and market counts share exact eligibility; archive never adds to active figures',()=>{
 assert.equal(visibleLeads(leads,{market:'Mobile, AL'}).length,1);
 assert.equal(visibleLeads(leads,{search:'gulf'}).length,1);
 assert.equal(visibleLeads(leads,{owner:'example-partner'}).length,1);
 assert.equal(marketCounts(leads).reduce((n,g)=>n+g.count,0),14);
 assert.deepEqual(marketCounts(leads,{stage:'archived'}).map(g=>[g.key,g.count]),[['Pensacola, FL',1]]);
 assert.deepEqual(marketCounts(leads,{market:'Mobile, AL'}).map(g=>[g.key,g.count]),[['Mobile, AL',1]]);
 const features=projectMarkets([lead(1,{city:'Mobile',state:'AL'}),lead(2,{city:'Mobile',state:'AL'}),lead(3,{city:'Atlantis'})], [{name:'Mobile',state:'AL',id:'1',position:[-88,30]}]);
 assert.equal(features.features.length,1);assert.equal(features.features[0].properties.count,2);
});
test('Doc evidence checks mail and calendar before asking only unanswered questions; excludes future entries',()=>{
 const d=detail(lead(1)); const r=stageReview(d,'engaged',Date.parse('2026-10-01T16:00:00Z'));
 assert.equal(r.question,null);assert.equal(r.evidence.length,2);assert.equal(r.reason,'Reply received');
 assert.match(stageReview(d,'qualified').question,/qualified/);
 assert.match(stageReview(d,'archived').question,/ended/);
 assert.equal(stageReview(d,'engaged',Date.parse('2026-09-01')).evidence.length,0);
});
for (const connected of [false, null, true]) test(`Engaged call evidence requires connected=true: ${connected}`, () => {
 const call = { id: '30000000-0000-0000-0000-000000000700', kind: 'call', connected,
  occurred_at: '2026-10-01T10:00:00Z', summary: 'Synthetic call outcome' };
 const review = stageReview({ correspondence: [call] }, 'engaged', Date.parse('2026-10-01T16:00:00Z'));
 assert.deepEqual(review.evidence, connected === true ? [call] : []);
 assert.equal(review.question, connected === true ? null : 'What contact has taken place?');
 assert.equal(review.reason, connected === true ? 'Call completed' : null);
});
test('Undo review carries the human quote alongside the exact automatic event and prior stage', () => {
 const row = leads.find(row => row.stage === 'engaged');
 const quote = 'Synthetic reply was attributed to the wrong lead';
 assert.deepEqual(undoReview(row, quote).stage_review, {
  reason: 'Undo automatic stage move', evidence_ids: [], undo_event_id: row.last_stage_move.event_id, human_quote: quote,
 });
});
test('Undo binds to latest automatic event, restores prior stage, rejects stale/reverted state',()=>{
 const l=leads.find(l=>l.stage==='engaged'); assert.equal(undoReview(l).stage,'outreach_active');assert.equal(undoReview(l).stage_review.undo_event_id,l.last_stage_move.event_id);
 assert.equal(undoReview({...l,last_stage_move:{...l.last_stage_move,from:'archived'}}).stage,'archived');
 assert.equal(undoReview({...l,stage:'nurture_drip'}),null);assert.equal(undoReview({...l,last_stage_move:{...l.last_stage_move,undone:true}}),null);
});

test('blocking 15: historical closed_lost presents as Nurture but Undo preserves the exact producer stage/event',()=>{
 const row=lead(99,{stage:'engaged',last_stage_move:{automatic:true,from:'closed_lost',to:'engaged',event_id:'synthetic-historical-event'}});
 assert.equal(undoReview(row)?.stage,'closed_lost');assert.equal(undoReview(row)?.stage_review.undo_event_id,'synthetic-historical-event');
});

test('blocking 16: suppressed Do Not Contact remains excluded and the active interface offers no unreachable filter',()=>{
 const row=lead(14,{stage:'do_not_contact',suppressed:true});assert.equal(eligibleLead(row),false);assert.deepEqual(visibleLeads([row],{stage:'do_not_contact'}),[]);
 assert.equal(FILTER_STAGES.some(([stage])=>stage==='do_not_contact'),false);
 assert.ok(leads.filter(row=>row.stage==='do_not_contact').every(row=>row.suppressed===true),'fixtures honor producer suppression constraint');
});

test('blocking 17: committed duplicate city/state labels never choose an arbitrary map point',async()=>{
 const {readFile}=await import('node:fs/promises');const places=JSON.parse(await readFile(new URL('../data/leads-market-locations.json',import.meta.url),'utf8'));
 const pair=places.filter(place=>['1277467','1277470'].includes(place.id));assert.equal(pair.length,2);
 const rows=[1,2,3].map(n=>lead(n,{city:pair[0].name}));
 assert.deepEqual(projectMarkets(rows,places).features,[]);assert.deepEqual(projectMarkets(rows,[...places].reverse()).features,[]);
 assert.equal(marketCounts(rows)[0].count,3,'ambiguous markets keep their count in the list');
});

test('a lead served with a city and no state is placed only when that city name is found once', () => {
 const places=[{id:'1',name:'Pensacola',state:'FL',position:[-87.2,30.4]},{id:'2',name:'Geneva',state:'AL',position:[-85.9,31]},{id:'3',name:'Geneva',state:'FL',position:[-81.1,28.7]}];
 const features=projectMarkets([lead(1,{city:'Pensacola',state:null}),lead(2,{city:'Geneva',state:null})],places).features;
 assert.deepEqual(features.map(feature=>[feature.properties.place,feature.properties.leadIds]),[['Pensacola',[lead(1).id]]]);
});

test('market features exclude missing, malformed and zero coordinates without losing list members', () => {
 const rows=[lead(1,{city:'Synthetic'})];
 for(const position of [undefined,null,[],[0,0],['-88',30],[-88,NaN],[181,30],[-88,91]]) {
  assert.deepEqual(projectMarkets(rows,[{id:'synthetic',name:'Synthetic',state:'FL',position}]).features,[],String(position));
 }
 const point=projectMarkets(rows,[{id:'synthetic',name:'Synthetic',state:'FL',position:[-88,30]}]).features[0];
 assert.deepEqual(point.properties.leadIds,[lead(1).id]);
 assert.deepEqual(point.geometry.coordinates,[-88,30]);
});

test('returned inactive prospects appear in Leads despite retained client and deal history', () => {
 const returned=lead(90,{stage:'nurture_drip',client_id:'synthetic-client',is_client:true,linked_client:true,is_deal:true,
  prospect_client_id:'synthetic-client',prospect_client_version:4,prospect_engagement_status:'inactive'});
 assert.deepEqual(visibleLeads([returned]).map(l=>l.id),[returned.id]);
 assert.deepEqual(visibleLeads([{...returned,prospect_engagement_status:'active'}]),[]);
 assert.deepEqual(visibleLeads([{...returned,suppressed:true}]),[]);
});

test('specialty uses the source vertical when needed and keeps unknown specialties explicit',()=>{
 const rows=[lead(1,{specialty:' Dental '}),lead(2,{specialty:' ',vertical:'Veterinary'}),lead(3,{specialty:null}),lead(4,{specialty:'Dental',suppressed:true})];
 assert.deepEqual(visibleLeads(rows,{specialty:'Dental'}).map(l=>l.id),[lead(1).id]);
 assert.deepEqual(visibleLeads(rows,{specialty:'Veterinary'}).map(l=>l.id),[lead(2).id]);
 assert.deepEqual(visibleLeads(rows,{specialty:'Specialty pending'}).map(l=>l.id),[lead(3).id]);
 assert.deepEqual(marketCounts(rows,{specialty:'Veterinary'}).map(g=>[g.key,g.count]),[['Pensacola, FL',1]]);
});

test('stage clock excludes impossible and unsupported timestamps before asking for explanation', () => {
 for (const occurred_at of ['2026-02-31T12:00:00Z', '1900-02-29T12:00:00Z', '2026-03-01T12:00:00', '2026-03-01', '2026-03-01T24:00:00Z', '2026-03-01T12:00:00Z\n', 0, null]) {
  const review = stageReview({correspondence:[{id:'synthetic',kind:'email_in',occurred_at}]}, 'engaged', Date.parse('2026-03-10T12:00:00Z'));
  assert.deepEqual(review.evidence, [], String(occurred_at));
  assert.equal(review.question, 'What contact has taken place?');
 }
});
test('stage clock preserves offset equivalence, leap days, ordering, limits and future exclusion', () => {
 const entries = ['2024-02-29T12:00:00.123456Z','2026-03-10T06:00:00-06:00','2026-03-10T12:00:00Z','2026-03-09T12:00:00+00:00','2026-03-10T12:00:01Z']
  .map((occurred_at,i)=>({id:String(i),kind:'email_in',occurred_at}));
 assert.deepEqual(stageReview({correspondence:entries},'engaged',Date.parse('2026-03-10T12:00:00Z')).evidence.map(e=>e.id),['1','2','3']);
 assert.equal(stageReview({correspondence:[entries[4]]},'engaged',Date.parse('2026-03-10T12:00:00Z')).question,'What contact has taken place?');
 assert.equal(stageReview({correspondence:[]},'engaged').question,'What contact has taken place?');
 assert.equal(stageReview({correspondence:entries},'outreach_active').question,'What outreach has started?');
});

test('stage clock excludes fractional future instants without suppressing explanation', () => {
 const now = Date.parse('2026-03-10T12:00:00.123Z');
 for (const occurred_at of ['2026-03-10T12:00:00.123001Z', '2026-03-10T06:00:00.123000000000000000000000000001-06:00']) {
  const result = stageReview({correspondence:[{id:'future',kind:'email_in',occurred_at}]}, 'engaged', now);
  assert.deepEqual(result.evidence, [], occurred_at);
  assert.equal(result.question, 'What contact has taken place?');
  assert.equal(result.reason, null);
 }
});
test('stage clock orders exact fractional instants before limiting evidence', () => {
 for (const date of ['2026-03-09', '1969-12-31']) {
  const entries = ['000001','000002','000003','000004'].map((fraction, i) => ({id:String(i+1),kind:'email_in',occurred_at:`${date}T12:00:00.${fraction}Z`}));
  const result = stageReview({correspondence:entries}, 'engaged', Date.parse('2026-03-10T12:00:00Z'));
  assert.deepEqual(result.evidence.map(row => row.id), ['4','3','2']);
 }
 const entries = ['2026-03-09T12:00:00.123456789000000000000000000002Z','2026-03-09T06:00:00.123456789000000000000000000003-06:00','2026-03-09T12:00:00.123456789000000000000000000001Z','2026-03-09T12:00:00.123456789000000000000000000003000Z']
  .map((occurred_at,i)=>({id:String(i),kind:'email_in',occurred_at}));
 assert.deepEqual(stageReview({correspondence:entries},'engaged').evidence.map(row=>row.id),['1','3','0']);
});


test('source email displays the saved summary and original outside the current page, with a body fallback', async () => {
 const dom = new JSDOM(await readFile(new URL('../leads.html', import.meta.url), 'utf8'), { url: 'https://example.test/leads', pretendToBeVisual: true });
 const w = dom.window, d = w.document, board = workspace();
 w.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
 w.HTMLDialogElement.prototype.close = function () { this.open = false; };
 const source = { id: id(800), kind: 'email', occurred_at: '2020-01-01T10:00:00Z', summary: 'Saved summary', detail: 'Original email body' };
 const client = { getActor: async () => 'example-partner', getWorkspace: async () => board, getQuietFollowUps: async () => emptyQuietFollowUps(), getLeadDetail: async () => ({ detail: { ...detail(board.leads[0]), correspondence_page: { total: 3, has_more: true, next_cursor: { occurred_at: '2026-09-30T12:00:00Z', id: id(601) } }, source_email: source } }) };
 const app = mountLeadsWorkspace(d, client, { mapFactory: async () => ({ update() {}, dispose() {} }) });
 try {
  await app.refresh();
  await app.readDetail(board.leads[0].id);
  let panel = [...d.querySelectorAll('.detail-panel')].find(node => node.querySelector('h3')?.textContent === 'Source email');
  assert.equal(panel.querySelector('p').textContent, 'Saved summary');
  assert.equal(panel.querySelector('details .original-entry').textContent, 'Original email body');
  source.summary = '';
  await app.readDetail(board.leads[0].id);
  panel = [...d.querySelectorAll('.detail-panel')].find(node => node.querySelector('h3')?.textContent === 'Source email');
  assert.equal(panel.querySelector('p').textContent, 'Original email body');
 } finally { app.dispose(); w.close(); }
});
