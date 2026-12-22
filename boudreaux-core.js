/* Boudreaux 3 local-only briefing and reference helpers.
 * No network, persistence or Firebase access. */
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
  function offsetDay(today, days) {
    var date=new Date(today+'T12:00:00');
    date.setDate(date.getDate()+days);
    return localDay(date);
  }
  function eventTotals(records,today) {
    if(!Array.isArray(records)) return null;
    var first=offsetDay(today,-29);
    var totals={events:0,leads:0,appointments:0,qualified:0,contracts:0};
    records.forEach(function(record){
      var date=day(record?.date||record?.start);
      if(!date||date<first||date>today) return;
      totals.events++;
      for(var key of ['leads','appointments','qualified','contracts']) totals[key]+=count(record[key]);
    });
    return totals;
  }
  // Match the Tracker's Enlisted folder and kiosk's fractional months to Oct 1.
  function fiscalMission(data,today) {
    var year=count(data.fiscalYear), target=count(data.target), enlisted=count(data.enlisted);
    if(!target || year<2020 || year>2100) return null;
    var remaining=Math.max(0,target-enlisted);
    var days=(new Date(year,9,1)-new Date(today+'T00:00:00'))/86400000;
    return {year,target,enlisted,remaining,percent:Math.round(100*enlisted/target),
      pace:days>0 ? remaining/Math.max(1,days/30.4375) : null};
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
    var week=offsetDay(today,7), month=offsetDay(today,30);
    return {enlisted:count(data.enlisted),cowards:count(data.cowards),previousFY:count(data.previousFY),
      highPriority:count(data.highPriority),fiscal:fiscalMission(data,today),events:eventTotals(data.events,today),
      dueNext7:upcoming.filter(item=>item.due<=week).length,
      dueNext30:upcoming.filter(item=>item.due<=month).length,
      active:count(data.active), overdue:overdue.length, dueToday:dueToday.length,
      upcoming:upcoming.length, missingDue:count(data.missingDue), needsReview:count(data.needsReview),
      priorities:priorities, next:overdue.concat(dueToday).slice(0,5),
      distribution:distribution, monthly:monthly};
  }
  // Construct a fresh flat object. Never copy the local projection or stage labels.
  function aggregateMetrics(summary) {
    var stage=name=>count(summary.distribution.find(entry=>entry.stage===name)?.count);
    var metrics={
      active:summary.active,
      stageEarly:stage('New Lead')+stage('Initial Appointment'),
      stageProcessing:stage('Packet Prep')+stage('Processing Authorized')+stage('Processing Scheduled')+stage('Waiver'),
      stageQE:stage('Q&E'),stageEnlisted:summary.enlisted,
      overdue:summary.overdue,dueToday:summary.dueToday,dueNext7:summary.dueNext7,
      missingActionOrDate:summary.missingDue,stale30:summary.needsReview
    };
    var m=summary.monthly, f=summary.fiscal, e=summary.events;
    if(m) Object.assign(metrics,{monthlyTarget:m.target,monthlyConfirmed:m.confirmed,monthlyRemaining:m.remaining});
    if(f) Object.assign(metrics,{fyTarget:f.target,fyEnlisted:f.enlisted,fyRemaining:f.remaining});
    if(e) Object.assign(metrics,{events:e.events,leads:e.leads,appointments:e.appointments,qualified:e.qualified,contracts:e.contracts});
    if(!Object.values(metrics).every(value=>Number.isSafeInteger(value)&&value>=0)) return null;
    return Object.freeze(metrics);
  }
  function applicantSummary(a, now=new Date()) {
    const stage=stages.concat('Enlisted').includes(a.statusStage)?a.statusStage:'Unknown';
    const action=typeof a.nextAction==='string'?a.nextAction.trim():'';
    const type=action.match(/^(call|text|email|schedule|collect|meet)\b/i);
    const today=Date.parse(localDay(now));
    const delta=value=>day(value)?(Date.parse(value)-today)/86400000:null;
    const entered=delta(a.stageEnteredDay);
    const folder=['cowards','previousFY','enlisted'].includes(a.archiveFolder)?a.archiveFolder:
      stage==='Enlisted'?'enlisted':a.archived?'archived':'active';
    return Object.freeze({stage,precedence:['medium','high'].includes(a.precedence)?a.precedence:'normal',
      actionType:type?type[1].toLowerCase():action?'other':'none',
      dueOffsetDays:delta(a.nextActionDate),daysInStage:entered!==null&&entered<=0?Math.abs(entered):null,folder});
  }
  function recordChoices(a,note) {
    const fields={name:a.name,stage:a.statusStage,nextAction:a.nextAction,nextActionDate:a.nextActionDate,
      latestNote:note,waiverStatus:a.waiverStatus,phone:a.phone,email:a.email};
    return Object.freeze(Object.fromEntries(Object.entries(fields).filter(([,v])=>typeof v==='string'&&v.trim())));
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
  return Object.freeze({applicantSummary,recordChoices,day:day,summarize:summarize,aggregateMetrics:aggregateMetrics,references:references,templates:templates,topics:topics});
}));
