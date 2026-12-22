// A single bounded line lives only in the current owner's UI. Never display
// Firebase error messages or arbitrary provider strings.
const classes=new Set([
  'provider_http_4xx','provider_http_5xx','provider_timeout','provider_network',
  'provider_empty_reply','provider_invalid_json','provider_schema_invalid','provider_truncated',
  'image_invalid','capability_disabled','rate_limited','unknown'
]);

export function formatVisionFailure(details){
  const parts=[classes.has(details?.errorClass)?details.errorClass:'unknown'];
  if(parts[0]==='image_invalid' && ['bad_base64','bad_soi_eoi','too_large','dimensions','progressive',
    'exif_segment','comment_segment','trailing_payload','marker_walk','other'].includes(details.imageInvalidReason)){
    parts.push(details.imageInvalidReason);
  }
  const status=details?.httpStatus;
  if(Number.isInteger(status)&&status>=100&&status<=599)parts.push('HTTP '+status);
  if(['<5s','5-15s','15-30s','>30s'].includes(details?.elapsedBucket))parts.push(details.elapsedBucket);
  if(['<250KB','250-750KB','750-1500KB'].includes(details?.imageSizeBucket))parts.push(details.imageSizeBucket);
  if(['1-640px','641-1200px','1201-1600px'].includes(details?.dimensionBucket))parts.push('long edge '+details.dimensionBucket);
  if(['stop','length','content_filter','other'].includes(details?.finishReason))parts.push('finish '+details.finishReason);
  return 'No usable AI result ('+parts.join(', ')+').';
}

let last='',output;
export function bindVisionStatus(node){
  output=node;
  output.textContent=last;
  output.hidden=!last;
}
export function updateVisionStatus(details){
  last=details===null?'':formatVisionFailure(details);
  if(output)bindVisionStatus(output);
  return last;
}
