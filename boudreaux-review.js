// Phone-only, transient review. No automatic retry, storage or chat transcript.
import {requestReviewed} from './boudreaux-gateway.js';

let active;
export function reviewTurn({action,fields,question='',current,onSent}) {
  if (!current() || active || !fields) return;
  const full=action==='askIdentifiable';
  const dialog=document.createElement('dialog');
  active=dialog;
  dialog.style.cssText='width:min(90vw,420px);box-sizing:border-box;max-height:85dvh;overflow:auto;border:1px solid #806e4a;border-radius:14px;background:#17231d;color:#fff;padding:18px';
  dialog.setAttribute('aria-label','Review Tracker question');
  function add(tag,text,parent=dialog) {
    const node=document.createElement(tag);
    node.textContent=text;
    parent.appendChild(node);
    return node;
  }
  function button(label,fn) {
    const node=add('button',label);
    node.type='button';
    node.className='btn btn-secondary';
    node.onclick=fn;
    return node;
  }
  function close() {
    if (active!==dialog) return;
    active=null;
    for (const event of events) window.removeEventListener(event,close);
    dialog.close();
    dialog.replaceChildren();
    dialog.remove();
  }
  const events=['pibase:ai-owner','pibase:boudreaux-data','pibase:record-change','pagehide'];
  for (const event of events) window.addEventListener(event,close);
  dialog.oncancel=close;
  function heading() {
    add('h3',full?'Identifiable applicant data → STARK':action==='chatMetrics'?'Metrics → STARK':'Redacted applicant → STARK');
  }
  heading();
  add('p','One question, no chat history. Keep identifiers and sensitive details out of your question.');
  if (action!=='chatMetrics') add('p','Uses the last saved record. Missing stage timing or due date appears as null.');
  if (full) add('p','Choose each field for this send. Check notes and action text for other people or sensitive details.');
  const choices=[];
  const limits={name:120,nextAction:300,latestNote:1000,phone:25,email:254};
  if (full) for (const key of Object.keys(fields)) {
    const label=add('label','');
    label.style.cssText='display:block;padding:7px 0';
    const check=add('input','',label);
    check.type='checkbox';
    check.style.width='auto';
    check.disabled=fields[key].length>(limits[key]||100);
    add('span',' '+key+(check.disabled?' (too long to send)':''),label);
    choices.push({key,check});
  }
  const input=add('textarea','');
  input.placeholder='Your question';
  input.setAttribute('aria-label','Question');
  input.maxLength=1400;
  input.value=question;
  input.readOnly=action==='chatMetrics';
  input.autocomplete='off';
  const error=add('p','');
  error.setAttribute('role','alert');
  button('Review exact message',()=>{
    if (!current()) return close();
    if (active!==dialog) return;
    const context=full?Object.fromEntries(choices.filter(item=>item.check.checked)
      .map(({key})=>[key,fields[key]])):fields;
    const snapshot=Object.freeze({question:input.value.trim(),context:Object.freeze(context)});
    const preview=JSON.stringify(snapshot);
    if (!snapshot.question || !Object.keys(context).length) {
      error.textContent='Enter a question and include at least one field.';
      return;
    }
    if (new TextEncoder().encode(preview).length>3500) {
      error.textContent='Message too large. Shorten the question or select fewer fields.';
      return;
    }
    dialog.replaceChildren();
    heading();
    add('p','Review the exact question and Tracker data. Cancel to start over.');
    add('pre',preview).style.cssText='white-space:pre-wrap;overflow-wrap:anywhere;font:14px monospace';
    dialog.scrollTop=0;
    let sent=false;
    button('Confirm and send once',async()=>{
      if (sent || active!==dialog || !current()) return;
      sent=true;
      if(onSent)onSent();
      dialog.replaceChildren();
      const status=add('p','Waiting for STARK…');
      button('Close',close);
      try {
        const reply=await requestReviewed(action,snapshot);
        if (active!==dialog || !current()) return;
        status.style.whiteSpace='pre-wrap';
        status.textContent=reply.text;
        if(reply.truncated) add('p','Reply was cut off. Try the topic again.');
      } catch {
        status.textContent='Unable to complete request. Check settings, question and field limits before reviewing again.';
      }
    });
    button('Cancel',close);
  });
  button('Cancel',close);
  document.body.appendChild(dialog);
  dialog.showModal();
}
