// Loaded only after the owner explicitly selects a demo topic.
// Accepts topic IDs only; never receives briefing data or arbitrary user text.
import { app, auth } from './firebase-config.js';
import { getFunctions, httpsCallable } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-functions.js';

const gateway = httpsCallable(getFunctions(app, 'us-central1'), 'aiGateway', { timeout: 25000 });
const topics = new Set(['plan_week', 'follow_up', 'school_outreach', 'regulations']);
export async function requestDemo(topic) {
  const user = auth.currentUser;
  if (!user || user.isAnonymous || !topics.has(topic)) throw new Error('Demo unavailable.');
  const result = await gateway({ action: 'boudreauxDemo', topic });
  if (auth.currentUser !== user || result.data?.mock !== true || typeof result.data.text !== 'string') {
    throw new Error('Demo unavailable.');
  }
  return result.data.text;
}

// Separate route; the UI must explicitly choose live mode. No free-form text.
export async function requestLiveTopic(topic) {
  const user=auth.currentUser;
  if(!user || user.isAnonymous || !topics.has(topic))throw new Error('Live topic unavailable.');
  const result=await gateway({action:'boudreauxLive',topic});
  if(auth.currentUser!==user || result.data?.mock!==false || typeof result.data.text!=='string') {
    throw new Error('Live topic unavailable.');
  }
  return result.data.text;
}
