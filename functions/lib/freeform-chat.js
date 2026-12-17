'use strict';

// Defense in depth for approved non-sensitive, manually entered chat only.
// Pattern checks are NOT a reliable PII/CUI classifier. The approved data
// scope and user confirmation are mandatory, and no application context is
// included automatically. No request content is logged or stored here.
const MAX_MESSAGE = 1400;
const MAX_CONTEXT = 3000;
const MAX_HISTORY = 6;
const obviousIdentifiers = /(?:\b\d{3}-\d{2}-\d{4}\b|\b[\w.+-]+@[\w.-]+\.[a-z]{2,}\b|\b(?:\+?1[-.\s]?)?\(?\d{3}\)?[-.\s]\d{3}[-.\s]\d{4}\b|\b\d{9}\b)/i;
function validateConversation(data) {
  if(data?.confirmPublic!==true || typeof data.message!=='string'||!data.message.trim()||
      data.message.length>MAX_MESSAGE||!Array.isArray(data.history)||
      data.history.length>MAX_HISTORY||data.history.length%2!==0) return null;
  const history=[];
  let length=data.message.length;
  if(obviousIdentifiers.test(data.message))return null;
  for(const [i,item] of data.history.entries()){
    if(!item || typeof item!=='object' || Array.isArray(item) ||
        Object.keys(item).some(k=>!['role','content'].includes(k)) ||
        item.role!==(i%2===0?'user':'assistant') || typeof item.content!=='string' ||
        !item.content.trim() || item.content.length>MAX_MESSAGE ||
        obviousIdentifiers.test(item.content))return null;
    length+=item.content.length;
    history.push({role:item.role,content:item.content});
  }
  if(length>MAX_CONTEXT)return null;
  return {prompt:data.message.trim(),history};
}
module.exports={validateConversation,MAX_MESSAGE,MAX_CONTEXT};
