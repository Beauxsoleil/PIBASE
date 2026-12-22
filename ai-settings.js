// PIBASE owner-only AI Integration settings section.
//
// Renders inside the existing mission/settings card on index.html, using
// the same accordion design language. The section stays hidden until the
// aiGateway callable function confirms the signed-in user is the PIBASE
// owner (server-side role check), so assistants never see it and kiosk /
// SURVEY accounts cannot invoke it. The GenAI.mil API key is never
// requested, displayed, stored, or returned here; connection testing uses
// a fixed non-sensitive message chosen server-side.
//
// Deliberately NOT added to the service-worker app shell: this module is
// always fetched fresh and nothing AI-related is cached on device.

import { app, auth, onAuthStateChanged } from './firebase-config.js';
import { bindVisionStatus, updateVisionStatus } from './scanner/diagnostics.js';
import { getFunctions, httpsCallable } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-functions.js';

const gateway = httpsCallable(getFunctions(app, 'us-central1'), 'aiGateway');

function publishOwner(status) {
  if(!status)updateVisionStatus(null);
  const capability = status?.capabilities?.boudreaux_ai;
  const ready = status?.live?.enabled === true && status.live.lastTestOk === true &&
    status.live.freeformAvailable === true;
  const enabled = key => ready && status.capabilities?.[key]?.enabled === true;
  const value = Object.freeze({
    visionReady: enabled('lead_card_vision'),
    metricsChatReady: enabled('chat_metrics') && enabled('aggregate_metrics') && enabled('boudreaux_chat'),
    redactedReady: enabled('applicant_redacted'),
    identifiableReady: enabled('applicant_identifiable'),
    verified: !!status,
    demoAvailable: capability?.implemented === true,
    demoEnabled: !!(status?.enabled && !status?.killSwitch && capability?.enabled),
    liveAvailable: status?.live?.available === true,
    aggregateReady: status?.live?.enabled === true && status.live.lastTestOk === true &&
      status.capabilities?.aggregate_metrics?.enabled === true,
    liveReady: status?.live?.enabled === true && status?.live?.lastTestOk === true,
    freeformAvailable:status?.live?.freeformAvailable===true,
    freeformReady: status?.live?.freeformEnabled===true && status?.live?.lastTestOk===true,
  });
  window.__PIBASE_BOUDREAUX_STATUS__ = value;
  window.dispatchEvent(new CustomEvent('pibase:ai-owner', { detail: value }));
}

async function call(data) {
  const result = await gateway(data);
  return result.data;
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function buildSection() {
  const details = el('details', 'mission-details hidden');
  details.id = 'aiIntegrationDetails';
  const summary = el('summary', 'mission-toggle');
  const label = el('span');
  label.append(el('strong', null, 'AI integration'), el('small', null, 'GenAI.mil gateway (owner only)'));
  summary.append(label, el('span', 'mission-chevron', '⌄'));
  const body = el('div', 'mission-details-body');
  details.append(summary, body);
  return { details, body };
}

function render(body, status, message) {
  body.replaceChildren();
  const rows = [
    ['AI provider', status.provider],
    ['Configuration status', status.configurationStatus],
    ['Connection status', status.connectionStatus],
    ['Last successful connection test', status.lastSuccessfulTestAt || 'Never'],
    ['Mock model', status.model],
    ['Integration', status.enabled ? 'Enabled' : 'Disabled'],
    ['Emergency kill switch', status.killSwitch ? 'ON' : 'Off'],
    ['Live provider', !status.live?.available ? 'Not authorized/configured' : status.live.enabled ? 'Enabled' : 'Disabled'],
    ['Live connection test', status.live?.lastTestOk === true ? 'Passed' : status.live?.lastTestOk === false ? 'Failed' : 'Not tested'],
    ['Aggregate metrics',status.capabilities?.aggregate_metrics?.enabled ? 'Enabled' : 'Disabled'],
    ['General chat',status.live?.freeformAvailable!==true?'Not approved/configured':status.live.freeformEnabled?'Enabled':'Disabled'],
    ['Usage', `${status.usage.totalRequests} requests · ${status.usage.totalTests} tests`],
    ['Limits', `${status.limits.perMinute}/min · ${status.limits.perDay}/day · ${status.limits.maxPromptChars} chars max`],
  ];
  for (const [name, value] of rows) {
    const row = el('div', 'helper');
    const strong = el('strong', null, `${name}: `);
    row.append(strong, document.createTextNode(String(value)));
    body.append(row);
  }
  body.append(el('div', 'helper',
    'Live requests require a reviewed deployment profile and authorization. Mock and live tests are separate. ' +
    'The credential stays in Secret Manager and is never shown here.'));

  const actions = el('div', 'mission-save');
  const toggle = el('button', 'btn btn-secondary', status.enabled ? 'Disable AI' : 'Enable AI');
  toggle.type = 'button';
  toggle.addEventListener('click', () => act(body, { action: 'setEnabled', enabled: !status.enabled }));
  const testBtn = el('button', 'btn btn-secondary', 'Test connection');
  testBtn.type = 'button';
  testBtn.addEventListener('click', () => act(body, { action: 'testConnection' }, 'Connection test passed (mock provider).'));
  const kill = el('button', 'btn btn-secondary', status.killSwitch ? 'Release kill switch' : 'Emergency stop');
  kill.type = 'button';
  kill.addEventListener('click', () => act(body, { action: 'setKillSwitch', killSwitch: !status.killSwitch }));
  const demo = status.capabilities?.boudreaux_ai;
  if (demo?.implemented === true) {
    const demoToggle = el('button', 'btn btn-secondary', demo.enabled ? 'Disable Boudreaux demo' : 'Enable Boudreaux demo');
    demoToggle.type = 'button';
    demoToggle.addEventListener('click', () => act(body, { action: 'setCapability', capability: 'boudreaux_ai', enabled: !demo.enabled }));
    actions.append(demoToggle);
  }
  if (status.live?.available === true) {
    const liveToggle = el('button', 'btn btn-secondary', status.capabilities?.boudreaux_live?.enabled ? 'Disable live topics' : 'Enable live topics');
    liveToggle.type = 'button';
    liveToggle.addEventListener('click', () => act(body,{action:'setCapability',capability:'boudreaux_live',enabled:!status.capabilities?.boudreaux_live?.enabled}));
    const liveTest = el('button','btn btn-secondary','Test live connection');
    liveTest.type = 'button';
    liveTest.disabled = !status.live.enabled;
    liveTest.addEventListener('click', () => act(body,{action:'testLiveConnection'},'Live connection test passed.'));
    actions.append(liveToggle,liveTest);
    const metrics = status.capabilities?.aggregate_metrics;
    if (metrics?.implemented) {
      const button = el('button','btn btn-secondary',metrics.enabled ? 'Disable aggregate metrics' : 'Enable aggregate metrics');
      button.type = 'button';
      button.addEventListener('click', () => act(body,{action:'setCapability',capability:'aggregate_metrics',enabled:!metrics.enabled}));
      actions.append(button);
      body.append(el('div','helper','Fixed topics send no Tracker data. Aggregate metrics requires live topics and a current test. Review and confirm pipeline and mission counts in Briefing before each send.'));
    }
    if(status.live.freeformAvailable===true){
      const general=el('button','btn btn-secondary',status.capabilities?.boudreaux_chat?.enabled?'Disable general chat':'Enable general chat');
      general.type='button';
      general.addEventListener('click',()=>act(body,{action:'setCapability',capability:'boudreaux_chat',enabled:!status.capabilities?.boudreaux_chat?.enabled}));
      actions.append(general);
    }
  }
  const vision=status.capabilities?.lead_card_vision;
  if(vision?.implemented){
    const lastFailure=el('div','helper');
    lastFailure.setAttribute('role','status');
    bindVisionStatus(lastFailure);
    body.append(lastFailure);
    const button=el('button','btn btn-secondary',vision.enabled?'Disable lead card vision':'Enable lead card vision');
    button.type='button';
    button.disabled=!vision.enabled && !(status.live?.enabled && status.live.freeformAvailable && status.live.lastTestOk===true);
    button.addEventListener('click',()=>act(body,{action:'setCapability',capability:'lead_card_vision',enabled:!vision.enabled}));
    actions.append(button);
    body.append(el('div','helper','Lead card vision sends the photo you confirm to GenAI.mil, including everything visible in the crop. PIBASE does not store the image. Requires connectivity, an approved free-form profile and a passing live test.'));
  }
  for (const key of ['chat_metrics','applicant_redacted','applicant_identifiable']) {
    const cap=status.capabilities?.[key];
    if (!cap?.implemented) continue;
    const button=el('button','btn btn-secondary',(cap.enabled?'Disable · ':'Enable · ')+cap.description);
    button.type='button';
    button.disabled=!cap.enabled && status.live?.freeformAvailable!==true;
    button.addEventListener('click',()=>act(body,{action:'setCapability',capability:key,enabled:!cap.enabled}));
    actions.append(button);
  }
  if(status.capabilities?.chat_metrics) body.append(el('div','helper',
    'Tracker questions require an approved free-form profile and a passing live test. Chat with metrics also requires General chat and aggregate metrics. Identifiable mode can send names, contact details, waiver status and note text. Review each send.'));
  const note = el('div', null, message || '');
  note.style.cssText = 'font-size:.72rem;color:var(--teal);min-height:1em;';
  actions.append(toggle, testBtn, kill, note);
  body.append(actions);
}

async function act(body, data, successMessage) {
  const user = auth.currentUser;
  const buttons = [...body.querySelectorAll('button')];
  const wasDisabled = buttons.map(button => button.disabled);
  buttons.forEach(button => { button.disabled = true; });
  try {
    const status = await call(data);
    if (!user || auth.currentUser !== user) return;
    publishOwner(status);
    render(body, status, successMessage || 'Saved.');
  } catch (err) {
    if (auth.currentUser !== user) return;
    // A failed live test invalidates connection readiness on the server.
    // Fetch fresh status when possible; otherwise fail closed in the UI.
    if(data.action==='testLiveConnection'){
      publishOwner(null);
      try{
        const fresh=await call({action:'status'});
        if(user && auth.currentUser===user){publishOwner(fresh);render(body,fresh,'Live connection test failed.');}
      }catch{}
      if(auth.currentUser!==user)return;
    }
    // Sanitized server message only; no key/prompt/response content exists here.
    const note = body.querySelector('.mission-save div');
    if (note) {
      note.style.color = '#E08B77';
      note.textContent = (err && err.message) || 'AI gateway request failed.';
    }
  } finally { buttons.forEach((button,index) => { button.disabled = wasDisabled[index]; }); }
}

function init() {
  const card = document.querySelector('.mission-card.mission-accordion');
  if (!card) return;
  const { details, body } = buildSection();
  card.append(details);
  onAuthStateChanged(auth, async (user) => {
    details.classList.add('hidden');
    body.replaceChildren();
    publishOwner(null);
    if (!user || user.isAnonymous) return;
    try {
      const status = await call({ action: 'status' });
      if (auth.currentUser !== user) return;
      render(body, status);
      publishOwner(status);
      details.classList.remove('hidden');
    } catch {
      // Not the owner, or the gateway is not deployed yet: stay hidden.
      if (auth.currentUser === user) details.classList.add('hidden');
    }
  });
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
}
