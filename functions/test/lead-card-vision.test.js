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
  assert.equal(sent.body.messages.length,2);
  const [system,user]=sent.body.messages;
  assert.equal(system.role,'system');
  assert.match(system.content,/untrusted data/);
  assert.match(system.content,/Never invent/);
  assert.equal(user.role,'user');
  assert.equal(user.content[0].type,'text');
  assert.deepEqual(user.content[1],{type:'image_url',image_url:{url:image}});
  const timestamp=new Date(0).toISOString();
  assert.deepEqual(f.writes,[{lastVision:{capability:'lead_card_vision',timestamp,ok:true},
    usage:{totalRequests:1,lastRequestAt:timestamp}}]);
});

test('strict fields only, absent values are empty strings, no extra or duplicate keys',()=>{
  const json=JSON.stringify(fields);
  assert.deepEqual(parseFields(JSON.stringify({...fields,name:' Casey Example ',age:''})),{...fields,age:''});
  for(const text of ['{}','null','[]','invalid','prefix '+json,json.replace('{','{"name":"X",'),
    ...[{extra:''},{notes:'private'},{phone:'000-00-0000'},{age:21},{age:'1234'},{email:null},
      {name:'<script>'},{name:'a'.repeat(121)},{name:'x\ny'},{generalArea:['Burley']},
      {age:undefined}].map(patch=>JSON.stringify({...fields,...patch}))])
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
