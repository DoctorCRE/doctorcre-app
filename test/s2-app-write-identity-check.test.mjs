import { performCommand, pendingCommand, commandMessage } from '../js/command-feedback.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { JSDOM } from 'jsdom';
import { uiBundle, FORM_ENTRY } from '../scripts/ui-bundle.mjs';
import { mountDealDate } from '../src/ui/deal-overview-side.ts';
const bundle = await uiBundle(path => readFile(new URL('../' + path, import.meta.url), 'utf8'), FORM_ENTRY);
const { mountDealRoomForm } = await import('data:text/javascript;base64,' + bundle.toString('base64'));

import { randomUUID } from 'node:crypto';
import { createRetainedCommands } from '../js/retained-commands.mjs';

for (const [method, values, currentText] of [
 ['nextStepForm', {text:'Synthetic unsent step',next_date:'2026-11-12'}, 'Partner step'],
 ['marketAgentForm', {agent_name:'Synthetic unsent agent',market:'Synthetic unsent city'}, 'Partner agent'],
 ['accountOwnerForm', {owner:'joe'}, 'dell'],
]) test(`${method} preserves an unsent draft across conflict, review and reopen`, async (t) => {
 const source = await readFile(new URL('../js/app.js', import.meta.url), 'utf8');
 const dom = new JSDOM('<dialog id="formDialog"><p id="dialogContext"></p><h2 id="dialogTitle"></h2><form id="dialogForm"><div id="dialogBody"></div><p id="formError"></p><button id="dialogSubmit"></button></form></dialog>');
 globalThis.window = dom.window; globalThis.document = dom.window.document;
 const priorInput = globalThis.HTMLInputElement, priorEvent = globalThis.Event;
 globalThis.HTMLInputElement = dom.window.HTMLInputElement;
 globalThis.Event = dom.window.Event;
 t.after(() => { globalThis.HTMLInputElement = priorInput; globalThis.Event = priorEvent; });
 const document = dom.window.document, dialog = document.querySelector('dialog');
 dialog.showModal = () => { dialog.open = true; }; dialog.close = () => { dialog.open = false; };
 const deal = {id:'synthetic-deal',name:'Synthetic deal',version:1,next_step:'Prior step',next_date:null,market_agent:'Prior agent',market:'Prior city'};
 const selected = {account_client_id:'synthetic-account',account_name:'Synthetic account',base_version:1,account_owner:'joe'};
 const writes = [];
 const send = async args => { writes.push(structuredClone(args)); return {ok:true,deal_id:deal.id}; };
 const state = {selfActor:'joe',deals:new Map([[deal.id,deal]]),accounts:[selected],nextStepRequests:new Map(),nextStepInFlight:new Set(),client:{
   getDeal:async()=>({deal:{...deal,version:2,next_step:'Partner step',market_agent:'Partner agent'}}),
   getBoard:async()=>({actor:'joe',accounts:[{...selected,base_version:2,account_owner:'dell'}]}),
   setNextStep:send,setMarketAgent:send,setNationalAccountOwner:send,
 }};
 const context = vm.createContext({document,state,mountDealRoomForm,mountDealDate,createRetainedCommands,uuidv4:randomUUID,FormData:dom.window.FormData,
   $:(selector,root=document)=>root.querySelector(selector),$$:(selector,root=document)=>[...root.querySelectorAll(selector)],
   esc:String,actorName:String,setTimeout:()=>0,account:()=>state.accounts[0],loadHome:async()=>{},showToast(){},renderBoardOnly(){},confirmLocalWrite:()=>deal});
 vm.runInContext(source.slice(source.indexOf('function appWrite('),source.indexOf('function accountOwnerField(')) +
   source.slice(source.indexOf('function accountOwnerForm('),source.indexOf('function showConflict(')) + `\nglobalThis.open = () => ${method}('synthetic-deal');`,context);
 const submit = () => document.querySelector('#dialogForm').onsubmit({preventDefault(){},currentTarget:document.querySelector('#dialogForm')});
 await context.open();
 for (const [name,value] of Object.entries(values)) {
  const input = document.querySelector(`[name="${name}"]`);
  input.value = value;
  input.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
 }
 await submit();
 assert.equal(writes.length,0);
 assert.match(document.querySelector('#formError').textContent,new RegExp(currentText));
 dialog.close(); await context.open();
 for (const [name,value] of Object.entries(values)) assert.equal(document.querySelector(`[name="${name}"]`).value,value);
 await submit(); assert.equal(writes.length,0,'reopening alone does not approve the new version');
 const review = [...document.querySelectorAll('button')].find(node=>node.textContent === 'Review current values');
 assert.ok(review,'the current values require explicit review');
 review.click();
 await submit();
 assert.equal(writes.length,1); assert.equal(writes[0].base_version,2);
 for (const [name,value] of Object.entries(values)) assert.equal(writes[0][name],value);
 dom.window.close();
});

for (const live of [true,false]) test(`agenda start retains its exact request until a complete receipt arrives (${live?'live MCP':'injected client'})`, async () => {
 const source = await readFile(new URL('../js/app.js',import.meta.url),'utf8');
 const {createLiveClient} = await import('../js/live-client.js');
 const reviewModel = await import('../js/deal-review-model.js');
 const requests = []; let renders = 0;
 const receipt = () => requests.length === 1 ? {ok:true} : {ok:true,session_id:'synthetic-review-session'};
 const client = live ? createLiveClient({fetchImpl:async(path,init)=>{
   if(path==='/auth/session') return Response.json({actor:{slug:'joe'},csrf_token:'synthetic-session'});
   requests.push(JSON.parse(init.body).params.arguments);
   return Response.json({result:{content:[{type:'text',text:JSON.stringify(receipt())}]}});
 }}) : {startReview:async request=>{requests.push(structuredClone(request));return receipt();}};
 const state = {selfActor:'joe',accountId:null,client};
 const screenActions = new Map();
 const context = vm.createContext({state,createRetainedCommands,...reviewModel,performCommand,pendingCommand,commandMessage,
   screenCommands:{},screenActions,renderScreenActions(){},uuidv4:randomUUID,account:()=>null,
   agendaDeals:()=>[{id:'synthetic-deal'}],$:()=>({hidden:true,focus(){}}),showToast(){},renderAgenda(){renders++;}});
 vm.runInContext(source.slice(source.indexOf('function appWrite('),source.indexOf('function openForm(')) +
   source.slice(source.indexOf('async function runScreenAction('),source.indexOf('async function loadConfirms(')) +
   source.slice(source.indexOf('async function startAgenda('),source.indexOf('function renderAgenda('))+'\nglobalThis.start = startAgenda;',context);
 assert.equal(await context.start(),false);
 assert.equal(renders,0); assert.equal(state.review,undefined);
 assert.ok(state.commands.pending('agenda-start'));
 assert.equal(await context.start(),false);
 assert.equal(requests.length,1,'Start cannot replace an unresolved request');
 await screenActions.get('agenda-start').run();
 assert.deepEqual(requests[1],requests[0]);
 assert.equal(state.review.sessionId,'synthetic-review-session'); assert.equal(renders,1);
 assert.equal(state.commands.pending('agenda-start'),null);
});

test('the live agenda client itself retains the key after a malformed successful receipt', async () => {
 const {createLiveClient} = await import('../js/live-client.js');
 const requests = [];
 const client = createLiveClient({fetchImpl:async(path,init)=>{
   if(path==='/auth/session') return Response.json({actor:{slug:'joe'},csrf_token:'synthetic-session'});
   requests.push(JSON.parse(init.body).params.arguments);
   const payload = requests.length === 1 ? {ok:true} : {ok:true,session_id:'synthetic-review'};
   return Response.json({result:{content:[{type:'text',text:JSON.stringify(payload)}]}});
 }});
 await assert.rejects(client.startReview({workspace_kind:'team'}),{code:'unknown_outcome'});
 assert.equal((await client.startReview({workspace_kind:'team'})).session_id,'synthetic-review');
 assert.deepEqual(requests[1],requests[0]);
});
