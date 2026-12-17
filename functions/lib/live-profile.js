'use strict';

// Deployment configuration only; no actual endpoint path, header name, model
// ID or credential is published here. The exact public host was supplied by
// the owner. Do not accept client or Firestore destinations.
const APPROVED_HOST = 'genai.mil';

function readLiveProfile(raw) {
  if (typeof raw !== 'string' || raw.length > 4096) return null;
  try {
    const profile = JSON.parse(raw);
    if (!profile || Array.isArray(profile) || typeof profile !== 'object' ||
        profile.approved !== true || typeof profile.endpoint !== 'string' ||
        typeof profile.revision!=='string' || !/^[a-zA-Z0-9._-]{1,64}$/.test(profile.revision)) return null;
    const url = new URL(profile.endpoint);
    if (url.hostname !== APPROVED_HOST || url.protocol !== 'https:' ||
        url.username || url.password || url.port || url.search || url.hash) return null;
    const allowed = new Set(['approved','endpoint','model','auth','authHeader',
      'maxOutputTokens','tokenField','allowFreeform','revision']);
    if (Object.keys(profile).some(k=>!allowed.has(k))) return null;
    return Object.freeze({...profile,allowFreeform:profile.allowFreeform===true});
  } catch { return null; }
}

module.exports = {readLiveProfile,APPROVED_HOST};
