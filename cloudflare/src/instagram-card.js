// Fixed public Reel metadata paths only. No fetching media URLs, redirects,
// cookies, authorization, chat data or arbitrary destinations.
const primary='https://fxinstagram.com/reel/';
const fallback='https://mbedfx.app/ig/reel/';
const path=/^https:\/\/(?:fxinstagram\.com\/reel|mbedfx\.app\/ig\/reel)\/([A-Za-z0-9_-]{5,32})\/$/;
const maxHead=32*1024;
export function instagramMetadataPath(url) {
  return typeof url==='string'?url.match(path)?.[1]??null:null;
}

async function headHtml(response) {
  if(!response.body)return '';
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
    return '';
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
async function cardKind(url,code,net) {
  let res;
  try {
    res=await net(url,{method:'GET',redirect:'manual',signal:AbortSignal.timeout(2500)});
    if([401,403].includes(res.status))return 'restricted';
    if(!res.ok||res.redirected||!/^text\/html(?:;|$)/i.test(res.headers.get('Content-Type')??''))return 'missing';
    const meta=metaTags(await headHtml(res));
    const title=meta.get('og:title')??'';
    const desc=meta.get('og:description')??'';
    const restricted=/^(?:🔞\s*)?(?:age[- ]restricted\b|sign[- ]in required\b|login[- ]restricted\b|this (?:post|reel|video) is private\b)/i.test(desc.trim())||
      /^(?:private (?:post|reel|video)|age[- ]restricted|login required|sign[- ]in required)/i.test(title.trim())||
      /^(?:this video couldn't be loaded .*login-restricted|it may be private, removed, or unavailable)/i.test(desc.trim());
    const canonical=meta.get('og:url');
    const matches=canonical===`https://www.instagram.com/reel/${code}/`||
      canonical===`https://www.instagram.com/reel/${code}`||
      canonical===`https://instagram.com/reel/${code}/`||
      canonical===`https://instagram.com/reel/${code}`;
    const image=['og:image','og:image:url','og:image:secure_url'].some(k=>httpsMetadata(meta.get(k)));
    const video=['og:video','og:video:url','og:video:secure_url'].some(k=>httpsMetadata(meta.get(k)));
    if(restricted)return matches&&title&&image&&!video?'card':'restricted';
    return matches&&title&&(image||video)?'card':'missing';
  } catch{return 'missing';}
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
  const status=await cardKind(rich.url,code,net);
  if(status==='card')return rich;
  if(status==='restricted')return null;
  const url=fallback+code+'/';
  return await cardKind(url,code,net)==='card'?{...rich,name:'mBedFX',url}:null;
}
