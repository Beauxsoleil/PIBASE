'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {handleAction} = require('../lib/gateway');
const core = require('../../boudreaux-core');

const base = {
  active: 10, stageEarly: 4, stageProcessing: 3, stageQE: 2, stageEnlisted: 5,
  overdue: 1, dueToday: 2, dueNext7: 3, missingActionOrDate: 4, stale30: 2
};
const request = {action:'aggregateMetrics', metrics:base};

function fixture() {
  const writes = [], calls = [];
  const config = {enabled:true, capabilities:{boudreaux_live:true, aggregate_metrics:true},
    lastLiveTestOk:true, lastLiveTestRevision:'current'};
  const args = {
    auth:{uid:'test-owner'}, liveEnabled:true, now:()=>0,
    store:{
      getAccess:async()=>({enabled:true, role:'owner'}),
      getConfig:async()=>config,
      saveConfig:async patch=>writes.push(patch),
      consumeRate:async()=>({allowed:true})
    },
    liveProvider:{available:true, revision:'current', freeformAllowed:false,
      generate:async input=>{
        calls.push(input);
        return {text:'synthetic reply',mock:false};
      }}
  };
  return {args,config,writes,calls,run:data=>handleAction({...args,data})};
}

test('client projection reaches only server-authored counts prompt and content-free audit',async()=>{
  const f=fixture();
  const summary=core.summarize({active:1,stages:{'New Lead':1},enlisted:3,
    items:[{name:'private',action:'private',id:'private',due:'2026-12-01'}],
    monthly:{month:'2026-12',target:2,confirmed:1},fiscalYear:2027,target:12,
    events:[{start:'2026-12-01',name:'private',leads:7}]},new Date(2026,11,2));
  const metrics=core.aggregateMetrics(summary);
  const result=await f.run({action:'aggregateMetrics',metrics});
  assert.equal(result.text,'synthetic reply');
  assert.equal(f.calls.length,1);
  assert.deepEqual(Object.keys(f.calls[0]),['system','prompt']);
  assert.match(f.calls[0].prompt,/recruiting priorities/);
  assert.deepEqual(JSON.parse(f.calls[0].prompt.split('\n').pop()),metrics);
  assert.doesNotMatch(JSON.stringify(f.calls),/private|2026|2027/);
  const timestamp=new Date(0).toISOString();
  assert.deepEqual(f.writes,[{lastAggregate:{capability:'aggregate_metrics',timestamp,ok:true},
    usage:{totalRequests:1,lastRequestAt:timestamp}}]);
});

test('strict schema blocks malformed and sensitive inputs before provider or audit',async()=>{
  const f=fixture();
  const invalid=[null,[],{},'text',Object.create(base),
    ...['name','notes','extra','prompt','phone','medical','waiverStatus','eventName','location','date','history','constructor']
      .map(key=>({...base,[key]:1})),
    ...['5','Jane',true,null,-1,0.1,Infinity,NaN,10001,{},[]].map(active=>({...base,active})),
    {...base,events:2},{...base,monthlyTarget:1,monthlyConfirmed:0,monthlyRemaining:2},
    {...base,stageProcessing:10},{...base,stale30:11},{...base,dueNext7:9}];
  for(const metrics of invalid) await assert.rejects(f.run({...request,metrics}),{code:'invalid-argument'});
  for(const field of ['prompt','name','notes','history','topic','message'])
    await assert.rejects(f.run({...request,[field]:'private'}),{code:'invalid-argument'});
  assert.deepEqual(f.calls,[]);
  assert.deepEqual(f.writes,[]);
});

test('default off even with live topics, and enabling never grants freeform',async()=>{
  const f=fixture();
  delete f.config.capabilities.aggregate_metrics;
  assert.equal((await f.run({action:'status'})).capabilities.aggregate_metrics.enabled,false);
  await assert.rejects(f.run(request),{code:'failed-precondition'});
  assert.equal(f.calls.length,0);
  const status=await f.run({action:'setCapability',capability:'aggregate_metrics',enabled:true});
  assert.equal(status.capabilities.aggregate_metrics.enabled,true);
  assert.equal(status.live.freeformEnabled,false);
  assert.equal(status.live.lastTestOk,true);
});

test('owner, live, revision, kill and rate gates remain mandatory',async()=>{
  for(const change of [
    f=>f.args.store.getAccess=async()=>({role:'assistant',enabled:true}),
    f=>f.args.liveEnabled=false, f=>f.config.enabled=false, f=>f.config.killSwitch=true,
    f=>f.config.capabilities.boudreaux_live=false, f=>f.config.lastLiveTestOk=false,
    f=>f.config.lastLiveTestRevision='old', f=>f.args.store.consumeRate=async()=>({allowed:false})
  ]){
    const f=fixture();
    change(f);
    await assert.rejects(f.run(request));
    assert.equal(f.calls.length,0);
  }
});

test('failed attempts count without content or provider errors',async()=>{
  const f=fixture();
  f.args.liveProvider.generate=async()=>{throw new Error('private');};
  await assert.rejects(f.run(request),{code:'internal',message:'AI gateway request failed.'});
  assert.equal(f.writes[0].lastAggregate.ok,false);
  assert.equal(f.writes[0].usage.totalRequests,1);
  assert.doesNotMatch(JSON.stringify(f.writes),/private|active|prompt|reply/);
});
