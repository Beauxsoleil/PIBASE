// Loaded on explicit owner chat interaction. No application data is read.
// Separate routes for fixed topics, aggregate counts and approved conversation.
import { app, auth } from './firebase-config.js';
import { getFunctions, httpsCallable } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-functions.js';

const functions = getFunctions(app, 'us-central1');
const gateway = httpsCallable(functions, 'aiGateway', { timeout: 25000 });
const visionGateway = httpsCallable(functions, 'aiGateway', { timeout: 100000 });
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
  return {text:result.data.text,truncated:result.data.truncated===true};
}

// Manually entered text only; server validates and enforces approval gates.
export async function requestConversation(message,history,confirmPublic) {
  const user=auth.currentUser;
  if(!user||user.isAnonymous||confirmPublic!==true)throw new Error('General chat unavailable.');
  const result=await gateway({action:'boudreauxChat',message,history,confirmPublic:true});
  if(auth.currentUser!==user||result.data?.mock!==false||typeof result.data.text!=='string')throw new Error('General chat unavailable.');
  return {text:result.data.text,truncated:result.data.truncated===true};
}

// One reviewed snapshot per call. Never attach topic, text or history.
export async function requestAggregate(metrics) {
  const user = auth.currentUser;
  if (!user || user.isAnonymous || !metrics || !Object.isFrozen(metrics) ||
      !Object.values(metrics).every(n => Number.isSafeInteger(n) && n >= 0)) {
    throw new Error('Metrics unavailable.');
  }
  const result = await gateway({action:'aggregateMetrics', metrics});
  if (auth.currentUser !== user || result.data?.mock !== false || typeof result.data.text !== 'string') {
    throw new Error('Metrics unavailable.');
  }
  return {text:result.data.text, truncated:result.data.truncated === true};
}

// Called only from the single-use review dialog. No history or record IDs.
export async function requestReviewed(action, snapshot) {
  const user=auth.currentUser;
  if (!user || user.isAnonymous || !['chatMetrics','askRedacted','askIdentifiable'].includes(action))
    throw new Error('Review unavailable.');
  const {question,context}=snapshot;
  const result=await gateway({action,question,context,confirmed:true});
  if (auth.currentUser!==user || result.data?.mock!==false || typeof result.data.text!=='string')
    throw new Error('Review unavailable.');
  return {text:result.data.text,truncated:result.data.truncated===true};
}

// Only the reviewed crop enters this callable. Never retry automatically.
export async function readLeadCard(image,current) {
  const user=auth.currentUser;
  if(!user || user.isAnonymous || !current())throw new Error('Vision unavailable.');
  const result=await visionGateway({action:'leadCardVision',image,confirmed:true});
  if(auth.currentUser!==user || !current())throw new Error('Vision unavailable.');
  return result.data;
}
