// Fixed public card metadata paths only. No fetching media URLs, redirects,
// cookies, authorization, chat data or arbitrary destinations.
import {richPreview} from './embeds.js';

const primary='https://fxinstagram.com/reel/';
const fallback='https://mbedfx.app/ig/reel/';
const path=/^https:\/\/(?:fxinstagram\.com\/reel|mbedfx\.app\/ig\/reel)\/([A-Za-z0-9_-]{5,32})\/$/;
const maxHead=32*1024;
export const PRIMARY_CARD_TIMEOUT=4500;
export const FALLBACK_CARD_TIMEOUT=5000;
const otherPaths=[
  /^https:\/\/r\.embeds\.now\/comments\/[a-z0-9]{5,8}\/$/,
  /^https:\/\/fb\.embeds\.now\/(?:reel\/\d{1,20}\/|watch\/\?v=\d{1,20})$/,
  /^https:\/\/tt\.embeds\.now\/v\/\d{15,20}\.html$/,
  /^https:\/\/fxtwitter\.com\/i\/status\/\d{1,20}(?:\/(?:photo|video)\/[1-4])?$/
];
export function previewMetadataPath(url) {
  return typeof url==='string'&&(!!instagramMetadataPath(url)||otherPaths.some(p=>p.test(url)));
}
export function instagramMetadataPath(url) {
  return typeof url==='string'?url.match(path)?.[1]??null:null;
}

async function headHtml(response) {
  if(!response.body)return null;
  const reader=response.body.getReader(),decoder=new TextDecoder();
  let head='',remaining=maxHead;
  try {
    while(remaining>0) {
      const {done,value}=await reader.read();
      if(done)break;
      const bytes=value.subarray(0,remaining);
      remaining-=bytes.byteLength;
      head+=decoder.decode(bytes,{stream:true});
      const end=head.search(/<\/head\s*>/i);
      if(end>=0)return head.slice(0,end);
    }
    return null;
  } finally {reader.cancel().catch(()=>{});}
}

function metaTags(head) {
  const values=new Map();
  for(const match of head.matchAll(/<meta\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi)) {
    const attrs=new Map();
    for(const attr of match[0].matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>\x60]+))/g))
      attrs.set(attr[1].toLowerCase(),attr[2]??attr[3]??attr[4]);
    const key=(attrs.get('property')??attrs.get('name')??'').toLowerCase();
    if(key&&!values.has(key))values.set(key,attrs.get('content')??'');
  }
  return values;
}

function httpsMetadata(raw) {
  try {
    const u=new URL(raw);
    return u.protocol==='https:'&&!u.username&&!u.password&&!u.port;
  } catch{return false;}
}

// Do not look for playable video elsewhere when an explicit privacy or
// age/login restriction is reported. A public cover-only card is acceptable.
async function cardKind(url,matchesCanonical,net,timeout=PRIMARY_CARD_TIMEOUT,allowText=false) {
  let res;
  try {
    res=await net(url,{method:'GET',redirect:'manual',signal:AbortSignal.timeout(timeout)});
    if([401,403].includes(res.status))return 'access_denied';
    if(res.status===429||res.status>=500)return 'unconfirmed';
    if(!res.ok||res.redirected||!/^text\/html(?:;|$)/i.test(res.headers.get('Content-Type')??''))return 'missing';
    const head=await headHtml(res);
    if(head===null)return 'unconfirmed';
    const meta=metaTags(head);
    const title=meta.get('og:title')??'';
    const desc=meta.get('og:description')??'';
    const restricted=/^(?:🔞\s*)?(?:age[- ]restricted\b|sign[- ]in required\b|login[- ]restricted\b|this (?:post|reel|video) is private\b)/i.test(desc.trim())||
      /^(?:private (?:post|reel|video)|age[- ]restricted|login required|sign[- ]in required)/i.test(title.trim())||
      /^(?:this video couldn't be loaded .*login-restricted|it may be private, removed, or unavailable)/i.test(desc.trim());
    const matches=matchesCanonical(meta.get('og:url'));
    const image=['og:image','og:image:url','og:image:secure_url'].some(k=>httpsMetadata(meta.get(k)));
    const video=['og:video','og:video:url','og:video:secure_url'].some(k=>httpsMetadata(meta.get(k)));
    if(restricted)return matches&&title&&image&&!video?'restricted_cover':'restricted';
    if(!matches||!title||/^(?:post not found|video unavailable|post unavailable|error|not found)[.!]?$/i.test(title.trim()))return 'missing';
    return video?'video':image?'cover':allowText&&desc.trim()?'text':'missing';
  } catch{return 'unconfirmed';}
  finally {
    // Successful reads already cancel the locked reader. Other responses are
    // cancelled without inspecting their bodies, including video/binary types.
    if(res?.body&&!res.body.locked)res.body.cancel().catch(()=>{});
  }
}

export async function selectInstagramCard(rich,net) {
  if(!rich?.url?.startsWith(primary))return rich;
  const code=instagramMetadataPath(rich.url);
  // Preserve the existing carousel-position handling; the check is only for
  // simple, canonical Reel paths (including resolved share codes).
  if(!code)return rich;
  const matches=canonical=>canonical===`https://www.instagram.com/reel/${code}/`||
    canonical===`https://www.instagram.com/reel/${code}`||
    canonical===`https://instagram.com/reel/${code}/`||
    canonical===`https://instagram.com/reel/${code}`;
  const status=await cardKind(rich.url,matches,net);
  if(status==='video'||status==='restricted_cover')return rich;
  if(status==='restricted'||status==='access_denied')return null;
  const url=fallback+code+'/';
  const fallbackStatus=await cardKind(url,matches,net,FALLBACK_CARD_TIMEOUT);
  // If the first service only has an unrestricted still, prefer video from
  // the existing fallback. A real restricted cover never triggers another probe.
  if(fallbackStatus==='video')return {...rich,name:'mBedFX',url};
  if(status==='cover')return rich;
  return ['cover','restricted_cover'].includes(fallbackStatus)?{...rich,name:'mBedFX',url}:null;
}

// A provider card must refer to the same official post. Never follow canonical
// URLs or advertised media. For X the selected media slot belongs to the same
// status; its canonical URL may omit that selection.
function matchesProviderCard(canonical,expected) {
  if(!canonical)return false;
  const actual=richPreview(canonical)?.url;
  if(actual===expected)return true;
  if(expected.startsWith('https://fxtwitter.com/i/status/')&&actual?.startsWith('https://fxtwitter.com/i/status/'))
    return actual.replace(/\/(?:photo|video)\/[1-4]$/,'')===expected.replace(/\/(?:photo|video)\/[1-4]$/,'');
  return false;
}

export async function checkRichPreview(rich,net) {
  if(!rich)return {rich:null,reason:null};
  if(rich.url.startsWith(primary)&&instagramMetadataPath(rich.url)) {
    const chosen=await selectInstagramCard(rich,net);
    return {rich:chosen,reason:chosen?null:'preview_unresolved'};
  }
  if(!otherPaths.some(p=>p.test(rich.url)))return {rich,reason:null};
  const allowText=rich.url.startsWith('https://r.embeds.now/')||rich.url.startsWith('https://fxtwitter.com/');
  const status=await cardKind(rich.url,canonical=>matchesProviderCard(canonical,rich.url),net,PRIMARY_CARD_TIMEOUT,allowText);
  if(['video','cover','restricted_cover','text'].includes(status))return {rich,reason:null};
  // A transient timeout or provider 5xx is not proof Telegram cannot fetch the
  // card. Let it try the existing route once, but keep the original message.
  if(status==='access_denied')return {rich,reason:'preview_unconfirmed',accessDenied:true};
  if(status==='unconfirmed')return {rich,reason:'preview_unconfirmed'};
  return {rich:null,reason:'preview_unresolved'};
}
