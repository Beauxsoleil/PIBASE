'use strict';

// Deployment configuration only; no actual endpoint, header name, model ID or
// credential is published here. Do not accept client or Firestore destinations.
//
// PENDING OWNER CONFIRMATION: the provider Quick Start shows a separate API
// subdomain with Bearer auth and max_tokens, but its example URL/model are not
// proof of what the owner's key or deployment may use. Until the owner confirms
// the exact endpoint host AND path for his key's environment (and that this
// Firebase project may call it for fixed, non-sensitive topics), both pins stay
// null and every live profile fails closed, even if GENAI_MIL_PROFILE is set
// and GENAI_MIL_LIVE_ENABLED=true. To go live, a reviewed change sets these two
// constants to the single confirmed host and path. No wildcards, no subdomains
// beyond the pinned host, no alternate paths.
const APPROVED_HOST = null;
const APPROVED_PATH = null;

function isValidPin(pin) {
  return Boolean(pin) &&
    typeof pin.host === 'string' &&
    /^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?\.[a-z]{2,}$/.test(pin.host) &&
    typeof pin.path === 'string' &&
    pin.path.startsWith('/') && pin.path.length > 1 &&
    !/[?#\s]/.test(pin.path);
}

// The pin argument exists only so synthetic tests can exercise the exact-match
// logic; production callers must use the default server-side pins above.
function readLiveProfile(raw, pin = {host: APPROVED_HOST, path: APPROVED_PATH}) {
  if (!isValidPin(pin)) return null;
  if (typeof raw !== 'string' || raw.length > 4096) return null;
  try {
    const profile = JSON.parse(raw);
    if (!profile || Array.isArray(profile) || typeof profile !== 'object' ||
        profile.approved !== true || typeof profile.endpoint !== 'string' ||
        typeof profile.revision !== 'string' || !/^[a-zA-Z0-9._-]{1,64}$/.test(profile.revision)) return null;
    const url = new URL(profile.endpoint);
    // Raw authority must be exactly the pinned host: URL parsing normalizes
    // away an explicit :443, so compare the unparsed authority as well.
    const authority = /^https:\/\/([^/?#]+)/.exec(profile.endpoint)?.[1];
    if (authority !== pin.host ||
        url.hostname !== pin.host || url.pathname !== pin.path ||
        url.protocol !== 'https:' ||
        url.username || url.password || url.port || url.search || url.hash) return null;
    const allowed = new Set(['approved','endpoint','model','auth','authHeader',
      'maxOutputTokens','tokenField','allowFreeform','revision']);
    if (Object.keys(profile).some(k => !allowed.has(k))) return null;
    // General Chat stays off: free-form is never enabled by the profile.
    return Object.freeze({...profile, allowFreeform: false});
  } catch { return null; }
}

module.exports = {readLiveProfile, APPROVED_HOST, APPROVED_PATH};
