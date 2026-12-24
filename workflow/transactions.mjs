import {planOperation,validateRequest,stages} from '../workflow-storage-review/operations.mjs';

export function timestampKey(value) {
  return value == null ? null : [value.seconds,value.nanoseconds].join('/');
}
const inactive = a => !!(a.archived || a.archiveFolder || a.statusStage === 'Enlisted');
const stage = a => a.statusStage === 'DEP' ? 'Q&E' : a.statusStage;
const assert = (ok, message='Reload and review the changed record.') => {
  if (!ok) throw new Error(message);
};
const terminal = {task_add:'open',task_legacy:'open',task_complete:'completed',
  task_reopen:'open',task_cancel:'cancelled',task_reschedule:'open'};

export function matchesReceipt(op,r,uid) {
  validateRequest(op);
  return r.actor===uid && r.operationId===op.opId && r.workflowId===op.workflowId &&
    r.targetId===op.targetId && r.kind===op.kind && r.revision===op.expectedRevision+1 &&
    (op.kind==='checklist'
      ? r.templateId===op.templateId && r.version===op.version && r.itemId===op.itemId && r.after===op.status
      : terminal[op.kind]===r.after && (!('actionType' in op)||op.actionType===r.actionType) &&
        (!('dueDay' in op)||op.dueDay===r.dueDay));
}

// Inject the same modular SDK in the phone and in the local emulator.
export function transactions({db,doc,runTransaction,serverTimestamp,uid,current,approvedTemplates=[]}) {
  const ref = (c,id) => doc(db,c,id);
  function guard() { assert(uid && current(), 'Session changed. Reopen the record.'); }
  async function submit(input, review=null) {
    const op=Object.freeze({...input});
    validateRequest(op);
    assert(op.kind==='checklist'||Object.hasOwn(terminal,op.kind),'Unsupported operation');
    assert(op.kind!=='task_legacy','Conversion is dry-run only.');
    guard();
    return runTransaction(db,async tx=>{
      guard();
      const collection=op.kind==='checklist'?'checklistInstances':'adminTasks';
      const ledger=await tx.get(ref('workflowOps',op.opId));
      if(ledger.exists()){
        guard();
        assert(matchesReceipt(op,ledger.data(),uid),'Operation ID already used.');
        return 'replayed';
      }
      if(review){
        const saved=(await tx.get(review.ref)).data();
        assert(op.kind==='task_add' && saved && saved.revision===review.revision &&
          saved.followUpId===op.opId && saved.actionType===op.actionType &&
          saved.dueDay===op.dueDay,'Review changed. Reopen the event.');
      }
      const a=(await tx.get(ref('applicants',op.workflowId))).data();
      const target=(await tx.get(ref(collection,op.targetId))).data();
      guard();
      assert(a&&!inactive(a));
      const result=planOperation({op,actor:uid,applicant:a,target,approvedTemplates,
        time:'server',serverTime:serverTimestamp()});
      for(const write of result.writes) tx.set(ref(write.collection,write.id),write.data);
      return 'saved';
    });
  }
  // The phone retains its existing field validation, filing helpers and mirror sync.
  // Only the existing applicant patch goes on the parent.
  async function saveApplicant(original,changes,id) {
    guard();
    const key=original.id, patch={...changes};
    assert(/^[A-Za-z0-9_-]{1,120}$/.test(key)&&/^[A-Za-z0-9_-]{1,120}$/.test(id));
    const next={...original,...patch};
    const kind=inactive(original)!==inactive(next)?(inactive(next)?'archive':'restore'):
      stage(original)!==stage(next)?'stage':null;
    const before=stage(original),after=stage(next);
    assert(patch.updatedBy===uid && patch.updatedAt);
    if(kind) assert(stages.includes(before)&&stages.includes(after),'Review unknown stage before saving.');
    if(before!==after) patch.stageEnteredAt=serverTimestamp();
    else delete patch.stageEnteredAt;
    return runTransaction(db,async tx=>{
      guard();
      const applicant=ref('applicants',key);
      const snapshot=await tx.get(applicant);
      const a=snapshot.data();
      assert(a && timestampKey(a.updatedAt)===timestampKey(original.updatedAt) &&
        a.statusStage===original.statusStage && inactive(a)===inactive(original) &&
        a.archiveFolder===original.archiveFolder);
      // Older writers can omit updatedAt. Compare all fields this save would replace.
      for(const field of Object.keys(patch)) {
        assert(JSON.stringify(a[field])===JSON.stringify(original[field]));
      }
      if(kind) {
        const ledger=ref('workflowOps',id);
        assert(!(await tx.get(ledger)).exists(),'Already saved. Reload to verify.');
        const receipt={operationId:id,kind,workflowId:key,targetId:key,revision:1,
          before,after,dueDay:null,actionType:'',templateId:'',version:0,itemId:'',actor:uid,at:serverTimestamp()};
        tx.set(doc(db,'workflowOps',key,'heads','current'),{operationId:id,at:serverTimestamp()});
        tx.set(ledger,receipt);
        tx.set(ref('timelineEvents',id),receipt);
      }
      guard();
      tx.update(applicant,patch);
      return 'saved';
    });
  }
  return {submit,saveApplicant};
}
