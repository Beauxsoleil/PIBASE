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

test('briefing windows, folder counts, FY pace and exact outbound allowlist',()=>{
  const data={active:8,enlisted:3,previousFY:7,cowards:6,highPriority:4,needsReview:2,missingDue:1,
    stages:{'New Lead':1,'Initial Appointment':1,'Packet Prep':1,'Processing Authorized':1,
      'Processing Scheduled':1,Waiver:1,'Q&E':1,Other:1},
    items:['2026-12-15','2026-12-16','2026-12-17','2026-12-23','2026-12-24','2027-01-15','2027-01-16']
      .map(due=>({due,name:'private',id:'private',action:'private'})),
    target:12,fiscalYear:2027,monthly:{month:'2026-12',target:2,confirmed:3},
    events:[{date:'2026-11-16',leads:100},{date:'2026-11-17',leads:4,appointments:3,notes:'private'},
      {start:'2026-12-16',qualified:2,contracts:1,poc:'private'},{date:'2026-12-17',contracts:20}]};
  const summary=core.summarize(data,today);
  assert.deepEqual([summary.dueNext7,summary.dueNext30,summary.highPriority,summary.cowards,summary.previousFY],[2,4,4,6,7]);
  assert.equal(summary.fiscal.percent,25);
  assert.equal(summary.fiscal.pace.toFixed(1),'0.9');
  const metrics=core.aggregateMetrics(summary);
  assert.ok(Object.isFrozen(metrics));
  assert.deepEqual(metrics,{active:8,stageEarly:2,stageProcessing:4,stageQE:1,stageEnlisted:3,
    overdue:1,dueToday:1,dueNext7:2,missingActionOrDate:1,stale30:2,
    monthlyTarget:2,monthlyConfirmed:3,monthlyRemaining:0,fyTarget:12,fyEnlisted:3,fyRemaining:9,
    events:2,leads:4,appointments:3,qualified:2,contracts:1});
});
test('missing mission and event data are omitted, loaded empty events count as zero',()=>{
  const metrics=core.aggregateMetrics(core.summarize({},today));
  assert.equal(Object.keys(metrics).length,10);
  assert.ok(Object.values(metrics).every(n=>n===0));
  const summary=core.summarize({events:[],target:1,enlisted:2,fiscalYear:2026},today);
  assert.equal(summary.fiscal.remaining,0);
  assert.equal(summary.fiscal.pace,null);
  assert.equal(core.aggregateMetrics(summary).events,0);
});

test('phone preview is single-use, invalidated on refresh and never mixed with chat',async()=>{
  const vm=require('node:vm');
  class Element {
    constructor(){
      this.children=[];
      this.style={};
      this.classList={add(){},remove(){},toggle(){},contains(){return false;}};
    }
    appendChild(child){this.children.push(child);}
    replaceChildren(){this.children=[];}
    setAttribute(){}
    addEventListener(event,fn){this[event]=fn;}
    all(){return [this,...this.children.flatMap(child=>child.all())];}
  }
  const document={body:new Element(),head:new Element(),getElementById:()=>new Element(),
    querySelector:()=>null,createElement:()=>new Element(),addEventListener(){}};
  const listeners={}, calls=[];
  const window={PibaseBoudreauxCore:core,innerWidth:390,setInterval(){},dispatchEvent(){},
    addEventListener:(name,fn)=>{listeners[name]=fn;}};
  const notice='Reply was cut off. Try the topic again.';
  const bridge={requestAggregate:async metrics=>{
    calls.push(metrics);
    return {text:'synthetic reply',truncated:calls.length===1};
  }};
  const source=fs.readFileSync(path.join(__dirname,'../boudreaux-mobile.js'),'utf8');
  vm.runInNewContext(source.replaceAll("import('./boudreaux-gateway.js')",'Promise.resolve(mockBridge)'),
    {window,document,mockBridge:bridge,location:{pathname:'/'},Image:class {},Event});
  const refresh=()=>listeners['pibase:boudreaux-data']({detail:{ready:true,active:2,items:[]}});
  const find=text=>document.body.all().find(n=>n.textContent===text);
  const review=()=>find('Review counts for STARK');
  const confirm=()=>find('Confirm and send once');
  refresh();
  document.body.all().find(n=>n.id==='boudreauxLaunch').click();
  assert.equal(review(),undefined);
  listeners['pibase:ai-owner']({detail:{verified:true,aggregateReady:true}});
  review().click();
  find('Cancel').click();
  review().click();
  const stale=confirm();
  refresh();
  await stale.click();
  assert.equal(calls.length,0);
  review().click();
  const shown=Object.fromEntries(document.body.all().filter(n=>n.className==='bd-row')
    .map(n=>[n.children[0].textContent,Number(n.children[1].textContent)]));
  const submit=confirm();
  await Promise.all([submit.click(),submit.click()]);
  assert.deepEqual(calls,[shown]);
  assert.ok(find('synthetic reply'));
  assert.ok(find(notice));
  assert.equal(confirm(),undefined);
  find('Back to Briefing').click();
  review().click();
  assert.equal(calls.length,1);
  await confirm().click();
  assert.equal(calls.length,2);
  assert.ok(find('synthetic reply'));
  assert.equal(find(notice),undefined);
});

test('Tracker review requires explicit fields, previews exactly once and clears on record change',async()=>{
  const vm=require('node:vm');
  class Node {
    constructor(tag){this.tag=tag;this.style={};this.children=[];this.checked=false;}
    appendChild(child){this.children.push(child);}
    replaceChildren(){this.children=[];}
    setAttribute(){}
    showModal(){}
    close(){}
    remove(){body.children=[];}
    all(){return [this,...this.children.flatMap(n=>n.all())];}
  }
  const body=new Node('body'),calls=[];
  const window=new EventTarget();
  const document={body,createElement:tag=>new Node(tag)};
  const requestReviewed=async(action,snapshot)=>{
    calls.push({action,snapshot});
    return {text:'<b>plain text</b>',truncated:true};
  };
  const source=fs.readFileSync(path.join(__dirname,'../boudreaux-review.js'),'utf8')
    .replace("import {requestReviewed} from './boudreaux-gateway.js';",'')
    .replace('export function reviewTurn','function reviewTurn');
  const env={document,window,requestReviewed,TextEncoder};
  vm.runInNewContext(source,env);
  const find=label=>body.all().find(n=>n.textContent===label);
  const tag=name=>body.all().filter(n=>n.tag===name);
  function open(){
    env.reviewTurn({action:'askIdentifiable',fields:{name:'Private',stage:'Q&E',phone:'208-555-0100'},current:()=>true});
    assert.equal(tag('input').length,3);
    assert.ok(tag('input').every(n=>!n.checked));
    tag('textarea')[0].value='What next?';
    find('Review exact message').onclick();
    assert.equal(find('Confirm and send once'),undefined);
    tag('input')[1].checked=true;
    find('Review exact message').onclick();
    return find('Confirm and send once');
  }
  open();
  find('Cancel').onclick();
  const stale=open();
  window.dispatchEvent(new Event('pibase:record-change'));
  await stale.onclick();
  assert.equal(calls.length,0);
  const submit=open();
  const preview=tag('pre')[0].textContent;
  assert.equal(preview,JSON.stringify({question:'What next?',context:{stage:'Q&E'}}));
  await Promise.all([submit.onclick(),submit.onclick()]);
  assert.equal(calls.length,1);
  assert.equal(JSON.stringify(calls[0].snapshot),preview);
  assert.ok(find('<b>plain text</b>'));
  assert.ok(find('Reply was cut off. Try the topic again.'));
  find('Close').onclick();
  assert.equal(body.children.length,0);
});

test('only vision uses the extended callable deadline',async()=>{
  const source=fs.readFileSync(path.join(__dirname,'..','boudreaux-gateway.js'),'utf8');
  const calls=[];
  const bridge={
    app:{},auth:{currentUser:{}},getFunctions:()=>({}),
    httpsCallable:(_,name,{timeout})=>async({action})=>{
      calls.push([name,action,timeout]);
      return {data:{mock:true,text:'ok'}};
    }
  };
  require('node:vm').runInNewContext(source.replace(/^import .*$/gm,'').replace(/^export /gm,''),bridge);
  await bridge.readLeadCard('synthetic',()=>true);
  await bridge.requestDemo('plan_week');
  assert.deepEqual(calls,[['aiGateway','leadCardVision',100000],['aiGateway','boudreauxDemo',25000]]);
});
