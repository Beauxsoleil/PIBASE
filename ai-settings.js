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
import { getFunctions, httpsCallable } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-functions.js';

const gateway = httpsCallable(getFunctions(app, 'us-central1'), 'aiGateway');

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
    ['Selected model', status.model],
    ['Integration', status.enabled ? 'Enabled' : 'Disabled'],
    ['Emergency kill switch', status.killSwitch ? 'ON' : 'Off'],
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
    'Live GenAI.mil requests stay disabled until authorization and provider ' +
    'documentation are verified. The API key lives only in Secret Manager ' +
    'and is never shown here.'));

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
  const note = el('div', null, message || '');
  note.style.cssText = 'font-size:.72rem;color:var(--teal);min-height:1em;';
  actions.append(toggle, testBtn, kill, note);
  body.append(actions);
}

async function act(body, data, successMessage) {
  try {
    const status = await call(data);
    render(body, status, successMessage || 'Saved.');
  } catch (err) {
    // Sanitized server message only; no key/prompt/response content exists here.
    const note = body.querySelector('.mission-save div');
    if (note) {
      note.style.color = '#E08B77';
      note.textContent = (err && err.message) || 'AI gateway request failed.';
    }
  }
}

function init() {
  const card = document.querySelector('.mission-card.mission-accordion');
  if (!card) return;
  const { details, body } = buildSection();
  card.append(details);
  onAuthStateChanged(auth, async (user) => {
    details.classList.add('hidden');
    if (!user || user.isAnonymous) return;
    try {
      const status = await call({ action: 'status' });
      render(body, status);
      details.classList.remove('hidden');
    } catch {
      // Not the owner, or the gateway is not deployed yet: stay hidden.
      details.classList.add('hidden');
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
