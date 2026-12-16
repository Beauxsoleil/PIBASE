/* Boudreaux 3 local-only briefing and reference helpers.
 * No network, persistence, Firebase access or AI payload construction. */
(function(root, factory) {
  var core = factory();
  if (typeof module === 'object' && module.exports) module.exports = core;
  else root.PibaseBoudreauxCore = core;
}(typeof window === 'undefined' ? globalThis : window, function() {
  'use strict';
  var stages = ['New Lead','Initial Appointment','Packet Prep','Processing Authorized','Processing Scheduled','Waiver','Q&E'];
  function localDay(d) {
    return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0');
  }
  function day(value) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
    var d = new Date(value+'T00:00:00');
    return !isNaN(d.getTime()) && localDay(d) === value ? value : null;
  }
  function count(value) { return Number.isSafeInteger(value) && value >= 0 ? value : 0; }
  function mission(monthly, today) {
    if (!monthly || monthly.month !== today.slice(0,7) ||
        !Number.isSafeInteger(monthly.target) || monthly.target < 1 ||
        !Number.isSafeInteger(monthly.confirmed) || monthly.confirmed < 0) return null;
    return { target:monthly.target, confirmed:monthly.confirmed,
      remaining:Math.max(0, monthly.target-monthly.confirmed),
      percent:Math.round(monthly.confirmed/monthly.target*100) };
  }
  function summarize(data, now) {
    data=data||{}; var today=localDay(now||new Date());
    var items=Array.isArray(data.items)?data.items:[], overdue=[], dueToday=[], upcoming=[];
    var rank={high:0,medium:1,normal:2};
    function order(a,b) {
      return a.due.localeCompare(b.due) || (rank[a.precedence]??2)-(rank[b.precedence]??2);
    }
    items.forEach(function(item) {
      if (!item || !day(item.due)) return;
      if (item.due<today) overdue.push(item);
      else if (item.due===today) dueToday.push(item);
      else upcoming.push(item);
    });
    overdue.sort(order); dueToday.sort(order); upcoming.sort(order);
    var distribution=stages.map(function(stage){return {stage:stage,count:count((data.stages||{})[stage])};});
    var unknown=count((data.stages||{}).Other);
    if (unknown) distribution.push({stage:'Other',count:unknown});
    var monthly=mission(data.monthly,today);
    var priorities=[];
    if (overdue.length) priorities.push('Review overdue follow-ups, oldest first.');
    if (dueToday.length) priorities.push('Complete today’s scheduled next actions.');
    if (count(data.needsReview)) priorities.push('Review records that have become stale.');
    if (count(data.missingDue)) priorities.push('Set a next action and date for records missing one.');
    if (!priorities.length) priorities.push('Review the pipeline and plan your next prospecting block.');
    return {active:count(data.active), overdue:overdue.length, dueToday:dueToday.length,
      upcoming:upcoming.length, missingDue:count(data.missingDue), needsReview:count(data.needsReview),
      priorities:priorities, next:overdue.concat(dueToday).slice(0,5),
      distribution:distribution, monthly:monthly};
  }
  // Public reference directories only — no claims about current policy.
  var references=Object.freeze([
    Object.freeze({title:'NGB Publications & Forms Library',url:'https://www.ngbpmc.ng.mil/'}),
    Object.freeze({title:'NGR 601-1 — Strength Maintenance (1 Apr 2025 edition)',url:'https://www.ngbpmc.ng.mil/Portals/27/Publications/NGR/NGR%20601-1%20-%201APR25.pdf?ver=JFqvTsEfYiQTlYWmf9nnZg%3D%3D'}),
    Object.freeze({title:'Army Publishing Directorate — Army Regulations',url:'https://armypubs.army.mil/ProductMaps/PubForm/AR.aspx'}),
    Object.freeze({title:'NGB forms',url:'https://www.ngbpmc.ng.mil/Forms/NGB-Forms/'}),
    Object.freeze({title:'Army National Guard eligibility overview',url:'https://www.nationalguard.com/eligibility'})
  ]);
  var templates=Object.freeze([
    Object.freeze({title:'Weekly recruiting plan',text:'Week of: [DATE]\nPriorities: [GOALS]\nProspecting blocks: [TIMES]\nSchool outreach: [PLAN]\nFollow-ups: [TASKS]\nReview at week end: [RESULTS]'}),
    Object.freeze({title:'School outreach email',text:'Subject: National Guard career information visit\n\nHello [CONTACT],\nI would like to coordinate an informational visit for interested students to learn about Army National Guard service and career opportunities. Please let me know what dates and school guidelines would work best.\n\nRespectfully,\n[RECRUITER]'}),
    Object.freeze({title:'Appointment reminder',text:'Hello [FIRST NAME], this is [RECRUITER]. This is a reminder about our appointment on [DATE] at [TIME]. Please let me know if you need to reschedule. Thank you.'}),
    Object.freeze({title:'Applicant statement outline (blank)',text:'Date: [DATE]\nSubject: [SUBJECT]\nI am providing this statement to describe [FACTUAL PURPOSE].\n[FACTS IN YOUR OWN WORDS, IN CHRONOLOGICAL ORDER]\n[CURRENT STATUS, IF RELEVANT AND VERIFIED]\n[APPLICANT SIGNATURE]\n\nReview for accuracy and follow the applicable statement requirements.'}),
    Object.freeze({title:'Weekly activity report',text:'Reporting period: [DATES]\nCompleted activities: [FACTS]\nProgress toward goals: [VERIFIED COUNTS]\nChallenges: [FACTS]\nNext week’s priorities: [PLAN]'})
  ]);
  var topics=Object.freeze([
    Object.freeze({id:'plan_week',label:'Plan my recruiting week'}),
    Object.freeze({id:'follow_up',label:'Organize my follow-ups'}),
    Object.freeze({id:'school_outreach',label:'Prepare for school outreach'}),
    Object.freeze({id:'regulations',label:'Find recruiting guidance'})
  ]);
  return Object.freeze({day:day,summarize:summarize,references:references,templates:templates,topics:topics});
}));
