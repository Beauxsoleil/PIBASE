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
  env=await initializeTestEnvironment({projectId:'demo-pibase-muse',firestore:{rules:base.replace(marker,()=>fragment+'\n'+marker)}});
});
after(async()=>{await env?.cleanup()});
beforeEach(async()=>{
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async ctx=>{
    const db=ctx.firestore();
    for(const [uid,data] of Object.entries({
      'synthetic-owner':{role:'owner',enabled:true},'disabled-owner':{role:'owner',enabled:false},
      assistant:{role:'assistant',enabled:true,read:true,write:true},readonly:{role:'assistant',enabled:true,read:true,write:false},
      reviewer:{role:'reviewer',enabled:true,read:true},kiosk:{role:'kiosk',enabled:true},sync:{role:'sync',enabled:true,read:true,write:true}
    })) await setDoc(doc(db,'access',uid),data);
    await setDoc(doc(db,'applicants/fictional-a'),{name:'Synthetic Record',statusStage:'Packet Prep',stageEnteredAt:serverTimestamp(),updatedAt:serverTimestamp(),nextAction:'Synthetic reminder',nextActionDate:'2026-12-24'});
  });
});
const db=(uid,provider='password')=>env.authenticatedContext(uid,{firebase:{sign_in_provider:provider}}).firestore();
const applicant={statusStage:'Packet Prep',updatedAtToken:'old',archived:false,hasLegacyReminder:true};
const taskOp={opId:'test-add',kind:'task_add',workflowId:'fictional-a',targetId:'test-add',expectedRevision:0,actionType:'document_receipt',dueDay:'2026-12-24'};
const plan=(op,actor='synthetic-owner',extra={})=>planOperation({op,actor,time:'2026-12-23T12:00:00Z',serverTime:serverTimestamp(),applicant,...extra});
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
  const clients=[db('assistant'),db('readonly'),db('reviewer'),db('kiosk','anonymous'),db('kiosk'),db('sync'),db('disabled-owner'),db('synthetic-owner','anonymous'),db('unknown'),env.unauthenticatedContext().firestore()];
  for(const client of clients){
    for(const [c,i] of [['adminTasks','test-add'],['workflowOps','test-add'],['timelineEvents','test-add'],['checklistInstances',checklistOp.targetId]]){
      await assertFails(getDoc(doc(client,c,i)));
      await assertFails(getDocs(collection(client,c)));
      await assertFails(setDoc(doc(client,c,'forbidden'),{synthetic:true}));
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
  await assertSucceeds(commit(client,p.writes));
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
  await assertSucceeds(commit(client,plan(archive).writes));
  assert.equal((await getDoc(doc(client,'applicants/fictional-a'))).data().archived,true);
  assert.equal((await getDoc(doc(client,'adminTasks/test-add'))).data().state,'open');
  await assertFails(commit(client,plan({...taskOp,opId:'archived-add',targetId:'archived-add'}).writes));
  const {folder,...base}=archive;
  const restore={...base,opId:'restore-one',kind:'restore',restoreStage:'Packet Prep'};
  await assertSucceeds(commit(client,plan(restore,'synthetic-owner',{applicant:{...applicant,archived:true,archiveFolder:'cowards'}}).writes));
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
