// Chromium on the GitHub runner. Serve phone markup with fictional records with no Firebase imports.
import http from 'node:http';
import {readFile,mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import assert from 'node:assert/strict';
const root=new URL('../',import.meta.url);
const html=await readFile(new URL('index.html',root),'utf8');
const testPage=`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="stylesheet" href="/styles.css"><style>${html.match(/<style>([\s\S]*?)<\/style>/)[1]}</style>
${html.slice(html.indexOf('<div id="listScreen"'),html.indexOf('<script type="module">'))}
<script type="module">
import {mount} from './workflow/phone.mjs';
import {mountReview} from './workflow/event-review.mjs';
const check=(ok,msg)=>{if(!ok)throw Error(msg)};
try{
 const listScreen=document.getElementById('listScreen'),detailScreen=document.getElementById('detailScreen');
 listScreen.classList.remove('hidden');
 const original=document.getElementById('f_name');
 original.value='keep';
 const rows=[{id:'A',name:'Example A',statusStage:'Packet Prep'}];
 const watchers={},docs=new Map(),writes=[];
 const click=name=>{const b=Array.from(document.querySelectorAll('#workflowHome button,#workflowDetail button,#reviewHarness button')).find(x=>x.textContent.startsWith(name));check(b,name);b.click()};
 const sdk={collection:(_,name)=>name,onSnapshot:(name,opts,fn)=>{watchers[name]=fn;return ()=>delete watchers[name]},
   doc:(_,c,id)=>c+'/'+id,serverTimestamp:()=>({seconds:1,nanoseconds:0}),
   runTransaction:async(db,fn)=>fn({get:async k=>({exists:()=>docs.has(k),data:()=>docs.get(k)}),
     set:(k,v)=>{writes.push(k);docs.set(k,v)}})};
 docs.set('applicants/A',rows[0]);
 docs.set('adminTasks/one',{workflowId:'A',revision:1,state:'open',dueDay:null,actionType:'admin_followup'});
 const refresh=()=>{for(const [name,fn] of Object.entries(watchers))fn({metadata:{},docs:[...docs].filter(([key])=>key.startsWith(name+'/')).map(([key,v])=>({id:key.split('/')[1],data:()=>v}))})};
 const api=mount({sdk,db:{},user:{uid:'owner'},current:()=>true,records:()=>rows,open:()=>{listScreen.classList.add('hidden');detailScreen.classList.remove('hidden');api.select(rows[0])},isArchived:()=>false});
 refresh();click('Today');click('Undated');click('Administrative follow-up');
 check(document.getElementById('detailScreen').classList.contains('workflow-open'),'Tasks tab');
 const complete=[...document.querySelectorAll('#workflowHome button,#workflowDetail button,#reviewHarness button')].find(x=>x.textContent==='Complete');
 complete.click();complete.click();await new Promise(resolve=>setTimeout(resolve,40));refresh();
 check(writes.length===3&&docs.get('adminTasks/one').state==='completed','one atomic operation');
 click('History');check(document.body.textContent.includes('task complete'),'history');
 click('Checklist');check(document.body.textContent.includes('Source review required'),'review gate');
 click('Summary');check(original.value==='keep'&&original.getClientRects().length>0,'summary');
 detailScreen.classList.add('hidden');listScreen.classList.remove('hidden');
 click('Refs');check(document.querySelectorAll('#workflowHome a').length>=2,'sources');
 check(document.documentElement.scrollWidth<=innerWidth,'horizontal overflow');
 api.dispose();check(!Object.keys(watchers).length&&!document.getElementById('workflowHome').childElementCount&&!document.getElementById('workflowDetail').childElementCount,'cleanup');
 const root=document.createElement('section');root.id='reviewHarness';document.body.append(root);
 sdk.doc=(_, ...parts)=>parts.join('/');
 sdk.getDocFromServer=async ref=>({data:()=>docs.get(ref)});
 sdk.getDocsFromServer=async()=>({docs:[{id:'A',data:()=>rows[0]}]});
 const ctx={sdk,db:{},user:{uid:'owner'},current:()=>true,parent:'eventResults',key:'demo_20261223',root,isArchived:()=>false};
 await mountReview(ctx);
 root.querySelector('textarea').value='Synthetic supplies review';
 click('Save private review');await new Promise(resolve=>setTimeout(resolve,40));
 check(writes.length===4&&writes.at(-1)==='eventResults/demo_20261223/workflowReviews/aar','private review path');
 click('Choose record');await new Promise(resolve=>setTimeout(resolve,20));
 root.querySelectorAll('select')[1].value='A';window.confirm=()=>false;click('Confirm follow-up');
 check(writes.length===4,'cancel follow-up');
 const savedReview=docs.get(writes[3]);
 docs.set(writes[3],{...savedReview,revision:savedReview.revision+1});
 window.confirm=()=>true;click('Confirm follow-up');await new Promise(resolve=>setTimeout(resolve,40));
 check(writes.length===4,'stale review must block creation');
 docs.set(writes[3],savedReview);
 click('Confirm follow-up');await new Promise(resolve=>setTimeout(resolve,40));
 check(writes.length===7&&!JSON.stringify(docs.get(writes[4])).includes('supplies'),'bounded task');
 document.body.dataset.result='passed';
}catch(e){document.body.dataset.result='failed-'+e.message}
</script>`;
const allowed=['styles.css','workflow/event-review.mjs','workflow/phone.mjs','workflow/queue.mjs','workflow/diagnostics.mjs','workflow/transactions.mjs','workflow-storage-review/operations.mjs'];
const server=http.createServer(async(req,res)=>{
  const path=req.url.slice(1);
  res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; connect-src 'none'");
  if(!path){res.setHeader('Content-Type','text/html; charset=utf-8');res.end(testPage);return;}
  if(!allowed.includes(path)){res.writeHead(404);res.end();return;}
  res.setHeader('Content-Type',path.endsWith('.css')?'text/css':'text/javascript');
  res.end(await readFile(new URL(path,root)));
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const profile=await mkdtemp(join(tmpdir(),'phone-smoke-'));
try{
  const {stdout}=await promisify(execFile)(process.env.CHROME_BIN||'google-chrome',[
    '--headless','--disable-background-networking','--disable-gpu','--no-first-run','--window-size=390,844',
    '--user-data-dir='+profile,'--virtual-time-budget=3000','--dump-dom','http://127.0.0.1:'+server.address().port+'/'],{timeout:30000});
  assert.equal(stdout.match(/<body data-result="([^"]+)"/)?.[1],'passed');
  console.log('Synthetic Chromium phone workflow passed');
}finally{server.close();await rm(profile,{recursive:true,force:true,maxRetries:3});}
