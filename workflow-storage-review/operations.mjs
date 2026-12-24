// Review-only pure transaction planner. No Firebase SDK, network or live adapter.
const kinds = ['task_add','task_legacy','task_complete','task_reopen','task_cancel','task_reschedule','checklist','stage','archive','restore'];
export const stages = ['New Lead','Initial Appointment','Packet Prep','Processing Authorized','Processing Scheduled','Waiver','Q&E','Enlisted'];
export const actions = ['appointment_followup','document_receipt','official_update','admin_followup'];
export const itemStates = ['not_started','in_progress','complete','not_applicable','needs_review'];
const id = x => typeof x === 'string' && /^[A-Za-z0-9_-]{1,120}$/.test(x);
export function validDay(x) {
  if (x === null) return true;
  if (typeof x !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(x)) return false;
  const d = new Date(x+'T12:00:00Z');
  return Number.isFinite(+d) && d.toISOString().slice(0,10) === x;
}
const checklistId = x => typeof x === 'string' && /^[A-Za-z0-9_-]{1,240}$/.test(x);
const pinnedId = x => typeof x === 'string' && /^[A-Za-z0-9-]{1,80}$/.test(x);
const require = (ok, message) => { if (!ok) throw Error(message); };
const active = a => a.archived !== true && !a.archiveFolder;
const keys = (obj, allowed) => Object.keys(obj).every(k => allowed.includes(k));
const eq = (a,b) => JSON.stringify(a)===JSON.stringify(b);
const basic = ['opId','kind','workflowId','targetId','expectedRevision'];
const extras = {
  task_add:['actionType','dueDay'],task_legacy:['actionType','dueDay'],
  task_complete:[],task_reopen:[],task_cancel:[],task_reschedule:['dueDay'],
  checklist:['templateId','version','itemId','status','confirmed'],
  stage:['stage','expectedUpdatedAt','expectedStage'],archive:['folder','expectedUpdatedAt','expectedStage'],restore:['expectedUpdatedAt','expectedStage','restoreStage']
};
export function validateRequest(op) {
  require(op && kinds.includes(op.kind) && keys(op,[...basic,...extras[op.kind]]),'invalid request');
  require(id(op.opId)&&id(op.workflowId)&&(op.kind==='checklist'?checklistId:id)(op.targetId),'invalid ID');
  require(Number.isSafeInteger(op.expectedRevision)&&op.expectedRevision>=0&&op.expectedRevision<1000000,'invalid revision');
  if(op.kind.startsWith('task_') && ['task_add','task_legacy'].includes(op.kind)) require(actions.includes(op.actionType)&&validDay(op.dueDay),'invalid task');
  if(op.kind==='task_reschedule') require(validDay(op.dueDay),'invalid date');
  if(op.kind==='checklist') require(pinnedId(op.templateId)&&pinnedId(op.itemId)&&Number.isInteger(op.version)&&op.version>=1&&op.version<=999&&itemStates.includes(op.status)&&op.confirmed===true,'invalid checklist');
  if(['stage','archive','restore'].includes(op.kind)) require((op.expectedUpdatedAt===null||typeof op.expectedUpdatedAt==='string')&&stages.includes(op.expectedStage)&&op.targetId===op.workflowId&&op.expectedRevision===0,'invalid applicant snapshot');
  if(op.kind==='stage') require(stages.includes(op.stage),'invalid stage');
  if(op.kind==='archive') require(['enlisted','cowards','previousFY'].includes(op.folder),'invalid archive folder');
  if(op.kind==='restore') require(stages.includes(op.restoreStage),'invalid restore stage');
}
export function requestKey(op) {
  validateRequest(op);
  // Stable bounded operation signature, represented only in client planning.
  // The real ledger stores structured allowlisted fields, not raw applicant text.
  return JSON.stringify(Object.fromEntries(Object.keys(op).sort().map(k=>[k,op[k]])));
}
export function legacyDryRun({workflowId,legacyExists,dueDay,converted,selectedAction}) {
  require(id(workflowId)&&id('legacy-'+workflowId),'invalid workflow');
// Never inspect or copy free-form nextAction text. Human chooses an enum separately.
  if(!legacyExists||converted)return {status:'skip'};
  if(!actions.includes(selectedAction)||!validDay(dueDay))return {status:'review_required'};
  return {status:'candidate',request:{opId:'legacy-'+workflowId,kind:'task_legacy',workflowId,targetId:'legacy-'+workflowId,expectedRevision:0,actionType:selectedAction,dueDay}};
}
export function planOperation({op,actor,time,applicant,target,existingOp,serverTime,approvedTemplates=[]}) {
  validateRequest(op);require(id(actor),'invalid actor');
  // time is a synthetic comparison token; serverTime is the injected timestamp sentinel.
  require(typeof time==='string'&&serverTime!==undefined,'missing timestamp');
  const signature=requestKey(op);
  if(existingOp){require(existingOp.signature===signature,'operation collision');return {replayed:true,writes:[]};}
  require(applicant,'missing applicant');
  const receipt={operationId:op.opId,kind:op.kind,workflowId:op.workflowId,targetId:op.targetId,revision:op.expectedRevision+1,before:'',after:'',dueDay:null,actionType:'',templateId:'',version:0,itemId:'',actor,at:serverTime};
  let entity;
  if(op.kind.startsWith('task_')){
    require(active(applicant),'archived applicant');
    const create=['task_add','task_legacy'].includes(op.kind);
    if(create){
      require(!target&&op.expectedRevision===0&&op.targetId===op.opId,'task ID collision');
      if(op.kind==='task_add')require(!op.opId.startsWith('legacy-'),'reserved migration ID');
      if(op.kind==='task_legacy')require(op.opId==='legacy-'+op.workflowId&&applicant.hasLegacyReminder===true,'legacy review required');
      entity={workflowId:op.workflowId,actionType:op.actionType,dueDay:op.dueDay,state:'open',revision:1,operationId:op.opId,createdAt:serverTime,updatedAt:serverTime,updatedBy:actor};
    } else {
      require(target&&target.workflowId===op.workflowId&&target.revision===op.expectedRevision,'stale task');
      const transition={task_complete:['open','completed'],task_reopen:['completed','open'],task_cancel:['open','cancelled'],task_reschedule:['open','open']}[op.kind];
      require(target.state===transition[0],'invalid task transition');
      entity={...target,state:transition[1],dueDay:op.kind==='task_reschedule'?op.dueDay:target.dueDay,revision:receipt.revision,operationId:op.opId,updatedAt:serverTime,updatedBy:actor};
      require(entity.state!==target.state||entity.dueDay!==target.dueDay,'no change');
    }
    Object.assign(receipt,{before:target?.state||'',after:entity.state,dueDay:entity.dueDay,actionType:entity.actionType});
  }else if(op.kind==='checklist'){
    require(active(applicant),'archived applicant');
    require(approvedTemplates.some(t=>t.id===op.templateId&&t.version===op.version&&t.items.includes(op.itemId)&&t.reviewed===true),'template not approved');
    require(op.targetId===op.workflowId+'_'+op.templateId+'_'+op.version+'_'+op.itemId,'invalid pinned item ID');
    require((target?.revision||0)===op.expectedRevision&&(!target||(target.workflowId===op.workflowId&&target.templateId===op.templateId&&target.version===op.version&&target.itemId===op.itemId)),'stale checklist');
    require(target?.status!==op.status,'no change');
    entity={workflowId:op.workflowId,templateId:op.templateId,version:op.version,itemId:op.itemId,status:op.status,revision:receipt.revision,operationId:op.opId,createdAt:target?.createdAt??serverTime,updatedAt:serverTime,updatedBy:actor};
    Object.assign(receipt,{before:target?.status||'',after:op.status,templateId:op.templateId,version:op.version,itemId:op.itemId});
  }else{
    require(applicant.updatedAtToken===op.expectedUpdatedAt&&applicant.statusStage===op.expectedStage,'stale applicant');
    require(active(applicant)===(op.kind!=='restore'),'invalid archive/stage state');
    let stage=op.kind==='stage'?op.stage:op.kind==='archive'&&op.folder==='enlisted'?'Enlisted':op.kind==='restore'?op.restoreStage:applicant.statusStage;
    require(op.kind!=='stage'||stage!==applicant.statusStage,'no change');
    entity={updatedAt:serverTime,updatedBy:actor};
    if(stage!==applicant.statusStage){entity.statusStage=stage;entity.stageEnteredAt=serverTime;}
    if(op.kind==='archive')Object.assign(entity,{archived:true,archiveFolder:op.folder,archivedAt:serverTime,previousStage:applicant.statusStage});
    if(op.kind==='restore')Object.assign(entity,{archived:false,archiveFolder:null,archivedAt:null,archivedFiscalYear:null,previousStage:null,restoredAt:serverTime});
    Object.assign(receipt,{before:applicant.statusStage,after:stage});
  }
  const collection=op.kind.startsWith('task_')?'adminTasks':op.kind==='checklist'?'checklistInstances':'applicants';
  return {replayed:false,signature,writes:[{collection,id:op.targetId,mode:collection==='applicants'?'patch':'set',data:entity},{collection:'timelineEvents',id:op.opId,mode:'create',data:receipt},{collection:'workflowOps',id:op.opId,mode:'create',data:receipt}]};
}
