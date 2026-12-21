'use strict';
// Server-owned, non-sensitive prompts and deterministic demo replies.
// No user text, applicant context, requests to a provider or persisted content.
const TOPICS = Object.freeze({
  plan_week: Object.freeze({
    prompt: 'Provide generic weekly recruiting planning advice without applicant details, local mission statistics, or regulatory claims.',
    reply: 'Let’s plan the week. Review existing commitments, block time for prospecting, reserve time for follow-ups, and finish each day by checking tomorrow’s priorities.'
  }),
  follow_up: Object.freeze({
    prompt: 'Give generic guidance for organizing follow-ups without personal information or regulatory claims.',
    reply: 'Work oldest overdue follow-ups first, then today’s commitments. Add a clear next action and due date after each contact. Use the local Briefing tab to see your actual workload.'
  }),
  school_outreach: Object.freeze({
    prompt: 'Suggest generic preparation for a school information visit without personal or school-specific information.',
    reply: 'Confirm the school’s visitor procedures, coordinate with the appropriate staff, prepare public informational materials, and plan an appropriate follow-up. Use the outreach template under Actions.'
  }),
  regulations: Object.freeze({
    prompt: 'Explain how to verify official public recruiting guidance; do not supply a specific policy answer without its source.',
    reply: 'Start with the NGB Publications & Forms Library and verify the date and current edition of the relevant publication. Check applicable state or component guidance through authorized channels. The reference links are under Actions.'
  })
});
const SYSTEM_PROMPT = 'You are Boudreaux, a concise, dependable Army National Guard recruiting assistant. Be practical, respectful, and encouraging. Never invent policy, statistics, sources, applicant details, or completed actions. Do not accept or request protected information. Distinguish general suggestions from official requirements. Only provide read-only assistance. Answer in at most 6 short bullets, under 200 words.';
// This prompt catalog is for future authorized integration; current demo is deterministic.
function getTopic(id) {
  return typeof id === 'string' && Object.prototype.hasOwnProperty.call(TOPICS,id) ? TOPICS[id] : null;
}
module.exports = { TOPICS, SYSTEM_PROMPT, getTopic };
