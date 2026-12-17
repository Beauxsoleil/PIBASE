'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {createCompatibleChat,validateProfile,MAX_RESPONSE_BYTES} = require('../lib/compatible-chat');
const {handleAction,CONNECTION_TEST_MESSAGE} = require('../lib/gateway');
const {createMemoryStore} = require('../lib/store');
const {TOPICS,SYSTEM_PROMPT} = require('../lib/boudreaux-demo');
const fixture = Object.freeze({approved:true,endpoint:'https://example.invalid/chat',model:'synthetic-model',auth:'bearer',maxOutputTokens:500});
const request = {system:'Generic test system text.',prompt:'Synthetic test message.'};
const result = (text='Synthetic reply.') => new Response(JSON.stringify({choices:[{message:{content:text}}]}),{status:200,headers:{'content-type':'application/json'}});
test('no production profile, no secret access, no network even if invoked',async()=>{
  assert.equal(require('../lib/live-profile'),null,'production profile must remain empty in this branch');
  const p=createCompatibleChat({profile:require('../lib/live-profile'),readSecret:()=>{throw Error('should not read');},transport:()=>{throw Error('should not connect');}});
  assert.equal(p.available,false);
  await assert.rejects(p.generate(request),e=>e.code==='failed-precondition');
});
test('profile rejects insecure or ambiguous destinations and unapproved models',()=>{
  for(const endpoint of ['http://example.invalid/chat','https://user:pass@example.invalid/chat','https://example.invalid:444/chat','https://example.invalid/chat?q=x','https://example.invalid/chat#x','https://127.0.0.1/chat','https://[::1]/chat','https://localhost/chat','https://a.local/chat','https://a.internal/chat','https://example.invalid/']){
    assert.equal(validateProfile({...fixture,endpoint}),null,endpoint);
  }
  assert.equal(validateProfile({...fixture,approved:false}),null);
  assert.equal(validateProfile({...fixture,auth:'unknown'}),null);
  assert.equal(validateProfile({...fixture,maxOutputTokens:100000}),null);
  assert.equal(validateProfile({...fixture,model:''}),null);
});
test('public-compatible request is bounded and pinned; response is text only',async()=>{
  let calls=0;
  const provider=createCompatibleChat({profile:fixture,readSecret:()=>['synthetic','credential'].join('-'),transport:async(url,opts)=>{
    calls++;
    assert.equal(url,fixture.endpoint);
    assert.equal(opts.redirect,'error');
    assert.equal(opts.method,'POST');
    assert.equal(opts.headers.Authorization,'Bearer synthetic-credential');
    assert.equal(opts.signal instanceof AbortSignal,true);
    assert.deepEqual(JSON.parse(opts.body),{model:fixture.model,messages:[{role:'system',content:request.system},{role:'user',content:request.prompt}],stream:false,max_tokens:500});
    return result();
  }});
  assert.equal(provider.available,true);
  assert.deepEqual(await provider.generate({...request,endpoint:'https://untrusted.invalid/',model:'other'}),{text:'Synthetic reply.',model:fixture.model,mock:false});
  assert.equal(calls,1);
  await assert.rejects(provider.generate({system:'x',prompt:'x'.repeat(5000)}),e=>e.code==='invalid-argument');
  assert.equal(calls,1);
});
test('provider errors are sanitized; never return provider body or credential',async()=>{
  for(const [status,code] of [[401,'permission-denied'],[403,'permission-denied'],[429,'resource-exhausted'],[400,'failed-precondition'],[404,'failed-precondition'],[502,'unavailable']]){
    const provider=createCompatibleChat({profile:fixture,readSecret:()=> 'synthetic',transport:async()=>new Response('SENSITIVE ERROR BODY',{status})});
    await assert.rejects(provider.generate(request),e=>e.code===code&&!e.message.includes('SENSITIVE'));
  }
  const provider=createCompatibleChat({profile:fixture,readSecret:()=>{throw Error('SENSITIVE ERROR BODY');},transport:async()=>result()});
  await assert.rejects(provider.generate(request),e=>e.code==='unavailable'&&!e.message.includes('SENSITIVE'));
});
test('malformed, oversized and tool-call responses are rejected',async()=>{
  const cases=[
    [()=>new Response('not JSON'),'unavailable'],
    [()=>new Response(JSON.stringify({choices:[{message:{content:'hello',tool_calls:[{id:'x'}]}}]})),'unavailable'],
    [()=>new Response('x'.repeat(MAX_RESPONSE_BYTES+1)),'resource-exhausted'],
    [()=>new Response('small',{headers:{'content-length':String(MAX_RESPONSE_BYTES+1)}}),'resource-exhausted']
  ];
  for(const [make,code] of cases){
    const provider=createCompatibleChat({profile:fixture,readSecret:()=> 'synthetic',transport:async()=>make()});
    await assert.rejects(provider.generate(request),e=>e.code===code);
  }
});
test('transport receives actual cancellation on timeout',async()=>{
  let canceled=false;
  const provider=createCompatibleChat({profile:fixture,timeoutMs:10,readSecret:()=> 'synthetic',transport:async(_url,opts)=>new Promise((_,reject)=>opts.signal.addEventListener('abort',()=>{canceled=true;reject(Error('abort'));},{once:true}))});
  await assert.rejects(provider.generate(request),e=>e.code==='deadline-exceeded');
  assert.equal(canceled,true);
});
const owner={uid:'owner',token:{firebase:{sign_in_provider:'password'}}};
const makeStore=(config={})=>createMemoryStore({access:{owner:{role:'owner',enabled:true}},config});
const call=(store,data,extra={})=>handleAction({auth:owner,data,store,...extra});
const live=(fn)=>({liveEnabled:true,liveProvider:{available:true,generate:fn}});
test('live gate cannot be enabled with missing profile or deployment parameter',async()=>{
  const s=makeStore({enabled:true,capabilities:{boudreaux_live:true}});
  let calls=0;
  const opts=live(async()=>{calls++;return {text:'OK',mock:false};});
  for(const extra of [{},{liveEnabled:true},{...opts,liveEnabled:false}]){
    const status=await call(s,{action:'status'},extra);
    assert.equal(status.live.available,false);
    await assert.rejects(call(s,{action:'testLiveConnection'},extra),e=>e.code==='failed-precondition');
    await assert.rejects(call(s,{action:'setCapability',capability:'boudreaux_live',enabled:true},extra),e=>e.code==='failed-precondition');
  }
  assert.equal(calls,0);
});
test('real route is separately enabled and tested, sends only server-owned messages; mock stays mock',async()=>{
  const s=makeStore({enabled:true,capabilities:{boudreaux_ai:true}});
  const seen=[];
  const opts=live(async data=>{seen.push(data);return {text:'Synthetic from provider',model:'synthetic',mock:false};});
  await assert.rejects(call(s,{action:'testLiveConnection'},opts),e=>e.code==='failed-precondition');
  await call(s,{action:'setCapability',capability:'boudreaux_live',enabled:true},opts);
  await assert.rejects(call(s,{action:'boudreauxLive',topic:'plan_week'},opts),e=>e.code==='failed-precondition');
  const mock=await call(s,{action:'testConnection'},opts);
  assert.equal(mock.test.mock,true);assert.equal(mock.live.lastTestOk,null);
  const demo=await call(s,{action:'boudreauxDemo',topic:'plan_week'},opts);
  assert.equal(demo.mock,true);assert.equal(seen.length,0);
  const passed=await call(s,{action:'testLiveConnection'},opts);
  assert.equal(passed.test.mock,false);assert.equal(passed.live.lastTestOk,true);
  assert.equal(seen[0].prompt,CONNECTION_TEST_MESSAGE);
  const answer=await call(s,{action:'boudreauxLive',topic:'plan_week'},opts);
  assert.equal(answer.mock,false);
  assert.deepEqual(seen[1],{system:SYSTEM_PROMPT,prompt:TOPICS.plan_week.prompt});
  assert.ok(!JSON.stringify(s.state).includes('Synthetic from provider'));
  for(const payload of [{action:'boudreauxLive',topic:'private details'},{action:'boudreauxLive',topic:'plan_week',prompt:'private details'},{action:'generate',capability:'boudreaux_live',prompt:'private details'}]){
    await assert.rejects(call(s,payload,opts));
  }
  assert.equal(seen.length,2);
});
test('live failure invalidates live test and never emits mock status; kill and role block requests',async()=>{
  const s=makeStore({enabled:true,capabilities:{boudreaux_live:true},lastLiveTestOk:true});
  let calls=0;
  const opts=live(async()=>{calls++;throw Error('private provider failure');});
  await assert.rejects(call(s,{action:'testLiveConnection'},opts),e=>e.code==='internal'&&!e.message.includes('private'));
  assert.equal((await call(s,{action:'status'},opts)).live.lastTestOk,false);
  await assert.rejects(call(s,{action:'boudreauxLive',topic:'plan_week'},opts),e=>e.code==='failed-precondition');
  await call(s,{action:'setKillSwitch',killSwitch:true},opts);
  await assert.rejects(call(s,{action:'testLiveConnection'},opts),e=>e.code==='failed-precondition');
  await assert.rejects(call(s,{action:'testLiveConnection'},{...opts,auth:{uid:'unknown'}}),e=>e.code==='permission-denied');
  assert.equal(calls,1);
});
