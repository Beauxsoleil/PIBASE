'use strict';

const prefix='data:image/jpeg;base64,';
const maxBytes=1500000;
const reasons=new Set(['bad_base64','bad_soi_eoi','too_large','dimensions','progressive',
  'exif_segment','comment_segment','trailing_payload','marker_walk','other']);
const safeReason=value=>reasons.has(value)?value:'other';

function tables(b,i,end,huffman){
  if(i===end)return false;
  while(i<end){
    const spec=b[i++];
    if((spec&15)>3 || (spec>>4)>1)return false;
    if(!huffman){
      i+=(spec>>4)?128:64;
      continue;
    }
    if(i+16>end)return false;
    let count=0;
    for(let n=0;n<16;n++)count+=b[i++];
    if(!count || count>256)return false;
    i+=count;
  }
  return i===end;
}

// Walk entropy bytes until a real marker. FF00 is data. Restarts require
// DRI and run cyclically from RST0 independently in each scan.
function scanEnd(b,start,interval){
  let i=start,expected=0xd0,last=start;
  while(i<b.length){
    if(b[i++]!==0xff)continue;
    const markerStart=i-1;
    if(b[i]===0){i++;continue;}
    while(b[i]===0xff)i++;
    const marker=b[i++];
    if(markerStart===last)return -1;
    if(marker<0xd0 || marker>0xd7)return markerStart;
    if(!interval || marker!==expected)return -1;
    expected=marker===0xd7?0xd0:marker+1;
    last=i;
  }
  return -1;
}

// Structural validation only. Skip metadata by declared length and retain
// coding segments verbatim. Never decode pixels or re-encode on the server.
function prepareImage(url,buckets={}){
  const reject=(reason='marker_walk')=>{
    buckets.imageInvalidReason=safeReason(reason);
    return null;
  };
  if(typeof url!=='string'||!url.startsWith(prefix))return reject('bad_base64');
  if(url.length>prefix.length+4*Math.ceil(maxBytes/3))return reject('too_large');
  const encoded=url.slice(prefix.length);
  const b=Buffer.from(encoded,'base64');
  if(b.length>maxBytes)return reject('too_large');
  if(!encoded || b.toString('base64')!==encoded)return reject('bad_base64');
  if(b.length<4 || b.readUInt16BE(0)!==0xffd8)return reject('bad_soi_eoi');

  let i=2,markers=0,scans=0,edge=0,interval=0,progressive=false;
  let quant=false,huffman=false,keep=0;
  const parts=[],components=new Map();
  while(i<b.length){
    if(++markers>512 || b[i]!==0xff)return reject();
    const start=i;
    while(b[i]===0xff)i++;
    if(i>=b.length)return reject('bad_soi_eoi');
    const marker=b[i++];
    if(marker===0xd9){
      if(i!==b.length)return reject('trailing_payload');
      if(!scans || [...components.values()].some(bits=>bits[0]===-1))return reject();
      buckets.imageSizeBucket=b.length<250000?'<250KB':b.length<750000?'250-750KB':'750-1500KB';
      buckets.dimensionBucket=edge<=640?'1-640px':edge<=1200?'641-1200px':'1201-1600px';
      if(!parts.length)return url;
      parts.push(b.subarray(keep));
      return prefix+Buffer.concat(parts).toString('base64');
    }
    if(marker===0xd8 || i+2>b.length)return reject();
    const size=b.readUInt16BE(i), end=i+size;
    if(size<2 || end>b.length-2)return reject();
    switch(marker){
      case 0xe1:return reject('exif_segment');
      case 0xfe:return reject('comment_segment');
      case 0xe0:
      case 0xe2: {
        const jfif=marker===0xe0 && size===16 && b.toString('latin1',i+2,i+7)==='JFIF\0' &&
          b[i+14]===0 && b[i+15]===0;
        const icc=marker===0xe2 && size>16 && b.toString('latin1',i+2,i+14)==='ICC_PROFILE\0' &&
          b[i+14]>0 && b[i+14]<=b[i+15];
        if(!jfif && !icc)return reject();
        parts.push(b.subarray(keep,start));
        keep=end;
        break;
      }
      case 0xdb:
        if(!tables(b,i+2,end,false))return reject();
        quant=true;
        break;
      case 0xc4:
        if(!tables(b,i+2,end,true))return reject();
        huffman=true;
        break;
      case 0xdd:
        if(size!==4)return reject();
        interval=b.readUInt16BE(i+2);
        break;
      case 0xc0:
      case 0xc2: {
        if(components.size || size<11 || b[i+2]!==8)return reject();
        progressive=marker===0xc2;
        const height=b.readUInt16BE(i+3),width=b.readUInt16BE(i+5),count=b[i+7];
        edge=Math.max(width,height);
        if(!width || !height || edge>1600)return reject('dimensions');
        if(![1,3].includes(count) || size!==8+3*count)return reject();
        for(let j=i+8;j<end;j+=3){
          const id=b[j],x=b[j+1]>>4,y=b[j+1]&15;
          if(components.has(id)||!x||x>4||!y||y>4||b[j+2]>3)return reject();
          components.set(id,new Int8Array(64).fill(-1));
        }
        break;
      }
      case 0xda: {
        const count=b[i+2];
        if(!quant||!huffman||!count||count>components.size||size!==6+2*count||++scans>64)return reject();
        const first=b[end-3],last=b[end-2],high=b[end-1]>>4,low=b[end-1]&15;
        if(progressive){
          if(first>last||last>63||(first===0?last!==0:count!==1)||low>13||high>13||
             (high && high!==low+1))return reject('progressive');
        }else if(scans!==1||count!==components.size||first!==0||last!==63||high||low)return reject();
        for(let j=i+3;j<end-3;j+=2){
          const bits=components.get(b[j]);
          if(!bits || (b[j+1]>>4)>3 || (b[j+1]&15)>3)return reject();
          if(first && bits[0]<0)return reject('progressive');
          for(let k=first;k<=last;k++){
            if(bits[k]!== (high || -1))return reject(progressive?'progressive':'marker_walk');
            bits[k]=low;
          }
        }
        i=scanEnd(b,end,interval);
        if(i<0)return reject(b.readUInt16BE(b.length-2)===0xffd9?'marker_walk':'bad_soi_eoi');
        continue;
      }
      default:return reject();
    }
    i=end;
  }
  return reject('bad_soi_eoi');
}

module.exports={prepareImage,safeReason};
