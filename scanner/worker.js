import TesseractCore from './ocr-v1/tesseract-core-lstm.js';
import {extract} from './fields.js';

// A dedicated worker lives for one session. Only static, same-origin files
// are fetched. No OCR transcript or source pixels leave this worker.
async function asset(file,hash){
  const response=await fetch(new URL('./ocr-v1/'+file,import.meta.url),{redirect:'error',mode:'same-origin'});
  if(!response.ok)throw new Error();
  const bytes=await response.arrayBuffer();
  const digest=new Uint8Array(await crypto.subtle.digest('SHA-256',bytes));
  if(Array.from(digest,b=>b.toString(16).padStart(2,'0')).join('')!==hash)throw new Error();
  return new Uint8Array(bytes);
}

async function boot(){
  const [wasmBinary,english]=await Promise.all([
    asset('tesseract-core-lstm.wasm','66b17df6e20c5329a17ffa9c202a47eaa3e32500b253d4c7f38e7f2bc01457c3'),
    asset('eng.traineddata','7d4322bd2a7749724879683fc3912cb542f19906c83bcc1a52132556427170b2')
  ]);
  const engine=await TesseractCore({wasmBinary,print(){},printErr(){}});
  engine.FS.writeFile('eng.traineddata',english);
  const api=new engine.TessBaseAPI();
  if(api.Init(null,'eng',1)!==0)throw new Error();
  api.SetVariable('tessedit_pageseg_mode','6');
  self.onmessage=({data})=>{
    try{
      engine.FS.writeFile('/input',new Uint8Array(data));
      if(api.SetImageFile(1,0)!==0)throw new Error();
      const fields=extract(api.GetUTF8Text());
      self.postMessage({fields});
    }catch{self.postMessage({error:true});}
    finally{self.close();}
  };
  self.postMessage({ready:true});
}
boot().catch(()=>self.postMessage({error:true}));
