import {expectsVideo,isTikTokVideoHost,openGraph,prefix,quarantined,usableMetadata} from './health.js';
import {fixedFor,trim,escapeHTML} from './links.js';
import {savedPage} from './saved-page.js';
import {hash,hex,readBounded} from './security.js';

const MAX_IMAGE_BYTES=12*1024*1024;
// Leave headroom under Telegram's 50 MB multipart upload limit.
const MAX_VIDEO_BYTES=40*1024*1024;
const DOWNLOAD_TIMEOUT_MS=26000;
const BACKUP_START_MS=10000;
const DELIVERY_RESERVE=12;
const REDDIT_DOWNLOAD_TIMEOUT_MS=22000;
const REDDIT_FIRST_SOURCE_TIMEOUT_MS=9000;
const EMBEDEZ_STYLE=/<style data-precedence="next" data-href="\/_next\/static\/css\/ez-global-[a-f0-9]+\.css">/;
const REDDIT_RENDERER='ujzvxmd24pyrqqrffpjzcrw6240jjoio.lambda-url.us-east-1.on.aws';
const MAX_FILES=119;
const MAX_STORAGE_BYTES=MAX_FILES*MAX_VIDEO_BYTES;
const MAX_ALBUM_FILES=4;
const MAX_TELEGRAM_PHOTO_BYTES=5_000_000;
const MAX_CONTEXT_LENGTH=180;
const RETENTION=86400;
const LEGACY_RETENTION=7*86400;
const KEY_PREFIX='daily/';
const MEDIA_TYPES=new Set(['image/jpeg','image/png','image/webp','video/mp4']);
const sources={instagram:['mbed','embeds','fx'],facebook:['cot','embeds'],twitter:['fx'],reddit:['vx','ez','embeds'],tiktok:['tnk','kk']};
const mediaPaths={
  'mbedfx.app':/^\/_media\//,
  'facecot.com':/^\/media\//,
  'pbs.twimg.com':/^\/media\//,
  'video.twimg.com':/^\/(?:amplify_video|ext_tw_video|tweet_video)\//,
  'i.redd.it':/^\/[\w-]+\.(?:jpe?g|png|webp)$/i,
  'embeds.now':/^\/media\/(?:ig\/[\w-]+\/\d+|mx\/facebook-[\w~-]+)\.mp4$/,
  'tnktok.com':/^\/generate\/video\/\d+\.mp4$/,
};
const contentType=r=>(r.headers.get('content-type')??'').split(';')[0].trim().toLowerCase();
const clock=()=>Math.floor(Date.now()/1000);

function identity(link) {
  if(!Object.hasOwn(sources,link?.platform))return null;
  const url=new URL(trim(link.url)[0]);
  const host=url.hostname.replace(/^www\./,'');
  const path=url.pathname.replace(/\/$/,'');
  if(link.platform==='instagram'&&host==='instagram.com') {
    const post=path.match(/^\/(?:[\w.]+\/)?(p|reels?|tv)\/([\w-]+)$/);
    if(post) {
      const canonical='/'+(post[1]==='reels'?'reel':post[1])+'/'+post[2];
      const source='https://instagram.com'+canonical+'/';
      if(!url.search)return {id:'ig:'+canonical,source};
      // Fetch the complete manifest, but cache only this one-based selection.
      const position=Number(url.search.match(/^\?img_index=([1-9]\d*)$/)?.[1]);
      if(post[1]==='p'&&Number.isSafeInteger(position))return {id:'ig:'+canonical+url.search,source,position};
    }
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
    // redd.it shares resolve to /comments/<post ID> without a subreddit.
    const bare=path.match(/^\/(?:gallery|comments)\/([a-z0-9]+)$/i);
    if(bare)return {id:'reddit:'+bare[1].toLowerCase(),source:'https://www.reddit.com/comments/'+bare[1]+'/'};
    const post=path.match(/^\/r\/([\w]+)\/comments\/([a-z0-9]+)(?:\/[\w-]+)?$/i);
    if(post)return {id:'reddit:'+post[2].toLowerCase(),source:`https://www.reddit.com/r/${post[1]}/comments/${post[2]}/`};
  }
  if(link.platform==='tiktok'&&['tiktok.com','tiktokez.com'].includes(host)) {
    const video=path.match(/^\/@[\w.]*\/video\/(\d+)$/);
    if(video)return {id:'tiktok:'+video[1],source:'https://www.tiktok.com'+path};
  }
  return null;
}

export const canSaveMedia=link=>!!identity(link);

const mediaMessages={
  thumbnail:'The source only returned a thumbnail.',
  source:'The source didn’t supply a file the bot could save.',
  timeout:'The media source took too long.',
  incomplete:'The video source returned an incomplete or unreadable file.',
  size:'The file exceeds the saved-media size limit.',
  busy:'The bot is busy with other downloads. Try again shortly.',
  full:'The saved-media cache is full.',
  telegram:'Telegram rejected the media attachment.',
  photo_size:'This photo is too large for direct Telegram delivery. Open the saved copy.',
  protected:'The source marked this post as sensitive. The original link is available.',
  caption:'The message is too long for a Telegram media caption.',
};
export const mediaStatusText=status=>mediaMessages[status]??null;

const alternateTikTokSource=source=>source.replace('/@/video/','/@unknown/video/');
export function alternateTikTok(link) {
  const item=link?.platform==='tiktok'&&identity(link);
  return item?fixedFor(alternateTikTokSource(item.source),'tiktok','kk').preview:null;
}

const entities={amp:'&',lt:'<',gt:'>',quot:'"',apos:"'",nbsp:' '};
function decodeContextText(value) {
  return (typeof value==='string'?value.slice(0,2048):'').replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi, (entity,key)=>{
    if(key[0]!=='#')return entities[key.toLowerCase()]??entity;
    const code=key[1].toLowerCase()==='x'?parseInt(key.slice(2),16):Number(key.slice(1));
    return code>0&&code<=0x10ffff&&(code<0xd800||code>0xdfff)?String.fromCodePoint(code):entity;
  });
}

function stripContextTags(value) {
  // These are provider-supplied tags. A sender's message is formatted separately.
  return (value??'').replace(/(?<![\p{L}\p{M}\p{N}_/#?=&])#[\p{L}_][\p{L}\p{M}\p{N}_]*/gu,'')
    .replace(/[\u0000-\u001f\u007f\s]+/g,' ')
    .replace(/^[\s·|•]+|[\s·|•]+$/g,'');
}

function shortContextText(value,limit) {
  if(limit<=0)return '';
  if(value.length<=limit)return value;
  const excerpt=value.slice(0,limit-1).replace(/[\ud800-\udbff]$/,'');
  const boundary=excerpt.lastIndexOf(' ');
  const text=boundary>=Math.floor(limit*0.75)?excerpt.slice(0,boundary):excerpt.trimEnd();
  return text.replace(/[…\s]+$/g,'')+'…';
}

function tidyContext(title,description) {
  title=stripContextTags(title);
  description=stripContextTags(description);
  // RedditEZ repeats its community heading and author before the actual post text.
  if(/^(?:r\/)?[\w-]+ \(@r\/[\w-]+\)$/i.test(title))title='';
  description=description.replace(/^Posted in r\/[\w-]+ by u\/\S+\s+[·•]\s*/i,'');
  const compare=value=>value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').trim();
  const titleKey=compare(title),descriptionKey=compare(description);
  if(titleKey&&descriptionKey) {
    if(titleKey===descriptionKey||titleKey.startsWith(descriptionKey+' '))description='';
    else if(descriptionKey.startsWith(titleKey+' ')){title=description;description='';}
  }
  if(!title){title=description;description='';}
  title=shortContextText(title,MAX_CONTEXT_LENGTH);
  const remaining=MAX_CONTEXT_LENGTH-title.length-1;
  return {title,description:remaining>=16?shortContextText(description,remaining):''};
}

function mediaContext(values) {
  return tidyContext(decodeContextText(values['og:title']||values['twitter:title']),
    decodeContextText(values['og:description']||values['twitter:description']));
}

function encodeContext(context) {
  const bytes=new TextEncoder().encode(JSON.stringify(context));
  return btoa(String.fromCharCode(...bytes));
}

function decodeContext(encoded) {
  try {
    const {title,description}=JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(encoded),c=>c.charCodeAt(0))));
    if(typeof title==='string'&&typeof description==='string')return tidyContext(title,description);
  } catch {}
  return null;
}

export function savedMediaCaption(saved,html,textLength) {
  const available=Math.max(0,1024-textLength-2);
  if(available<16)return html;
  const {title,description}=tidyContext(saved?.context?.title,saved?.context?.description);
  const context=shortContextText([title,description].filter(Boolean).join('\n'),available);
  return context?escapeHTML(context)+'\n\n'+html:html;
}

function mediaUrl(raw,base) {
  return new URL(raw.replaceAll('&amp;','&').replace(/&#(?:38|x26);/gi,'&'),base);
}

function approvedMedia(raw,base) {
  const u=mediaUrl(raw,base);
  if(u.protocol!=='https:'||u.username||u.password||u.port)return null;
  if(isTikTokVideoHost(u.hostname))return /^\/[\w/-]+\/video\/tos\/[\w/-]+\/$/.test(u.pathname)?u:null;
  return Object.hasOwn(mediaPaths,u.hostname)&&mediaPaths[u.hostname].test(u.pathname)?u:null;
}

function redditTrackId(value,pattern) {
  const u=new URL(value);
  return u.origin==='https://v.redd.it'&&!u.username&&!u.password&&!u.search&&!u.hash?
    u.pathname.match(pattern)?.[1]:null;
}

async function redditVideo(raw,base,get) {
  const relay=mediaUrl(raw,base);
  if(relay.origin!=='https://vxreddit.com'||relay.username||relay.password||relay.pathname!=='/redditvideo.mp4'||relay.searchParams.size!==2)return null;
  const video=relay.searchParams.get('video_url'),audio=relay.searchParams.get('audio_url');
  if(!video||!audio)return null;
  const id=redditTrackId(video,/^\/([a-z0-9]+)\/(?:CMAF|HLS)_\d+(?:_v\d+)?\.m3u8$/i);
  if(!id||redditTrackId(audio,/^\/([a-z0-9]+)\/(?:CMAF|HLS)_AUDIO_\d+(?:_K)?(?:_v\d+)?\.m3u8$/i)!==id)return null;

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

// EmbedEZ sometimes inlines its global stylesheet before the Open Graph tags.
// Skip only that recognised block and keep at most 32 KiB of metadata.
async function redditEzHead(stream) {
  if(!stream)return '';
  const reader=stream.getReader({mode:'byob'}),decoder=new TextDecoder();
  const limit=32768;
  let text='',total=0,until=limit,style=false;
  try {
    while(total<until) {
      const {done,value}=await reader.read(new Uint8Array(Math.min(16384,until-total)));
      if(done)break;
      total+=value.length;
      text+=decoder.decode(value,{stream:true});
      if(until===limit&&EMBEDEZ_STYLE.test(text.slice(0,1024))) {
        style=true;
        until=256*1024;
      }
      if(style) {
        const end=text.indexOf('</style>');
        // A closing tag can straddle two network reads.
        if(end<0){text=text.slice(-7);continue;}
        text=text.slice(end+8);
        style=false;
        until=Math.min(until,total+limit-new TextEncoder().encode(text).length);
      }
      const head=text.indexOf('</head>');
      if(head>=0)return text.slice(0,head);
    }
    return style?'':text;
  } finally {await reader.cancel();reader.releaseLock();}
}

async function embedEzRedditMedia(raw,base,canonical,get,videoExpected) {
  const url=mediaUrl(raw,base);
  if(url.username||url.password||url.hash)return null;
  if(videoExpected&&url.origin==='https://proxy.embedez.com'&&url.pathname==='/render/video.mp4') {
    const video=url.searchParams.get('videoUrl'),audio=url.searchParams.get('audioUrl');
    if(url.searchParams.size!==3||url.searchParams.get('headers')!=='{}'||!video||!audio)return null;
    const id=redditTrackId(video,/^\/([a-z0-9]+)\/(?:CMAF|DASH)_\d+(?:_v\d+)?\.mp4$/i);
    if(!id||redditTrackId(audio,/^\/([a-z0-9]+)\/(?:CMAF|DASH)_AUDIO_\d+(?:_K)?(?:_v\d+)?\.mp4$/i)!==id)return null;
    return get(url.href);
  }
  const search=url.pathname.match(/^\/api\/v2\/redirect\/(search_[a-f0-9]{24})$/)?.[1];
  if(url.origin!=='https://embedez.com'||!search||canonical!=='https://embedez.com/embed/'+search||
    url.searchParams.size!==1||url.searchParams.get('path')!=='content.media.0.source')return null;
  const response=await get(url.href);
  const location=response.headers.get('Location');
  await response.body?.cancel();
  if(![302,307].includes(response.status)||!location)return null;
  if(!videoExpected) {
    if(!/^https:\/\/i\.redd\.it\/[\w-]+\.jpe?g$/i.test(location))return null;
    return get(location);
  }
  const file=new URL(location);
  if(file.origin!=='https://packaged-media.redd.it'||file.username||file.password||file.hash||
    !/^\/[a-z\d]+\/pb\/m2-res_\d+p\.mp4$/i.test(file.pathname))return null;
  return get(file.href);
}

// A provider can send successful headers and then stall, or serve an error
// page as video/mp4. Keep the first provider timer running through startup.
async function videoStart(body,size) {
  if(size<16)return null;
  const length=Math.min(size,16384);
  const reader=body.getReader({mode:'byob'});
  try {
    const {value}=await reader.readAtLeast(length,new Uint8Array(length));
    if(value?.byteLength!==length)return null;
    const box=new DataView(value.buffer,value.byteOffset,value.byteLength);
    const boxSize=box.getUint32(0);
    const type=String.fromCharCode(...value.subarray(4,8));
    if(!['ftyp','moov','mdat','free','wide','skip'].includes(type))return null;
    // MP4 boxes may extend to EOF (0) or have a 64-bit size (1).
    const lengthBytes=boxSize===1?16:8;
    const total=boxSize===1?Number(box.getBigUint64(8)):boxSize||size;
    if(total>size||total<lengthBytes+(type==='ftyp'?8:0))return null;
    return value;
  } finally {reader.releaseLock();}
}

async function checkedFile(response,video,signal) {
  if(!response)return {status:'source'};
  const type=contentType(response),size=Number(response.headers.get('content-length'));
  const acceptable=response.status===200&&response.body&&
    ['','identity'].includes(response.headers.get('content-encoding')??'')&&MEDIA_TYPES.has(type)&&
    (video?type==='video/mp4':type.startsWith('image/'));
  if(!acceptable||!Number.isSafeInteger(size)||size<=0||size>(video?MAX_VIDEO_BYTES:MAX_IMAGE_BYTES)) {
    await response.body?.cancel();
    return {status:acceptable&&size>(video?MAX_VIDEO_BYTES:MAX_IMAGE_BYTES)?'size':'source'};
  }
  const start=video?await videoStart(response.body,size):null;
  if(video&&!start) {
    await response.body.cancel();
    return {status:'incomplete'};
  }
  return {response,type,size,signal,start};
}

async function redditPhoto(response,signal) {
  const file=await checkedFile(response,false,signal);
  if(!file.response)return file;
  if(file.type==='image/jpeg'&&file.size>=3) {
    const reader=response.body.getReader({mode:'byob'});
    try {file.start=(await reader.readAtLeast(3,new Uint8Array(3))).value;}
    finally {reader.releaseLock();}
    if(file.start?.[0]===255&&file.start[1]===216&&file.start[2]===255)return file;
  }
  await response.body.cancel();
  return {status:'source'};
}

function mediaMatch(url,platform,source) {
  const id=new URL(source).pathname.split('/').filter(Boolean).at(-1);
  if(isTikTokVideoHost(url.hostname))return platform==='tiktok';
  if(url.hostname==='embeds.now') {
    if(platform==='instagram')return url.pathname.startsWith('/media/ig/'+id+'/');
    if(platform==='facebook') {
      const fbId=new URL(source).searchParams.get('v')??id;
      return url.pathname.startsWith('/media/mx/facebook-')&&url.pathname.includes('~'+fbId+'~');
    }
    return false;
  }
  return url.hostname!=='tnktok.com'||(platform==='tiktok'&&url.pathname==='/generate/video/'+id+'.mp4');
}

async function tiktokFile(response,target,get) {
  if(![301,302,303,307,308].includes(response.status))return response;
  const location=response.headers.get('Location');
  await response.body?.cancel();
  const url=location&&approvedMedia(location,target);
  return url&&isTikTokVideoHost(url.hostname)?get(url.href):null;
}

async function galleryFile(url,get,signal) {
  let response=await get(url);
  if(new URL(url).hostname==='mbedfx.app'&&[301,302,303,307,308].includes(response.status)) {
    const location=response.headers.get('Location');
    await response.body?.cancel();
    const next=location&&new URL(location,url);
    if(!next||next.protocol!=='https:'||next.username||next.password||next.port||
      !/^scontent-[\w-]+\.cdninstagram\.com$/.test(next.hostname)||
      !/^\/v\/t[\w.\/-]+\.(?:jpe?g|png|webp)$/i.test(next.pathname))return null;
    response=await get(next.href);
  }
  return checkedFile(response,false,signal);
}

async function imageFiles(urls,base,get,signal,slots) {
  const approved=[...new Set(urls.map(raw=>approvedMedia(raw,base)?.href).filter(Boolean))];
  const candidates=approved.slice(0,Math.min(MAX_ALBUM_FILES,slots));
  // At most four requests have bodies open. Leave two Worker connections
  // available for storage and the optional Telegram progress notice.
  const results=await Promise.allSettled(candidates.map(url=>galleryFile(url,get,signal)));
  const files=[];
  let bytes=0;
  for(const result of results) {
    const file=result.status==='fulfilled'?result.value:null;
    if(!file?.response)continue;
    if(bytes+file.size>MAX_IMAGE_BYTES||(approved.length>1&&file.size>MAX_TELEGRAM_PHOTO_BYTES)) {
      await file.response.body.cancel();
      continue;
    }
    files.push(file);
    bytes+=file.size;
  }
  return files;
}

async function instagramPost({source,position},target,get,signal,slots,evidence) {
  const api=new URL('/_api/v1',target);
  api.searchParams.set('url',source);
  const response=await get(api.href);
  if(response.status!==200||contentType(response)!=='application/json') {
    await response.body?.cancel();
    return null;
  }
  const {post}=JSON.parse(new TextDecoder().decode(await readBounded(response.body,32768)));
  const shortcode=new URL(source).pathname.split('/').filter(Boolean).at(-1);
  const canonical=post?.canonical&&new URL(post.canonical);
  if(post?.platform!=='ig'||!canonical||canonical.username||canonical.password||
      !['https://instagram.com','https://www.instagram.com'].includes(canonical.origin))return null;
  const path=canonical.pathname.replace(/\/$/,'');
  const reel=path==='/reel/'+shortcode;
  if(!reel&&path!=='/p/'+shortcode)return null;
  if(post.spoiler||post.sensitive||post.adult)return {status:'protected'};
  if(position) {
    if(reel||!Array.isArray(post.media)||post.media.length<2||position>post.media.length)return null;
    const index=position-1,item=post.media[index];
    if(item?.kind==='video')evidence.video=true;
    if(!item||item.still||item.url!=='https://mbedfx.app/_media/ig%3Ap%3A'+shortcode+'/'+index)return null;
    if(item.kind!=='video'&&(item.kind!=='image'||evidence.video))return null;
    const file=item.kind==='video'?await checkedFile(await get(item.url),true,signal):await galleryFile(item.url,get,signal);
    if(!file?.response)return file;
    const context=tidyContext(decodeContextText(post.title||post.author?.name),decodeContextText(post.text));
    return {files:[file],context};
  }
  // mBedFX can identify a /p/ share as a Reel. Use its single matching
  // clip directly and keep video evidence if only a poster is available.
  const single=Array.isArray(post.media)&&post.media.length===1?post.media[0]:null;
  if(reel||single?.kind==='video') {
    evidence.video=true;
    const clip='https://mbedfx.app/_media/ig%3Ap%3A'+shortcode+'/0';
    if(single?.kind!=='video'||single.still||single.url!==clip)return null;
    const file=await checkedFile(await get(clip),true,signal);
    if(!file.response)return file;
    const context=tidyContext(decodeContextText(post.title||post.author?.name),decodeContextText(post.text));
    return {files:[file],context};
  }
  if(evidence.video||!Array.isArray(post.media))return null;
  // Keep the original order, and never treat a video poster as a gallery photo.
  const images=post.media.slice(0,MAX_ALBUM_FILES).filter((item,index)=>{
    if(item?.kind!=='image'||item.still||typeof item.url!=='string')return false;
    const url=approvedMedia(item.url,target);
    return url?.hostname==='mbedfx.app'&&decodeURIComponent(url.pathname)==='/_media/ig:p:'+shortcode+'/'+index;
  });
  if(!images.length)return null;
  const files=await imageFiles(images.map(item=>item.url),target,get,signal,slots);
  if(!files.length)return null;
  const context=tidyContext(decodeContextText(post.title),decodeContextText(post.text));
  return {files,context};
}

// Only the matching Embeds.now clip can redirect once to Instagram's media CDN.
// The final response still goes through the same size, MIME and MP4 checks.
async function instagramVideo(response,relay,source,get) {
  const code=new URL(source).pathname.split('/').filter(Boolean).at(-1);
  if(response.status!==302||relay!=='https://embeds.now/media/ig/'+code+'/1.mp4')return response;
  const location=response.headers.get('Location');
  await response.body?.cancel();
  if(!location)return null;
  const target=new URL(location);
  if(target.protocol!=='https:'||target.username||target.password||target.port||target.hash||
      !/^scontent(?:-[a-z0-9-]+)?\.cdninstagram\.com$/.test(target.hostname)||
      !/^\/o1\/v\/t(?:2|16)\/f2\/m\d+\/[\w-]+\.mp4$/.test(target.pathname))return null;
  return get(target.href);
}

async function download(item,platform,provider,net,signal,slots,evidence,hasRoom) {
  const {source,position}=item;
  const redditFallback=platform==='reddit'&&provider==='ez';
  // Use the canonical landing URL from RedditEZ to leave time for the video fetch.
  const target=redditFallback?'https://embedez.com/download?q=https://reddit.com'+new URL(source).pathname:
    fixedFor(platform==='tiktok'&&provider==='kk'?alternateTikTokSource(source):source,platform,provider).preview;
  const get=url=>net(url,{redirect:'manual',signal,
    headers:{'User-Agent':'KkInstafix/3.0 (+https://github.com/hmm-lab/KkInstafix)','Accept-Encoding':'identity'}});
  if(platform==='instagram'&&provider==='mbed'&&/\/p\//.test(new URL(source).pathname)) {
    const post=await instagramPost(item,target,get,signal,slots,evidence);
    if(post)return post;
    // Neither a card nor a backup provider can verify a particular slide.
    if(position)return {status:'source'};
    if(signal.aborted)return {status:'timeout'};
  }
  let card=await get(target);
  if(platform==='tiktok'&&provider==='kk') {
    card=await tiktokFile(card,target,get);
    const video=await checkedFile(card,true,signal);
    return video.response?{files:[video],context:{title:'',description:''}}:video;
  }
  if(card.status!==200||contentType(card)!=='text/html') {
    await card.body?.cancel();
    return {status:'source'};
  }
  const body=redditFallback?await redditEzHead(card.body):(await prefix(card.body,32768)).body;
  const gallery=[];
  const values=openGraph(body,platform==='reddit'?gallery:undefined);
  const video=values['og:video:secure_url']||values['og:video:url']||values['og:video']||values['twitter:player:stream'];
  // A video card can have only a poster while its render is unavailable.
  // Keep that evidence for the alternate source and subsequent retries.
  if(platform==='reddit'&&((values['twitter:card']==='player'&&values['twitter:player'])||
      /^video(?:\.|$)/i.test(values['og:type']??'')||
      /^video\//i.test(values['og:video:type']??''))) {
    evidence.video=true;
  }
  const requireVideo=expectsVideo(platform,source)||evidence.video;
  const image=values['og:image:secure_url']||values['og:image:url']||values['og:image']||values['twitter:image'];
  if(requireVideo&&!video&&image)return {status:'thumbnail'};
  if(!usableMetadata(body,'text/html',requireVideo,values)||!(video||image))return {status:'source'};
  // Ordinary post URLs can contain videos too. Remember that through a failed
  // transfer so another provider or a manual retry cannot substitute a poster.
  if(video)evidence.video=true;
  const context=mediaContext(values);
  if(platform==='reddit'&&provider==='embeds') {
    // Both the canonical post and the exact MP4 path must identify the
    // requested post. Never follow a redirect or save the card's poster.
    const id=values['og:url']?.match(/^https:\/\/www\.reddit\.com\/r\/\w+\/comments\/([a-z0-9]+)\/(?:[\w%-]+\/)?$/)?.[1];
    const clip='https://embeds.now/media/mx/reddit-'+id+'-0.mp4';
    if(!id||'reddit:'+id!==item.id||video!==clip||values['og:video:type']!=='video/mp4'||
        (values['og:video']&&values['og:video']!==clip)||!hasRoom(1))return {status:'source'};
    const file=await checkedFile(await get(clip),true,signal);
    return file.response?{files:[file],context}:file;
  }
  if(platform==='instagram'&&provider==='fx') {
    // Only this provider may supply its own exact, unmodified MP4 for this post.
    // Never follow a redirect or make the host available to other sources.
    const shortcode=new URL(source).pathname.split('/').filter(Boolean).at(-1);
    const clip='https://fxinstagram.com/video/'+shortcode+'.mp4';
    if(video!==clip)return {status:'source'};
    const file=await checkedFile(await get(clip),true,signal);
    return file.response?{files:[file],context}:file;
  }
  if(redditFallback&&!video) {
    // Only a single original is eligible. A gallery cover and a poster also use og:image.
    if(!hasRoom(2)||gallery.length!==1||image!==gallery[0]||values['og:site_name']!=='EmbedEZ • 1 - 1 of 1'||
        values['twitter:card']!=='summary_large_image'||values['twitter:player'])return {status:'source'};
    const response=await embedEzRedditMedia(image,target,values['og:url'],get,false);
    const file=await redditPhoto(response,signal);
    return file.response?{files:[file],context}:file;
  }
  if(!video&&gallery.length>1) {
    const files=await imageFiles(gallery,target,get,signal,slots);
    return files.length?{files,context}:{status:'source'};
  }
  const raw=video||image;
  const url=approvedMedia(raw,target);
  let media;
  if(redditFallback&&video)media=await embedEzRedditMedia(raw,target,values['og:url'],get,true);
  else if(platform==='reddit'&&video)media=await redditVideo(raw,target,get);
  else if(url&&mediaMatch(url,platform,source)) {
    media=await get(url.href);
    if(platform==='instagram'&&provider==='embeds'&&video&&hasRoom(1)) {
      media=await instagramVideo(media,url.href,source,get);
    }
    if(platform==='tiktok')media=await tiktokFile(media,url.href,get);
  }
  const file=await checkedFile(media,!!video,signal);
  return file.response?{files:[file],context}:file;
}

async function acquire(item,platform,net,slots,fallback,evidence,budget,backupAvailable) {
  const {source,position}=item;
  const started=Date.now();
  const timeout=platform==='reddit'?REDDIT_DOWNLOAD_TIMEOUT_MS:DOWNLOAD_TIMEOUT_MS;
  const deadline=AbortSignal.timeout(timeout);
  const redditRetry=platform==='reddit'&&evidence.video;
  const hasRoom=count=>!budget||budget.limits.fetches-budget.fetches>=DELIVERY_RESERVE+count;
  if(position&&!hasRoom(3))return {status:'source'};
  let providers=position?['mbed']:fallback?sources[platform]:sources[platform].slice(0,1);
  let status='source';
  for(let index=0;index<providers.length;index++) {
    const first=index===0&&providers.length>1;
    let startupMs=first?(platform==='reddit'?REDDIT_FIRST_SOURCE_TIMEOUT_MS:14000):0;
    if((platform==='instagram'||platform==='reddit')&&index>0) {
      const backup=platform==='reddit'?'embeds':'fx';
      const video=status!=='size'&&(evidence.video||expectsVideo(platform,source));
      // Keep RedditEZ second on new posts. On a video retry, give the
      // direct file a chance first and leave at least half the time for EZ.
      if(index===1&&video&&(platform==='instagram'||redditRetry)&&hasRoom(5)&&await backupAvailable(backup)) {
        providers=[providers[0],backup,providers[1]];
        const remaining=timeout-(Date.now()-started);
        startupMs=Math.min(BACKUP_START_MS,Math.max(1,Math.floor(remaining/2)));
      } else if(providers[index]===backup&&(!video||!hasRoom(2)||!await backupAvailable(backup)))break;
      if(deadline.aborted)break;
    }
    const early=new AbortController();
    const timer=startupMs?setTimeout(()=>early.abort(),startupMs):null;
    const abort=startupMs?AbortSignal.any([deadline,early.signal]):deadline;
    try {
      const result=await download(item,platform,providers[index],net,abort,slots,evidence,hasRoom);
      if(result.files||result.status==='protected')return result;
      if(result.status!=='source')status=result.status;
    } catch {
      if(abort.aborted&&status==='source')status='timeout';
    } finally {if(timer!==null)clearTimeout(timer);}
    if(deadline.aborted)break;
  }
  return {status:deadline.aborted&&status==='source'?'timeout':status};
}

async function signingKey(secret) {
  return crypto.subtle.importKey('raw',new TextEncoder().encode(secret),{name:'HMAC',hash:'SHA-256'},false,['sign','verify']);
}
const message=(key,expires)=>new TextEncoder().encode(`kkinstafix-saved-media-v1:${key}:${expires}`);
const notFound=()=>new Response('This saved copy is unavailable. In Telegram, reply to the bot’s post with /repair or share the original link again.',{status:404,headers:{'Cache-Control':'no-store','Referrer-Policy':'no-referrer'}});

function cacheSummary(listing) {
  const bytes=listing.objects.reduce((sum,file)=>sum+file.size,0);
  return {files:listing.objects.length,bytes,truncated:listing.truncated,
    full:listing.truncated||listing.objects.length>=MAX_FILES||bytes>=MAX_STORAGE_BYTES};
}
export async function savedMediaStatus(media,store) {
  if(!media)return '';
  try {
    let summary=await store.cache?.get('saved-media','usage');
    if(!summary) {
      summary=cacheSummary(await media.bucket.list({limit:MAX_FILES}));
      await store.cache?.put('saved-media','usage',summary,300);
    }
    return '\n\n<b>Saved media</b>\n'+(summary.truncated?'At least ':'')+summary.files+'/'+MAX_FILES+
      ' files · '+Math.round(summary.bytes/1e6)+' MB stored · '+(summary.full?'new saves paused':'new saves available');
  } catch {return '\n\nSaved-media usage is temporarily unavailable.';}
}

async function writeFile(file,writable,signal) {
  if(file.start) {
    const writer=writable.getWriter();
    try {await writer.write(file.start);}
    finally {writer.releaseLock();}
  }
  await file.response.body.pipeTo(writable,{signal});
}

async function saveFile(bucket,key,file,metadata,condition) {
  const {readable,writable}=new FixedLengthStream(file.size);
  const pipe=new AbortController();
  try {
    const [object]=await Promise.all([
      bucket.put(key,readable,{onlyIf:condition,httpMetadata:{contentType:file.type},customMetadata:metadata}),
      writeFile(file,writable,AbortSignal.any([file.signal,pipe.signal])),
    ]);
    return object;
  } finally {pipe.abort();}
}

function albumKeys(object) {
  return (object?.customMetadata?.album??'').split(',').filter(key=>/^daily\/[a-f0-9]{64}$/.test(key)).slice(0,MAX_ALBUM_FILES-1);
}

// Only an explicit Telegram URL rejection needs the album bodies. Read the
// current manifest from R2 and require the same ordered, unexpired photos.
export async function openSavedAlbum(saved,openFile,deadline) {
  const until=Math.min(deadline,saved.expires*1000);
  if(!(until>Date.now())||!Array.isArray(saved.album)||saved.album.length<2||saved.album.length>MAX_ALBUM_FILES||
      saved.album[0]!==saved.url)return null;
  const read=async key=>{try{return await openFile(key);}catch{return null;}};
  const root=await read(saved.key);
  const files=[root];
  let ready=false;
  try {
    if(!root?.body||root.size!==saved.size||root.httpMetadata?.contentType!==saved.type||
        root.customMetadata?.expires!==String(saved.expires))return null;
    const keys=[saved.key,...albumKeys(root)],origin=new URL(saved.url).origin;
    if(keys.length!==saved.album.length||new Set(keys).size!==keys.length||
        !keys.every((key,i)=>saved.album[i].startsWith(origin+'/saved/'+key+'/'+saved.expires+'/')))return null;
    files.push(...await Promise.all(keys.slice(1).map(read)));
    let bytes=0;
    for(const file of files) {
      const type=file?.httpMetadata?.contentType;
      if(!file?.body||file.customMetadata?.expires!==String(saved.expires)||
          !MEDIA_TYPES.has(type)||!type.startsWith('image/')||!Number.isSafeInteger(file.size)||
          file.size<=0||file.size>MAX_TELEGRAM_PHOTO_BYTES)return null;
      bytes+=file.size;
    }
    if(bytes>MAX_IMAGE_BYTES||Date.now()>=until)return null;
    ready=true;
    return files;
  } finally {
    if(!ready)await Promise.allSettled(files.map(file=>file?.body?.cancel()));
  }
}

async function signedUrl(media,key,expires,cryptoKey) {
  const signature=hex(await crypto.subtle.sign('HMAC',cryptoKey,message(key,expires)));
  return new URL('/saved/'+key+'/'+expires+'/'+signature,media.origin).href;
}

export async function preferSavedMedia(link,ctx,store,net,{save=false,fallback=true,onDownload,health}={}) {
  if(!link)return false;
  delete link.savedMedia;
  if(save) {
    delete link.mediaStatus;
    delete link.mediaRetryAt;
  }
  if(!ctx.media)return false;
  const unavailable=status=>{if(save)link.mediaStatus=status;return false;};
  try {
    const item=identity(link);
    if(!item)return false;
    const {id}=item;
    const cached=ctx.media.bucket,key=KEY_PREFIX+await hash(id),now=clock();
    let object=await cached.head(key);
    const expired=object&&Number(object.customMetadata?.expires)<=now;
    if((!object||expired)&&save) {
      if(!await store.claimRecent('saved-media-active',0,'global',60,now))return unavailable('busy');
      try {
        const delay=await store.reserveMediaAttempt(now);
        if(delay) {
          link.mediaRetryAt=now+delay;
          return unavailable('busy');
        }
        const listing=await cached.list({limit:MAX_FILES});
        const summary=cacheSummary(listing);
        if(listing.truncated||(summary.full&&!expired)) {
          await store.cache?.put('saved-media','usage',summary,300);
          return unavailable('full');
        }
        const slots=MAX_FILES-listing.objects.length+(expired?1:0);
        await onDownload?.();
        const evidence={video:!!link.videoExpected};
        // Reuse the health snapshot on normal posts and load it at most once on retry.
        const backupAvailable=async provider=>{
          if(health===undefined) {
            try {health=await store.health();}
            catch {health=null;}
          }
          return !!health&&!quarantined(health[link.platform]?.[provider]);
        };
        const media=await acquire(item,link.platform,net,slots,fallback,evidence,ctx.budget,backupAvailable);
        if(evidence.video)link.videoExpected=true;
        if(!media.files)return unavailable(media.status);
        const expires=now+RETENTION;
        const metadata={expires:String(expires),context:encodeContext(media.context)};
        const children=[];
        try {
          const bytes=media.files.reduce((sum,file)=>sum+file.size,0);
          if(summary.bytes+bytes-(expired?object.size:0)>MAX_STORAGE_BYTES)return unavailable('full');
          for(const [index,file] of media.files.slice(1).entries()) {
            const child=KEY_PREFIX+await hash(id+':'+expires+':'+index);
            if(!await saveFile(cached,child,file,metadata,{etagDoesNotMatch:'*'}))return unavailable('source');
            children.push(child);
          }
          const condition=expired?{etagMatches:object.etag}:{etagDoesNotMatch:'*'};
          object=await saveFile(cached,key,media.files[0],{...metadata,album:children.join(',')},condition);
        } finally {
          await Promise.allSettled(media.files.filter(file=>!file.response.body.locked).map(file=>file.response.body.cancel()));
          if(media.files.length)await store.cache?.remove('saved-media','usage');
        }
      } finally {
        await store.releaseRecent('saved-media-active',0,'global',now).catch(()=>{});
      }
    }
    const expires=Number(object?.customMetadata?.expires);
    if(!Number.isSafeInteger(expires)||expires<=now||!MEDIA_TYPES.has(object?.httpMetadata?.contentType))return unavailable('source');
    if(link.videoExpected&&object.httpMetadata.contentType!=='video/mp4')return unavailable('thumbnail');
    const cryptoKey=await signingKey(ctx.media.secret);
    const url=await signedUrl(ctx.media,key,expires,cryptoKey);
    const children=albumKeys(object);
    const album=children.length?[url,...await Promise.all(children.map(child=>signedUrl(ctx.media,child,expires,cryptoKey)))]:undefined;
    link.savedMedia={key,url,expires,type:object.httpMetadata.contentType,size:object.size,
      context:decodeContext(object.customMetadata.context),...(album?{album}:{})};
    delete link.mediaStatus;
    return true;
  } catch {
    return unavailable('source');
  }
}

// Let R2 clamp the requested end or suffix to the current object. This keeps
// normal playback to one read even after the same post has been saved again.
function byteRange(value) {
  const match=value.match(/^bytes=(\d*)-(\d*)$/i);
  if(!match)return null;
  const [,first,last]=match;
  if(!first) {
    const suffix=Math.min(Number(last),MAX_VIDEO_BYTES);
    return suffix>0?{suffix}:null;
  }
  const offset=Number(first);
  if(offset>=MAX_VIDEO_BYTES)return null;
  if(!last)return {offset};
  const end=Math.min(Number(last),MAX_VIDEO_BYTES-1);
  return end>=offset?{offset,length:end-offset+1}:null;
}

async function readRange(bucket,key,value) {
  const range=byteRange(value);
  if(range) {
    try {return await bucket.get(key,{range});}
    catch(error) {
      // R2 throws 10039 for a start beyond the file. Other storage errors
      // must not be presented as a bad client request.
      if(!/\b10039\b/.test(String(error?.code??error?.message)))throw error;
    }
  }
  // Only an invalid range needs a fresh size lookup. The caller checks the
  // signed expiry against this metadata before returning a 416.
  return bucket.head(key);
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
    const cryptoKey=await signingKey(env.CONFIG_KEY);
    if(!await crypto.subtle.verify('HMAC',cryptoKey,bytes,message(key,expires)))return notFound();
    const bucket=env.MEDIA_BUCKET,head=request.method==='HEAD'||!file;
    const range=head?null:request.headers.get('Range');
    const ifRange=request.headers.get('If-Range');
    let object,partial;
    if(range!==null) {
      object=await readRange(bucket,key,range);
      // If the file changed, restart instead of joining bytes from two copies.
      if(ifRange!==null&&object?.customMetadata?.expires===expires&&ifRange!==object.httpEtag) {
        await object.body?.cancel();
        object=await bucket.get(key);
      } else partial=object?.range;
    } else object=head?await bucket.head(key):await bucket.get(key);
    const type=object?.httpMetadata?.contentType;
    if(object?.customMetadata?.expires!==expires||!MEDIA_TYPES.has(type)) {
      await object?.body?.cancel();
      return notFound();
    }
    if(!head&&!object.body)return new Response(null,{status:416,headers:{
      'Cache-Control':'no-store','Referrer-Policy':'no-referrer','Content-Range':`bytes */${object.size}`}});
    const headers={'Cache-Control':`public, max-age=${Math.min(300,seconds)}`,'Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff'};
    if(!file) {
      const media=new URL(url.pathname+'/file',env.WEBHOOK_URL).href;
      const album=request.method==='GET'?await Promise.all(albumKeys(object).map(async child=>
        await signedUrl({origin:env.WEBHOOK_URL},child,expires,cryptoKey)+'/file')):[];
      return savedPage({head:request.method==='HEAD',headers,media,album,video:type==='video/mp4',expires,
        context:decodeContext(object.customMetadata.context)});
    }
    headers.ETag=object.httpEtag;
    if(partial)headers['Content-Range']=`bytes ${partial.offset}-${partial.offset+partial.length-1}/${object.size}`;
    if(url.searchParams.get('download')==='1') {
      const extension=type==='video/mp4'?'mp4':type==='image/jpeg'?'jpg':type.slice(type.indexOf('/')+1);
      headers['Content-Disposition']=`attachment; filename="KkInstafix-${key.slice(-16)}.${extension}"`;
    }
    return new Response(head?null:object.body,{status:partial?206:200,headers:{...headers,'Content-Type':type,'Accept-Ranges':'bytes','Content-Length':String(partial?partial.length:object.size)}});
  } catch {return notFound();}
}
