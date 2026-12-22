/* Boudreaux v3: mobile companion with local briefing and owner-only AI controls. */
(function(){
'use strict';
if(!/\/(?:index\.html)?$/.test(location.pathname)||window.__PIBASE_BOUDREAUX_MOBILE__)return;
window.__PIBASE_BOUDREAUX_MOBILE__=true;
var prefs={corner:'left',quiet:false,hidden:false};
try{var saved=JSON.parse(localStorage.getItem('pibase-boudreaux-v21')||'{}');if(saved&&typeof saved==='object'){prefs.corner=saved.corner==='right'?'right':'left';prefs.quiet=!!saved.quiet;prefs.hidden=!!saved.hidden;}}catch(e){}
function save(){try{localStorage.setItem('pibase-boudreaux-v21',JSON.stringify(prefs));}catch(e){}}
var reduce=!!(window.matchMedia&&window.matchMedia('(prefers-reduced-motion: reduce)').matches);
var poses={idle:[0],talk:[1,0],salute:[5],think:[2],sleep:[11],celebrate:[6,10,6,10],walk:[8,9,8,9],point:[7],work:[3,4,3,4]};
var current='idle',until=0,ticks=0,lastActivity=Date.now(),data={items:[],target:0,fiscalYear:null,active:0},panelOpen=false,tab='brief',host,sprite,panel,launcher;
var core=window.PibaseBoudreauxCore;
var aiStatus=window.__PIBASE_BOUDREAUX_STATUS__||{},chat=[],chatBusy=false,chatEpoch=0,chatMode='mock',chatError='',chatDraft='',chatAcknowledged=false,lastTopic=null,template=null,copyNotice='';
function resetChat(){chatEpoch++;chat=[];chatBusy=false;chatError='';lastTopic=null;copyNotice='';chatDraft='';chatAcknowledged=false;}
window.addEventListener('pibase:ai-owner',function(e){
  aiStatus=e.detail||{};
  if(!aiStatus.verified||!aiStatus.aggregateReady) metricsReview=null;
  if(!aiStatus.verified||(chatMode==='conversation'?!aiStatus.freeformReady:chatMode==='live'?!aiStatus.liveReady:!aiStatus.demoEnabled)){resetChat();chatMode='mock';}
  if(!aiStatus.verified&&tab==='chat')tab='brief';
  if(panelOpen)renderPanel();
});
function el(tag,cls,content){var n=document.createElement(tag);if(cls)n.className=cls;if(content!==undefined)n.textContent=content;return n;}
function play(name,duration){if(!poses[name])return;current=name;until=Date.now()+(duration||1800);ticks=0;frame(poses[name][0]);if(host){host.setAttribute('data-mood',name);if(name==='celebrate'&&!reduce){host.classList.remove('bd-pop');void host.offsetWidth;host.classList.add('bd-pop');}}}
function frame(i){if(!sprite)return;sprite.style.backgroundPosition=(i%4*100/3)+'% '+(Math.floor(i/4)*50)+'%';}
function onList(){return ['listScreen','leadsScreen'].some(function(id){var n=document.getElementById(id);return n&&!n.classList.contains('hidden');});}
function renderVisibility(){var focused=document.querySelector('input:focus,textarea:focus,select:focus');var show=onList()&&!document.hidden&&!prefs.hidden&&window.innerWidth<800&&(!focused||host.contains(focused));host.hidden=!show;if(!show&&panelOpen)closePanel();}
function closePanel(){metricsReview=null;panelOpen=false;panel.hidden=true;launcher.setAttribute('aria-expanded','false');host.classList.remove('bd-panel-open');}
function openPanel(){window.dispatchEvent(new Event('pibase:boudreaux-request-data'));panelOpen=true;panel.hidden=false;launcher.setAttribute('aria-expanded','true');host.classList.add('bd-panel-open');renderPanel();play('salute',1200);}
function btn(label,action){var b=el('button','bd-btn',label);b.type='button';b.addEventListener('click',action);return b;}
function line(text){return el('p','bd-copy',text);}
function row(label,value){var r=el('div','bd-row');r.appendChild(el('span','',label));r.appendChild(el('strong','',String(value)));return r;}
function copyText(text){
  if(navigator.clipboard&&typeof navigator.clipboard.writeText==='function'){
    navigator.clipboard.writeText(text).then(function(){copyNotice='Copied.';if(panelOpen)renderPanel();},function(){copyNotice='Copy failed; select the text manually.';if(panelOpen)renderPanel();});
  }else{copyNotice='Select the text manually to copy.';if(panelOpen)renderPanel();}
}
async function ask(topic,replace){
  if(!aiStatus.verified||(chatMode==='conversation'?!aiStatus.freeformReady:chatMode==='live'?!aiStatus.liveReady:!aiStatus.demoEnabled)||chatBusy||!core||!core.topics.some(function(t){return t.id===topic.id;}))return;
  chatBusy=true;chatError='';copyNotice='';lastTopic=topic;
  if(replace&&chat.length&&chat[chat.length-1].role==='assistant')chat.pop();
  else if(!replace||!chat.length||chat[chat.length-1].role!=='user')chat.push({role:'user',text:topic.label});
  chat=chat.slice(-11);var epoch=chatEpoch,mode=chatMode;
  renderPanel();play('think',26000);
  try{
    var bridge=await import('./boudreaux-gateway.js');
    if(epoch!==chatEpoch)return;
    var answer=await (mode==='live'?bridge.requestLiveTopic(topic.id):bridge.requestDemo(topic.id));
    if(epoch!==chatEpoch)return;
    if(typeof answer==='string')answer={text:answer,truncated:false};
    chat.push({role:'assistant',text:answer.text,truncated:answer.truncated===true});play('talk',2200);
  }catch(e){if(epoch===chatEpoch){chatError=(mode==='live'?'Live topic unavailable.':'Demo unavailable.')+' Check the AI integration settings or connection.';play('idle',1000);}}
  finally{if(epoch===chatEpoch){chatBusy=false;if(panelOpen)renderPanel();}}
}
// Keep only complete recent turns within server limits. No PIBASE data object
// is consulted. Long old turns are omitted, not silently transformed.
function recentHistory(entries,prompt){
  var result=[],budget=3000-prompt.length;
  for(var i=entries.length-2;i>=0&&result.length<6;i-=2){
    var u=entries[i],a=entries[i+1];
    if(!u||!a||u.role!=='user'||a.role!=='assistant'||u.text.length>1400||a.text.length>1400||u.text.length+a.text.length>budget)break;
    result.unshift({role:'user',content:u.text},{role:'assistant',content:a.text});
    budget-=u.text.length+a.text.length;
  }
  return result;
}
async function sendConversation(){
  var prompt=chatDraft.trim();
  if(!aiStatus.verified||!aiStatus.freeformReady||!chatAcknowledged||chatBusy||!prompt||prompt.length>1400)return;
  // If a previous send failed, keep its text in the draft for retry and do
  // not include an incomplete prior turn in the next request.
  if(chat.length&&chat[chat.length-1].role==='user')chat.pop();
  var history=recentHistory(chat,prompt),epoch=chatEpoch;
  chat=chat.slice(-10);chat.push({role:'user',text:prompt});chatDraft='';chatAcknowledged=false;chatBusy=true;chatError='';copyNotice='';
  renderPanel();play('think',26000);
  try{
    var bridge=await import('./boudreaux-gateway.js');
    if(epoch!==chatEpoch)return;
    var answer=await bridge.requestConversation(prompt,history,true);
    if(epoch!==chatEpoch)return;
    chat.push({role:'assistant',text:answer.text,truncated:answer.truncated===true});play('talk',2200);
  }catch(e){if(epoch===chatEpoch){chatDraft=prompt;chatError='Message not sent or completed. Check the connection, size limits, and remove any identifiers.';play('idle',1000);}}
  finally{if(epoch===chatEpoch){chatBusy=false;if(panelOpen)renderPanel();}}
}
function renderChat(body){
  var isConversation=chatMode==='conversation',isLive=chatMode==='live'||isConversation;
  if(aiStatus.liveReady){
    var modes=el('div','bd-controls'),list=['mock','live'];if(aiStatus.freeformReady)list.push('conversation');
    list.forEach(function(mode){
      var b=btn(mode==='conversation'?'General chat':mode==='live'?'Live topics':'Mock demo',function(){resetChat();chatMode=mode;renderPanel();});
      b.setAttribute('aria-pressed',String(chatMode===mode));b.disabled=chatBusy;modes.appendChild(b);
    });body.appendChild(modes);
  }
  body.appendChild(el('div','bd-status',isConversation?'Live general chat':isLive?'Live fixed-topic replies':aiStatus.demoEnabled?'Mock demonstration':'Demo disabled'));
  body.appendChild(line(isConversation?'Enter only approved non-sensitive text. Do not include applicant names, contact information, medical/legal information, military-sensitive details or CUI. Plain chat includes recent turns. Include metrics sends a standalone question with reviewed counts only.':isLive?'Fixed topics send no Tracker data or history. To share pipeline and mission counts separately, use Briefing and confirm each send.':'Fixed, non-sensitive topics only. No applicant or mission data is sent; replies are simulated, not live AI responses.'));
  if(!aiStatus.liveAvailable)body.appendChild(line('Live provider is not configured or authorized.'));
  else if(!aiStatus.liveReady)body.appendChild(btn('Configure and test live topics',function(){navigate('ai-settings');}));
  else if(!aiStatus.freeformReady)body.appendChild(line('General chat requires separate approval and enablement.'));
  if(!isLive&&!aiStatus.demoAvailable){body.appendChild(line('The Boudreaux demo has not been deployed to Firebase yet.'));return;}
  if(isConversation?!aiStatus.freeformReady:isLive?!aiStatus.liveReady:!aiStatus.demoEnabled){body.appendChild(btn('Open AI integration settings',function(){navigate('ai-settings');}));return;}
  var transcript=el('div','bd-chat');transcript.setAttribute('role','log');transcript.setAttribute('aria-live','polite');
  if(!chat.length)transcript.appendChild(el('div','bd-bubble bd-assistant',isConversation?'Ready when you are. Ask a general non-sensitive question.':'Ready when you are. Pick a topic or open Briefing for your local workload.'));
  chat.forEach(function(msg){
    var bubble=el('div','bd-bubble '+(msg.role==='user'?'bd-user':'bd-assistant'));
    bubble.appendChild(el('small','',msg.role==='user'?'You':isLive?'Boudreaux · live':'Boudreaux · mock'));
    bubble.appendChild(el('div','bd-message',msg.text));
    if(msg.role==='assistant'&&msg.truncated)bubble.appendChild(el('p','bd-copy','Reply was cut off. Try the topic again.'));
    if(msg.role==='assistant'){var copy=btn('Copy',function(){copyText(msg.text);});copy.className+=' bd-small';bubble.appendChild(copy);}
    transcript.appendChild(bubble);
  });
  if(chatBusy)transcript.appendChild(line('Boudreaux is thinking…'));
  body.appendChild(transcript);
  if(chatError){var error=line(chatError);error.setAttribute('role','alert');body.appendChild(error);}
  if(isConversation){
    var form=el('form','bd-chat-form'),label=el('label','bd-copy'),check=el('input');
    check.type='checkbox';check.checked=chatAcknowledged;check.disabled=chatBusy;
    label.appendChild(check);label.appendChild(document.createTextNode(' I confirm this message and recent history contain only approved non-sensitive information.'));
    form.appendChild(label);
    var input=el('textarea','bd-chat-input');input.rows=3;input.maxLength=1400;input.value=chatDraft;input.disabled=chatBusy;input.placeholder='Ask Boudreaux…';input.setAttribute('aria-label','Your non-sensitive message');form.appendChild(input);
    var send=el('button','bd-btn','Send');send.type='submit';send.disabled=chatBusy||!chatAcknowledged||!chatDraft.trim();
    check.addEventListener('change',function(){chatAcknowledged=check.checked;send.disabled=chatBusy||!chatAcknowledged||!chatDraft.trim();});
    input.addEventListener('input',function(){chatDraft=input.value;send.disabled=chatBusy||!chatAcknowledged||!chatDraft.trim();});
    var include=el('input');
    include.type='checkbox';
    if(aiStatus.metricsChatReady && data.ready && core.aggregateMetrics){
      var option=el('label','bd-copy');
      option.appendChild(include);
      option.appendChild(document.createTextNode(' Include metrics for this message (no history)'));
      include.addEventListener('change',function(){send.textContent=include.checked?'Review metrics':'Send';});
      form.appendChild(option);
    }
    form.addEventListener('submit',async function(e){
      e.preventDefault();
      if(!include.checked){sendConversation();return;}
      var source=data, owner=aiStatus, question=chatDraft.trim(), epoch=chatEpoch;
      var current=()=>owner===aiStatus && owner.verified && owner.metricsChatReady && source===data &&
        source.ready && epoch===chatEpoch && !chatBusy;
      if(!current()||!question||!chatAcknowledged)return;
      send.disabled=true;
      try{
        var review=await import('./boudreaux-review.js');
        if(!current()||!chatAcknowledged||question!==chatDraft.trim()){renderPanel();return;}
        review.reviewTurn({action:'chatMetrics',question,fields:core.aggregateMetrics(core.summarize(source)),current,
          onSent:function(){chatDraft='';chatAcknowledged=false;renderPanel();}});
        include.checked=false;
        send.textContent='Send';
        send.disabled=false;
      }catch{chatError='Metrics review unavailable.';renderPanel();}
    });
    form.appendChild(send);body.appendChild(form);
  }else core.topics.forEach(function(topic){var b=btn(topic.label,function(){ask(topic,false);});b.disabled=chatBusy;body.appendChild(b);});
  var controls=el('div','bd-controls');
  if(!isConversation&&lastTopic){var retry=btn(chatError?'Retry':'Regenerate',function(){ask(lastTopic,true);});retry.disabled=chatBusy;controls.appendChild(retry);}
  controls.appendChild(btn('Clear conversation',function(){resetChat();play('idle',1000);renderPanel();}));
  body.appendChild(controls);
  if(copyNotice)body.appendChild(line(copyNotice));
}
var metricsReview=null;
function renderMetrics(body,review){
  panel.scrollTop=0;
  body.appendChild(el('h3','bd-sub','STARK · aggregate metrics'));
  if(review.reply){
    body.appendChild(line(review.reply));
    if(review.truncated)body.appendChild(line('Reply was cut off. Try the topic again.'));
  }else if(review.busy){
    body.appendChild(line('Interpreting counts…'));
  }else{
    body.appendChild(line('These are all the Tracker values STARK will receive. Mission counts are included when available. No records or chat history are sent.'));
    body.appendChild(line(review.metrics.events===undefined?'Events unavailable and omitted.':'Events cover the last 30 days including today.'));
    Object.entries(review.metrics).forEach(function(pair){body.appendChild(row(pair[0],pair[1]));});
    body.appendChild(btn('Confirm and send once',async function(){
      if(metricsReview!==review||review.busy||!aiStatus.verified||!aiStatus.aggregateReady)return;
      review.busy=true;
      renderPanel();
      try{
        var bridge=await import('./boudreaux-gateway.js');
        if(metricsReview!==review||!aiStatus.verified||!aiStatus.aggregateReady)return;
        var answer=await bridge.requestAggregate(review.metrics);
        review.reply=answer.text;
        review.truncated=answer.truncated;
      }catch{
        review.reply='Metrics unavailable. Check AI settings and review the counts again.';
      }
      if(metricsReview===review&&panelOpen)renderPanel();
    }));
  }
  body.appendChild(btn(review.busy||review.reply?'Back to Briefing':'Cancel',function(){metricsReview=null;renderPanel();}));
}
function renderPanel(){
panel.replaceChildren();
var top=el('div','bd-head');top.appendChild(el('strong','', 'Boudreaux'));top.appendChild(btn('Close',closePanel));panel.appendChild(top);
var tabs=el('div','bd-tabs'),tabList=[['brief','Briefing'],['actions','Actions'],['pet','Companion']];if(aiStatus.verified&&core)tabList.unshift(['chat','Chat']);tabList.forEach(function(pair){var b=btn(pair[1],function(){metricsReview=null;tab=pair[0];copyNotice='';renderPanel();});b.setAttribute('aria-pressed',String(tab===pair[0]));tabs.appendChild(b);});panel.appendChild(tabs);
var body=el('div','bd-body');panel.appendChild(body);
if(tab==='chat'&&aiStatus.verified&&core){
renderChat(body);
}else if(tab==='brief'){
if(metricsReview){renderMetrics(body,metricsReview);return;}
body.appendChild(line('Morning formation. Here is what needs your attention.'));
if(!data.ready||!core){body.appendChild(line('Waiting for authorized pipeline data.'));return;}
var summary=core.summarize(data);
if(aiStatus.verified && aiStatus.aggregateReady && core.aggregateMetrics){
  body.appendChild(btn('Review counts for STARK',function(){
    var metrics=core.aggregateMetrics(core.summarize(data));
    if(metrics)metricsReview={metrics:metrics};
    renderPanel();
  }));
}else if(aiStatus.verified){
  body.appendChild(btn('Configure aggregate metrics',function(){navigate('ai-settings');}));
}
body.appendChild(el('h3','bd-sub','Folders'));
body.appendChild(row('Active',summary.active));
body.appendChild(row('Enlisted',summary.enlisted));
body.appendChild(row('Cowards',summary.cowards));
body.appendChild(row('Previous FY',summary.previousFY));
body.appendChild(el('h3','bd-sub','Active follow-ups'));
body.appendChild(row('Overdue follow-ups',summary.overdue));body.appendChild(row('Due today',summary.dueToday));
body.appendChild(row('Next 7 days',summary.dueNext7));
body.appendChild(row('Next 30 days (includes next 7)',summary.dueNext30));
body.appendChild(row('High priority',summary.highPriority));
body.appendChild(row('Missing next action or date',summary.missingDue));body.appendChild(row('Needs review (30+ days)',summary.needsReview));
body.appendChild(el('h3','bd-sub','Recommended priorities'));
summary.priorities.forEach(function(p){body.appendChild(line('• '+p));});
if(summary.next.length){body.appendChild(el('h3','bd-sub','Priority follow-ups'));summary.next.forEach(function(a){var b=btn((a.name||'Applicant')+' · '+(a.action||'Follow up'),function(){navigate('applicant',a.id);});b.className+=' bd-item';body.appendChild(b);});}
else body.appendChild(line('No overdue or due-today next actions found.'));
body.appendChild(el('h3','bd-sub','Monthly mission'));
if(summary.monthly){
  body.appendChild(row('Confirmed / target',summary.monthly.confirmed+' / '+summary.monthly.target));
  body.appendChild(row('Progress',summary.monthly.percent+'%'));
  var progress=el('progress','bd-progress');progress.max=summary.monthly.target;progress.value=Math.min(summary.monthly.confirmed,summary.monthly.target);progress.setAttribute('aria-label','Monthly mission progress');body.appendChild(progress);
  body.appendChild(row('Remaining',summary.monthly.remaining));
}else body.appendChild(line('No saved goal and confirmed count for this month.'));
var fy=summary.fiscal;
body.appendChild(el('h3','bd-sub',fy?'FY '+fy.year+' mission':'Fiscal year mission'));
if(fy){
  body.appendChild(row('Enlisted / target',fy.enlisted+' / '+fy.target));
  body.appendChild(row('Remaining',fy.remaining));
  body.appendChild(row('Progress',fy.percent+'%'));
  body.appendChild(row('Needed per month',fy.pace===null?'FY ended':fy.pace.toFixed(1)));
}else body.appendChild(line('No fiscal year target available.'));
if(summary.events){
  body.appendChild(el('h3','bd-sub','Events · last 30 days'));
  Object.entries(summary.events).forEach(function(pair){body.appendChild(row(pair[0],pair[1]));});
}
body.appendChild(el('h3','bd-sub','Active pipeline by stage'));
summary.distribution.forEach(function(stage){body.appendChild(row(stage.stage,stage.count));});
body.appendChild(line('Calculated locally from loaded records and saved mission settings. Calendar appointments and historical conversion rates are not inferred.')); 
body.appendChild(btn('Open calendar',function(){window.location.href='./events.html';}));
}else if(tab==='actions'){
body.appendChild(btn('New applicant',function(){navigate('new');}));
if(aiStatus.verified&&data.ready)body.appendChild(btn('Scan Lead Card',function(){
  closePanel();
  window.dispatchEvent(new Event('pibase:scan-card'));
}));
body.appendChild(btn('Applicant list',function(){navigate('list');}));
body.appendChild(btn('Survey leads',function(){navigate('leads');}));
body.appendChild(btn('Mission settings',function(){navigate('mission');}));
body.appendChild(btn('Open calendar',function(){window.location.href='./events.html';}));
if(core){
  body.appendChild(el('h3','bd-sub','Document templates'));
  body.appendChild(line('Blank drafts only. Complete and review them locally before use.'));
  core.templates.forEach(function(t){body.appendChild(btn(t.title,function(){template=template===t?null:t;copyNotice='';renderPanel();}));});
  if(template){
    body.appendChild(el('pre','bd-template',template.text));
    body.appendChild(btn('Copy template',function(){copyText(template.text);}));
    if(copyNotice)body.appendChild(line(copyNotice));
  }
  body.appendChild(el('h3','bd-sub','Public recruiting resources'));
  core.references.forEach(function(r){var a=el('a','bd-btn',r.title);a.href=r.url;a.target='_blank';a.rel='noopener noreferrer';body.appendChild(a);});
  body.appendChild(line('Verify the current edition and applicable guidance. This directory does not provide regulatory determinations.'));
}
}else{
body.appendChild(line('A battle buddy, not another chore. No streaks or penalties.'));
body.appendChild(btn('Say hello',function(){closePanel();play('talk',2200);}));
body.appendChild(btn('Take a stroll',function(){closePanel();play('walk',2800);}));
body.appendChild(btn('Victory dance',function(){closePanel();play('celebrate',2400);}));
body.appendChild(btn('Move to '+(prefs.corner==='left'?'right':'left')+' corner',function(){prefs.corner=prefs.corner==='left'?'right':'left';save();applyPrefs();renderPanel();}));
body.appendChild(btn(prefs.quiet?'Enable reactions':'Quiet mode',function(){prefs.quiet=!prefs.quiet;save();renderPanel();}));
body.appendChild(btn('Show / hide Thibideaux',function(){window.dispatchEvent(new Event('pibase:thibideaux-toggle'));renderPanel();}));
body.appendChild(btn('Hide Boudreaux',function(){prefs.hidden=true;save();applyPrefs();closePanel();}));
body.appendChild(line('To restore after hiding, use the Boudreaux setting in this page: see the floating restore control.'));
}
}
function navigate(action,id){closePanel();window.dispatchEvent(new CustomEvent('pibase:boudreaux-navigate',{detail:{action:action,id:id||null}}));}
function applyPrefs(){host.classList.toggle('bd-right',prefs.corner==='right');host.classList.toggle('bd-disabled',prefs.hidden);restore.hidden=!prefs.hidden;renderVisibility();}
var restore;
var finaleHideTimer=null;
function finaleShowBoudreaux(){host.classList.remove('bd-finale-hide');if(finaleHideTimer){window.clearTimeout(finaleHideTimer);finaleHideTimer=null;}}
/* Synchronized rivalry finale. Thibideaux's frames 7/11 are two-character
 * storyboards, so the live sprite hides while they play (no duplication),
 * then restores reliably: on 'end', on a safety timeout, and on tab return.
 * Never overrides the user's hidden/quiet prefs. */
window.addEventListener('pibase:rivalry-finale',function(e){
  var d=e.detail||{};
  if(!host||prefs.quiet)return;
  if(d.phase==='start'){
    if(d.hideBoudreaux&&!reduce&&!host.hidden&&!prefs.hidden){
      host.classList.add('bd-finale-hide');
      finaleShowBoudreaux();
      finaleHideTimer=window.setTimeout(finaleShowBoudreaux,5200);
    }
  }else if(d.phase==='end'){
    finaleShowBoudreaux();
    if(!host.hidden&&!prefs.hidden)play(d.kind==='win'?'celebrate':'think',d.kind==='win'?4200:3600);
  }
});
window.addEventListener('visibilitychange',function(){if(!document.hidden)finaleShowBoudreaux();});
function init(){
var css=el('style');css.textContent=
'#boudreauxMobile{position:fixed;left:10px;bottom:calc(12px + env(safe-area-inset-bottom,0px));z-index:45;width:82px;user-select:none}'+
'#boudreauxMobile.bd-right{left:auto;right:10px}#boudreauxMobile[hidden],#boudreauxPanel[hidden],#boudreauxRestore[hidden]{display:none!important}'+
'#boudreauxLaunch{display:block;width:82px;height:82px;padding:0;border:0;background:transparent;touch-action:manipulation;cursor:pointer}'+
'#boudreauxMobileSprite{display:block;width:80px;height:80px;background-image:url("./assets/boudreaux-sprites.webp");background-size:400% 300%;background-repeat:no-repeat;filter:drop-shadow(0 3px 7px rgba(0,0,0,.45))}'+
'#boudreauxMobile.bd-finale-hide #boudreauxMobileSprite{display:none}'+
'#boudreauxMobile:not(.bd-panel-open) #boudreauxMobileSprite{animation:bd-breathe 3.2s ease-in-out infinite;transform-origin:50% 90%}'+
'#boudreauxMobile[data-mood="walk"]:not(.bd-panel-open) #boudreauxMobileSprite{animation:bd-walk 0.55s ease-in-out infinite}'+
'#boudreauxMobile[data-mood="sleep"]:not(.bd-panel-open) #boudreauxMobileSprite{animation:bd-sleep 4.8s ease-in-out infinite}'+
'#boudreauxMobile[data-mood="think"]:not(.bd-panel-open) #boudreauxMobileSprite{animation:bd-think 1.8s ease-in-out infinite}'+
'#boudreauxMobile.bd-pop #boudreauxMobileSprite{animation:bd-celebrate .55s ease-in-out 3!important}'+
'@keyframes bd-breathe{0%,100%{transform:translateY(0) scale(1)}50%{transform:translateY(-2px) scale(1.025)}}'+
'@keyframes bd-walk{0%,100%{transform:translate(0,0) rotate(-2deg)}50%{transform:translate(12px,-3px) rotate(2deg)}}'+
'@keyframes bd-sleep{0%,100%{transform:translateY(2px) rotate(-3deg)}50%{transform:translateY(3px) rotate(-5deg) scale(.98)}}'+
'@keyframes bd-think{0%,100%{transform:rotate(0)}50%{transform:rotate(-6deg)}}'+
'@keyframes bd-celebrate{0%,100%{transform:translateY(0) rotate(0)}50%{transform:translateY(-11px) rotate(7deg)}}'+
'@media(prefers-reduced-motion:reduce){#boudreauxMobileSprite{animation:none!important;transition:none!important}}'+
'#boudreauxPanel{position:fixed;bottom:calc(108px + env(safe-area-inset-bottom,0px));left:10px;width:min(330px,calc(100vw - 20px));box-sizing:border-box;max-height:min(65dvh,510px);overflow:auto;background:#17231d;color:#f2f2e8;border:1px solid #806e4a;border-radius:12px;padding:14px;box-shadow:0 10px 40px #0009;font:13px/1.5 system-ui,sans-serif;user-select:text}'+
'.bd-chat-form{display:grid;gap:7px}.bd-chat-input{box-sizing:border-box;width:100%;min-height:64px;resize:vertical;padding:9px;border:1px solid #50604e;border-radius:7px;color:#f2f2e8;background:#24342a;font:inherit}.bd-chat-form label{display:block}.bd-chat-form input[type=checkbox]{vertical-align:middle}.bd-status{color:#dfbf7b;font-weight:700;font-size:11px;letter-spacing:.035em}.bd-chat{display:grid;gap:9px}.bd-bubble{padding:10px;border:1px solid #50604e;border-radius:9px;max-width:95%;white-space:pre-wrap;overflow-wrap:anywhere}.bd-assistant{background:#24342a;justify-self:start}.bd-user{background:#3d422c;justify-self:end}.bd-bubble small{display:block;color:#dfbf7b;margin-bottom:5px}.bd-message{white-space:pre-wrap}.bd-small{margin-top:7px;padding:4px 8px;font-size:11px}.bd-controls{display:flex;flex-wrap:wrap;gap:5px}.bd-btn:disabled{opacity:.5;cursor:default}.bd-template{white-space:pre-wrap;overflow-wrap:anywhere;font:inherit;background:#24342a;padding:10px;border-radius:8px;margin:0}.bd-progress{width:100%;accent-color:#dfbf7b}.bd-body a.bd-btn{text-decoration:none}'+
'.bd-right #boudreauxPanel{left:auto;right:10px}#boudreauxPanel{overflow-wrap:anywhere;overscroll-behavior:contain}.bd-head,.bd-row{display:flex;justify-content:space-between;align-items:center;gap:8px}.bd-head{font-size:16px;color:#dfbf7b}.bd-tabs{display:flex;gap:5px;margin:12px 0}.bd-btn{background:#2b3a30;color:#f2f2e8;border:1px solid #50604e;border-radius:6px;padding:9px 10px;font:inherit;cursor:pointer;text-align:left}.bd-btn:focus-visible,#boudreauxLaunch:focus-visible{outline:2px solid #dfbf7b}.bd-tabs .bd-btn{flex:1;text-align:center;font-size:11px;padding:8px 4px}.bd-tabs [aria-pressed=true]{border-color:#dfbf7b;color:#dfbf7b}.bd-body{display:grid;gap:8px}.bd-copy{margin:3px 0;color:#c8d1c6}.bd-row{border-bottom:1px solid #3c4b40;padding:7px 0}.bd-sub{font-size:12px;color:#dfbf7b;margin:8px 0 0}.bd-item{width:100%;font-size:12px}.bd-body>.bd-btn{width:100%}'+
'#boudreauxRestore{position:fixed;bottom:calc(10px + env(safe-area-inset-bottom,0px));left:8px;z-index:44;border:1px solid #806e4a;border-radius:6px;background:#17231d;color:#dfbf7b;padding:6px 9px;font:11px system-ui}'+
'@media(min-width:800px){#boudreauxMobile,#boudreauxRestore{display:none!important}}@media print{#boudreauxMobile,#boudreauxRestore{display:none!important}}';
document.head.appendChild(css);
host=el('aside');host.id='boudreauxMobile';host.hidden=true;
launcher=el('button');launcher.id='boudreauxLaunch';launcher.type='button';launcher.setAttribute('aria-label','Open Boudreaux recruiting assistant');launcher.setAttribute('aria-expanded','false');
sprite=el('span');sprite.id='boudreauxMobileSprite';launcher.appendChild(sprite);host.appendChild(launcher);
panel=el('section');panel.id='boudreauxPanel';panel.hidden=true;panel.setAttribute('aria-label','Boudreaux assistant');host.appendChild(panel);document.body.appendChild(host);
restore=btn('Show Boudreaux',function(){prefs.hidden=false;save();applyPrefs();});restore.id='boudreauxRestore';restore.hidden=true;document.body.appendChild(restore);
launcher.addEventListener('click',function(){lastActivity=Date.now();panelOpen?closePanel():openPanel();});
document.addEventListener('pointerdown',function(e){lastActivity=Date.now();if(panelOpen&&!host.contains(e.target))closePanel();},{passive:true});
document.addEventListener('focusin',renderVisibility);document.addEventListener('focusout',function(){setTimeout(renderVisibility,150);});
window.addEventListener('resize',renderVisibility);
window.addEventListener('pibase:boudreaux-data',function(e){if(!e.detail)return;data=e.detail;metricsReview=null;if(!data.ready){template=null;copyNotice='';} if(panelOpen&&tab==='brief')renderPanel();});
window.addEventListener('pibase:boudreaux-celebrate',function(){if(!prefs.quiet)play('celebrate',2000);});
window.addEventListener('offline',function(){if(!prefs.quiet)play('think',2500);});
window.addEventListener('online',function(){if(!prefs.quiet)play('talk',2000);});
var probe=new Image();probe.onerror=function(){host.hidden=true;restore.hidden=true;};probe.src='./assets/boudreaux-sprites.webp';
frame(0);host.setAttribute('data-mood','idle');applyPrefs();
window.dispatchEvent(new Event('pibase:boudreaux-request-data'));
window.setInterval(function(){renderVisibility();if(host.hidden||reduce)return;ticks++;if(Date.now()>until){var idleFor=Date.now()-lastActivity;if(idleFor>180000)current='sleep';else if(!prefs.quiet&&!panelOpen&&ticks%37===0){play('walk',2400);}else current='idle';}host.setAttribute('data-mood',current);var seq=poses[current];frame(seq[ticks%seq.length]);},450);
}
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',init,{once:true});else init();
}());
