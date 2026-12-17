'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const core=require('../boudreaux-core.js');
const { TOPICS }=require('../functions/lib/boudreaux-demo.js');
const today=new Date(2026,11,16,12);
test('local briefing orders dates and precedence, tracks missing and stale records',()=>{
  const data={active:6,needsReview:2,missingDue:2,stages:{'New Lead':4,'Q&E':1,Other:1},
    items:[{id:'future',due:'2026-12-17'},{id:'today',due:'2026-12-16'},
      {id:'low',due:'2026-12-15',precedence:'normal'},{id:'high',due:'2026-12-15',precedence:'high'},
      {id:'bad',due:'2026-02-30'}],monthly:{month:'2026-12',confirmed:3,target:4}};
  const result=core.summarize(data,today);
  assert.equal(result.overdue,2);
  assert.equal(result.dueToday,1);
  assert.equal(result.upcoming,1);
  assert.deepEqual(result.next.map(x=>x.id),['high','low','today']);
  assert.equal(result.missingDue,2);
  assert.equal(result.needsReview,2);
  assert.equal(result.distribution.reduce((n,s)=>n+s.count,0),6);
  assert.deepEqual(result.monthly,{target:4,confirmed:3,remaining:1,percent:75});
  assert.equal(result.priorities.length,4);
  assert.equal(data.items[0].id,'future','input must not be mutated');
});
test('monthly target is saved/current/positive, remaining never negative',()=>{
  for(const monthly of [null,{month:'2026-11',target:2,confirmed:1},{month:'2026-12',target:0,confirmed:0},{month:'2026-12',target:2,confirmed:-1}]) {
    assert.equal(core.summarize({monthly},today).monthly,null);
  }
  assert.deepEqual(core.summarize({monthly:{month:'2026-12',target:2,confirmed:3}},today).monthly,
    {target:2,confirmed:3,remaining:0,percent:150});
});
test('current calendar days and leap days are handled without UTC drift',()=>{
  assert.equal(core.day('2024-02-29'),'2024-02-29');
  for(const bad of ['2025-02-29','2026-02-30','2026-13-01','12/16/2026','2026-12-16T00:00:00',null])assert.equal(core.day(bad),null);
});
test('client topic IDs match the server-owned catalog',()=>{
  assert.deepEqual(core.topics.map(t=>t.id).sort(),Object.keys(TOPICS).sort());
  assert.ok(core.references.every(r=>r.url.startsWith('https://')));
  assert.ok(core.templates.every(t=>t.text.includes('[')));
});
test('fixed IDs and explicitly confirmed chat use separate callables; kiosk and iPad load no AI modules',()=>{
  const read=file=>fs.readFileSync(path.join(__dirname,'..',file),'utf8');
  const bridge=read('boudreaux-gateway.js');
  assert.match(bridge,/gateway\(\{ action: 'boudreauxDemo', topic \}\)/);
  assert.match(bridge,/gateway\(\{action:'boudreauxChat',message,history,confirmPublic:true\}\)/);
  assert.doesNotMatch(bridge,/localStorage|sessionStorage|applicants|boudreaux-data/);
  for(const file of ['display.html','ipad.html'])assert.doesNotMatch(read(file),/boudreaux-(core|gateway|mobile)\.js|ai-settings\.js/);
  assert.match(read('index.html'),/boudreaux-core\.js.*\n<script defer src="\.\/boudreaux-mobile\.js"/);
  assert.doesNotMatch(read('service-worker.js'),/boudreaux-gateway\.js|ai-settings\.js/);
});
