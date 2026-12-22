import {updateVisionStatus} from './diagnostics.js';
import {areas,keys,valid,lead,duplicates} from './fields.js';

let active;
export function releaseScanner(){active?.();}
const labels={name:'Name',phone:'Phone',email:'Email',age:'Age',generalArea:'General area'};

export function openScanner({authorized,records,save,done,visionReady=()=>false,sendVision}){
  if(active || !authorized())return;
  const dialog=document.createElement('dialog');
  dialog.id='cardScan';
  dialog.setAttribute('aria-labelledby','scanTitle');
  // Only constant markup. Card values are assigned through DOM properties.
  dialog.innerHTML=`
    <style>
    #cardScan{background:#12231e;color:#faf8ed;width:min(96vw,860px);max-width:none;max-height:92dvh;overflow:auto;overscroll-behavior:contain;border:1px solid #617861;border-radius:19px;padding:16px;box-sizing:border-box;font:15px/1.4 Arial,sans-serif;text-align:left}
    #cardScan::backdrop{background:#07100ed9}
    #cardScan *{box-sizing:border-box}
    #cardScan .tools{margin:6px 0}
    #cardScan header,#cardScan .tools{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}
    #cardScan h2{font:650 21px/1.2 Arial,sans-serif;margin:4px 0}
    #cardScan p{margin:10px 0;color:#cddecf;font-size:14px}
    #cardScan .grid{display:grid;grid-template-columns:minmax(0,1.25fr) minmax(0,1fr);gap:16px}
    #cardScan button,#cardScan .pick{display:block;margin:0;min-height:44px;padding:11px;border:1px solid #51675b;color:inherit;background:#263f35;border-radius:10px;text-align:center;font:600 15px Arial,sans-serif;cursor:pointer;text-transform:none;letter-spacing:normal}
    #cardScan .pick{flex:1;position:relative;overflow:hidden}
    #cardScan .pick input{position:absolute;inset:0;opacity:0;width:100%;height:100%;cursor:pointer;margin:0}
    #cardScan .primary{background:#f2c67c;color:#172319;border:none}
    #cardScan .pick:focus-within{outline:2px solid white}
    #cardScan button:disabled{opacity:.55;cursor:default}
    #cardScan canvas{display:block;width:100%;max-height:35dvh;object-fit:contain;background:#081612;border-radius:10px;margin:10px 0}
    #cardScan label{display:block;color:#e5ebde;text-transform:none;letter-spacing:normal;font:500 14px Arial,sans-serif;margin:8px 0}
    #cardScan input,#cardScan select{display:block;padding:10px;color:inherit;font:16px Arial,sans-serif;background:#0b1914;border:1px solid #627968;border-radius:8px;width:100%;min-height:44px;margin-top:4px}
    #cardScan small{float:right;color:#efc476;font-weight:500}
    #cardScan [data-warning]{border-color:#efc476}
    #cardScan summary{cursor:pointer;padding:12px 0}
    #cardScan input[type=range]{accent-color:#efc476;padding:0;min-height:32px}
    #cardScan footer{border-top:1px solid #455b4b;margin-top:10px;padding-top:10px}
    #cardScan [hidden]{display:none!important}
    #cardScan [role=alert]{color:#ffd193}
    @media(max-width:630px){#cardScan .grid{grid-template-columns:1fr;gap:2px}#cardScan canvas{max-height:25dvh}#cardScan{padding:13px}}
    </style>
    <header><h2 id="scanTitle">Scan lead card</h2><button id="exitScan">Cancel</button></header>
    <p>Printed OCR stays on this device. Crop out sensitive details. Review fields before saving to Tracker.</p>
    <div class="grid"><section>
      <div class="tools">
        <label class="pick primary"><span>Take photo</span><input type="file" capture="environment" accept="image/*"></label>
        <label class="pick">Choose image<input type="file" accept="image/*"></label>
      </div>
      <canvas width="400" height="220" aria-label="Cropped lead card"></canvas>
      <div class="tools"><button id="rotateCard">Rotate 90°</button><button id="readCard">Read printed card</button></div>
      <div id="visionTools" hidden>
        <button type="button" id="readVision">Read with AI</button>
        <p>Requires internet. Only a confirmed photo goes to GenAI.mil.</p>
        <p id="visionInfo" role="status"></p>
      </div>
      <details><summary>Crop &amp; improve image</summary><div id="adjust"></div><button id="resetCrop">Reset adjustments</button></details>
      <p id="scanInfo" role="status"></p>
    </section><section>
      <strong>Review new lead</strong>
      <p>Check every value. For handwriting, type or paste from Live Text. Leave unknown fields blank.</p>
      <div id="scanFields"></div>
    </section></div>
    <footer><div id="scanWarning" role="alert"></div>
      <div class="tools"><button id="saveCard" class="primary">Review &amp; create</button></div>
    </footer>`;
  const $=selector=>dialog.querySelector(selector);
  const canvas=$('canvas'),source=document.createElement('canvas'),info=$('#scanInfo'),warning=$('#scanWarning');
  const read=$('#readCard'),submit=$('#saveCard');
  const inputs={},adjust={},suggested=new Set(),aiFields=new Set();
  const vision=$('#readVision'),visionInfo=$('#visionInfo');
  let dismissVision=null,visionBusy=false;
  function resetVision(){
    dismissVision?.();
    dismissVision=null;
    visionInfo.textContent='';
    aiFields.clear();
  }
  let worker,timer,objectURL,turn=0,generation=0,image=false,ready=false,reading=false,saving=false,closed=false;
  const current=()=>!closed && authorized();
  const values=()=>Object.fromEntries(keys.map(k=>[k,inputs[k].value.trim()]));
  function stop(){
    clearTimeout(timer);
    worker?.terminate();
    worker=null;
    ready=reading=false;
    read.disabled=true;
  }
  function clearCard(keepReader=false){
    generation++;
    resetVision();
    if(!keepReader)stop();
    if(objectURL)URL.revokeObjectURL(objectURL);
    objectURL=null;
    source.width=canvas.width=0;
    image=false;
    for(const input of dialog.querySelectorAll('input:not([type=range]),select'))input.value='';
    suggested.clear();
  }
  function close(){
    if(closed)return;
    closed=true;
    active=null;
    clearCard();
    window.removeEventListener('pibase:ai-owner',refresh);
    window.removeEventListener('pagehide',close);
    window.removeEventListener('online',refresh);
    window.removeEventListener('offline',refresh);
    dialog.close();
    dialog.replaceChildren();
    dialog.remove();
  }
  function refresh(){
    if(closed || saving)return;
    const data=values();
    let invalid=false;
    for(const k of keys){
      const value=data[k],bad=value && !valid(k,value);
      invalid ||= !!bad;
      const note=bad?'Check format':!value?(k==='name'?'Required':'Missing'):aiFields.has(k)?'Verify AI':suggested.has(k)?'Verify OCR':'';
      inputs[k].parentElement.querySelector('small').textContent=note;
      inputs[k].toggleAttribute('data-warning',!!note);
    }
    const matches=duplicates(data,records());
    warning.textContent=!navigator.onLine?'Offline · review locally. Reconnect before saving.':
      matches.length?'Possible duplicate by name, phone or email. Check Tracker before adding.':
      invalid?'Correct highlighted formats or clear optional fields.':'';
    $('#visionTools').hidden=!image||!visionReady();
    vision.disabled=visionBusy||reading||!navigator.onLine;
    read.disabled=!image||reading||!ready||visionBusy;
    submit.disabled=visionBusy||!image||!navigator.onLine||reading||!data.name||invalid||matches.length>0;
  }
  function manual(){
    stop();
    info.textContent='Local reader unavailable. Try again online or fill in the fields manually.';
    refresh();
  }
  function prepare(autoRead=false){
    stop();
    info.textContent='Loading local English reader…';
    try{
      const job=new Worker(new URL('./worker.js',import.meta.url),{type:'module'});
      worker=job;
      timer=setTimeout(manual,45000);
      job.onerror=e=>{e.preventDefault();if(worker===job)manual();};
      job.onmessage=({data})=>{
        if(worker!==job||!current())return;
        clearTimeout(timer);
        if(data.error)return manual();
        if(data.ready){
          ready=true;
          info.textContent='Reader ready · best with printed Name:, Phone:, Email:, Age: and City: labels.';
          if(autoRead){refresh();read.click();}
        }else{
          stop();
          for(const k of keys){
            if(!inputs[k].value && valid(k,data.fields[k])){
              inputs[k].value=data.fields[k];
              suggested.add(k);
            }
          }
          info.textContent=suggested.size?'Check amber fields against the photo.':'No clear labels found. Adjust the photo or enter manually.';
          read.textContent='Read again';
          ready=true;
        }
        refresh();
      };
    }catch{manual();}
  }
  function draw(){
    if(!image)return;
    resetVision();
    if(reading)prepare();
    for(const k of suggested)inputs[k].value='';
    suggested.clear();
    const w=turn%2?source.height:source.width,h=turn%2?source.width:source.height;
    const n=k=>Number(adjust[k].value)/100;
    canvas.width=Math.round(w*(1-n('Left')-n('Right')));
    canvas.height=Math.round(h*(1-n('Top')-n('Bottom')));
    const ctx=canvas.getContext('2d',{willReadFrequently:true});
    ctx.translate(w/2-w*n('Left'),h/2-h*n('Top'));
    ctx.rotate(turn*Math.PI/2);
    ctx.drawImage(source,-source.width/2,-source.height/2);
    const frame=ctx.getImageData(0,0,canvas.width,canvas.height);
    const pixels=frame.data,contrast=n('Contrast'),brightness=n('Brightness')*255;
    for(let i=0;i<pixels.length;i+=4){
      const gray=.299*pixels[i]+.587*pixels[i+1]+.114*pixels[i+2];
      pixels[i]=pixels[i+1]=pixels[i+2]=(gray-128)*contrast+128+brightness;
    }
    ctx.putImageData(frame,0,0);
    refresh();
  }
  function reset(){
    for(const range of Object.values(adjust))range.value=range.defaultValue;
    draw();
  }
  for(const k of ['Left','Right','Top','Bottom','Brightness','Contrast']){
    const label=document.createElement('label'),slider=document.createElement('input');
    label.textContent=k;
    slider.type='range';
    slider.min=k==='Contrast'?50:k==='Brightness'?-50:0;
    slider.max=k==='Contrast'?220:45;
    slider.defaultValue=k==='Contrast'?100:0;
    slider.oninput=draw;
    adjust[k]=slider;
    label.append(slider);
    $('#adjust').append(label);
  }
  for(const k of keys){
    const label=document.createElement('label'),badge=document.createElement('small');
    const input=document.createElement(k==='generalArea'?'select':'input');
    if(k==='generalArea')for(const area of ['',...areas])input.add(new Option(area||'Select area',area));
    else input.type=({phone:'tel',email:'email'})[k]||'text';
    if(k==='age')input.inputMode='numeric';
    input.autocomplete='off';
    input.spellcheck=false;
    input.maxLength=120;
    input.setAttribute('aria-label',labels[k]);
    input.oninput=()=>{aiFields.delete(k);suggested.delete(k);refresh();};
    label.append(labels[k],badge,input);
    $('#scanFields').append(label);
    inputs[k]=input;
  }
  for(const picker of dialog.querySelectorAll('input[type=file]'))picker.onchange=async()=>{
    const file=picker.files[0];
    if(!file||saving||!current())return;
    clearCard(!!worker&&!reading);
    read.textContent="Read printed card";
    refresh();
    const version=generation;
    if(!/^image\/(jpeg|png|webp|heic|heif)$/i.test(file.type)||file.size>20000000){
      info.textContent='Choose a JPEG, PNG, WebP or supported HEIC image under 20 MB.';
      return;
    }
    if(!worker)prepare();
    const img=new Image();
    const url=objectURL=URL.createObjectURL(file);
    try{
      img.src=url;
      await img.decode();
      if(version!==generation || !current())return;
      const scale=Math.min(1,2000/Math.max(img.naturalWidth,img.naturalHeight));
      source.width=Math.max(1,Math.round(img.naturalWidth*scale));
      source.height=Math.max(1,Math.round(img.naturalHeight*scale));
      const ctx=source.getContext('2d');
      ctx.fillStyle='#fff';
      ctx.fillRect(0,0,source.width,source.height);
      ctx.drawImage(img,0,0,source.width,source.height);
      image=true;
      turn=0;
      $('.pick span').textContent='Retake';
      reset();
    }catch{
      if(version===generation){stop();info.textContent='Cannot open this photo. Retake it or choose a JPEG.';}
    }finally{
      URL.revokeObjectURL(url);
      if(objectURL===url)objectURL=null;
      img.removeAttribute('src');
    }
  };
  $('#rotateCard').onclick=()=>{turn=(turn+1)%4;reset();};
  $('#resetCrop').onclick=reset;
  vision.onclick=async()=>{
    if(!image||!current()||vision.disabled||!visionReady()||saving)return;
    visionBusy=true;
    refresh();
    const version=generation;
    const allowed=()=>current() && generation===version && image && visionReady() && !saving;
    const finish=(result,details)=>{
      dismissVision=null;
      visionBusy=false;
      if(!current())return;
      let added=0;
      if(allowed() && result){
        for(const key of keys){
          if(inputs[key].value && !suggested.has(key))continue;
          const value=result[key];
          if(!valid(key,value))continue;
          inputs[key].value=value;
          suggested.add(key);
          aiFields.add(key);
          added++;
        }
      }
      if(result!==undefined){
        if(result){
          updateVisionStatus(null);
          visionInfo.textContent=added?'Check each AI suggestion against the card.':
            'No additional valid fields. Enter values manually or paste from Live Text.';
        }else{
          visionInfo.textContent=updateVisionStatus(details??{})+' Enter values manually or paste from Live Text.';
        }
      }
      refresh();
    };
    try{
      const {previewVision}=await import('./vision.js');
      if(!allowed()||!navigator.onLine)return finish();
      dismissVision=previewVision(canvas,allowed,sendVision,finish);
    }catch{finish(false);}
  };
  read.onclick=async()=>{
    if(read.disabled||!current())return;
    if(!worker){prepare(true);refresh();return;}
    const job=worker;
    reading=true;
    info.textContent='Reading on this device…';
    refresh();
    timer=setTimeout(manual,45000);
    try{
      const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
      const bytes=await blob.arrayBuffer();
      if(worker===job && current())job.postMessage(bytes,[bytes]);
    }catch{if(worker===job)manual();}
  };
  submit.onclick=async()=>{
    refresh();
    if(!current()||saving||submit.disabled)return;
    const fields=lead(values());
    if(!window.confirm('Create this New Lead in Tracker? Check the photo and confirm these values.\n\n'+
      keys.map(k=>labels[k]+': '+(fields[k]||'—')).join('\n')))return;
    saving=true;
    for(const el of dialog.querySelectorAll('button,input,select'))el.disabled=true;
    warning.textContent='Waiting for Tracker confirmation…';
    try{
      await save(fields,current);
    }catch(error){
      if(!current())return close();
      saving=false;
      for(const el of dialog.querySelectorAll('button,input,select'))el.disabled=false;
      refresh();
      warning.textContent=error.message==='duplicate'?'Duplicate found. Check Tracker.':'Save not confirmed. Check access and connection, then retry.';
      return;
    }
    const show=current();
    close();
    if(show)done();
  };
  $('#exitScan').onclick=close;
  dialog.oncancel=e=>{e.preventDefault();if(!saving)close();};
  active=close;
  window.addEventListener('pibase:ai-owner',refresh);
  window.addEventListener('pagehide',close);
  window.addEventListener('online',refresh);
  window.addEventListener('offline',refresh);
  document.body.append(dialog);
  dialog.showModal();
  refresh();
  prepare();
}
