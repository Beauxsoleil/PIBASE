// The source is the scanner's rendered crop, never the original photo.
// Drop encoder metadata too (including EXIF, ICC profiles and comments).
function withoutMetadata(url){
  const prefix='data:image/jpeg;base64,';
  if(!url.startsWith(prefix))throw new Error();
  const bytes=atob(url.slice(prefix.length));
  let out=bytes.slice(0,2);
  for(let i=2;i+4<bytes.length;){
    if(bytes.charCodeAt(i)!==255)throw new Error();
    const marker=bytes.charCodeAt(i+1);
    if(marker===0xda)return out+bytes.slice(i);
    const length=bytes.charCodeAt(i+2)*256+bytes.charCodeAt(i+3);
    if(length<2)throw new Error();
    if(marker!==0xfe && !(marker>=0xe0 && marker<=0xef))out+=bytes.slice(i,i+2+length);
    i+=2+length;
  }
  throw new Error();
}

function jpeg(source){
  const canvas=document.createElement('canvas');
  const longest=Math.max(source.width,source.height);
  try{
    // Keep fine strokes at full preview resolution when possible. For noisy
    // crops, resample the original canvas instead of recompressing a JPEG.
    for(const edge of [1024,800,600,400]){
      const scale=Math.min(1,edge/longest);
      canvas.width=Math.max(1,Math.round(source.width*scale));
      canvas.height=Math.max(1,Math.round(source.height*scale));
      canvas.getContext('2d').drawImage(source,0,0,canvas.width,canvas.height);
      for(const quality of [0.84,0.72,0.60]){
        const bytes=withoutMetadata(canvas.toDataURL('image/jpeg',quality));
        if(bytes.length<250000)return 'data:image/jpeg;base64,'+btoa(bytes);
      }
    }
    throw new Error();
  }finally{canvas.width=canvas.height=0;}
}

export function previewVision(source,allowed,send,finish){
  let image=jpeg(source),used=false,closed=false;
  const dialog=document.createElement('dialog');
  dialog.style.cssText='box-sizing:border-box;width:min(94vw,620px);max-height:90dvh;overflow:auto;padding:18px;background:#12231e;color:#fff;border:1px solid #617861;border-radius:16px;font:16px/1.4 Arial,sans-serif';
  dialog.setAttribute('aria-label','Review photo for GenAI.mil');
  dialog.innerHTML=`<strong>This photo will be sent to GenAI.mil</strong>
    <p>Everything visible will be shared. Cancel and crop out sensitive details first. PIBASE does not store the image.</p>
    <img alt="Exact JPEG for GenAI.mil" style="display:block;width:100%;max-height:48dvh;object-fit:contain;margin-bottom:14px">
    <button type="button" class="btn btn-primary" disabled>Confirm send once</button>
    <button type="button" class="btn btn-secondary">Cancel</button>`;
  const img=dialog.querySelector('img');
  const [confirm,cancel]=dialog.querySelectorAll('button');
  const current=()=>!closed && allowed() && navigator.onLine;
  function close(result,details){
    if(closed)return;
    closed=true;
    window.removeEventListener('offline',offline);
    window.removeEventListener('pibase:ai-owner',invalidate);
    image=null;
    img.removeAttribute('src');
    dialog.close();
    dialog.remove();
    finish(result,details);
  }
  function offline(){close(false);}
  function invalidate(){close();}
  cancel.onclick=invalidate;
  dialog.oncancel=e=>{e.preventDefault();invalidate();};
  img.onload=()=>{confirm.disabled=!current();};
  img.onerror=offline;
  confirm.onclick=async()=>{
    if(used||confirm.disabled||!current())return;
    used=true;
    confirm.disabled=true;
    confirm.textContent='Reading…';
    cancel.textContent='Dismiss';
    try{
      const result=await send(image,current);
      if(current())close(result||false);
      else close();
    }catch(error){
      if(current())close(false,error?.details);
      else close();
    }
  };
  window.addEventListener('offline',offline);
  window.addEventListener('pibase:ai-owner',invalidate);
  document.body.append(dialog);
  dialog.showModal();
  img.src=image;
  return invalidate;
}
