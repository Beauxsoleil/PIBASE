import {report} from './diagnostics.mjs';
import {actions,validDay} from '../workflow-storage-review/operations.mjs';
import {transactions} from './transactions.mjs';

const fields={expected:'Expected outcome',actual:'Actual outcome',sustain:'Sustain',improve:'Improve'};
const labels=['Appointment follow-up','Document receipt check','Official-system update reminder','Administrative follow-up'];
function node(parent,tag,text=''){
  const n=document.createElement(tag);
  n.textContent=text;
  parent.append(n);
  return n;
}
function action(parent,text){
  const b=node(parent,'button',text);
  b.type='button';b.className='btn';return b;
}
export async function mountReview({sdk,db,user,current,parent,key,root,isArchived}){
  const ref=sdk.doc(db,parent,key,'workflowReviews','aar');
  const snapshot=await sdk.getDocFromServer(ref);
  if(!current())return;
  let prior=snapshot.data();
  const panel=node(root,'details');
  node(panel,'summary','Private after-action review');
  node(panel,'p','Save the event or calendar results first. Keep entries administrative. Omit personal and sensitive details.');
  const inputs={};
  for(const [name,title] of Object.entries(fields)){
    const input=node(node(panel,'label',title),'textarea');
    input.maxLength=240;input.value=prior?.[name]||'';
    inputs[name]=input;
  }
  const select=node(node(panel,'label','Next administrative action'),'select');
  actions.forEach((code,i)=>node(select,'option',labels[i]).value=code);
  select.value=prior?.actionType||actions[3];
  const date=node(node(panel,'label','Due date (optional)'),'input');
  date.type='date';date.value=prior?.dueDay||'';
  const save=action(panel,'Save private review');
  const follow=action(panel,'Choose record for follow-up');
  const message=node(panel,'p');message.setAttribute('role','status');
  const options=node(panel,'div');
  const values=()=>({...Object.fromEntries(Object.entries(inputs).map(([k,v])=>[k,v.value.trim()])),
    actionType:select.value,dueDay:date.value||null});
  function changed(){
    const form=values();
    return !prior||Object.keys(form).some(k=>prior[k]!==form[k]);
  }
  function refresh(){
    follow.disabled=!prior||changed();
    options.replaceChildren();
  }

  refresh();
  save.onclick=async()=>{
    const start=Date.now();
    if(!current()||save.disabled)return;
    if(!changed()){message.textContent='No changes.';return;}
    const data=values();
    if(!validDay(data.dueDay)){message.textContent='Check the due date.';return;}
    if(!Object.keys(fields).some(k=>data[k])){message.textContent='Enter a review first.';return;}
    const payload={...data,revision:(prior?.revision||0)+1,updatedBy:user.uid,
      updatedAt:sdk.serverTimestamp(),followUpId:prior?.followUpId||crypto.randomUUID()};
    save.disabled=true;follow.disabled=true;
    for(const input of [...Object.values(inputs),select,date])input.disabled=true;
    message.textContent='Saving…';
    try{
      await sdk.runTransaction(db,async tx=>{
        const old=(await tx.get(ref)).data();
        if(!current()||(old?.revision||0)!==(prior?.revision||0))throw Error('stale');
        tx.set(ref,payload);
      });
      if(!current())return;
      prior=payload;
      message.textContent='Private review saved.';
    }catch(error){message.textContent=report(error,'review',start)+' · Reopen to verify.';}
    finally{
      for(const input of [...Object.values(inputs),select,date])input.disabled=false;
      save.disabled=false;refresh();
    }
  };
  follow.onclick=async()=>{
    const start=Date.now();
    if(!current()||changed()||follow.disabled)return;
    follow.disabled=true;
    options.replaceChildren();
    const review=prior;
    try{
      const records=await sdk.getDocsFromServer(sdk.collection(db,'applicants'));
      if(!current()||review!==prior||changed())return;
      const list=node(node(options,'label','Active record'),'select');
      node(list,'option','Select a record').value='';
      for(const d of records.docs)if(!isArchived(d.data()))node(list,'option',d.data().name).value=d.id;
      const create=action(options,'Confirm follow-up task');
      create.onclick=async()=>{
    const start=Date.now();
        if(!current()||changed()||review!==prior||!list.value||create.disabled)return;
        if(!confirm('Create '+labels[actions.indexOf(review.actionType)]+' for '+list.selectedOptions[0].textContent+' · '+(review.dueDay||'Undated')+'?'))return;
        create.disabled=true;list.disabled=true;
        try{
          const api=transactions({...sdk,db,uid:user.uid,current});
          const result=await api.submit({opId:review.followUpId,targetId:review.followUpId,workflowId:list.value,
            expectedRevision:0,kind:'task_add',actionType:review.actionType,dueDay:review.dueDay},{ref,revision:review.revision});
          message.textContent=result==='saved'?'Task saved.':report({code:'already-exists'},'follow-up',start)+' · Already created.';
          options.replaceChildren();
        }catch(error){message.textContent=report(error,'follow-up',start)+' · Check Tasks.';create.disabled=false;list.disabled=false;}
      };
    }catch(error){message.textContent=report(error,'load',start);}
    finally{follow.disabled=false;}
  };
  panel.oninput=e=>{if(!options.contains(e.target))refresh();};
}
