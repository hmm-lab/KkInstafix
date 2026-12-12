import {expectsVideo,openGraph,prefix,usableMetadata} from './health.js';
import {fixedFor,trim,escapeHTML} from './links.js';
import {hash,hex} from './security.js';

const MAX_IMAGE_BYTES=12*1024*1024;
// Leave headroom under Telegram's 20 MB limit for videos fetched by URL.
const MAX_VIDEO_BYTES=18*1024*1024;
const DOWNLOAD_TIMEOUT_MS=12000;
const MAX_FILES=266;
const RETENTION=86400;
const LEGACY_RETENTION=7*86400;
const KEY_PREFIX='daily/';
const MEDIA_TYPES=new Set(['image/jpeg','image/png','image/webp','video/mp4']);
const sources={instagram:'mbed',facebook:'cot',twitter:'fx'};
const mediaPaths={
  'mbedfx.app':/^\/_media\//,
  'facecot.com':/^\/media\//,
  'pbs.twimg.com':/^\/media\//,
  'video.twimg.com':/^\/(?:amplify_video|ext_tw_video|tweet_video)\//,
};
const contentType=r=>(r.headers.get('content-type')??'').split(';')[0].trim().toLowerCase();
const clock=()=>Math.floor(Date.now()/1000);

function identity(link) {
  if(!Object.hasOwn(sources,link?.platform))return null;
  const url=new URL(trim(link.url)[0]);
  const host=url.hostname.replace(/^www\./,'');
  const path=url.pathname.replace(/\/$/,'');
  if(link.platform==='instagram'&&host==='instagram.com'&&!url.search&&/^\/(?:[\w.]+\/)?(?:p|reel|tv)\/[\w-]+$/.test(path)) {
    return {id:'ig:'+path,source:'https://instagram.com'+path+'/'};
  }
  if(link.platform==='twitter'&&['x.com','twitter.com','xcancel.com'].includes(host)) {
    const id=path.match(/^\/(?:[\w]+|i\/web)\/status\/(\d+)$/)?.[1];
    if(id)return {id:'x:'+id,source:'https://x.com'+path};
  }
  if(link.platform==='facebook'&&['facebook.com','m.facebook.com','fb.com'].includes(host)) {
    if(/^\/reel\/\d+$/.test(path))return {id:'fb:'+path,source:'https://facebook.com'+path+'/'};
    const parameter=path==='/watch'?'v':'fbid';
    const id=url.searchParams.get(parameter);
    if(['/watch','/photo'].includes(path)&&/^\d+$/.test(id??''))return {id:'fb:'+path+':'+id,source:`https://facebook.com${path}/?${parameter}=${id}`};
  }
  return null;
}

export const canSaveMedia=link=>!!identity(link);

function approvedMedia(raw,base) {
  const u=new URL(raw.replaceAll('&amp;','&').replace(/&#(?:38|x26);/gi,'&'),base);
  return u.protocol==='https:'&&!u.username&&!u.password&&!u.port&&
    Object.hasOwn(mediaPaths,u.hostname)&&mediaPaths[u.hostname].test(u.pathname)?u:null;
}

async function download(source,platform,net) {
  const target=fixedFor(source,platform,sources[platform]).preview;
  const signal=AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS);
  const get=url=>net(url,{redirect:'manual',signal,headers:{'User-Agent':'TelegramBot (like TwitterBot)','Accept-Encoding':'identity'}});
  const card=await get(target);
  if(card.status!==200||contentType(card)!=='text/html') {await card.body?.cancel();return null;}
  const {body}=await prefix(card.body,32768);
  const values=openGraph(body);
  const requireVideo=expectsVideo(platform,source);
  if(!usableMetadata(body,'text/html',requireVideo,values))return null;
  const video=values['og:video:secure_url']||values['og:video:url']||values['og:video']||values['twitter:player:stream'];
  const image=values['og:image:secure_url']||values['og:image:url']||values['og:image']||values['twitter:image'];
  const raw=video||(requireVideo?null:image);
  const url=raw&&approvedMedia(raw,target);
  if(!url)return null;
  const media=await get(url.href);
  const type=contentType(media),size=Number(media.headers.get('content-length'));
  if(media.status!==200||!media.body||!['','identity'].includes(media.headers.get('content-encoding')??'')||!MEDIA_TYPES.has(type)||
    (video?type!=='video/mp4':!type.startsWith('image/'))||!Number.isSafeInteger(size)||size<=0||
    size>(video?MAX_VIDEO_BYTES:MAX_IMAGE_BYTES)) {
    await media.body?.cancel();return null;
  }
  return {response:media,type,size,signal};
}

async function signingKey(secret) {
  return crypto.subtle.importKey('raw',new TextEncoder().encode(secret),{name:'HMAC',hash:'SHA-256'},false,['sign','verify']);
}
const message=(key,expires)=>new TextEncoder().encode(`kkinstafix-saved-media-v1:${key}:${expires}`);
const notFound=()=>new Response('Saved media is unavailable.',{status:404,headers:{'Cache-Control':'no-store'}});

export async function preferSavedMedia(link,ctx,store,net,{save=false}={}) {
  if(!link)return false;
  delete link.savedMedia;
  if(!ctx.media)return false;
  try {
    const item=identity(link);
    if(!item)return false;
    const {id,source}=item;
    const cached=ctx.media.bucket,key=KEY_PREFIX+await hash(id),now=clock();
    let object=await cached.head(key);
    if(!object&&save&&await store.claimRecent('saved-media-write',0,'global',60,now)) {
      const listing=await cached.list({limit:MAX_FILES});
      if(listing.truncated||listing.objects.length>=MAX_FILES)return false;
      const media=await download(source,link.platform,net);
      if(!media)return false;
      const expires=now+RETENTION;
      const {readable,writable}=new FixedLengthStream(media.size);
      const pipe=new AbortController();
      try {
        [object]=await Promise.all([
          cached.put(key,readable,{onlyIf:{etagDoesNotMatch:'*'},httpMetadata:{contentType:media.type},customMetadata:{expires:String(expires)}}),
          media.response.body.pipeTo(writable,{signal:AbortSignal.any([media.signal,pipe.signal])}),
        ]);
      } finally {pipe.abort();}
    }
    const expires=Number(object?.customMetadata?.expires);
    if(!Number.isSafeInteger(expires)||expires<=now||!MEDIA_TYPES.has(object?.httpMetadata?.contentType))return false;
    const signature=hex(await crypto.subtle.sign('HMAC',await signingKey(ctx.media.secret),message(key,expires)));
    link.savedMedia={url:new URL(`/saved/${key}/${expires}/${signature}`,ctx.media.origin).href,expires,
      type:object.httpMetadata.contentType,size:object.size};
    return true;
  } catch {
    return false;
  }
}

export async function serveSavedMedia(request,env) {
  if(!env.MEDIA_BUCKET||!env.CONFIG_KEY||!['GET','HEAD'].includes(request.method))return notFound();
  const url=new URL(request.url);
  const segments=url.pathname.match(/^\/saved\/((?:daily\/)?[a-f0-9]{64})\/(\d{1,12})\/([a-f0-9]{64})(\/file)?$/);
  if(!segments)return notFound();
  const [,key,expires,signature,file]=segments;
  const seconds=Number(expires)-clock();
  if(seconds<=0||seconds>(key.startsWith(KEY_PREFIX)?RETENTION:LEGACY_RETENTION))return notFound();
  const bytes=Uint8Array.from(signature.match(/../g),b=>parseInt(b,16));
  try {
    if(!await crypto.subtle.verify('HMAC',await signingKey(env.CONFIG_KEY),bytes,message(key,expires)))return notFound();
    const range=request.headers.get('Range');
    if(range&&!/^bytes=(?:\d+-\d*|-\d+)$/.test(range))return new Response(null,{status:416});
    const head=request.method==='HEAD'||!file;
    const object=head?await env.MEDIA_BUCKET.head(key):await env.MEDIA_BUCKET.get(key,range?{range:request.headers}:undefined);
    const type=object?.httpMetadata?.contentType;
    if(object?.customMetadata?.expires!==expires||!MEDIA_TYPES.has(type))return notFound();
    const headers={'Cache-Control':`public, max-age=${Math.min(300,seconds)}`,'Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff'};
    if(!file) {
      const media=escapeHTML(new URL(url.pathname+'/file',env.WEBHOOK_URL).href);
      const video=type==='video/mp4';
      const title=video?'Saved video':'Saved image';
      const meta=video?`<meta property="og:video" content="${media}"><meta property="og:video:type" content="video/mp4">`:`<meta property="og:image" content="${media}">`;
      const player=video?`<video controls playsinline src="${media}"></video>`:`<img src="${media}" alt="Saved image">`;
      return new Response(request.method==='HEAD'?null:`<!doctype html><html><head><meta charset="utf-8"><title>${title}</title><meta property="og:title" content="${title}">${meta}</head><body>${player}</body></html>`,{headers:{...headers,'Content-Type':'text/html; charset=utf-8','Content-Security-Policy':"default-src 'none'; media-src 'self'; img-src 'self'; frame-ancestors 'none'"}});
    }
    const partial=!head&&range&&object.range;
    if(partial)headers['Content-Range']=`bytes ${partial.offset}-${partial.offset+partial.length-1}/${object.size}`;
    return new Response(head?null:object.body,{status:partial?206:200,headers:{...headers,'Content-Type':type,'Accept-Ranges':'bytes','Content-Length':String(partial?partial.length:object.size)}});
  } catch {return notFound();}
}
