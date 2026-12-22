'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {handleAction}=require('../lib/gateway');
const core=require('../../boudreaux-core');

const sample={name:'Synthetic Person',phone:'208-555-0100',email:'test@example.invalid',
  statusStage:'Packet Prep',precedence:'high',nextAction:'Call Synthetic Person',
  nextActionDate:'2027-01-01',stageEnteredDay:'2026-12-28',generalArea:'private',
  waiverStatus:'Pending',medicalIssueFlag:'yes',legalIssueFlag:'yes',age:18,priorService:'private'};
const redacted=core.applicantSummary(sample,new Date(2026,11,31));
const full=core.recordChoices(sample,'Synthetic note');
const counts=core.aggregateMetrics(core.summarize({active:2,missingDue:2}));
const modes=[
  ['chatMetrics','chat_metrics',counts],
  ['askRedacted','applicant_redacted',redacted],
  ['askIdentifiable','applicant_identifiable',full]
];
function fixture(action,context) {
  const calls=[],writes=[];
  const capabilities={boudreaux_live:true,boudreaux_chat:true,aggregate_metrics:true};
  const config={enabled:true,capabilities,lastLiveTestRevision:'v2',lastLiveTestOk:true};
  const args={
    auth:{uid:'synthetic'},liveEnabled:true,
    store:{getConfig:async()=>config,getAccess:async()=>({role:'owner',enabled:true}),
      saveConfig:async patch=>writes.push(patch),consumeRate:async()=>({allowed:true})},
    liveProvider:{available:true,revision:'v2',freeformAllowed:true,generate:async input=>{
      calls.push(input);
      return {mock:false,text:'Synthetic reply',truncated:true};
    }}
  };
  const data={action,question:'Suggest a next step',confirmed:true,context};
  return {args,capabilities,config,calls,writes,data,run:(patch={})=>handleAction({...args,data:{...data,...patch}})};
}

test('local summary omits identifiers, action text, dates and flags',()=>{
  assert.deepEqual(redacted,{stage:'Packet Prep',precedence:'high',actionType:'call',
    dueOffsetDays:1,daysInStage:3,folder:'active'});
  const missing=core.applicantSummary({nextAction:'private',archiveFolder:'previousFY'});
  assert.equal(missing.folder,'previousFY');
  assert.equal(missing.actionType,'other');
  assert.equal(missing.daysInStage,null);
  assert.equal(missing.dueOffsetDays,null);
  assert.deepEqual(Object.keys(full),['name','stage','nextAction','nextActionDate','latestNote','waiverStatus','phone','email']);
});
for(const [action,key,context] of modes) {
  test(action+' requires separate enablement and sends exactly the reviewed envelope',async()=>{
    const f=fixture(action,context);
    await assert.rejects(f.run(),{code:'failed-precondition'});
    assert.equal(f.calls.length,0);
    f.capabilities[key]=true;
    const reply=await f.run();
    assert.equal(reply.truncated,true);
    assert.equal(f.calls.length,1);
    const [call]=f.calls;
    assert.deepEqual(Object.keys(call),['system','prompt']);
    assert.deepEqual(JSON.parse(call.prompt),{question:f.data.question,context});
    assert.doesNotMatch(call.system,/Synthetic|Suggest a next step/);
    assert.equal(f.writes[0].lastReviewed.capability,key);
    assert.doesNotMatch(JSON.stringify(f.writes),/Synthetic|Suggest|active|stage|phone|context/);
  });
  test(action+' rejects unconfirmed, injected, bulk and malformed requests without forwarding',async()=>{
    const f=fixture(action,context);
    f.capabilities[key]=true;
    for(const patch of [{confirmed:false},{confirmed:'true'},{question:' '},{question:'a'.repeat(1401)},
      {question:'test@example.invalid'},{system:'injected'},{prompt:'x'},{history:[]},{id:'x'},
      {context:null},{context:{}},{context:[context]},{context:{...context,unknown:0}}])
      await assert.rejects(f.run(patch),{code:'invalid-argument'});
    assert.deepEqual(f.calls,[]);
    assert.deepEqual(f.writes,[]);
  });
  test(action+' enforces owner, profile, revision, kill switch, master, live and rate gates',async()=>{
    for(const block of [
      f=>f.args.store.getAccess=async()=>({role:'assistant',enabled:true}),
      f=>f.args.liveProvider.freeformAllowed=false,f=>f.args.liveEnabled=false,
      f=>f.config.lastLiveTestRevision='old',f=>f.config.lastLiveTestOk=false,
      f=>f.config.killSwitch=true,f=>f.config.enabled=false,f=>f.capabilities.boudreaux_live=false,
      f=>f.args.store.consumeRate=async()=>({allowed:false})
    ]){
      const f=fixture(action,context);
      f.capabilities[key]=true;
      block(f);
      await assert.rejects(f.run());
      assert.equal(f.calls.length,0);
    }
  });
}
test('metrics chat reuses strict schema and needs both underlying permissions',async()=>{
  const f=fixture('chatMetrics',counts);
  f.capabilities.chat_metrics=true;
  for(const active of [-1,'3',10001,1.5])
    await assert.rejects(f.run({context:{...counts,active}}),{code:'invalid-argument'});
  for(const key of ['aggregate_metrics','boudreaux_chat']){
    f.capabilities[key]=false;
    await assert.rejects(f.run(),{code:'failed-precondition'});
    f.capabilities[key]=true;
  }
  assert.equal(f.calls.length,0);
});
test('redacted rejects free text, dates, fields and invalid offsets',async()=>{
  const f=fixture('askRedacted',redacted);
  f.capabilities.applicant_redacted=true;
  for(const extra of [{name:'Test'},{waiverStatus:'Pending'},{generalArea:'test'},{stage:'private'},
    {actionType:'call Jane'},{dueOffsetDays:'2027-01-01'},{daysInStage:-1},{folder:'private'},{precedence:42}])
    await assert.rejects(f.run({context:{...redacted,...extra}}),{code:'invalid-argument'});
  assert.equal(f.calls.length,0);
});
test('identifiable accepts individual selected fields only and bounds UTF-8 size',async()=>{
  const f=fixture('askIdentifiable',full);
  f.capabilities.applicant_identifiable=true;
  for(const context of [{phone:'text'},{email:'two@example.invalid,one@example.invalid'},
    {latestNote:'x'.repeat(1001)},{latestNote:'界'.repeat(1000),nextAction:'界'.repeat(200)},
    {notes:['one']},{name:['a','b']},{waiverStatus:'type'},{nextActionDate:'2026-02-29'}])
    await assert.rejects(f.run({context}),{code:'invalid-argument'});
  assert.equal(f.calls.length,0);
  await f.run({context:{stage:full.stage}});
  assert.deepEqual(JSON.parse(f.calls[0].prompt).context,{stage:full.stage});
});
test('provider failures preserve audit boundaries and sanitize errors',async()=>{
  const f=fixture('askIdentifiable',full);
  f.capabilities.applicant_identifiable=true;
  f.args.liveProvider.generate=async()=>{throw new Error('Synthetic private contents');};
  await assert.rejects(f.run(),{code:'internal',message:'AI gateway request failed.'});
  assert.equal(f.writes[0].lastReviewed.ok,false);
  assert.deepEqual(Object.keys(f.writes[0].lastReviewed).sort(),['capability','ok','timestamp']);
  assert.doesNotMatch(JSON.stringify(f.writes),/Synthetic|private|question|phone/);
});
test('no implicit context in plain chat, even with all Tracker permissions enabled',async()=>{
  const f=fixture('chatMetrics',counts);
  for(const [,key] of modes)f.capabilities[key]=true;
  const data={action:'boudreauxChat',message:'Plain question',history:[],confirmPublic:true};
  await handleAction({...f.args,data});
  assert.equal(f.calls[0].prompt,data.message);
  assert.deepEqual(f.calls[0].history,[]);
  await assert.rejects(handleAction({...f.args,data:{...data,context:counts}}),{code:'invalid-argument'});
  assert.equal(f.calls.length,1);
});
