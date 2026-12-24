// Run after canonical rules suite, only with local Firestore emulator.
// No production project name, credentials, network or applicant fixtures.
import {before,after,beforeEach,test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {initializeTestEnvironment,assertSucceeds,assertFails} from '@firebase/rules-unit-testing';
import {doc,collection,getDoc,getDocs,setDoc,updateDoc,deleteDoc,serverTimestamp,writeBatch,runTransaction} from 'firebase/firestore';
import {planOperation} from '../../../workflow-storage-review/operations.mjs';

const marker='    match /{path=**} { allow read, write: if false; }';
let env;
before(async()=>{
  assert.match(process.env.FIRESTORE_EMULATOR_HOST||'',/^(127\.0\.0\.1|localhost):[0-9]+$/,'Local emulator required; refuse live connections');
  const base=await readFile(new URL('../firestore.rules',import.meta.url),'utf8');
  const mirror=await readFile(new URL('../../../firestore.rules',import.meta.url),'utf8');
  assert.equal(base,mirror,'Canonical and mirror must match');
  const fragment=await readFile(new URL('../workflow-review.rules.fragment',import.meta.url),'utf8');
  assert.equal(base.split(marker).length,2,'Fail if insertion point is not unique');
  for(const rules of [base,mirror]){
    assert.equal(rules.split(fragment).length,2);
    assert.ok(rules.includes(fragment+marker));
    assert.equal(rules.split('function wfId(').length,2);
  }
  env=await initializeTestEnvironment({projectId:'demo-pibase-muse',firestore:{rules:base}});
});
after(async()=>{await env?.cleanup()});
beforeEach(async()=>{
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async ctx=>{
    const db=ctx.firestore();
    for(const [uid,data] of Object.entries({
      'synthetic-owner':{role:'owner',enabled:true},'disabled-owner':{role:'owner',enabled:false},
      reader:{role:'reader',enabled:true},writer:{role:'writer',enabled:true,write:true},
      assistant:{role:'assistant',enabled:true,read:true,write:true},readonly:{role:'assistant',enabled:true,read:true,write:false},
      reviewer:{role:'reviewer',enabled:true,read:true},kiosk:{role:'kiosk',enabled:true},sync:{role:'sync',enabled:true,read:true,write:true}
    })) await setDoc(doc(db,'access',uid),data);
    for(const version of [1,2,3,4])await setDoc(doc(db,'workflowCatalogue','admin_'+version),{
      status:version===4?'draft':'approved',stage:'Packet Prep',items:['receipt'],
      verifiedAt:new Date('2000-01-01'),reviewDueAt:new Date(version===3?'2001-01-01':'2099-01-01')
    });
    await setDoc(doc(db,'applicants/fictional-a'),{name:'Synthetic Record',statusStage:'Packet Prep',stageEnteredAt:serverTimestamp(),updatedAt:serverTimestamp(),nextAction:'Synthetic reminder',nextActionDate:'2026-12-24'});
  });
});
const db=(uid,provider='password')=>env.authenticatedContext(uid,{firebase:{sign_in_provider:provider}}).firestore();
const applicant={statusStage:'Packet Prep',updatedAtToken:'old',archived:false,hasLegacyReminder:true};
const taskOp={opId:'test-add',kind:'task_add',workflowId:'fictional-a',targetId:'test-add',expectedRevision:0,actionType:'document_receipt',dueDay:'2026-12-24'};
const plan=(op,actor='synthetic-owner',extra={})=>planOperation({op,actor,time:'2026-12-23T12:00:00Z',serverTime:serverTimestamp(),applicant,...extra});
function paired(plan) {
  const event=plan.writes[1].data;
  return [...plan.writes,{collection:'workflowOps/'+event.workflowId+'/heads',id:'current',
    data:{operationId:event.operationId,at:serverTimestamp()}}];
}
const commit=(client,writes)=>{const batch=writeBatch(client);for(const w of writes){const ref=doc(client,w.collection,w.id);if(w.mode==='patch')batch.update(ref,w.data);else batch.set(ref,w.data)}return batch.commit()};
const owner=()=>db('synthetic-owner');
test('owner can add task via paired receipt; direct writes, unknown fields and ledger edits denied',async()=>{
  const client=owner(), p=plan(taskOp);
  await assertFails(commit(client,[p.writes[0]]));
  await assertFails(commit(client,[p.writes[1],p.writes[2]]));
  const injected=p.writes.map((w,i)=>i===0?{...w,data:{...w.data,note:'Synthetic injection'}}:w);
  await assertFails(commit(client,injected));
  await assertSucceeds(commit(client,p.writes));
  for(const c of ['adminTasks','workflowOps','timelineEvents'])await assertSucceeds(getDoc(doc(client,c,'test-add')));
  await assertFails(commit(client,p.writes));
  await assertFails(updateDoc(doc(client,'workflowOps/test-add'),{after:'cancelled'}));
  await assertFails(deleteDoc(doc(client,'timelineEvents/test-add')));
  await assertFails(deleteDoc(doc(client,'adminTasks/test-add')));
});
test('all non-owner roles denied reads, lists and writes in every new collection',async()=>{
  await assertSucceeds(commit(owner(),plan(taskOp).writes));
  const checklistOp={opId:'check-one',kind:'checklist',workflowId:'fictional-a',targetId:'fictional-a_admin_1_receipt',expectedRevision:0,templateId:'admin',version:1,itemId:'receipt',status:'needs_review',confirmed:true};
  const templates=[{id:'admin',version:1,reviewed:true,items:['receipt']}];
  await assertSucceeds(commit(owner(),plan(checklistOp,'synthetic-owner',{approvedTemplates:templates}).writes));
  const clients=[db('reader'),db('writer'),db('assistant'),db('readonly'),db('reviewer'),db('kiosk','anonymous'),db('kiosk'),db('sync'),db('disabled-owner'),db('synthetic-owner','anonymous'),db('unknown'),env.unauthenticatedContext().firestore()];
  for(const client of clients){
    for(const [c,i] of [['workflowOps/fictional-a/heads','current'],
      ['events/example/workflowReviews','aar'],['eventResults/example/workflowReviews','aar'],
      ['workflowCatalogue','admin_1'],['adminTasks','test-add'],['workflowOps','test-add'],['timelineEvents','test-add'],['checklistInstances',checklistOp.targetId]]){
      await assertFails(getDoc(doc(client,c,i)));
      await assertFails(getDocs(collection(client,c)));
      await assertFails(setDoc(doc(client,c,i),{synthetic:true}));
      await assertFails(updateDoc(doc(client,c,i),{synthetic:true}));
      await assertFails(deleteDoc(doc(client,c,i)));
    }
    await assertFails(commit(client,plan({...taskOp,opId:'denied-add',targetId:'denied-add'}).writes));
  }
});
test('stale task update and forged transitions denied, one completion succeeds',async()=>{
  const client=owner();await assertSucceeds(commit(client,plan(taskOp).writes));
  const target=(await getDoc(doc(client,'adminTasks/test-add'))).data();
  const op={opId:'complete-one',kind:'task_complete',workflowId:'fictional-a',targetId:'test-add',expectedRevision:1};
  const p=plan(op,'synthetic-owner',{target});
  await assertSucceeds(commit(client,p.writes));
  assert.equal((await getDoc(doc(client,'adminTasks/test-add'))).data().state,'completed');
  const stale=plan({...op,opId:'stale-complete'},'synthetic-owner',{target});
  await assertFails(commit(client,stale.writes));
  assert.equal((await getDoc(doc(client,'applicants/fictional-a'))).data().statusStage,'Packet Prep');
});
test('new stage receipt requires actual paired stage change and timestamp',async()=>{
  const client=owner(),op={opId:'stage-one',kind:'stage',workflowId:'fictional-a',targetId:'fictional-a',expectedRevision:0,expectedUpdatedAt:'old',expectedStage:'Packet Prep',stage:'Waiver'};
  const p=plan(op);
  await assertFails(commit(client,p.writes.slice(1)));
  await assertFails(commit(client,p.writes));
  const duplicate=plan({...op,opId:'stage-two'});
  await assertFails(commit(client,[...paired(p),...duplicate.writes.slice(1)]));
  await assertSucceeds(commit(client,paired(p)));
  const head=doc(client,'workflowOps/fictional-a/heads/current');
  await assertFails(deleteDoc(head));
  await assertFails(getDoc(doc(db('assistant'),'workflowOps/fictional-a/heads/current')));
  await assertFails(setDoc(head,{operationId:'stage-one',at:serverTimestamp()}));
  const a=(await getDoc(doc(client,'applicants/fictional-a'))).data();
  const event=(await getDoc(doc(client,'timelineEvents/stage-one'))).data();
  assert.equal(a.statusStage,'Waiver');assert.equal(event.before,'Packet Prep');assert.equal(event.after,'Waiver');assert.ok(a.stageEnteredAt.isEqual(event.at));assert.equal(a.nextAction,'Synthetic reminder');
  await assertFails(commit(client,p.writes));
});
test('legacy conversion deterministic: original reminder preserved and second write denied',async()=>{
  const client=owner(),op={...taskOp,opId:'legacy-fictional-a',targetId:'legacy-fictional-a',kind:'task_legacy'};
  const p=plan(op);await assertSucceeds(commit(client,p.writes));await assertFails(commit(client,p.writes));
  assert.equal((await getDoc(doc(client,'applicants/fictional-a'))).data().nextAction,'Synthetic reminder');
});
test('canonical writer routes still work, and no workflow data leaks through mirrors',async()=>{
  const client=owner();
  await assertSucceeds(updateDoc(doc(client,'applicants/fictional-a'),{statusStage:'Waiver',stageEnteredAt:serverTimestamp()}));
  await assertFails(setDoc(doc(client,'kioskApplicants/fictional-a'),{name:'Synthetic mirror',updatedAt:serverTimestamp(),adminTasks:[]}));
  await assertFails(setDoc(doc(client,'events/fictional-event'),{name:'Synthetic event',notes:'not allowed'}));
});
test('archive and restore pair events, task retained, archived task operation denied',async()=>{
  const client=owner();
  await assertSucceeds(commit(client,plan(taskOp).writes));
  const archive={opId:'archive-one',kind:'archive',workflowId:'fictional-a',targetId:'fictional-a',expectedRevision:0,expectedUpdatedAt:'old',expectedStage:'Packet Prep',folder:'cowards'};
  await assertSucceeds(commit(client,paired(plan(archive))));
  assert.equal((await getDoc(doc(client,'applicants/fictional-a'))).data().archived,true);
  assert.equal((await getDoc(doc(client,'adminTasks/test-add'))).data().state,'open');
  await assertFails(commit(client,plan({...taskOp,opId:'archived-add',targetId:'archived-add'}).writes));
  const {folder,...base}=archive;
  const restore={...base,opId:'restore-one',kind:'restore',restoreStage:'Packet Prep'};
  await assertSucceeds(commit(client,paired(plan(restore,'synthetic-owner',{applicant:{...applicant,archived:true,archiveFolder:'cowards'}}))));
  assert.equal((await getDoc(doc(client,'applicants/fictional-a'))).data().archived,false);
  assert.equal((await getDoc(doc(client,'timelineEvents/restore-one'))).data().kind,'restore');
});
test('checklist versions retain independent manual statuses and immutable identity',async()=>{
  const client=owner();
  const templates=[1,2].map(version=>({id:'admin',version,reviewed:true,items:['receipt']}));
  const one={opId:'check-one',kind:'checklist',workflowId:'fictional-a',targetId:'fictional-a_admin_1_receipt',expectedRevision:0,templateId:'admin',version:1,itemId:'receipt',status:'complete',confirmed:true};
  const two={...one,opId:'check-two',targetId:'fictional-a_admin_2_receipt',version:2,status:'not_started'};
  await assertSucceeds(commit(client,plan(one,'synthetic-owner',{approvedTemplates:templates}).writes));
  await assertSucceeds(commit(client,plan(two,'synthetic-owner',{approvedTemplates:templates}).writes));
  assert.equal((await getDoc(doc(client,'checklistInstances',one.targetId))).data().status,'complete');
  assert.equal((await getDoc(doc(client,'checklistInstances',two.targetId))).data().status,'not_started');
  await assertFails(updateDoc(doc(client,'checklistInstances',one.targetId),{version:2}));
});
test('transaction retry rejects competing stale completion rather than overwriting',async()=>{
  const client=owner();
  await assertSucceeds(commit(client,plan(taskOp).writes));
  const attempt=(suffix)=>runTransaction(client,async tx=>{
    const op={opId:'race-'+suffix,kind:'task_complete',workflowId:'fictional-a',targetId:'test-add',expectedRevision:1};
    const ledger=await tx.get(doc(client,'workflowOps',op.opId));
    const target=await tx.get(doc(client,'adminTasks','test-add'));
    const record=await tx.get(doc(client,'applicants','fictional-a'));
    assert.equal(ledger.exists(),false);
    const p=plan(op,'synthetic-owner',{target:target.data(),applicant:record.data()});
    for(const w of p.writes) tx.set(doc(client,w.collection,w.id),w.data);
  });
  const settled=await Promise.allSettled([attempt('one'),attempt('two')]);
  assert.equal(settled.filter(x=>x.status==='fulfilled').length,1);
  assert.equal(settled.filter(x=>x.status==='rejected').length,1);
  const t=(await getDoc(doc(client,'adminTasks','test-add'))).data();
  assert.equal(t.state,'completed');assert.equal(t.revision,2);
  const all=await getDocs(collection(client,'timelineEvents'));
  assert.equal(all.size,2);
});

test('private event reviews retain parent keys, reject role leakage and stale updates',async()=>{
  const client=owner();
  for(const parent of ['events','eventResults']){
    const key='synthetic-uid_20261223';
    const ref=doc(client,parent,key,'workflowReviews','aar');
    const data={expected:'Synthetic plan',actual:'',sustain:'',improve:'',actionType:'admin_followup',
      dueDay:null,revision:1,followUpId:'synthetic-follow',updatedAt:serverTimestamp(),updatedBy:'synthetic-owner'};
    await assertFails(setDoc(ref,data));
    const original=parent==='events'?{name:'Fictional visit'}:{summary:'Fictional visit',start:'2026-12-23'};
    await setDoc(doc(client,parent,key),original);
    for(const key of Object.keys(data)){
      const partial={...data};
      delete partial[key];
      await assertFails(setDoc(ref,partial));
    }
    await assertFails(setDoc(ref,{...data,followUpId:'x'.repeat(121)}));
    await assertFails(setDoc(ref,{...data,privateNote:'unexpected'}));
    await assertFails(setDoc(ref,{...data,expected:'x'.repeat(241)}));
    await assertSucceeds(setDoc(ref,data));
    await assertFails(setDoc(ref,data));
    await assertSucceeds(setDoc(ref,{...data,actual:'Reviewed',revision:2}));
    await assertFails(deleteDoc(ref));
    for(const uid of ['assistant','reviewer','sync','kiosk','disabled-owner']){
      const other=doc(db(uid),parent,key,'workflowReviews','aar');
      await assertFails(getDoc(other));
      await assertFails(setDoc(other,{...data,revision:3,updatedBy:uid}));
    }
    assert.deepEqual((await getDoc(doc(db('kiosk'),parent,key))).data(),original);
  }
});

test('candidate catalogue rejects draft, expired, missing and unlisted items even with a forged client approval',async()=>{
  const client=owner();
  await assertFails(setDoc(doc(client,'workflowCatalogue/admin_1'),{status:'approved'}));
  for(const [version,itemId] of [[3,'receipt'],[4,'receipt'],[5,'receipt'],[1,'other']]){
    const op={opId:'catalog-'+version,kind:'checklist',workflowId:'fictional-a',
      targetId:'fictional-a_admin_'+version+'_'+itemId,expectedRevision:0,templateId:'admin',version,
      itemId,status:'complete',confirmed:true};
    const approvedTemplates=[{id:'admin',version,reviewed:true,items:[itemId]}];
    await assertFails(commit(client,plan(op,'synthetic-owner',{approvedTemplates}).writes));
  }
});
test('server rejects impossible calendar dates even on matching receipts',async()=>{
  for(const [dueDay,allowed] of [['2026-02-29',false],['2100-02-29',false],['2026-04-31',false],['2000-02-29',true],['2028-02-29',true]]){
    const id='day-'+dueDay;
    const p=plan({...taskOp,opId:id,targetId:id});
    for(const w of p.writes)w.data.dueDay=dueDay;
    await (allowed?assertSucceeds:assertFails)(commit(owner(),p.writes));
  }
});

// Construct wire data directly so the planner's independent ID limit cannot mask a rules failure.
async function itemFixture(client,length=43){
  const workflowId='survey-'+'a'.repeat(length-7);
  const templateId='t'.repeat(80), itemId='i'.repeat(80), version=999;
  const targetId=[workflowId,templateId,version,itemId].join('_');
  const catalogue='workflowCatalogue/'+templateId+'_999';
  const record='applicants/'+workflowId;
  await env.withSecurityRulesDisabled(async ctx=>{
    const admin=ctx.firestore();
    await setDoc(doc(admin,record),{name:'Synthetic',statusStage:'Packet Prep'});
    await setDoc(doc(admin,catalogue),{stage:'Packet Prep',status:'approved',items:[itemId],
      verifiedAt:new Date('2000-01-01'),reviewDueAt:new Date('2099-01-01')});
  });
  const ref=doc(client,'checklistInstances',targetId);
  async function writes(operationId,revision=1){
    const actor='synthetic-owner', at=serverTimestamp();
    const common={workflowId,templateId,itemId,version,operationId,revision};
    const status=revision===1?'not_started':'complete';
    const data={...common,status,updatedAt:at,updatedBy:actor,
      createdAt:revision===1?at:(await getDoc(ref)).data().createdAt};
    const receipt={...common,targetId,actor,at,kind:'checklist',actionType:'',dueDay:null,
      before:revision===1?'':'not_started',after:status};
    return [{collection:'checklistInstances',id:targetId,data},
      ...['workflowOps','timelineEvents'].map(collection=>({collection,id:operationId,data:receipt}))];
  }
  return {ref,writes,catalogue,record};
}
for(const length of [43,74,75])test('composite checklist ID length '+(length+166),async()=>{
  const client=owner(), {ref,writes}=await itemFixture(client,length);
  assert.equal(ref.id.length,length+166);
  const create=await writes('pin');
  if(length===75)return assertFails(commit(client,create));
  await assertSucceeds(commit(client,create));
  const change=await writes('finish',2);
  await assertFails(commit(client,change.slice(0,2)));
  await assertSucceeds(commit(client,change));
  for(const op of ['pin','finish']){
    const receipt=(await getDoc(doc(client,'workflowOps',op))).data();
    assert.equal(receipt.targetId,ref.id);
    assert.deepEqual(receipt,(await getDoc(doc(client,'timelineEvents',op))).data());
  }
  await assertFails(deleteDoc(ref));
});
test('121 character task and independent operation IDs denied',async()=>{
  const client=owner(),long='x'.repeat(121);
  const writes=plan(taskOp).writes;
  writes[0].id=long;
  writes[0].data.operationId=long;
  for(const w of writes.slice(1)){w.id=long;w.data.operationId=long;w.data.targetId=long;}
  await assertFails(commit(client,writes));
  const fixture=await itemFixture(client);
  await assertFails(commit(client,await fixture.writes(long)));
});
for(const reason of ['expiry','stage'])test('pinned item survives '+reason+' but new pins fail',async()=>{
  const client=owner(),f=await itemFixture(client);
  const adjust=valid=>env.withSecurityRulesDisabled(ctx=>{
    const admin=ctx.firestore();
    return reason==='expiry'
      ? updateDoc(doc(admin,f.catalogue),{reviewDueAt:new Date(valid?'2099-01-01':'2001-01-01')})
      : updateDoc(doc(admin,f.record),{statusStage:valid?'Packet Prep':'Waiver'});
  });
  await adjust(false);
  await assertFails(commit(client,await f.writes('blocked')));
  await adjust(true);
  await assertSucceeds(commit(client,await f.writes('pin')));
  await adjust(false);
  await assertFails(commit(client,await f.writes('skip',3)));
  await assertSucceeds(commit(client,await f.writes('finish',2)));
  assert.equal((await getDoc(f.ref)).data().status,'complete');
});
test('owner cannot manage catalogue or split, mismatch or delete receipts',async()=>{
  const client=owner(),ref=doc(client,'workflowCatalogue/admin_1');
  await assertFails(getDoc(ref));
  await assertFails(getDocs(collection(client,'workflowCatalogue')));
  await assertFails(deleteDoc(ref));
  const [task,event,op]=plan(taskOp).writes;
  await assertFails(commit(client,[task,event]));
  await assertFails(commit(client,[task,op]));
  await assertFails(commit(client,[task,op,{...event,data:{...event.data,before:'different'}}]));
  await assertSucceeds(commit(client,[task,event,op]));
  await assertFails(deleteDoc(doc(client,'workflowOps/test-add')));
});
test('Auth emulator anonymous token cannot access owner storage',async()=>{
  const host=process.env.FIREBASE_AUTH_EMULATOR_HOST;
  assert.match(host||'',/^(127\.0\.0\.1|localhost):[0-9]+$/);
  const response=await fetch('http://'+host+'/identitytoolkit.googleapis.com/v1/accounts:signUp?key=demo-emulator',{
    method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({returnSecureToken:true})
  });
  assert.ok(response.ok);
  const {idToken,localId}=await response.json();
  assert.ok(idToken && localId);
  await env.withSecurityRulesDisabled(ctx=>setDoc(doc(ctx.firestore(),'access',localId),{role:'owner',enabled:true}));
  const result=await fetch('http://'+process.env.FIRESTORE_EMULATOR_HOST+
    '/v1/projects/demo-pibase-muse/databases/(default)/documents/adminTasks',{
      headers:{Authorization:'Bearer '+idToken}
    });
  assert.equal(result.status,403);
});
