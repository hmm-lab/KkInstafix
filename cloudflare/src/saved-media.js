import {expectsVideo,openGraph,prefix,usableMetadata} from './health.js';
import {fixedFor,trim,escapeHTML} from './links.js';
import {hash,hex} from './security.js';

const MAX_IMAGE_BYTES=12*1024*1024;
// Leave headroom under Telegram's 20 MB limit for videos fetched by URL.
const MAX_VIDEO_BYTES=18*1024*1024;
const DOWNLOAD_TIMEOUT_MS=12000;
const REDDIT_DOWNLOAD_TIMEOUT_MS=22000;
const REDDIT_RENDERER='ujzvxmd24pyrqqrffpjzcrw6240jjoio.lambda-url.us-east-1.on.aws';
const MAX_FILES=266;
const RETENTION=86400;
const LEGACY_RETENTION=7*86400;
const KEY_PREFIX='daily/';
const MEDIA_TYPES=new Set(['image/jpeg','image/png','image/webp','video/mp4']);
const sources={instagram:'mbed',facebook:'cot',twitter:'fx',reddit:'vx'};
const mediaPaths={
  'mbedfx.app':/^\/_media\//,
  'facecot.com':/^\/media\//,
  'pbs.twimg.com':/^\/media\//,
  'video.twimg.com':/^\/(?:amplify_video|ext_tw_video|tweet_video)\//,
  'i.redd.it':/^\/[\w-]+\.(?:jpe?g|png|webp)$/i,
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
  if(link.platform==='reddit'&&(host==='reddit.com'||host.endsWith('.reddit.com')||host==='redlib.org')) {
    const post=path.match(/^\/r\/([\w]+)\/comments\/([a-z0-9]+)(?:\/[\w-]+)?$/i);
    if(post)return {id:'reddit:'+post[2].toLowerCase(),source:`https://www.reddit.com/r/${post[1]}/comments/${post[2]}/`};
  }
  return null;
}

export const canSaveMedia=link=>!!identity(link);

const entities={amp:'&',lt:'<',gt:'>',quot:'"',apos:"'",nbsp:' '};
function cleanContext(value,limit) {
  return (value??'').replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi, (entity,key)=>{
    if(key[0]!=='#')return entities[key.toLowerCase()]??entity;
    const code=key[1].toLowerCase()==='x'?parseInt(key.slice(2),16):Number(key.slice(1));
    return code>0&&code<=0x10ffff&&(code<0xd800||code>0xdfff)?String.fromCodePoint(code):entity;
  }).replace(/[\u0000-\u001f\u007f\s]+/g,' ').trim().slice(0,limit).replace(/[\ud800-\udbff]$/,'');
}

function mediaContext(values) {
  const title=cleanContext(values['og:title']||values['twitter:title'],120);
  const description=cleanContext(values['og:description']||values['twitter:description'],320);
  return {title,description:description===title?'':description};
}

function encodeContext(context) {
  const bytes=new TextEncoder().encode(JSON.stringify(context));
  return btoa(String.fromCharCode(...bytes));
}

function decodeContext(encoded) {
  try {
    const {title,description}=JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(encoded),c=>c.charCodeAt(0))));
    if(typeof title==='string'&&typeof description==='string')return {title,description};
  } catch {}
  return null;
}

export function savedMediaCaption(saved,html,textLength) {
  const available=Math.max(0,1024-textLength-2);
  const context=[saved?.context?.title,saved?.context?.description].filter(Boolean).join('\n')
    .slice(0,available).replace(/[\ud800-\udbff]$/,'').trimEnd();
  return context?escapeHTML(context)+'\n\n'+html:html;
}

function approvedMedia(raw,base) {
  const u=new URL(raw.replaceAll('&amp;','&').replace(/&#(?:38|x26);/gi,'&'),base);
  return u.protocol==='https:'&&!u.username&&!u.password&&!u.port&&
    Object.hasOwn(mediaPaths,u.hostname)&&mediaPaths[u.hostname].test(u.pathname)?u:null;
}

function redditPlaylist(value,pattern) {
  const u=new URL(value);
  return u.origin==='https://v.redd.it'&&!u.username&&!u.password&&!u.search&&!u.hash?
    u.pathname.match(pattern)?.[1]:null;
}

async function redditVideo(raw,base,get) {
  const relay=new URL(raw.replaceAll('&amp;','&').replace(/&#(?:38|x26);/gi,'&'),base);
  if(relay.origin!=='https://vxreddit.com'||relay.username||relay.password||relay.pathname!=='/redditvideo.mp4'||relay.searchParams.size!==2)return null;
  const video=relay.searchParams.get('video_url'),audio=relay.searchParams.get('audio_url');
  if(!video||!audio)return null;
  const id=redditPlaylist(video,/^\/([a-z0-9]+)\/(?:CMAF|HLS)_\d+\.m3u8$/i);
  if(!id||redditPlaylist(audio,/^\/([a-z0-9]+)\/(?:CMAF|HLS)_AUDIO_\d+(?:_K)?\.m3u8$/i)!==id)return null;

  const output=`https://renders.vxreddit.com/${id}.mp4`;
  const cached=await get(output);
  if(cached.status!==404)return cached;
  await cached.body?.cancel();

  // Only permit vxReddit's observed two-hop renderer and verify the same
  // public Reddit audio/video inputs remain present after the redirect.
  const pending=await get(relay.href);
  const location=pending.headers.get('Location');
  await pending.body?.cancel();
  if(pending.status!==307||!location)return null;
  const renderer=new URL(location);
  if(renderer.origin!==`https://${REDDIT_RENDERER}`||renderer.username||renderer.password||renderer.pathname!=='/'||renderer.searchParams.size!==2||
    renderer.searchParams.get('video_url')!==video||renderer.searchParams.get('audio_url')!==audio)return null;
  const rendered=await get(renderer.href);
  const destination=rendered.headers.get('Location');
  await rendered.body?.cancel();
  return rendered.status===307&&destination===output?get(output):null;
}

async function download(source,platform,net) {
  const target=fixedFor(source,platform,sources[platform]).preview;
  const signal=AbortSignal.timeout(platform==='reddit'?REDDIT_DOWNLOAD_TIMEOUT_MS:DOWNLOAD_TIMEOUT_MS);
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
  if(!raw)return null;
  const url=approvedMedia(raw,target);
  const media=platform==='reddit'&&video?await redditVideo(raw,target,get):url?await get(url.href):null;
  if(!media)return null;
  const type=contentType(media),size=Number(media.headers.get('content-length'));
  if(media.status!==200||!media.body||!['','identity'].includes(media.headers.get('content-encoding')??'')||!MEDIA_TYPES.has(type)||
    (video?type!=='video/mp4':!type.startsWith('image/'))||!Number.isSafeInteger(size)||size<=0||
    size>(video?MAX_VIDEO_BYTES:MAX_IMAGE_BYTES)) {
    await media.body?.cancel();return null;
  }
  return {response:media,type,size,signal,context:mediaContext(values)};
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
          cached.put(key,readable,{onlyIf:{etagDoesNotMatch:'*'},httpMetadata:{contentType:media.type},
            customMetadata:{expires:String(expires),context:encodeContext(media.context)}}),
          media.response.body.pipeTo(writable,{signal:AbortSignal.any([media.signal,pipe.signal])}),
        ]);
      } finally {pipe.abort();}
    }
    const expires=Number(object?.customMetadata?.expires);
    if(!Number.isSafeInteger(expires)||expires<=now||!MEDIA_TYPES.has(object?.httpMetadata?.contentType))return false;
    const signature=hex(await crypto.subtle.sign('HMAC',await signingKey(ctx.media.secret),message(key,expires)));
    link.savedMedia={url:new URL(`/saved/${key}/${expires}/${signature}`,ctx.media.origin).href,expires,
      type:object.httpMetadata.contentType,size:object.size,context:decodeContext(object.customMetadata.context)};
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
      const context=decodeContext(object.customMetadata.context);
      const title=escapeHTML(context?.title||(video?'Saved video':'Saved image'));
      const description=escapeHTML(context?.description??'');
      const descriptionTag=description?`<meta property="og:description" content="${description}">`:'';
      const meta=video?`<meta property="og:video" content="${media}"><meta property="og:video:type" content="video/mp4">`:`<meta property="og:image" content="${media}">`;
      const player=video?`<video controls playsinline src="${media}"></video>`:`<img src="${media}" alt="Saved image">`;
      return new Response(request.method==='HEAD'?null:`<!doctype html><html><head><meta charset="utf-8"><title>${title}</title><meta property="og:title" content="${title}">${descriptionTag}${meta}</head><body><h1>${title}</h1>${description?`<p>${description}</p>`:''}${player}</body></html>`,{headers:{...headers,'Content-Type':'text/html; charset=utf-8','Content-Security-Policy':"default-src 'none'; media-src 'self'; img-src 'self'; frame-ancestors 'none'"}});
    }
    const partial=!head&&range&&object.range;
    if(partial)headers['Content-Range']=`bytes ${partial.offset}-${partial.offset+partial.length-1}/${object.size}`;
    return new Response(head?null:object.body,{status:partial?206:200,headers:{...headers,'Content-Type':type,'Accept-Ranges':'bytes','Content-Length':String(partial?partial.length:object.size)}});
  } catch {return notFound();}
}
