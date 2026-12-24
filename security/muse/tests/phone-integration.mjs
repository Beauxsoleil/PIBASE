// Loopback-only integration test. The repository's Firebase config is never served.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {createServer} from 'node:http';
import {readFile,mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {initializeTestEnvironment} from '@firebase/rules-unit-testing';
import {doc,setDoc,serverTimestamp,getDocs,collection,getDoc} from 'firebase/firestore';

const projectId='demo-pibase-muse';
const auth=process.env.FIREBASE_AUTH_EMULATOR_HOST,fire=process.env.FIRESTORE_EMULATOR_HOST;
for(const host of [auth,fire])assert.match(host||'',/^127\.0\.0\.1:[0-9]+$/);
const root=new URL('../../../',import.meta.url);
const file=path=>readFile(new URL(path,root),'utf8');
const rules=await file('security/muse/firestore.rules');
const env=await initializeTestEnvironment({projectId,firestore:{rules}});
const templateId='t'.repeat(80),itemId='i'.repeat(80);
const pins=[43,74,75].map(n=>{
  const workflowId='survey-'+'a'.repeat(n-7);
  return {workflowId,templateId,itemId,version:999,targetId:[workflowId,templateId,999,itemId].join('_')};
});
const profile=await mkdtemp(join(tmpdir(),'pibase-login-'));
const password=randomUUID();
const identities={};
let chrome,server,timer;
try {
  await env.clearFirestore();
  for(const role of ['owner','assistant']){
    const email=role+'-'+randomUUID()+'@example.invalid';
    const response=await fetch('http://'+auth+'/identitytoolkit.googleapis.com/v1/accounts:signUp?key=demo-emulator',{
      method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({email,password,returnSecureToken:true})
    });
    assert.equal(response.ok,true,'Synthetic sign-up failed');
    const {localId}=await response.json();
    assert.ok(localId);
    identities[role]={email,localId};
  }
  await env.withSecurityRulesDisabled(async ctx=>{
    const db=ctx.firestore();
    for(const [role,{localId}] of Object.entries(identities)){
      await setDoc(doc(db,'access',localId),{enabled:true,role,read:true,write:role==='owner'});
    }
    // Synthetic existing pins exercise updates without publishing catalogue entries.
    for(const {targetId,...identity} of pins.slice(0,2)){
      await setDoc(doc(db,'applicants',identity.workflowId),{name:'Fictional pin',statusStage:'Packet Prep'});
      await setDoc(doc(db,'checklistInstances',targetId),{...identity,status:'not_started',
        revision:1,operationId:'seed-'+targetId.length,createdAt:serverTimestamp(),
        updatedAt:serverTimestamp(),updatedBy:identities.owner.localId});
    }
    await setDoc(doc(db,'applicants','fixture'),{name:'Fictional Record',statusStage:'Packet Prep',
      nextAction:'Synthetic reminder',nextActionDate:'2025-01-01',updatedAt:serverTimestamp(),stageEnteredAt:serverTimestamp()});
  });
  const files=new Map();
  const localize=s=>s.replace(/https:\/\/www\.gstatic\.com\/firebasejs\/[^/]+\//g,'/');
  for(const part of ['app','auth','firestore']){
    const name='firebase-'+part+'.js';
    const script=await readFile(new URL('./node_modules/firebase/'+name,import.meta.url),'utf8');
    files.set(name,localize(script));
  }
  for(const name of ['styles.css','scanner/scan.js','scanner/fields.js','scanner/diagnostics.js',
    'appointment-reminder.js','kiosk-runtime.js','events-ui.js','pibase-util.js','workflow/phone.mjs',
    'workflow/queue.mjs','workflow/diagnostics.mjs','workflow/transactions.mjs','workflow-storage-review/operations.mjs']){
    files.set(name,await file(name));
  }
  const config=localize(await file('firebase-config.js'))
    .replace(/const firebaseConfig = \{[^}]+\};/,"const firebaseConfig={projectId:'demo-pibase-muse',apiKey:'demo-emulator',appId:'demo'};")
    .replace('export const auth = getAuth(app);',`export const auth = getAuth(app);
      import {connectAuthEmulator} from '/firebase-auth.js';
      import {connectFirestoreEmulator} from '/firebase-firestore.js';
      connectAuthEmulator(auth,'http://${auth}',{disableWarnings:true});
      connectFirestoreEmulator(db,'127.0.0.1',${Number(fire.split(':')[1])});`);
  assert.ok(config.includes('connectAuthEmulator(auth')&&!config.includes('pi-base-a3a09')&&!config.includes('AIza'));
  files.set('firebase-config.js',config);
  const page=localize(await file('index.html')).replace('const WORKFLOW_ENABLED=false','const WORKFLOW_ENABLED=true')
    .replace(/<script[^>]* src="[^"]+"[^>]*><\/script>/g,'').replace(/<link[^>]+href="https:[^>]+>/g,'');
  assert.ok(page.includes('const WORKFLOW_ENABLED=true'));
  files.set('index.html',page.replace('</body>',`<script type="module" src="/exercise.js"></script></body>`));
  files.set('exercise.js',`
    const find=s=>document.querySelector(s);
    const button=(where,name)=>Array.from(document.querySelectorAll(where+' button')).find(b=>b.textContent===name);
    let step='initialize';
    const wait=async(label,fn)=>{
      step=label;
      for(let i=0;i<150;i++){if(await fn())return;await new Promise(resolve=>setTimeout(resolve,60));}
      throw Error('timeout');
    };
    const login=async email=>{
      find('#loginEmail').value=email;find('#loginPass').value=${JSON.stringify(password)};
      find('#loginBtn').click();await wait('signed-in list',()=>find('.list-card[data-id="fixture"]'));
    };
    try{
      await login(${JSON.stringify(identities.owner.email)});
      await wait('owner workspace',()=>button('#workflowHome','Today'));
      find('.list-card[data-id="fixture"]').click();
      button('#workflowDetail','Tasks').click();
      find('#workflowDetail details').open=true;
      const save=button('#workflowDetail','Save task');
      save.click();save.click();
      await wait('confirmed task',()=>button('#workflowDetail','Complete'));
      button('#workflowDetail','Complete').click();
      await wait('completed task',()=>button('#workflowDetail','Reopen'));
      button('#workflowDetail','Summary').click();
      find('#stageRail [data-stage="Waiver"]').click();find('#saveBtn').click();
      await wait('stage saved',()=>find('#saveStatus').textContent==='Saved.');
      button('#workflowDetail','History').click();
      await wait('stage history',()=>find('#workflowDetail').textContent.includes('Packet Prep → Waiver'));
      const sdk=await import('/firebase-firestore.js');
      const {db,auth}=await import('/firebase-config.js');
      const {transactions}=await import('/workflow/transactions.mjs');
      const pins=${JSON.stringify(pins)};
      const uid=auth.currentUser.uid;
      const api=transactions({...sdk,db,uid,current:()=>auth.currentUser?.uid===uid,
        approvedTemplates:[{id:pins[0].templateId,version:999,items:[pins[0].itemId],reviewed:true}]});
      for(const pin of pins){
        const size=pin.targetId.length;
        step='signed-in checklist '+size;
        const op={...pin,kind:'checklist',opId:'finish-'+size,expectedRevision:1,status:'complete',confirmed:true};
        if(size===241){
          if(!await api.submit(op).then(()=>false,e=>e.message==='invalid ID'))throw Error('length');
        }else{
          if(await api.submit(op)!=='saved'||await api.submit(op)!=='replayed')throw Error('receipt');
        }
      }
      step='long task';
      if(!await api.submit({kind:'task_complete',workflowId:'fixture',targetId:'x'.repeat(121),
        opId:'long-task',expectedRevision:1}).then(()=>false,e=>e.message==='invalid ID'))throw Error('task');

      find('#backBtn').click();
      find('#addBtn').click();
      find('#f_name').value='Fictional Second';
      find('#saveBtn').click();find('#saveBtn').click();
      find('#backBtn').click();
      await wait('mirror after leaving form',async()=>{
        const mirrors=await sdk.getDocsFromServer(sdk.collection(db,'kioskApplicants'));
        return mirrors.size===2;
      });
      find('.list-card[data-id="fixture"]').click();
      find('#newNoteText').value='Synthetic unsaved note';
      find('#backBtn').click();find('#signOutBtn').click();
      await wait('sign-out cleanup',()=>!find('#loginScreen').classList.contains('hidden')&&
        !find('#workflowDetail').childElementCount&&!find('#workflowHome').childElementCount&&!find('.list-card'));
      step='previous session removed';
      if(find('#f_name').value||find('#f_nextAction').value||find('#loginPass').value||
        find('#stageRail').childElementCount||find('#newNoteText').value)throw Error('state retained');
      await login(${JSON.stringify(identities.assistant.email)});

      const denied=await sdk.getDocsFromServer(sdk.collection(db,'adminTasks')).then(()=>false,e=>e.code==='permission-denied');
      if(!denied||find('#workflowHome').childElementCount)throw Error('role isolation');
      await fetch('/result/pass',{method:'POST'});
    }catch{await fetch('/result/'+encodeURIComponent(step),{method:'POST'});}
  `);
  let done;
  const result=new Promise(resolve=>{done=resolve;});
  server=createServer((req,res)=>{
    const name=req.url.slice(1);
    if(req.method==='POST'&&name.startsWith('result/')){
      res.end('ok');done(decodeURIComponent(name.slice(7)));return;
    }
    if(!files.has(name)){res.writeHead(404);res.end();return;}
    res.setHeader('Cache-Control','no-store');
    res.setHeader('Content-Security-Policy',`default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; connect-src 'self' http://${fire} http://${auth}; img-src 'self'`);
    res.setHeader('Content-Type',(name.endsWith('.html')?'text/html':name.endsWith('.css')?'text/css':'text/javascript')+'; charset=utf-8');
    res.end(files.get(name));
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  chrome=spawn(process.env.CHROME_BIN||'google-chrome',['--headless','--disable-background-networking','--disable-gpu','--no-first-run',
    '--window-size=390,844','--user-data-dir='+profile,'http://127.0.0.1:'+server.address().port+'/index.html'],{stdio:'ignore'});
  chrome.on('error',()=>done('browser launch failed'));
  timer=setTimeout(()=>done('browser timeout'),45000);
  assert.equal(await result,'pass');
  await env.withSecurityRulesDisabled(async ctx=>{
    const db=ctx.firestore();
    const applicants=await getDocs(collection(db,'applicants'));
    assert.equal(applicants.size,4);
    const mirrors=await getDocs(collection(db,'kioskApplicants'));
    assert.deepEqual(mirrors.docs.map(d=>d.id),applicants.docs.map(d=>d.id).filter(id=>!id.startsWith("survey-")));
    for(const d of mirrors.docs)assert.ok(!('adminTasks' in d.data())&&!('timelineEvents' in d.data()));
    for(const pin of pins.slice(0,2)){
      const item=(await getDoc(doc(db,'checklistInstances',pin.targetId))).data();
      assert.equal(item.status,'complete');
      assert.equal(item.revision,2);
    }
    const tasks=await getDocs(collection(db,'adminTasks'));
    assert.equal(tasks.size,1);assert.equal(tasks.docs[0].data().state,'completed');
    assert.equal((await getDocs(collection(db,'timelineEvents'))).size,5);
    assert.equal((await getDocs(collection(db,'workflowOps'))).size,5);
    const record=(await getDoc(doc(db,'applicants','fixture'))).data();
    assert.equal(record.nextAction,'Synthetic reminder');assert.equal(record.statusStage,'Waiver');
  });
  console.log('Signed-in owner workflow, sign-out and assistant isolation passed on loopback emulators');
}finally{
  clearTimeout(timer);chrome?.kill();server?.close();await env.cleanup();
  await rm(profile,{recursive:true,force:true,maxRetries:5});
}
