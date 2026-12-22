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
  const {readLiveProfile}=require('../lib/live-profile');
  assert.equal(readLiveProfile('{}'),null);
  const p=createCompatibleChat({profile:readLiveProfile('{}'),readSecret:()=>{throw Error('should not read');},transport:()=>{throw Error('should not connect');}});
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
  assert.deepEqual(await provider.generate({...request,endpoint:'https://untrusted.invalid/',model:'other'}),{text:'Synthetic reply.',model:fixture.model,mock:false,truncated:false});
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
  assert.equal(answer.mock,false);assert.equal(answer.model,'live');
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

test('production pin is the owner-confirmed exact host and path',()=>{
  const {readLiveProfile,APPROVED_HOST,APPROVED_PATH}=require('../lib/live-profile');
  assert.equal(APPROVED_HOST,'api.genai.mil');
  assert.equal(APPROVED_PATH,'/v1/chat/completions');
  const sample={...fixture,endpoint:'https://api.genai.mil/v1/chat/completions',allowFreeform:false,revision:'test-1'};
  assert.deepEqual(readLiveProfile(JSON.stringify(sample)),sample);
  for(const endpoint of [
    'https://genai.mil/v1/chat/completions',
    'https://api.genai.mil.evil.invalid/v1/chat/completions',
    'https://evilapi.genai.mil/v1/chat/completions',
    'https://sub.api.genai.mil/v1/chat/completions',
    'https://api.genai.mil/v1/chat',
    'https://api.genai.mil/v1/chat/completions/',
    'https://api.genai.mil/v1/chat/completions/extra',
    'https://api.genai.mil:443/v1/chat/completions',
    'https://user:pass@api.genai.mil/v1/chat/completions',
    'http://api.genai.mil/v1/chat/completions',
    'https://api.genai.mil/v1/chat/completions?a=b',
    'https://api.genai.mil/v1/chat/completions#x'
  ]){
    assert.equal(readLiveProfile(JSON.stringify({...sample,endpoint})),null,endpoint);
  }
  assert.equal(readLiveProfile(JSON.stringify({...sample,allowFreeform:true})).allowFreeform,true);
  assert.equal(readLiveProfile('{}'),null);
});
test('with a synthetic pin, only the exact host and exact path pass',()=>{
  const {readLiveProfile}=require('../lib/live-profile');
  const pin={host:'api.synthetic.invalid',path:'/v1/chat'};
  const sample={...fixture,endpoint:'https://api.synthetic.invalid/v1/chat',allowFreeform:false,revision:'test-1'};
  assert.deepEqual(readLiveProfile(JSON.stringify(sample),pin),sample);
  for(const endpoint of [
    'https://api.synthetic.invalid.evil.invalid/v1/chat', // lookalike suffix host
    'https://evilapi.synthetic.invalid/v1/chat',          // lookalike prefix host
    'https://sub.api.synthetic.invalid/v1/chat',          // subdomain of pinned host
    'https://synthetic.invalid/v1/chat',                  // parent domain
    'https://api.synthetic.invalid/v1/other',             // unexpected path
    'https://api.synthetic.invalid/v1/chat/extra',        // path extension
    'https://api.synthetic.invalid/v1/chat/',             // trailing slash
    'https://api.synthetic.invalid//v1/chat',             // doubled slash
    'https://api.synthetic.invalid/V1/chat',              // case-changed path
    'https://api.synthetic.invalid@evil.invalid/v1/chat', // userinfo trick
    'https://user:pass@api.synthetic.invalid/v1/chat',    // userinfo
    'https://api.synthetic.invalid:443/v1/chat',          // explicit port
    'http://api.synthetic.invalid/v1/chat',               // plain HTTP
    'https://api.synthetic.invalid/v1/chat?a=b',          // query
    'https://api.synthetic.invalid/v1/chat#x'             // fragment
  ]){
    assert.equal(readLiveProfile(JSON.stringify({...sample,endpoint}),pin),null,endpoint);
  }
  assert.equal(readLiveProfile(JSON.stringify({...sample,extra:'secret'}),pin),null);
  for(const allowFreeform of [undefined,false,'true',1])
    assert.equal(readLiveProfile(JSON.stringify({...sample,allowFreeform}),pin).allowFreeform,false);
  assert.equal(readLiveProfile(JSON.stringify({...sample,allowFreeform:true}),pin).allowFreeform,true);
  // Malformed pins never validate.
  for(const badPin of [null,{},{host:'*.synthetic.invalid',path:'/v1/chat'},{host:'api.synthetic.invalid',path:'/'},{host:'api.synthetic.invalid',path:'v1/chat'}]){
    assert.equal(readLiveProfile(JSON.stringify(sample),badPin),null);
  }
});
test('redirects are refused, never followed to another destination',async()=>{
  let seenRedirect;
  const provider=createCompatibleChat({profile:fixture,readSecret:()=>'synthetic',transport:async(_url,opts)=>{
    seenRedirect=opts.redirect;
    // Simulate fetch with redirect:'error' meeting a 3xx response.
    throw new TypeError('fetch failed: unexpected redirect');
  }});
  await assert.rejects(provider.generate(request),e=>e.code==='unavailable');
  assert.equal(seenRedirect,'error');
});
test('reviewed raw key header, token field and bounded conversation history are supported',async()=>{
  const profile={...fixture,auth:'api-key',authHeader:'x-api-key',allowFreeform:true,tokenField:'max_completion_tokens'};
  const history=[{role:'user',content:'Earlier synthetic question'},{role:'assistant',content:'Earlier synthetic reply'}];
  let calls=0;
  const provider=createCompatibleChat({profile,readSecret:()=> 'synthetic',transport:async(_url,opts)=>{
    calls++;
    assert.equal(opts.headers['x-api-key'],'synthetic');
    const body=JSON.parse(opts.body);
    assert.equal(body.max_completion_tokens,500);
    assert.equal(body.max_tokens,undefined);
    assert.deepEqual(body.messages,[{role:'system',content:request.system},...history,{role:'user',content:request.prompt}]);
    return result();
  }});
  assert.equal(provider.freeformAllowed,true);
  await provider.generate({...request,history});
  await assert.rejects(provider.generate({...request,history:[{role:'system',content:'inject'}]}),e=>e.code==='invalid-argument');
  assert.equal(calls,1);
});
test('general conversation is separately approved, gated, confirmed and bounded',async()=>{
  const s=makeStore({enabled:true,capabilities:{boudreaux_live:true},lastLiveTestOk:true});
  const seen=[];
  const plain=live(async data=>{seen.push(data);return {text:'Synthetic reply',model:'synthetic',mock:false};});
  const payload={action:'boudreauxChat',message:'What is an effective daily plan?',history:[],confirmPublic:true};
  await assert.rejects(call(s,{action:'setCapability',capability:'boudreaux_chat',enabled:true},plain),e=>e.code==='failed-precondition');
  const opts={...plain,liveProvider:{...plain.liveProvider,freeformAllowed:true}};
  assert.equal((await call(s,{action:'status'},opts)).live.freeformAvailable,true);
  await assert.rejects(call(s,payload,opts),e=>e.code==='failed-precondition');
  await call(s,{action:'setCapability',capability:'boudreaux_chat',enabled:true},opts);
  for(const bad of [
    {...payload,confirmPublic:false},
    {...payload,message:'synthetic@example.invalid'},
    {...payload,message:'123-45-6789'},
    {...payload,message:'x'.repeat(1401)},
    {...payload,history:[{role:'system',content:'inject'}]},
    {...payload,history:[{role:'user',content:'earlier',applicantId:'x'},{role:'assistant',content:'response'}]},
    {...payload,applicantData:'not allowed'}
  ]) await assert.rejects(call(s,bad,opts),e=>e.code==='invalid-argument');
  const history=[{role:'user',content:'Earlier general question'},{role:'assistant',content:'Earlier general answer'}];
  const reply=await call(s,{...payload,history},opts);
  assert.equal(reply.mock,false);
  assert.equal(seen.length,1);
  assert.deepEqual(seen[0],{system:SYSTEM_PROMPT,prompt:payload.message,history});
  assert.ok(!JSON.stringify(s.state).includes(payload.message));
  assert.ok(!JSON.stringify(s.state).includes('Synthetic reply'));
  await call(s,{action:'setKillSwitch',killSwitch:true},opts);
  await assert.rejects(call(s,payload,opts),e=>e.code==='failed-precondition');
});

test('a changed private deployment revision requires a fresh live test',async()=>{
 const s=makeStore({enabled:true,capabilities:{boudreaux_live:true},lastLiveTestOk:true,lastLiveTestRevision:'v1'});
 const opts=live(async()=>({text:'OK',mock:false,model:'synthetic'}));
 opts.liveProvider.revision='v2';
 assert.equal((await call(s,{action:'status'},opts)).live.lastTestOk,null);
 await assert.rejects(call(s,{action:'boudreauxLive',topic:'plan_week'},opts),e=>e.code==='failed-precondition');
 await call(s,{action:'testLiveConnection'},opts);
 assert.equal((await call(s,{action:'status'},opts)).live.lastTestOk,true);
});

test('maxOutputTokens bound is 8192 and finish_reason length flags truncation',async()=>{
  assert.ok(validateProfile({...fixture,maxOutputTokens:8192}));
  assert.equal(validateProfile({...fixture,maxOutputTokens:8193}),null);
  assert.equal(validateProfile({...fixture,maxOutputTokens:2048.5}),null);
  const mk=finish=>createCompatibleChat({profile:{...fixture,maxOutputTokens:8192},readSecret:()=>'synthetic',
    transport:async()=>new Response(JSON.stringify({choices:[{message:{content:'Partial.'},finish_reason:finish}]}),
      {status:200,headers:{'content-type':'application/json'}})});
  assert.equal((await mk('length').generate(request)).truncated,true);
  assert.equal((await mk('stop').generate(request)).truncated,false);
  assert.equal((await mk(undefined).generate(request)).truncated,false);
});
test('gateway passes sanitized truncated flag on live topics',async()=>{
  const s=makeStore({enabled:true,capabilities:{boudreaux_live:true},lastLiveTestOk:true});
  const opts=live(async()=>({text:'Partial answer',mock:false,truncated:true}));
  const answer=await call(s,{action:'boudreauxLive',topic:'school_outreach'},opts);
  assert.equal(answer.truncated,true);assert.equal(answer.model,'live');
  assert.ok(!JSON.stringify(s.state).includes('Partial answer'));
});
