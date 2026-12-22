import { containsSensitiveNotePattern } from '../pibase-util.js';

export const areas = ['Twin Falls','Burley','Rupert','Filer','Other'];
export const keys = ['name','phone','email','age','generalArea'];
const labels = new Map([
  ['name','name'],['full name','name'],['phone','phone'],['phone number','phone'],
  ['cell','phone'],['mobile','phone'],['email','email'],['e-mail','email'],
  ['age','age'],['city','generalArea'],['area','generalArea'],['general area','generalArea']
]);
const unsafe = /\b(?:ssn|social security|medical|legal|criminal|diagnosis|ignore|instructions?|system|prompt|upload|send|delete|execute|script)\b|\d{3}[- ]?\d{2}[- ]?\d{4}(?!\d)/i;
const digits = v => v.replace(/\D/g,'').replace(/^1(?=\d{10}$)/,'');
const normalized = {
  phone:digits,
  email:v=>v.trim().toLowerCase(),
  name:v=>v.normalize('NFKD').toLowerCase().replace(/[^\p{L}]/gu,'')
};

export function valid(key,v) {
  if (typeof v!=='string' || v.length>120 || !v.trim() || /[\r\n]/.test(v)) return false;
  if (key==='phone') return /^(?:\+?1[ .-]?)?(?:\([2-9]\d{2}\)|[2-9]\d{2})[ .-]?[2-9]\d{2}[ .-]?\d{4}$/.test(v);
  if (key==='age') return /^(?:[1-9]\d?|1[01]\d|120)$/.test(v);
  if (key==='generalArea') return areas.includes(v);
  if (unsafe.test(v) || containsSensitiveNotePattern(v)) return false;
  if (key==='email') return /^[a-z\d_+%-]+(?:\.[a-z\d_+%-]+)*@(?:[a-z\d](?:[a-z\d-]*[a-z\d])?\.)+[a-z]{2,}$/i.test(v);
  return key==='name' && /^[\p{L}][\p{L}\p{M}’'.-]*(?: [\p{L}][\p{L}\p{M}’'.-]*){0,5}$/u.test(v);
}

// Accept only explicit, unambiguous single-line labels. Never return raw OCR.
export function extract(text) {
  const result={}, seen=new Set();
  for(const line of text.split(/\r?\n/)){
    const match=line.trim().match(/^([a-z -]{3,14})\s*:\s*(.{1,120})$/i);
    if(!match) continue;
    const key=labels.get(match[1].trim().toLowerCase());
    if(!key) continue;
    if(seen.has(key)){delete result[key];continue;}
    seen.add(key);
    let value=match[2].trim();
    if(key==='generalArea') value=areas.find(a=>a.toLowerCase()===value.toLowerCase());
    if(key==='name' && !value.includes(' ')) continue;
    if(valid(key,value)) result[key]=value;
  }
  return result;
}

export function duplicates(input,records) {
  return records.filter(row=>Object.entries(normalized).some(([key,normalize])=>{
    const value=normalize(input[key]||'');
    return value && value===normalize(String(row[key]||''));
  }));
}

export function lead(values) {
  const fields={};
  for(const key of keys){
    const value=(values[key]||'').trim();
    if ((key==='name'||value) && !valid(key,value)) throw new Error('Invalid field');
    fields[key]=key==='age'?(value?Number(value):null):value;
  }
  return {...fields,statusStage:'New Lead',precedence:'normal',flagNeedsReview:false,
    nextAction:'',nextActionDate:'',medicalIssueFlag:'unknown',legalIssueFlag:'unknown'};
}
