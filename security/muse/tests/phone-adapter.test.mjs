// Run after canonical rules suite, only with local Firestore emulator.
// No production project name, credentials, network or applicant fixtures.
import {before,after,beforeEach,test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {initializeTestEnvironment,assertSucceeds,assertFails} from '@firebase/rules-unit-testing';
import {doc,collection,getDoc,getDocs,setDoc,updateDoc,deleteDoc,serverTimestamp,writeBatch,runTransaction} from 'firebase/firestore';
import {planOperation} from '../../../workflow-storage-review/operations.mjs';

let env;
before(async()=>{
  assert.match(process.env.FIRESTORE_EMULATOR_HOST||'',/^127\.0\.0\.1:[0-9]+$/);
  const rules=await readFile(new URL('../firestore.rules',import.meta.url),'utf8');
  env=await initializeTestEnvironment({projectId:'demo-pibase-muse',firestore:{rules}});
});
after(async()=>{await env?.cleanup()});
beforeEach(async()=>{
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async ctx=>{
    const db=ctx.firestore();
    await setDoc(doc(db,'access/synthetic-owner'),{enabled:true,role:'owner'});
    await setDoc(doc(db,'applicants/fictional-a'),{name:'Synthetic Record',statusStage:'Packet Prep',stageEnteredAt:serverTimestamp(),updatedAt:serverTimestamp(),nextAction:'Synthetic reminder',nextActionDate:'2026-12-24'});
  });
});
const db=(uid,provider='password')=>env.authenticatedContext(uid,{firebase:{sign_in_provider:provider}}).firestore();
const taskOp={opId:'test-add',kind:'task_add',workflowId:'fictional-a',targetId:'test-add',expectedRevision:0,actionType:'document_receipt',dueDay:'2026-12-24'};
const owner=()=>db('synthetic-owner');
import {transactions} from '../../../workflow/transactions.mjs';
const adapter = client => transactions({db:client,doc,runTransaction,serverTimestamp,
  uid:'synthetic-owner',current:()=>true});
test('phone adapter recognizes durable replay, rejects collisions and stale saves',async()=>{
  const client=owner(), api=adapter(client);
  assert.equal(await api.submit(taskOp),'saved');
  assert.equal(await adapter(client).submit(taskOp),'replayed');
  await assert.rejects(api.submit({...taskOp,dueDay:null}),/already used/);
  const ref=doc(client,'applicants','fictional-a');
  const original={...(await getDoc(ref)).data(),id:ref.id};
  const patch={updatedAt:serverTimestamp(),updatedBy:'synthetic-owner',statusStage:'Waiver'};
  await api.saveApplicant(original,patch,'actual-stage');
  await assert.rejects(api.saveApplicant(original,patch,'stale-stage'),/Reload/);
  assert.equal((await getDoc(doc(client,'workflowOps','stale-stage'))).exists(),false);
  const event=(await getDoc(doc(client,'timelineEvents','actual-stage'))).data();
  assert.ok(event.at.isEqual((await getDoc(ref)).data().stageEnteredAt));
});
test('phone adapter preserves legacy alias, handles enlisted filing and excludes archived tasks',async()=>{
  const client=owner(), api=adapter(client), ref=doc(client,'applicants','fictional-a');
  await updateDoc(ref,{statusStage:'DEP'});
  const original={...(await getDoc(ref)).data(),id:ref.id};
  await api.saveApplicant(original,{updatedBy:'synthetic-owner',updatedAt:serverTimestamp(),
    statusStage:'Enlisted',archived:true,archiveFolder:'enlisted'},'filing');
  const event=(await getDoc(doc(client,'timelineEvents','filing'))).data();
  assert.equal(event.before,'Q&E');
  assert.equal(event.kind,'archive');
  await assert.rejects(api.submit(taskOp),/Reload/);
});
test('follow-up uses the saved AAR revision and never copies review text',async()=>{
  const client=owner(), api=adapter(client);
  const ref=doc(client,'events','synthetic-school','workflowReviews','aar');
  await setDoc(doc(client,'events','synthetic-school'),{name:'Fictional visit'});
  const data={expected:'Synthetic private review',actual:'',sustain:'',improve:'',
    actionType:taskOp.actionType,dueDay:taskOp.dueDay,followUpId:taskOp.opId,
    revision:1,updatedAt:serverTimestamp(),updatedBy:'synthetic-owner'};
  await setDoc(ref,data);
  await setDoc(ref,{...data,revision:2});
  await assert.rejects(api.submit(taskOp,{ref,revision:1}),/Review changed/);
  await assert.rejects(api.submit({...taskOp,dueDay:null},{ref,revision:2}),/Review changed/);
  assert.equal((await getDoc(doc(client,'adminTasks',taskOp.opId))).exists(),false);
  assert.equal(await api.submit(taskOp,{ref,revision:2}),'saved');
  assert.equal(await api.submit(taskOp,{ref,revision:2}),'replayed');
  for(const c of ['adminTasks','workflowOps','timelineEvents']){
    const saved=(await getDoc(doc(client,c,taskOp.opId))).data();
    assert.equal(JSON.stringify(saved).includes(data.expected),false);
  }
});

