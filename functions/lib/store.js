'use strict';
// Firestore-backed store for the AI gateway. Uses the Admin SDK (which
// bypasses security rules), so every authorization decision is made in
// gateway.js before any of these run. This module touches ONLY:
//   access/{uid}        (read: role check, same source as Firestore rules)
//   aiGateway/config    (read/write: enable flag, model, limits, usage)
//   aiGatewayRate/{id}  (read/write: per-owner minute/day counters)
// It never reads or writes applicant, kiosk, SURVEY, or settings data.
// Clients have no security-rule access to aiGateway* collections (no allow
// rule exists), so config/usage are reachable only through the gateway.

function createFirestoreStore(db) {
  const configRef = db.collection('aiGateway').doc('config');
  return {
    async getAccess(uid) {
      const snap = await db.collection('access').doc(uid).get();
      return snap.exists ? snap.data() : null;
    },
    async getConfig() {
      const snap = await configRef.get();
      return snap.exists ? snap.data() : null;
    },
    async saveConfig(patch) {
      await configRef.set(patch, { merge: true });
    },
    // Fixed-window counters, updated in a transaction so concurrent calls
    // cannot both slip past the limit. Counts only; no content stored.
    async consumeRate(uid, limits, nowMs) {
      const minute = Math.floor(nowMs / 60000);
      const day = Math.floor(nowMs / 86400000);
      const ref = db.collection('aiGatewayRate').doc(uid);
      return db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        const cur = snap.exists ? snap.data() : {};
        const minuteCount = cur.minute === minute ? Number(cur.minuteCount) || 0 : 0;
        const dayCount = cur.day === day ? Number(cur.dayCount) || 0 : 0;
        if (minuteCount >= limits.perMinute || dayCount >= limits.perDay) {
          return { allowed: false };
        }
        tx.set(ref, {
          minute,
          minuteCount: minuteCount + 1,
          day,
          dayCount: dayCount + 1,
          updatedAt: new Date(nowMs).toISOString(),
        });
        return { allowed: true };
      });
    },
  };
}

// In-memory store with identical semantics, for unit tests.
function createMemoryStore({ access = {}, config = null } = {}) {
  const state = { access, config, rate: {} };
  return {
    state,
    async getAccess(uid) { return state.access[uid] || null; },
    async getConfig() { return state.config; },
    async saveConfig(patch) { state.config = { ...(state.config || {}), ...patch }; },
    async consumeRate(uid, limits, nowMs) {
      const minute = Math.floor(nowMs / 60000);
      const day = Math.floor(nowMs / 86400000);
      const cur = state.rate[uid] || {};
      const minuteCount = cur.minute === minute ? cur.minuteCount : 0;
      const dayCount = cur.day === day ? cur.dayCount : 0;
      if (minuteCount >= limits.perMinute || dayCount >= limits.perDay) {
        return { allowed: false };
      }
      state.rate[uid] = { minute, minuteCount: minuteCount + 1, day, dayCount: dayCount + 1 };
      return { allowed: true };
    },
  };
}

module.exports = { createFirestoreStore, createMemoryStore };
