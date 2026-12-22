'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {handleAction}=require('../lib/gateway');
const {createCompatibleChat}=require('../lib/compatible-chat');
const {validImage,parseFields}=require('../lib/lead-card-vision');

// Synthetic solid white 8x8 baseline JPEG.
const prefix='data:image/jpeg;base64,';
const image=prefix+'/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAMCAgICAgMCAgIDAwMDBAYEBAQEBAgGBgUGCQgKCgkICQkKDA8MCgsOCwkJDRENDg8QEBEQCgwSExIQEw8QEBD/wAALCAAIAAgBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q==';
const fields={name:'Casey Example',phone:'208-555-0142',email:'casey@example.org',age:'21',generalArea:'Burley'};
const data={action:'leadCardVision',image,confirmed:true};
const toggle={action:'setCapability',capability:'lead_card_vision',enabled:true};

function fixture(){
  const calls=[],writes=[];
  const config={enabled:true,capabilities:{boudreaux_live:true,lead_card_vision:true},
    lastLiveTestOk:true,lastLiveTestRevision:'v1'};
  const args={auth:{uid:'test'},liveEnabled:true,now:()=>0,
    store:{getAccess:async()=>({role:'owner',enabled:true}),getConfig:async()=>config,
      consumeRate:async()=>({allowed:true}),saveConfig:async patch=>writes.push(patch)},
    liveProvider:{available:true,freeformAllowed:true,revision:'v1',generate:async input=>{
      calls.push(input);
      return {mock:false,text:JSON.stringify(fields)};
    }}};
  return {args,config,calls,writes,run:(request=data)=>handleAction({...args,data:request})};
}

test('vision defaults off, independent of chat, requires freeform and tested live on enable and send',async()=>{
  const f=fixture();
  delete f.config.capabilities.lead_card_vision;
  assert.equal((await f.run({action:'status'})).capabilities.lead_card_vision.enabled,false);
  await assert.rejects(f.run(),{code:'failed-precondition'});
  assert.equal((await f.run(toggle)).capabilities.lead_card_vision.enabled,true);
  for(const block of [
    x=>x.args.liveEnabled=false,x=>x.config.enabled=false,x=>x.config.killSwitch=true,
    x=>x.config.capabilities.boudreaux_live=false,x=>x.args.liveProvider.freeformAllowed=false,
    x=>x.config.lastLiveTestOk=false,x=>x.config.lastLiveTestRevision='old',
    x=>x.args.store.getAccess=async()=>({role:'assistant',enabled:true}),
    x=>x.args.auth.token={firebase:{sign_in_provider:'anonymous'}}
  ]){
    const x=fixture();
    block(x);
    await assert.rejects(x.run(toggle));
    await assert.rejects(x.run());
    assert.deepEqual([x.calls,x.writes],[[],[]]);
  }
});

test('malformed envelopes, JPEG headers, dimensions and oversize rejected before quota, provider or audit',async()=>{
  const f=fixture();
  let rate=0;
  f.args.store.consumeRate=async()=>{rate++;return {allowed:true};};
  const raw=Buffer.from(image.slice(prefix.length),'base64');
  const frame=raw.indexOf(Buffer.from([255,192]));
  const change=(at,n)=>{const bytes=Buffer.from(raw);bytes.writeUInt16BE(n,at);return prefix+bytes.toString('base64');};
  const invalid=[null,{},[image],'https://example.invalid',image+'=',image+'\n',image.replace('jpeg','png'),
    prefix+'/9j/2Q==',change(0,0),change(raw.length-2,0),change(frame+2,65535),change(frame+5,0),
    change(frame+7,1601),change(frame+5,1601),change(2,0xffe1),prefix+Buffer.alloc(1500001).toString('base64')];
  for(const patch of [...invalid.map(image=>({image})),{confirmed:false},{confirmed:1},{confirmed:'true'},
    ...['id','prompt','system','history','fields','model','url','headers','notes'].map(key=>({[key]:'private'}))])
    await assert.rejects(f.run({...data,...patch}),{code:'invalid-argument'});
  assert.deepEqual([rate,f.calls,f.writes],[0,[],[]]);
  f.args.store.consumeRate=async()=>({allowed:false});
  await assert.rejects(f.run(),{code:'resource-exhausted'});
  assert.deepEqual([f.calls,f.writes],[[],[]]);
});

test('compatible transport receives only server-authored instructions and exact JPEG, returns just fields',async()=>{
  assert.ok(validImage(image));
  const f=fixture();
  let sent;
  f.args.liveProvider=createCompatibleChat({
    profile:{approved:true,endpoint:'https://example.invalid/chat',model:'mock',auth:'bearer',
      allowFreeform:true,revision:'v1',maxOutputTokens:500},
    readSecret:()=> 'synthetic',
    transport:async(url,options)=>{
      sent={url,body:JSON.parse(options.body),redirect:options.redirect};
      return new Response(JSON.stringify({choices:[{message:{content:JSON.stringify(fields)}}]}));
    }
  });
  assert.deepEqual(await f.run(),fields);
  assert.equal(sent.url,'https://example.invalid/chat');
  assert.equal(sent.redirect,'error');
  assert.equal(sent.body.max_tokens,1000);
  assert.equal(sent.body.messages.length,2);
  const [system,user]=sent.body.messages;
  assert.equal(system.role,'system');
  assert.match(system.content,/untrusted data/);
  assert.match(system.content,/Never invent/);
  assert.ok(system.content.includes('{"name":"","phone":"","email":"","age":"","area":""}'));
  assert.ok(system.content.includes('All five values must be strings. Use empty string when missing. No extra keys, no markdown fences.'));
  assert.ok(system.content.includes('Do not explain or reason in the reply. Output the JSON object only.'));
  assert.equal(user.role,'user');
  assert.equal(user.content[0].type,'text');
  // This fixture carries an 18-byte JFIF marker after SOI. Only coding bytes may pass.
  const raw=Buffer.from(image.slice(prefix.length),'base64');
  const clean=prefix+Buffer.concat([raw.subarray(0,2),raw.subarray(20)]).toString('base64');
  assert.deepEqual(user.content[1],{type:'image_url',image_url:{url:clean}});
  const timestamp=new Date(0).toISOString();
  assert.deepEqual(f.writes,[{lastVision:{capability:'lead_card_vision',timestamp,ok:true,errorClass:null},
    usage:{totalRequests:1,lastRequestAt:timestamp}}]);
});

test('fences and prose use only the first object, ignoring nested keys and quoted braces',async()=>{
  const f=fixture();
  const json=JSON.stringify({fullName:fields.name,phoneNumber:fields.phone,emailAddress:fields.email,
    age:21,city:' burLEY ',extra:{name:'private',notes:['"}{','private']},constructor:'private'});
  for(const text of ['```json\n'+json+'\n```','Card: '+json+' then {"name":"private"}']){
    assert.deepEqual(parseFields(text),fields);
  }
  f.args.liveProvider.generate=async()=>({mock:false,text:json});
  assert.deepEqual(await f.run(),fields);
  assert.doesNotMatch(JSON.stringify(f.writes),/private|Casey|Burley|example.org|base64/);
});

test('nulls, integer ages and the five scanner areas normalize to strings',()=>{
  const card={name:null,phone:null,email:null,age:null,area:null};
  const blank={name:'',phone:'',email:'',age:'',generalArea:''};
  assert.deepEqual(parseFields(JSON.stringify(card)),blank);
  for(const age of [0,21,120]){
    assert.deepEqual(parseFields(JSON.stringify({...card,age})),{...blank,age:String(age)});
  }
  for(const area of ['Twin Falls','Burley','Rupert','Filer','Other']){
    assert.deepEqual(parseFields(JSON.stringify({...card,area:area.toUpperCase()})),{...blank,generalArea:area});
  }
});

test('invalid formats clear just the affected field',()=>{
  for(const [key,value] of [['name','<script>'],['name','x\ny'],['phone','000-00-0000'],
    ['email','bad@'],['email','bad@bad..org'],['generalArea','Unknown']]){
    assert.deepEqual(parseFields(JSON.stringify({...fields,[key]:value})),{...fields,[key]:''});
  }
  assert.deepEqual(parseFields(JSON.stringify({...fields,name:' Casey Example ',age:''})),{...fields,age:''});
});

test('rejects duplicate canonical fields, missing keys, wrong types and oversized values',()=>{
  const json=JSON.stringify(fields);
  for(const text of ['{}','null','[]','invalid','['+json+']','[null,'+json+']','Cards: [[], '+json+']','```json\n['+json+']\n```','prefix {} '+json,
    ...['name','n\\u0061me','fullName','phoneNumber','emailAddress','city','area'].map(key=>
      json.replace('{','{"'+key+'":null,')),
    ...[{age:-1},{age:121},{age:2.5},{age:'1234'},{phone:123},{name:'a'.repeat(121)},
      {generalArea:['Burley']},{age:undefined},{extra:'x'.repeat(2048)}].map(patch=>JSON.stringify({...fields,...patch}))])
    assert.equal(parseFields(text),null);
});

test('timeout, provider rejection, truncated or invalid responses give sanitized failures and counts only',async()=>{
  for(const result of [null,{mock:false,text:'private'},{mock:false,text:JSON.stringify(fields),truncated:true}]){
    const f=fixture();
    f.args.liveProvider.generate=async()=>{if(!result)throw Error('private timeout');return result;};
    await assert.rejects(f.run(),{code:'unavailable',message:'Unable to read the card.'});
    assert.equal(f.writes[0].lastVision.ok,false);
    assert.equal(f.writes[0].usage.totalRequests,1);
    assert.doesNotMatch(JSON.stringify(f.writes),/private|Casey|base64|prompt|response/);
  }
});

const marker='private-marker';
const response=(content,finish_reason='stop')=>new Response(JSON.stringify({
  choices:[{message:{content},finish_reason}],extra:marker
}));
test('only vision clamps the profile output budget to 1000–2000 tokens',async()=>{
  for(const [maxOutputTokens,expected] of [[300,1000],[1500,1500],[2000,2000],[8192,2000]]){
    for(const tokenField of ['max_tokens','max_completion_tokens']){
      const budgets=[];
      const provider=createCompatibleChat({
        profile:{approved:true,endpoint:'https://example.invalid/chat',model:'mock',auth:'bearer',
          allowFreeform:true,revision:'v1',maxOutputTokens,tokenField},
        readSecret:()=>marker,
        transport:async(_,opts)=>{
          budgets.push(JSON.parse(opts.body)[tokenField]);
          return response(JSON.stringify(fields));
        }
      });
      const request={system:'test',prompt:'test'};
      await provider.generate({...request,image});
      await provider.generate(request);
      assert.deepEqual(budgets,[expected,maxOutputTokens]);
    }
  }
});

test('vision succeeds at 45s and aborts at 60s while text still aborts at 15s',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  let signal,budget;
  function provider(maxOutputTokens,delay){
    return createCompatibleChat({
      profile:{approved:true,endpoint:'https://example.invalid/chat',model:'mock',auth:'bearer',
        allowFreeform:true,revision:'v1',maxOutputTokens,tokenField:'max_completion_tokens'},
      readSecret:()=>marker,
      transport:(_,opts)=>new Promise((resolve,reject)=>{
        signal=opts.signal;
        budget=JSON.parse(opts.body).max_completion_tokens;
        signal.addEventListener('abort',()=>reject(Error(marker)),{once:true});
        setTimeout(()=>resolve(response(JSON.stringify(fields))),delay);
      })
    });
  }
  const request={system:'test',prompt:'test'};
  const slow=provider(200,45000).generate({...request,image});
  assert.equal(budget,1000);
  t.mock.timers.tick(45000);
  assert.equal(signal.aborted,false);
  assert.equal((await slow).text,JSON.stringify(fields));

  const live=provider(8192,65000);
  const late=live.generate({...request,image});
  assert.equal(budget,2000);
  t.mock.timers.tick(59999);
  assert.equal(signal.aborted,false);
  t.mock.timers.tick(1);
  assert.equal(signal.aborted,true);
  assert.equal((await late).errorClass,'provider_timeout');

  const text=live.generate(request);
  assert.equal(budget,8192);
  t.mock.timers.tick(14999);
  assert.equal(signal.aborted,false);
  t.mock.timers.tick(1);
  assert.equal(signal.aborted,true);
  await assert.rejects(text,{code:'deadline-exceeded'});
});

const cases=[
  ...[400,401,403,429,500].map(status=>['HTTP '+status,()=>new Response(marker,{status}),
    status===500?'provider_http_5xx':'provider_http_4xx',status]),
  ['timeout',(_,opts)=>new Promise((_,reject)=>opts.signal.addEventListener('abort',()=>reject(Error(marker)))),
    'provider_timeout'],
  ['network',()=>{throw new TypeError(marker);},'provider_network'],
  ['empty body',()=>new Response(''),'provider_empty_reply',200],
  ['empty content',()=>response('  ','content_filter'),'provider_empty_reply',200,'content_filter'],
  ['empty fields',()=>response(JSON.stringify(Object.fromEntries(Object.keys(fields).map(k=>[k,''])))),
    'provider_empty_reply',200,'stop'],
  ['not JSON envelope',()=>new Response(marker),'provider_invalid_json',200],
  ['not JSON text',()=>response(marker),'provider_invalid_json',200,'stop'],
  ['all cleared',()=>response(JSON.stringify({name:null,phone:'bad',email:'bad',age:null,area:marker})),
    'provider_empty_reply',200,'stop'],
  ['wrong schema',()=>response(JSON.stringify({...fields,fullName:marker}),marker),'provider_schema_invalid',200,'other'],
  ['truncated',()=>response('{"name":"'+marker,'length'),'provider_truncated',200,'length'],
  ['complete-looking truncated',()=>response(JSON.stringify(fields),'length'),'provider_truncated',200,'length'],
  ['empty truncated',()=>response(null,'length'),'provider_truncated',200,'length']
];
for(const [name,transport,errorClass,httpStatus,finishReason] of cases){
  test('vision diagnostics: '+name,async()=>{
    const f=fixture();
    let tick=0;
    f.args.now=()=>tick++*3000;
    f.args.liveProvider=createCompatibleChat({
      profile:{approved:true,endpoint:'https://example.invalid/chat',model:'mock',auth:'bearer',
        allowFreeform:true,revision:'v1',maxOutputTokens:500},
      readSecret:()=>marker,timeoutMs:100,transport
    });
    await assert.rejects(f.run(),err=>{
      assert.equal(err.message,'Unable to read the card.');
      const expected={errorClass,elapsedBucket:'5-15s',imageSizeBucket:'<250KB',dimensionBucket:'1-640px'};
      if(httpStatus)expected.httpStatus=httpStatus;
      if(finishReason)expected.finishReason=finishReason;
      assert.deepEqual(err.details,expected);
      const timestamp=new Date(6000).toISOString();
      assert.deepEqual(f.writes,[{lastVision:{capability:'lead_card_vision',timestamp,ok:false,errorClass},
        usage:{totalRequests:1,lastRequestAt:timestamp}}]);
      const exposed=JSON.stringify([err,err.message,f.writes]);
      for(const value of [marker,image,'example.invalid','mock','Transcribe','name','Casey',...Object.values(fields)])
        assert.ok(!exposed.includes(value),'unexpected data in failure or audit');
      return true;
    });
  });
}

test('preflight errors are classified without provider calls or audit',async()=>{
  for(const [kind,change,request] of [
    ['image_invalid',()=>{},{...data,image:'invalid'}],
    ['capability_disabled',f=>f.config.capabilities.lead_card_vision=false,data],
    ['rate_limited',f=>f.args.store.consumeRate=async()=>({allowed:false}),data],
    ['unknown',f=>f.args.store.getConfig=async()=>{throw Object.assign(Error(marker),{details:{body:marker}});},data]
  ]){
    const f=fixture();
    change(f);
    await assert.rejects(f.run(request),err=>err.details.errorClass===kind && !JSON.stringify(err).includes(marker));
    assert.deepEqual([f.calls,f.writes],[[],[]]);
  }
});
test('diagnostic buckets are bounded and no custom class or finish reason escapes',()=>{
  const {diagnostic}=require('../lib/lead-card-vision');
  for(const [ms,elapsedBucket] of [[4999,'<5s'],[5000,'5-15s'],[15000,'15-30s'],[30000,'15-30s'],[30001,'>30s']]){
    assert.deepEqual(diagnostic(marker,ms,{},{httpStatus:999,finishReason:marker,body:marker}),
      {errorClass:'unknown',elapsedBucket,finishReason:'other'});
  }
});

test('callable forwards only bounded failure details and keeps deployment stop effective',async()=>{
  const fs=require('node:fs'),vm=require('node:vm');
  const exported={};
  let killed=true;
  const f=fixture();
  class HttpsError extends Error {
    constructor(code,message,details){super(message);Object.assign(this,{code,details});}
  }
  const modules={
    'firebase-functions/v2/https':{onCall:(options,fn)=>{assert.equal(options.timeoutSeconds,90);return fn;},HttpsError},
    'firebase-functions/params':{
      defineSecret:()=>({value(){throw Error('unexpected secret access');}}),
      defineBoolean:name=>({value:()=>name==='AI_GATEWAY_KILL_SWITCH'?killed:false})
    },
    'firebase-admin/app':{initializeApp(){}},
    'firebase-admin/firestore':{getFirestore:()=>({})},
    './lib/gateway':{...require('../lib/gateway'),handleAction:args=>handleAction({...args,liveEnabled:true})},
    './lib/lead-card-vision':require('../lib/lead-card-vision'),
    './lib/store':{createFirestoreStore:()=>f.args.store},
    './lib/compatible-chat':{createCompatibleChat:()=>f.args.liveProvider},
    './lib/live-profile':{}
  };
  vm.runInNewContext(fs.readFileSync(require.resolve('../index.js'),'utf8'),
    {exports:exported,require:name=>modules[name]});
  const request={auth:f.args.auth,data};
  const matches=kind=>err=>err instanceof HttpsError && err.details.errorClass===kind &&
    !JSON.stringify(err).includes(image) && err.message==='Unable to read the card.';
  await assert.rejects(exported.aiGateway(request),matches('capability_disabled'));
  killed=false;
  await assert.rejects(exported.aiGateway({...request,data:{...data,image:'invalid'}}),matches('image_invalid'));
  assert.deepEqual(f.writes,[]);
});

// Synthetic 80x48 RGB "Test: 42" fixtures produced once with libjpeg via Pillow.
// All variants omit APP0 except jfif. The mixed case uses SOF2 and DRI=1.
// No image decoder, fixture generator or live provider needed at test time.
const jpeg=require('./jpeg-fixtures.json');
const {prepareImage,diagnostic}=require('../lib/lead-card-vision');
const bytes=key=>Buffer.from(jpeg[key],'base64');
const encode=b=>prefix+b.toString('base64');
const insert=(b,offset,extra)=>Buffer.concat([b.subarray(0,offset),extra,b.subarray(offset)]);
const mark=(b,n)=>b.indexOf(Buffer.from([255,n]));

for(const key of ['baseline','progressive','restart','mixed','jfif','icc']){
  test('synthetic JPEG '+key+' reaches mock with coding data only',async()=>{
    const f=fixture();
    const expected=['jfif','icc'].includes(key)?jpeg.baseline:jpeg[key];
    const result=await f.run({...data,image:prefix+jpeg[key]});
    assert.deepEqual(result,fields);
    assert.equal(f.calls.length,1);
    assert.ok(f.calls[0].image===prefix+expected);
    assert.doesNotMatch(JSON.stringify([result,f.writes]),/base64|imageInvalidReason|synthetic-metadata/);
  });
}

test('JFIF and ICC between progressive scans are removed without changing scan data',()=>{
  const b=bytes('progressive');
  const next=b.indexOf(Buffer.from([255,218]),mark(b,218)+2);
  assert.ok(next>0);
  for(const key of ['icc','jfif']){
    const app=bytes(key).subarray(2,2+bytes(key).length-bytes('baseline').length);
    assert.ok(prepareImage(encode(insert(b,next,app)))===prefix+jpeg.progressive);
  }
});

test('diagnoses metadata, malformed and ambiguous images before quota, provider or audit',async()=>{
  const f=fixture();
  let quota=0;
  f.args.store.consumeRate=async()=>{quota++;return {allowed:true};};
  const base=bytes('baseline'),frame=mark(base,192);
  const secondFrame=base.subarray(frame,frame+2+base.readUInt16BE(frame+2));
  const wide=bytes('baseline'); wide.writeUInt16BE(1601,frame+7);
  const zero=bytes('baseline'); zero.writeUInt16BE(0,frame+5);
  const badScan=bytes('progressive'),sos=mark(badScan,218);
  badScan[sos+2+badScan.readUInt16BE(sos+2)-2]=64;
  const badRestart=bytes('restart');badRestart[mark(badRestart,208)+1]=210;
  const noInterval=bytes('restart');noInterval.writeUInt16BE(0,mark(noInterval,221)+4);
  const malformed=bytes('icc');malformed.writeUInt16BE(65535,4);
  const progressive=bytes('progressive');
  const next=progressive.indexOf(Buffer.from([255,218]),mark(progressive,218)+2);
  const hidden=key=>encode(insert(progressive,next,bytes(key).subarray(2,2+bytes(key).length-base.length)));
  const cases=[
    ['bad_base64',prefix+jpeg.baseline+'='],['bad_base64',prefix+'AA A='],
    ['bad_soi_eoi',encode(base.subarray(2))],['bad_soi_eoi',encode(base.subarray(0,-2))],
    ['too_large',encode(Buffer.alloc(1500001))],
    ['dimensions',encode(wide)],['dimensions',encode(zero)],['progressive',encode(badScan)],
    ['exif_segment',prefix+jpeg.exif],['comment_segment',prefix+jpeg.comment],
    ['exif_segment',hidden('exif')],['comment_segment',hidden('comment')],
    ['trailing_payload',encode(Buffer.concat([base,Buffer.from('private')]))],
    ['trailing_payload',encode(Buffer.concat([base,base]))],
    ['marker_walk',encode(insert(base,frame,secondFrame))],
    ['marker_walk',encode(badRestart)],['marker_walk',encode(noInterval)],
    ['marker_walk',encode(malformed)],
    ['marker_walk',encode(insert(base,2,Buffer.from('ffdd00040000'.repeat(513),'hex')))]
  ];
  for(const [reason,url] of cases){
    await assert.rejects(f.run({...data,image:url}),err=>{
      assert.equal(err.code,'invalid-argument');
      assert.deepEqual(err.details,{errorClass:'image_invalid',imageInvalidReason:reason,elapsedBucket:'<5s'});
      assert.doesNotMatch(JSON.stringify(err),/private|synthetic-metadata|;base64,/);
      return true;
    });
  }
  assert.equal(quota,0);
  assert.deepEqual([f.calls,f.writes],[[],[]]);
  assert.equal(diagnostic('image_invalid',0,{imageInvalidReason:'private'}).imageInvalidReason,'other');
  assert.ok(!('imageInvalidReason' in diagnostic('unknown',0,{imageInvalidReason:'dimensions'})));
});
