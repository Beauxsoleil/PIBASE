import {report} from './diagnostics.mjs';
import {transactions} from './transactions.mjs';
import {queue,localDay} from './queue.mjs';
import {actions,itemStates} from '../workflow-storage-review/operations.mjs';

// Only maintainer-reviewed versions may be activated. Never infer eligibility.
const templates=[];
const names=['Appointment follow-up','Document receipt check','Official-system update reminder','Administrative follow-up'];
const label=t=>names[actions.indexOf(t.actionType)]||'Legacy reminder';
const get=id=>document.getElementById(id);
function element(parent,tag,text='') {
  const node=document.createElement(tag);
  node.textContent=text;
  parent.append(node);
  return node;
}
function button(parent,label,fn,active=false){
  const b=element(parent,'button',label);
  b.type='button';
  b.className='btn '+(active?'btn-primary':'btn-secondary');
  b.onclick=fn;
  return b;
}
function dateInput(parent,value){
  const input=element(element(parent,'label','Due date (optional)'),'input');
  input.type='date';
  input.value=value||'';
  return input;
}
function choice(parent,title,options){
  const select=element(element(parent,'label',title),'select');
  for(const [value,name] of options)element(select,'option',name).value=value;
  return select;
}
export function mount({sdk,db,user,current,records,open,isArchived}){
  const home=get('workflowHome'),detail=get('workflowDetail'),summary=get('detailScreen');
  let disposed=false,record=null,tab='Summary',section='Applicants',filter='',busy=false;
  const live=()=>!disposed&&current();
  const api=transactions({...sdk,db,uid:user.uid,current:live,approvedTemplates:templates});
  const tasks=[],unsub=[],cache={};
  const dateTime=t=>t?.toDate?.().toLocaleString()||'Unknown date';
  const id=()=>crypto.randomUUID();
  function dispose(){
    if(disposed)return;
    disposed=true;
    unsub.splice(0).forEach(stop=>stop());
    home.replaceChildren();
    detail.replaceChildren();
    summary.classList.remove('workflow-open');
    get('listScreen').classList.remove('workflow-open');
    tasks.length=0;
    for(const k in cache)delete cache[k];
    record=null;
  }
  function controls(parent,t){
    if(isArchived(record))return;
    const change=(kind,extra={})=>submit({kind,opId:id(),workflowId:record.id,
      targetId:t.id,expectedRevision:t.revision,...extra});
    if(t.state==='completed')button(parent,'Reopen',()=>change('task_reopen'));
    if(t.state!=='open')return;
    button(parent,'Complete',()=>change('task_complete'),true);
    const due=dateInput(parent,t.dueDay);
    button(parent,'Save date',()=>change('task_reschedule',{dueDay:due.value||null}));
    button(parent,'Cancel task',()=>{
      if(confirm('Cancel '+label(t)+' due '+(t.dueDay||'without a date')+' for this record?'))change('task_cancel');
    });
  }
  async function submit(op){
    if(!live()||busy||record?.id!==op.workflowId)return;
    const start=Date.now();
    busy=true;
    const target=record;
    const status=get('workflowStatus');
    status.textContent='Saving…';
    try {
      const result=await api.submit(op);
      const label=result==='replayed'?report({code:'already-exists'},op.kind,start):'Saved.';
      if(live()&&target===record){renderDetail();get('workflowStatus').textContent=label;}
    }catch(error){
      const label=report(error,op.kind,start);
      if(live()&&target===record){
        const msg=get('workflowStatus');
        msg.textContent=label+' · Review before retrying.';
        button(msg,'Retry',()=>submit(op));
      }
    }finally{busy=false;}
  }
  function renderDetail(){
    detail.replaceChildren();
    summary.classList.remove('workflow-open');
    if(!record||!live()||!cache.adminTasks)return;
    const nav=element(detail,'nav');
    for(const name of ['Summary','Tasks','Checklist','History']){
      button(nav,name,()=>{if(!busy){tab=name;renderDetail();}},tab===name);
    }
    summary.classList.toggle('workflow-open',tab!=='Summary');
    const status=element(detail,'div');
    status.id='workflowStatus';
    status.setAttribute('role','status');
    if(tab==='Summary')return;
    if(tab==='Tasks'){
      const own=tasks.filter(t=>t.workflowId===record.id);
      if(record.nextAction?.trim()&&!own.some(t=>t.id==='legacy-'+record.id)){
        element(detail,'p','Legacy reminder · '+(record.nextActionDate||'Undated')+' · Edit in Summary');
      }
      if(!isArchived(record)){
        const form=element(detail,'details');
        element(form,'summary','+ Add task');
        const select=choice(form,'Action',actions.map((a,i)=>[a,names[i]]));
        const due=dateInput(form,localDay());
        const key=id();
        button(form,'Save task',()=>submit({kind:'task_add',workflowId:record.id,
          opId:key,targetId:key,expectedRevision:0,actionType:select.value,dueDay:due.value||null}),true);
      }
      for(const state of ['open','completed','cancelled']){
        const rows=own.filter(t=>t.state===state);
        if(!rows.length)continue;
        element(detail,'h3',state.toUpperCase()+' · '+rows.length);
        for(const t of rows){
          const card=element(detail,'article');
          element(card,'strong',label(t));
          element(card,'p',t.dueDay||'Undated');
          controls(card,t);
        }
      }
      if(!own.length)element(detail,'p','No administrative tasks yet.');
    }
    if(tab==='History'){
      element(detail,'p','Earlier history unknown. Only recorded workflow events appear here.');
      if(!cache.timelineEvents){element(detail,'p','Loading history…');return;}
      const events=cache.timelineEvents.filter(e=>e.workflowId===record.id)
        .sort((a,b)=>b.at.seconds-a.at.seconds||b.at.nanoseconds-a.at.nanoseconds);
      for(const e of events){
        const card=element(detail,'article');
        element(card,'strong',e.kind.replaceAll('_',' '));
        if(e.actionType)element(card,'p',label(e));
        element(card,'p',[e.before,e.after].filter(Boolean).join(' → ')+(e.dueDay?' · '+e.dueDay:''));
        element(card,'small',dateTime(e.at));
      }
      if(!events.some(e=>['stage','archive','restore'].includes(e.kind)))
        element(detail,'p','Current stage entered · '+dateTime(record.stageEnteredAt));
    }
    if(tab==='Checklist'){
      if(!cache.checklistInstances){element(detail,'p','Loading checklist…');return;}
      const pinned=cache.checklistInstances.filter(x=>x.workflowId===record.id);
      for(const x of pinned)element(detail,'p',x.templateId+' v'+x.version+' · '+x.itemId+' · '+x.status);
      const currentTemplates=templates.filter(t=>t.reviewed&&t.stage===record.statusStage&&t.reviewDueOn>localDay());
      if(!currentTemplates.length)element(detail,'p','Source review required. No approved checklist for this stage.');
      for(const t of currentTemplates){
        element(detail,'h3',t.title+' v'+t.version);
        element(detail,'p',t.source+' · '+t.edition+' · Reviewed '+t.verifiedOn);
        for(const item of t.items){
          const targetId=[record.id,t.id,t.version,item].join('_');
          const old=pinned.find(x=>x.id===targetId);
          const select=choice(detail,t.labels[item],itemStates.map(x=>[x,x.replaceAll('_',' ')]));
          select.value=old?.status||'not_started';
          if(!isArchived(record))button(detail,'Confirm status',()=>{
            if(confirm('Record this manual checklist status?'))submit({kind:'checklist',
              workflowId:record.id,targetId,opId:id(),expectedRevision:old?.revision||0,
              templateId:t.id,version:t.version,itemId:item,status:select.value,confirmed:true});
          });
        }
      }
    }
  }
  function renderHome(){
    if(!live()||!cache.adminTasks)return;
    home.replaceChildren();
    const nav=element(home,'nav');
    for(const name of ['Today','Applicants','Events','Refs']){
      button(nav,name,()=>{
        if(name==='Events'){location.href='./events.html';return;}
        section=name;renderHome();
      },section===name);
    }
    get('listScreen').classList.toggle('workflow-open',section!=='Applicants');
    if(section==='Applicants')return;
    if(section==='Refs'){renderSources(home);return;}
    const all=records(),groups=queue(all,tasks,isArchived);
    element(home,'h2','Today · '+localDay());
    const add=element(home,'details');
    element(add,'summary','+ New task');
    const picker=choice(add,'Active record',[['','Choose a record'],...all.filter(a=>!isArchived(a)).map(a=>[a.id,a.name])]);
    button(add,'Open task form',()=>{
      if(!picker.value)return;
      open(picker.value);
      tab='Tasks';
      renderDetail();
      const form=detail.querySelector('details');
      if(form){form.open=true;form.querySelector('select').focus();}
    });
    const counts=element(home,'nav');
    for(const [key,rows] of Object.entries(groups)){
      button(counts,key+' · '+rows.length,()=>{filter=filter===key?'':key;renderHome();},filter===key);
    }
    for(const [key,rows] of Object.entries(groups)){
      if(filter&&filter!==key)continue;
      if(!rows.length&&!filter)continue;
      element(home,'h3',key);
      if(!rows.length)element(home,'p','No tasks in this group.');
      for(const t of rows){
        const a=all.find(a=>a.id===t.workflowId);
        button(home,label(t)+' · '+a.name+' · '+(t.dueDay||'Undated'),()=>{
          open(a.id);tab=t.legacy?'Summary':'Tasks';renderDetail();
        });
      }
    }
    const review=element(home,'details');
    element(review,'summary','Weekly review');
    const completed=tasks.filter(t=>t.state==='completed'&&t.updatedAt?.toDate&&
      localDay(t.updatedAt.toDate())>=localDay(new Date(),-6)&&all.some(a=>a.id===t.workflowId&&!isArchived(a)));
    element(review,'p',completed.length+' completed in the last 7 days · '+groups.Overdue.length+
      ' overdue · '+groups.Undated.length+' undated · '+sources.length+' sources awaiting review');
  }
  let date=localDay();
  const timer=setInterval(()=>{if(date!==localDay()){date=localDay();renderHome();}},30000);
  unsub.push(()=>clearInterval(timer));
  const listenStart=Date.now();
  for(const name of ['adminTasks','timelineEvents','checklistInstances']){
    unsub.push(sdk.onSnapshot(sdk.collection(db,name),{includeMetadataChanges:true},snapshot=>{
      if(!live()||snapshot.metadata.hasPendingWrites||snapshot.metadata.fromCache)return;
      cache[name]=snapshot.docs.map(d=>({...d.data(),id:d.id}));
      if(name==='adminTasks')tasks.splice(0,tasks.length,...cache[name]);
      renderHome();
      if(!busy && !detail.querySelector('details[open]') &&
          !detail.querySelector('input:focus,select:focus'))renderDetail();
    },error=>{
      if(!live())return;
      dispose();
      home.textContent=report(error,'listen',listenStart)+' · Reload to reconnect.';
    }));
  }
  return {dispose,refresh:renderHome,showApplicants(){
      section='Applicants';renderHome();
    },select(a){if(!live())return;record=a;tab='Summary';renderDetail();},
    save(a,patch){return api.saveApplicant(a,patch,id());}};
}
const sources=[
  ['ATP 6-22.1','2024-02-13','§§2-59–61','https://api.army.mil/e2/c/downloads/2026/11/09/5b809aa7/providing-feedback-counseling-coaching-mentoringatp-6-22-1.pdf'],
  ['NGR 601-1','2025-04-01','§§2-19, 6-27','https://www.ngbpmc.ng.mil/Portals/27/Publications/NGR/NGR%20601-1%20-%201APR25.pdf'],
  ['TC 7-0.1','2025-02-13','Chapter 4','https://rdl.train.army.mil/catalog-ws/view/100.ATSC/A6C09408-2436-47A4-93A3-6684A1B59042-1739993594606/TC7_0x1.pdf']
];
function renderSources(root){
  element(root,'h2','Public references');
  const search=element(element(root,'label','Search by publication'),'input');
  const list=element(root,'div');
  search.oninput=()=>{
    list.replaceChildren();
    for(const [pub,edition,section,url] of sources){
      if(!pub.toLowerCase().includes(search.value.trim().toLowerCase()))continue;
      const card=element(list,'article');
      const link=element(card,'a',pub);
      link.href=url;link.target='_blank';link.rel='noopener noreferrer';
      element(card,'p',edition+' · '+section+' · Review due. Verification date unknown.');
    }
  };
  search.oninput();
}
