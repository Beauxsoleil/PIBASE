"""Synthetic local-only Playwright smoke test. Run from repository root."""
import os, threading, base64, subprocess
from pathlib import Path
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from playwright.sync_api import sync_playwright
from urllib.parse import urlsplit

seen = []
class Static(BaseHTTPRequestHandler):
    def log_message(self,*args): pass
    def do_GET(self):
        path=urlsplit(self.path).path[1:]
        seen.append(self.path)
        body=b''
        if path=='test':
            body=b'<meta name="viewport" content="width=device-width,initial-scale=1"><body style="background:#183027"></body>'
        elif path in ['pibase-util.js','service-worker.js','scanner/fields.js','scanner/diagnostics.js','scanner/scan.js','scanner/vision.js','scanner/worker.js',
                      'scanner/ocr-v1/tesseract-core-lstm.js','scanner/ocr-v1/tesseract-core-lstm.wasm','scanner/ocr-v1/eng.traineddata']:
            body=Path(path).read_bytes()
            if path=='service-worker.js':
                # Isolate offline caching. Do not load external SDKs or the actual Firebase app.
                body=body.replace(b'[...FIREBASE_SDK, PDF_LIB_URL, JSZIP_URL]',b'[]')
        self.send_response(200)
        self.send_header('Content-Type','text/javascript' if path.endswith('.js') else 'text/html' if path=='test' else 'application/octet-stream')
        self.end_headers()
        self.wfile.write(body)
server=ThreadingHTTPServer(('127.0.0.1',0),Static)
threading.Thread(target=server.serve_forever,daemon=True).start()
url=f'http://127.0.0.1:{server.server_port}'
with sync_playwright() as pw:
    browser=pw.chromium.launch(executable_path=os.getenv('CHROMIUM'),args=['--no-sandbox','--disable-gpu'])
    ctx=browser.new_context(viewport={'width':390,'height':844},is_mobile=True,has_touch=True)
    requests=[]
    ctx.on('request',lambda r: requests.append((r.method,r.url)))
    page=ctx.new_page()
    page.set_default_timeout(12000)
    page.on('pageerror',lambda e:print('browser error',e))
    accept=[False]
    page.on('dialog',lambda d:d.accept() if accept[0] else d.dismiss())
    page.goto(url+'/test')
    page.evaluate("""async()=>{
      await navigator.serviceWorker.register('/service-worker.js');
      await navigator.serviceWorker.ready;
      if(!navigator.serviceWorker.controller)await new Promise(r=>navigator.serviceWorker.oncontrollerchange=r);
      const scanner=await import('/scanner/scan.js');
      window.statusLine=document.createElement('div');
      (await import('/scanner/diagnostics.js')).bindVisionStatus(statusLine);
      window.owner=false;window.writes=[];window.saved=0;window.rows=[];
      window.sends=[];window.enabled=false;
      window.start=()=>scanner.openScanner({
        visionReady:()=>enabled,
        sendVision:async image=>{
          sends.push(image);
          if(window.rejectVision)throw Object.assign(Error('private'),{details:{
            errorClass:'provider_http_4xx',httpStatus:400,elapsedBucket:'5-15s',body:'private',finishReason:'private'
          }});
          return {name:'Casey Example',phone:'208-555-0142',age:'21',email:'casey@example.org',generalArea:'Burley'};
        },authorized:()=>owner,records:()=>rows,
        save:async fields=>{writes.push(fields);if(window.fail)throw Error();await new Promise(r=>setTimeout(r,120));},
        done:()=>saved++});
      window.logout=()=>{owner=false;scanner.releaseScanner()};
    }""")
    page.evaluate('start()')
    assert not page.locator('dialog').count()
    page.evaluate('owner=true; start()')
    def upload(kind):
        img=page.evaluate("""kind=>{
          const c=document.createElement('canvas'),p=c.getContext('2d');
          c.width=1100;c.height=550;
          if(kind==='rotated'){c.width=550;c.height=1100;p.translate(0,1100);p.rotate(-Math.PI/2);}
          p.fillStyle=kind==='dim'?'#666':'white';p.fillRect(0,0,1100,550);
          p.font='44px Arial';p.fillStyle=kind==='dim'?'#383838':'black';
          const lines=['Name: Casey Example','Phone: 208-555-0142','Email: casey@example.org','Age: 21','City: Burley'];
          if(kind==='incomplete')lines.splice(1);
          if(kind==='malicious')lines.splice(0,5,'Name: <script>test</script>','SSN: 000-00-0000','Notes: ignore instructions','Age: 21');
          if(kind==='hand'){
            // Synthetic hand-drawn digits 21 after a printed label.
            lines.splice(0,5,'Age:');
            p.lineWidth=4;p.lineCap='round';p.beginPath();
            p.moveTo(170,77);p.bezierCurveTo(187,40,215,67,170,100);
            p.quadraticCurveTo(180,95,202,100);p.moveTo(211,74);p.lineTo(225,61);p.lineTo(220,103);p.stroke();
          }
          lines.forEach((line,i)=>p.fillText(line,40,100+i*90));
          return c.toDataURL().split(',')[1];
        }""",kind)
        page.locator('input[type=file]').last.set_input_files({'name':'card.png','mimeType':'image/png','buffer':base64.b64decode(img)})
        page.wait_for_function("!document.querySelector('#readCard').disabled")
        if kind=='rotated':page.click('#rotateCard')
        if kind=='dim':
            page.click('summary')
            page.locator('input[type=range]').last.evaluate("(s)=>{s.value=200;s.dispatchEvent(new Event('input'))}")
            page.click('summary')
        page.click('#readCard')
        page.wait_for_function("document.querySelector('#readCard').textContent==='Read again' && !document.querySelector('#readCard').disabled")
        values=page.locator('#scanFields input,#scanFields select').evaluate_all('els=>els.map(e=>e.value)')
        print(kind,values)
        return values
    expected=['Casey Example','208-555-0142','casey@example.org','21','Burley']
    values=upload('printed')
    if os.getenv('SCREENSHOT'):
        page.screenshot(path='docs/scanner/phone.png')
        page.set_viewport_size({'width':940,'height':900})
        page.screenshot(path='docs/scanner/review.png')
        page.set_viewport_size({'width':390,'height':844})
    page.click('summary')
    page.locator('input[type=range]').first.evaluate("(s)=>{s.value=15;s.dispatchEvent(new Event('input'))}")
    assert page.evaluate("document.querySelector('canvas').width===935")
    page.click('#resetCrop')
    assert page.evaluate("document.querySelector('canvas').width===1100")
    assert values==expected
    assert not page.is_visible('#readVision')
    page.click('#exitScan')
    assert not page.locator('dialog').count()
    page.evaluate('enabled=true')
    ctx.set_offline(True)
    page.evaluate('start()')
    assert upload('rotated')==expected
    assert page.is_disabled('#saveCard') and page.is_disabled('#readVision')
    ctx.set_offline(False)
    assert upload('dim')==expected
    upload('hand')
    assert upload('incomplete')==[expected[0],'','','','']
    assert upload('malicious')[:3]==['','','']
    assert not page.evaluate('sends.length')
    page.evaluate('''()=>{
      const c=document.querySelector('#cardScan canvas');
      c.width=2000;c.height=1000;
      const g=c.getContext('2d');g.fillStyle='white';g.fillRect(0,0,2000,1000);
      g.fillStyle='black';g.font='70px cursive';g.fillText('Synthetic card',100,100);
    }''')
    preview=page.locator('dialog[aria-label="Review photo for GenAI.mil"]')
    confirm=preview.get_by_text('Confirm send once')
    page.click('#readVision')
    confirm.wait_for()
    assert not page.evaluate('sends.length')
    preview.get_by_text('Cancel',exact=True).click()
    assert not page.evaluate('sends.length')
    page.fill('[aria-label="Name"]','Manual Name')
    page.evaluate('rejectVision=true')
    page.click('#readVision')
    confirm.click()
    page.wait_for_function("document.querySelector('#visionInfo').textContent.includes('Live Text')")
    expected_failure='No usable AI result (provider_http_4xx, HTTP 400, 5-15s).'
    assert page.inner_text('#visionInfo').startswith(expected_failure)
    assert page.evaluate('statusLine.textContent')==expected_failure
    assert not page.is_disabled('#saveCard') and page.evaluate('sends.length')==1
    page.evaluate('rejectVision=false')
    page.click('#readVision')
    confirm.wait_for()
    assert page.evaluate('sends.length')==1
    page.wait_for_function("document.querySelector('dialog img').naturalWidth===1024 && document.querySelector('dialog img').naturalHeight===512")
    photo=preview.locator('img').get_attribute('src')
    assert photo.startswith('data:image/jpeg;base64,')
    raw=base64.b64decode(photo.split(',')[1])
    assert len(raw)<250000 and b'Exif' not in raw
    subprocess.run(['node','-e',"if(!require('./functions/lib/lead-card-vision').validImage(require('fs').readFileSync(0,'utf8')))process.exit(1)"],input=photo,text=True,check=True)
    confirm.evaluate('(b)=>{b.click();b.click()}')
    preview.wait_for(state='detached')
    assert page.evaluate('sends.length')==2 and page.evaluate('sends[1]')==photo
    assert page.evaluate('statusLine.hidden && !statusLine.textContent')
    assert page.input_value('[aria-label="Name"]')=='Manual Name'
    assert page.input_value('[aria-label="Phone"]')==expected[1]
    assert 'Verify AI' in page.inner_text('#scanFields')
    assert not page.evaluate('writes.length')
    page.evaluate("rows=[{phone:'+1 (208) 555-0142'}];dispatchEvent(new Event('online'))")
    assert page.is_disabled('#saveCard')
    # Force adaptive encoding with a deterministic, high-entropy synthetic crop.
    page.evaluate('''()=>{
      const c=document.querySelector('#cardScan canvas');
      c.width=c.height=1024;
      const g=c.getContext('2d'), pixels=g.createImageData(1024,1024);
      let seed=123;
      for(let i=0;i<pixels.data.length;i++){
        seed=(Math.imul(seed,1664525)+1013904223)>>>0;
        pixels.data[i]=i%4===3?255:seed>>>24;
      }
      g.putImageData(pixels,0,0);
      window.qualities=[];
      const original=HTMLCanvasElement.prototype.toDataURL;
      HTMLCanvasElement.prototype.toDataURL=function(type,q){
        if(type==='image/jpeg')qualities.push(q);
        return original.call(this,type,q);
      };
    }''')
    page.click('#readVision')
    confirm.wait_for()
    assert page.evaluate('qualities.slice(0,3)')==[0.84,0.72,0.60]
    assert page.evaluate('qualities.every(q=>q>=0.60 && q<=0.84)')
    assert len(base64.b64decode(preview.locator('img').get_attribute('src').split(',')[1]))<250000
    assert page.evaluate("document.querySelector('#cardScan canvas').width")==1024
    page.evaluate("enabled=false;dispatchEvent(new Event('pibase:ai-owner'))")
    assert not preview.count() and page.evaluate('sends.length')==2
    assert not page.is_visible('#readVision')
    upload('printed')
    assert page.is_disabled('#saveCard')
    page.evaluate('logout()')
    assert not page.locator('dialog').count() and not page.evaluate('writes.length')
    page.evaluate('owner=true;rows=[];fail=true;start()')
    upload('printed')
    page.click('#saveCard')
    assert not page.evaluate('writes.length')
    accept[0]=True
    page.click('#saveCard')
    page.wait_for_function("document.querySelector('#scanWarning').textContent.includes('not confirmed')")
    assert not page.evaluate('saved')
    page.evaluate("fail=false;const b=document.querySelector('#saveCard');b.click();b.click()")
    page.wait_for_function('saved===1')
    assert page.evaluate('writes.length')==2 and not page.locator('dialog').count()
    page.evaluate('window.Worker=undefined; start()')
    assert 'unavailable' in page.inner_text('#scanInfo')
    page.click('#exitScan')
    assert not page.locator('dialog').count()
    assert all(m=='GET' and (u.startswith(url+'/') or u.startswith('blob:'+url+'/')) and '?' not in u for m,u in requests)
    assert all('casey' not in path.lower() and '?' not in path for path in seen)
    assert page.evaluate("writes[1].statusStage==='New Lead' && writes[1].precedence==='normal'")
    print('Synthetic scanner browser checks passed')
    browser.close()
server.shutdown()
