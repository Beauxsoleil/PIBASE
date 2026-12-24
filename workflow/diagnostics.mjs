// Only local categories may cross this boundary. Never emit the error or its message.
const kinds=new Set(['load','listen','save','stage','archive','restore','review','follow-up',
  'task_add','task_complete','task_reopen','task_reschedule','task_cancel','checklist']);
export function classify(error){
  const code=typeof error?.code==='string'?error.code.replace(/^firestore\//,''):'';
  switch(code){
    case 'permission-denied':case 'unauthenticated':return 'permission-denied';
    case 'aborted':case 'failed-precondition':return 'stale-conflict';
    case 'already-exists':return 'duplicate-replay';
    case 'unavailable':case 'deadline-exceeded':case 'network-request-failed':return 'network-unavailable';
    case 'invalid-argument':return 'validation';
  }
  if(code)return 'unknown';
  const m=error?.message;
  if(typeof m!=='string')return 'unknown';
  if(/^(Already saved\.|Operation ID already used|operation collision|task ID collision|no change)/.test(m))return 'duplicate-replay';
  if(/^(stale|Reload|Session changed|Record changed|Review changed|Reopen|archived applicant|missing applicant)/.test(m))return 'stale-conflict';
  if(/^(invalid |template not approved|Unsupported operation|Review unknown|reserved migration|Conversion is)/.test(m))return 'validation';
  if(/^Failed to fetch dynamically imported module/.test(m))return 'network-unavailable';
  return 'unknown';
}
export function report(error,kind,start,write=console.warn){
  const label=classify(error),ms=Date.now()-start;
  write({class:label,kind:kinds.has(kind)?kind:'unknown',elapsed:ms<1000?'<1s':ms<5000?'1-5s':'>=5s'});
  return label;
}
