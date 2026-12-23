// Deliberately synthetic-only: no Firebase, network, real record adapter or AI.
export const STAGES = Object.freeze(['New Lead','Initial Appointment','Packet Prep','Processing Authorized','Processing Scheduled','Waiver','Q&E','Enlisted']);
export const ACTIONS = Object.freeze(['Appointment follow-up','Document receipt check','Official-system update reminder','Generic admin follow-up']);
export const ITEM_STATES = Object.freeze(['Not started','In progress','Complete','Not applicable','Needs review']);
export const SOURCES = Object.freeze([
  {id:'ngr-601-1-2025',pub:'NGR 601-1',title:'Army National Guard Strength Maintenance Program',edition:'2025-04-01',section:'§§2-19, 6-27',url:'https://www.ngbpmc.ng.mil/Portals/27/Publications/NGR/NGR%20601-1%20-%201APR25.pdf',checkedOn:null,reviewDueOn:null,status:'review_due'},
  {id:'atp-6-22-1-2024',pub:'ATP 6-22.1',title:'Providing Feedback: Counseling–Coaching–Mentoring',edition:'2024-02-13',section:'§§2-59–61',url:'https://api.army.mil/e2/c/downloads/2026/11/09/5b809aa7/providing-feedback-counseling-coaching-mentoringatp-6-22-1.pdf',checkedOn:null,reviewDueOn:null,status:'review_due'},
  {id:'tc-7-0-1-2025',pub:'TC 7-0.1',title:'After Action Reviews',edition:'2025-02-13',section:'Chapter 4',url:'https://rdl.train.army.mil/catalog-ws/view/100.ATSC/A6C09408-2436-47A4-93A3-6684A1B59042-1739993594606/TC7_0x1.pdf',checkedOn:null,reviewDueOn:null,status:'review_due'}
]);
export const TEMPLATES = Object.freeze([1,2].map(version=>({id:'demo-admin',version,stage:'Packet Prep',status:'draft',reviewedBy:null,verifiedOn:null,edition:'2026-12-23',items:[
  {id:'receipt',label:'Review document receipt status',sourceKey:'ngr-601-1-2025'},
  {id:'guidance',label:'Review official guidance',sourceKey:'ngr-601-1-2025'},
  {id:'update',label:version===1?'Review official-system update':'Review official-system update reminder',sourceKey:'ngr-601-1-2025'}
]})));
const copy=x=>JSON.parse(JSON.stringify(x));
export function day(d=new Date()){return [d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-')}
export function validDay(s){if(typeof s!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(s))return false;const d=new Date(s+'T12:00:00Z');return Number.isFinite(+d)&&d.toISOString().slice(0,10)===s}
export function addDays(s,n){if(!validDay(s))throw Error('Invalid calendar day');const d=new Date(s+'T12:00:00Z');d.setUTCDate(d.getUTCDate()+n);return d.toISOString().slice(0,10)}
export function sourceStatus(src,today){if(src.status==='historical')return 'historical';return src.status==='current'&&validDay(src.checkedOn)&&validDay(src.reviewDueOn)&&src.checkedOn<=today&&today<src.reviewDueOn?'current':'review_due'}
export function bucket(t,today){return !t.dueDay?'undated':t.dueDay<today?'overdue':t.dueDay===today?'today':t.dueDay<=addDays(today,7)?'upcoming':'later'}
export function queue(s,today){return s.tasks.filter(t=>t.state==='open'&&!s.records.find(r=>r.id===t.workflowId)?.archived).sort((a,b)=>(a.dueDay||'9999').localeCompare(b.dueDay||'9999')||a.order-b.order)}
export function counts(s,today){const out={overdue:0,today:0,upcoming:0,undated:0,later:0};for(const t of queue(s,today))out[bucket(t,today)]++;return out}
export function fixture(today=day()){
  const records=['A','B','C'].map((name,i)=>({id:'demo-'+name,stage:i===0?'Packet Prep':'Initial Appointment',stageEnteredAt:i===0?addDays(today,-5):null,archived:false,legacy:i===0?{actionType:ACTIONS[0],dueDay:today}:null,migrated:false,checklists:[{templateId:'demo-admin',version:1,items:{}}]}));
  const tasks=[-2,-1,0,0,0,1,3,5,7,null].map((n,i)=>({id:'demo-task-'+i,workflowId:records[i%3].id,actionType:ACTIONS[i%4],dueDay:n===null?null:addDays(today,n),state:'open',order:i}));
  return {schema:1,revision:0,records,tasks,events:records.map(r=>({kind:'baseline',workflowId:r.id,time:r.stageEnteredAt,stage:r.stage})),operations:[],reviews:[],aars:[]};
}
export function legacyReminder(record){return !record.migrated&&record.legacy?{...record.legacy,id:'legacy-'+record.id,workflowId:record.id}:null}
export function apply(s,op){
  if(!op||typeof op.id!=='string'||!/^demo-op-[a-z0-9-]+$/.test(op.id))throw Error('Invalid operation');
  const previous=s.operations.find(x=>x.id===op.id);
  if(previous){if(previous.payload!==JSON.stringify(op))throw Error('Operation ID collision');return s}
  if(op.revision!==s.revision)throw Error('Stale edit — reload and review');
  const n=copy(s),r=n.records.find(x=>x.id===op.workflowId);
  const time=op.time; if(typeof time!=='string'||!Number.isFinite(Date.parse(time)))throw Error('Invalid time');
  const event=(kind,details={})=>n.events.push({kind,workflowId:r.id,time,operationId:op.id,...details});
  const needRecord=()=>{if(!r)throw Error('Unknown demo record')};
  const add=(id,actionType,dueDay)=>{if(!ACTIONS.includes(actionType)||(dueDay!==null&&!validDay(dueDay)))throw Error('Invalid task');if(n.tasks.some(t=>t.id===id))throw Error('Duplicate task');n.tasks.push({id,workflowId:r.id,actionType,dueDay,state:'open',order:n.tasks.length});event('task_added',{taskId:id,actionType})};
  if(op.kind==='add'){needRecord();if(r.archived)throw Error('Restore record first');add(op.id,op.actionType,op.dueDay)}
  else if(op.kind==='legacy'){needRecord();if(r.archived)throw Error('Restore record first');if(!r.migrated&&r.legacy){add('legacy-'+r.id,r.legacy.actionType,r.legacy.dueDay);r.migrated=true}}
  else if(['complete','reopen','cancel','reschedule'].includes(op.kind)){
    needRecord();if(r.archived)throw Error('Restore record first');const t=n.tasks.find(t=>t.id===op.taskId&&t.workflowId===r.id);if(!t)throw Error('Unknown task');
    if(op.kind==='reschedule'){if(t.state!=='open'||(op.dueDay!==null&&!validDay(op.dueDay)))throw Error('Invalid reschedule');if(t.dueDay!==op.dueDay){const before=t.dueDay;t.dueDay=op.dueDay;event('task_rescheduled',{taskId:t.id,before,after:t.dueDay})}}
    else{const target={complete:'completed',reopen:'open',cancel:'cancelled'}[op.kind];if(t.state!==target){if(op.kind==='reopen'?t.state!=='completed':t.state!=='open')throw Error('Invalid transition');t.state=target;event('task_'+target,{taskId:t.id,actionType:t.actionType})}}
  }else if(op.kind==='stage'){needRecord();if(r.archived||!STAGES.includes(op.stage))throw Error('Invalid stage');if(r.stage!==op.stage){const before=r.stage;r.stage=op.stage;r.stageEnteredAt=time;event('stage_changed',{before,after:r.stage})}}
  else if(['archive','restore'].includes(op.kind)){needRecord();const archived=op.kind==='archive';if(r.archived!==archived){r.archived=archived;event(archived?'archived':'restored')}}
  else if(op.kind==='checklist'){needRecord();const inst=r.checklists.find(c=>c.version===op.version),template=TEMPLATES.find(t=>t.version===op.version);if(r.archived||!inst||!template?.items.some(i=>i.id===op.itemId)||!ITEM_STATES.includes(op.state)||op.confirmed!==true)throw Error('Invalid checklist edit');inst.items[op.itemId]={state:op.state,at:time,actor:'demo-human'};}
  else if(op.kind==='pin-version'){needRecord();if(r.archived||!TEMPLATES.some(t=>t.version===op.version))throw Error('Unknown template');if(!r.checklists.some(c=>c.version===op.version))r.checklists.push({templateId:'demo-admin',version:op.version,items:{}})}
  else if(op.kind==='aar'){if(op.eventKey!=='demo-ical-uid|2026-12-23')throw Error('Unknown fictional event');const fields=['expected','actual','sustain','improve'];const review={eventKey:op.eventKey,time};for(const f of fields){if(typeof op[f]!=='string'||op[f].length>240)throw Error('Invalid AAR');review[f]=op[f]}if(!ACTIONS.includes(op.actionType)||(op.dueDay!==null&&!validDay(op.dueDay)))throw Error('Invalid next action');review.actionType=op.actionType;review.dueDay=op.dueDay;n.aars=[review]}
  else if(op.kind==='weekly'){if(!validDay(op.reviewDay))throw Error('Invalid day');if(!n.reviews.includes(op.reviewDay))n.reviews.push(op.reviewDay)}
  else throw Error('Unknown operation');
  n.revision++;n.operations.push({id:op.id,payload:JSON.stringify(op)});return n;
}
