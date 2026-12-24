import {test} from 'node:test';
import assert from 'node:assert/strict';
import {planOperation,legacyDryRun,validDay,requestKey} from './operations.mjs';
const applicant={statusStage:'Packet Prep',updatedAtToken:'old',archived:false,hasLegacyReminder:true};
const actor='synthetic-owner',serverTime='server-time',time='2026-12-23T18:00:00Z';
const taskOp={opId:'test-add',kind:'task_add',workflowId:'fictional-a',targetId:'test-add',expectedRevision:0,actionType:'document_receipt',dueDay:'2026-12-24'};
const plan=(op,extra={})=>planOperation({op,actor,time,serverTime,applicant,...extra});
test('add creates exactly a task plus linked immutable receipt and event',()=>{const p=plan(taskOp);assert.deepEqual(p.writes.map(x=>x.collection),['adminTasks','timelineEvents','workflowOps']);assert.deepEqual(p.writes[1].data,p.writes[2].data);assert.equal(p.writes[0].data.revision,1);assert.equal(p.writes[0].data.state,'open')});
test('replay returns no writes and colliding operation rejected',()=>{const existingOp={signature:requestKey(taskOp)};assert.deepEqual(plan(taskOp,{existingOp}).writes,[]);assert.throws(()=>plan({...taskOp,dueDay:null},{existingOp}),/collision/)});
test('completion and reschedule require matching revision and update only one task',()=>{const target=plan(taskOp).writes[0].data;const op={opId:'test-complete',kind:'task_complete',workflowId:'fictional-a',targetId:'test-add',expectedRevision:1};const p=plan(op,{target});assert.equal(p.writes[0].data.state,'completed');assert.equal(p.writes[0].data.revision,2);assert.throws(()=>plan({...op,expectedRevision:0},{target}),/stale/);assert.throws(()=>plan({...op,kind:'task_reschedule',dueDay:'2026-12-24'},{target}),/no change/);assert.throws(()=>plan(op,{target,applicant:{...applicant,archived:true}}),/archived/)});
test('invalid and unknown fields reject; strict date validation',()=>{assert.throws(()=>plan({...taskOp,notes:'not allowed'}),/invalid/);assert.throws(()=>plan({...taskOp,dueDay:'2026-02-30'}),/invalid/);assert.equal(validDay('2028-02-29'),true)});
test('stage update and event planned together, with stale form rejected',()=>{const op={opId:'stage-op',kind:'stage',workflowId:'fictional-a',targetId:'fictional-a',expectedRevision:0,expectedUpdatedAt:'old',expectedStage:'Packet Prep',stage:'Waiver'};const p=plan(op);assert.deepEqual(p.writes[0].data,{updatedAt:serverTime,updatedBy:actor,statusStage:'Waiver',stageEnteredAt:serverTime});assert.equal(p.writes[1].data.before,'Packet Prep');assert.equal(p.writes[1].data.after,'Waiver');assert.throws(()=>plan(op,{applicant:{...applicant,updatedAtToken:'changed'}}),/stale/)});
test('archive/restore planning never changes task state or invents timestamps',()=>{const op={opId:'arch-op',kind:'archive',workflowId:'fictional-a',targetId:'fictional-a',expectedRevision:0,expectedUpdatedAt:'old',expectedStage:'Packet Prep',folder:'cowards'};const p=plan(op);assert.equal(p.writes[0].data.archived,true);assert.equal(p.writes[0].data.stageEnteredAt,undefined);const {folder,...rest}=op;const r=plan({...rest,opId:'restore-op',kind:'restore',restoreStage:'Packet Prep'},{applicant:{...applicant,archived:true,archiveFolder:'cowards'}});assert.equal(r.writes[0].data.archived,false)});
test('legacy conversion dry run is deterministic; original action text not copied',()=>{const params={workflowId:'fictional-a',legacyExists:true,dueDay:null,selectedAction:'admin_followup',converted:false};const a=legacyDryRun(params);assert.deepEqual(a,legacyDryRun(params));assert.equal(a.request.targetId,'legacy-fictional-a');assert.equal(legacyDryRun({...params,converted:true}).status,'skip');assert.equal(legacyDryRun({...params,selectedAction:'arbitrary'}).status,'review_required');assert.equal(plan(a.request).writes[0].data.actionType,'admin_followup');assert.throws(()=>plan({...taskOp,opId:'legacy-fictional-a',targetId:'legacy-fictional-a'}),/reserved/)});
test('checklist pins reviewed version, rejects stale/unreviewed state and policy fields',()=>{const op={opId:'check-op',kind:'checklist',workflowId:'fictional-a',targetId:'fictional-a_admin_1_receipt',expectedRevision:0,templateId:'admin',version:1,itemId:'receipt',status:'not_applicable',confirmed:true};assert.throws(()=>plan(op),/not approved/);const templates=[{id:'admin',version:1,items:['receipt'],reviewed:true}];const p=plan(op,{approvedTemplates:templates});assert.equal(p.writes[0].data.version,1);assert.equal(p.writes[0].data.status,'not_applicable');assert.throws(()=>plan({...op,version:2},{approvedTemplates:templates}),/not approved/)});

import {validateRequest} from './operations.mjs';
for(const size of [209,240,241])test('checklist target length '+size,()=>{
  const workflowId='survey-'+'a'.repeat(size-173),templateId='t'.repeat(80),itemId='i'.repeat(80);
  const targetId=[workflowId,templateId,999,itemId].join('_');
  const op={kind:'checklist',workflowId,templateId,itemId,version:999,targetId,opId:'pin',
    expectedRevision:0,confirmed:true,status:'complete'};
  assert.equal(targetId.length,size);
  if(size===241)return assert.throws(()=>validateRequest(op),/invalid ID/);
  validateRequest(op);
  const approvedTemplates=[{id:templateId,version:999,items:[itemId],reviewed:true}];
  assert.equal(plan(op,{approvedTemplates}).writes[0].id,targetId);
  for(const key of ['workflowId','opId'])assert.throws(()=>validateRequest({...op,[key]:'x'.repeat(121)}),/invalid ID/);
});
test('task targets retain 120 character cap',()=>{
  validateRequest({...taskOp,targetId:'a'.repeat(120)});
  assert.throws(()=>validateRequest({...taskOp,targetId:'a'.repeat(121)}),/invalid ID/);
});

// Main's shared job launches this suite last, after the canonical Auth child exits.
// Use that disposable Firestore only, and leave standalone planner runs SDK-free.
if(process.env.FIRESTORE_EMULATOR_HOST==='127.0.0.1:8080' &&
   process.env.GCLOUD_PROJECT==='demo-pibase-muse'){
  const {execFileSync}=await import('node:child_process');
  const {after}=await import('node:test');
  after(()=>{
    // An inherited NODE_TEST_CONTEXT (even empty) makes Node skip nested suites.
    const env={...process.env};
    delete env.NODE_TEST_CONTEXT;
    const run=(command,...args)=>execFileSync(command,args,{
      cwd:new URL('../security/muse/tests/',import.meta.url),stdio:'inherit',
      env
    });
    run('node','phone-adapter.test.mjs');
    run('node','../../../workflow/phone.test.mjs');
    run('node','../../../workflow/browser-smoke.mjs');
    run('node','../../../tests/scanner.test.mjs');
    run('node','../../../tests/kiosk-launch.test.cjs');
    run('firebase','emulators:exec','--config','auth-only.json','--only','auth',
        '--project','demo-pibase-muse','node phone-integration.mjs');
  });
}
