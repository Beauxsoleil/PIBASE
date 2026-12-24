import {validDay} from '../workflow-storage-review/operations.mjs';
export function localDay(now=new Date(),offset=0) {
  const d=new Date(now.getFullYear(),now.getMonth(),now.getDate()+offset,12);
  return [d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-');
}
export function queue(records,tasks,isArchived,now=new Date()) {
  const active=new Map(records.filter(a=>!isArchived(a)).map(a=>[a.id,a]));
  const today=localDay(now),end=localDay(now,7);
  const rows=tasks.filter(t=>t.state==='open'&&active.has(t.workflowId));
  for(const a of active.values()){
    if(a.nextAction?.trim()&&!tasks.some(t=>t.id==='legacy-'+a.id&&t.workflowId===a.id)){
      rows.push({legacy:true,id:'legacy-'+a.id,workflowId:a.id,
        dueDay:validDay(a.nextActionDate)?a.nextActionDate:null,actionType:'Legacy reminder'});
    }
  }
  const groups={'Overdue':[],'Due today':[],'Next 7 days':[],Later:[],Undated:[]};
  rows.sort((a,b)=>(a.dueDay||'~').localeCompare(b.dueDay||'~')||
    (a.createdAt?.seconds||0)-(b.createdAt?.seconds||0)||
    (a.createdAt?.nanoseconds||0)-(b.createdAt?.nanoseconds||0)||a.id.localeCompare(b.id));
  for(const t of rows){
    groups[!t.dueDay?'Undated':t.dueDay<today?'Overdue':t.dueDay===today?'Due today':t.dueDay<=end?'Next 7 days':'Later'].push(t);
  }
  return groups;
}
