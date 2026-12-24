import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import {queue,localDay} from './queue.mjs';
import {transactions} from './transactions.mjs';

const now=new Date(2026,2,8,23,50);
const rows=[-2,-1,0,0,0,1,2,5,7,8,null].map((n,i)=>({
  state:'open',id:String(i),workflowId:'A',dueDay:n===null?null:localDay(now,n)
}));
const records=[{id:'A'},{id:'B',archived:true}];
test('local midnight and DST, multi-task counts and archived exclusion',()=>{
  const extra=[{...rows[0],state:'completed'},{...rows[0],workflowId:'B'}];
  const groups=queue(records,[...rows,...extra],a=>a.archived,now);
  assert.deepEqual(Object.values(groups).map(x=>x.length),[2,3,4,1,1]);
  assert.equal(localDay(now,1),'2026-03-09');
  assert.equal(localDay(new Date(2026,10,1),1),'2026-11-02');
});
test('legacy reminder appears exactly once even after completion, with no free text copied',()=>{
  const legacy=[{id:'A',nextAction:'Synthetic example',nextActionDate:'bad'}];
  const pending=queue(legacy,[],()=>false,now);
  assert.equal(pending.Undated.length,1);
  assert.equal(JSON.stringify(pending).includes('Synthetic example'),false);
  assert.equal(queue(legacy,[{id:'legacy-A',workflowId:'A',state:'completed'}],()=>false,now).Undated.length,0);
});
test('revoked session blocks writes before starting a transaction',async()=>{
  const api=transactions({uid:'owner',current:()=>false,runTransaction(){assert.fail()}});
  await assert.rejects(api.saveApplicant({}, {}, 'test'),/Session changed/);
});
test('owner workflow and private event reviews enabled, private data excluded from shell',async()=>{
  const source=async path=>readFile(new URL('../'+path,import.meta.url),'utf8');
  assert.match(await source('index.html'),/const WORKFLOW_ENABLED=true/);
  assert.match(await source('events.html'),/const EVENT_REVIEW_ENABLED=true/);
  for(const name of ['phone','queue','transactions','event-review']){
    assert.doesNotMatch(await source('workflow/'+name+'.mjs'),/localStorage|sessionStorage|indexedDB|aiGateway|Boudreaux|innerHTML/);
  }
  for(const page of ['display.html','ipad.html','boudreaux-mobile.js','events-ui.js']){
    assert.doesNotMatch(await source(page),/workflow\/phone|workflowOps|adminTasks/);
  }
  const handlers={};
  vm.runInNewContext(await source('service-worker.js'),{URL,self:{registration:{scope:'https://example.test/app/'},
    location:{origin:'https://example.test'},addEventListener:(k,fn)=>handlers[k]=fn}});
  for(const url of ['https://firestore.googleapis.com/v1/projects/demo/documents/adminTasks',
    'https://example.test/app/adminTasks/private','https://example.test/app/workflowOps/private']){
    handlers.fetch({request:{method:'GET',url},respondWith:()=>assert.fail('private request intercepted')});
  }
});

import {classify,report} from './diagnostics.mjs';
test('safe classification for SDK, local, replay and unknown failures',()=>{
  for(const [error,label] of [
    [{code:'permission-denied'},'permission-denied'],[{code:'firestore/aborted'},'stale-conflict'],
    [Error('stale checklist'),'stale-conflict'],[Error('Reload and review the changed record.'),'stale-conflict'],
    [{code:'already-exists'},'duplicate-replay'],[Error('Operation ID already used.'),'duplicate-replay'],
    [{code:'unavailable'},'network-unavailable'],[{code:'deadline-exceeded'},'network-unavailable'],
    [Error('invalid ID'),'validation'],[{code:'invalid-argument'},'validation'],
    [null,'unknown'],[Error('unrecognized'),'unknown'],[{code:'constructor'},'unknown']
  ])assert.equal(classify(error),label);
});
test('diagnostics emit only allowlisted classification, kind and elapsed bucket',()=>{
  const entries=[];
  const error={code:'permission-denied',message:'synthetic secret',body:'private'};
  report(error,'checklist',Date.now()-8000,x=>entries.push(x));
  report(error,'private',Date.now(),x=>entries.push(x));
  assert.deepEqual(entries,[{class:'permission-denied',kind:'checklist',elapsed:'>=5s'},
    {class:'permission-denied',kind:'unknown',elapsed:'<1s'}]);
});
