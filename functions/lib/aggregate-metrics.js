'use strict';

const required = [
  'active', 'stageEarly', 'stageProcessing', 'stageQE', 'stageEnlisted',
  'overdue', 'dueToday', 'dueNext7', 'missingActionOrDate', 'stale30'
];
const monthly = ['monthlyTarget', 'monthlyConfirmed', 'monthlyRemaining'];
const fiscal = ['fyTarget', 'fyEnlisted', 'fyRemaining'];
const events = ['events', 'leads', 'appointments', 'qualified', 'contracts'];
const fields = [...required, ...monthly, ...fiscal, ...events];
const owns = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

// Rebuild in server-defined order. Never stringify the supplied object.
function validatedCounts(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(input))) return null;
  if (Object.keys(input).some(key => !fields.includes(key))) return null;
  const counts = {};
  for (const key of fields) {
    if (!owns(input, key)) continue;
    const value = input[key];
    const limit = monthly.includes(key) || fiscal.includes(key) ? 1000 : 10000;
    if (!Number.isSafeInteger(value) || value < 0 || value > limit) return null;
    counts[key] = value;
  }
  const present = key => owns(counts, key);
  if (!required.every(present)) return null;
  for (const group of [monthly, fiscal, events]) {
    if (group.some(present) && !group.every(present)) return null;
  }
  for (const [target, done, remaining] of [monthly, fiscal]) {
    if (present(target) && (!counts[target] ||
        counts[remaining] !== Math.max(0, counts[target] - counts[done]))) return null;
  }
  if (counts.stageEarly + counts.stageProcessing + counts.stageQE > counts.active ||
      counts.overdue + counts.dueToday + counts.dueNext7 + counts.missingActionOrDate > counts.active ||
      counts.stale30 > counts.active ||
      (present('fyEnlisted') && counts.fyEnlisted !== counts.stageEnlisted)) return null;
  return counts;
}

function aggregatePrompt(input) {
  const counts = validatedCounts(input);
  if (!counts) return null;
  return 'Identify two recruiting priorities and practical next steps from these counts. ' +
    'Enlisted is separate from active. Due next 7 excludes today. Event totals cover the last 30 days including today. ' +
    'Treat omitted groups as unavailable. Do not infer individual details or forecast conversion rates.\n' +
    JSON.stringify(counts);
}

module.exports = { aggregatePrompt, validatedCounts };
