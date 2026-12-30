import {PROVIDERS} from './config.js';
import {applyProvider,providerPostPath} from './links.js';

export const COOLDOWN_SECONDS=6*3600;
export const FAILURE_THRESHOLD=3;
export const PROBE_BATCH_SIZE=4;
// Only public, curated examples. Never probe posts from user messages.
export const CONTENT_SAMPLES={
  instagram:['https://instagram.com/reel/C6bfaFzIqqR/','https://instagram.com/p/DKMv_h9o_Oj/?img_index=2'],
  youtube:['https://www.youtube.com/watch?v=dQw4w9WgXcQ','https://www.youtube.com/watch?v=CpJSgoOD1-Y'],
  twitter:['https://twitter.com/jack/status/20','https://twitter.com/BarackObama/status/266031293945503744'],
  tiktok:['https://www.tiktok.com/@mxmtoon/video/7354154112285527339','https://www.tiktok.com/@legendaryjay_/video/7340835370520759595'],
  bluesky:['https://bsky.app/profile/bsky.app/post/3n22yg6lg2k2f','https://bsky.app/profile/damjef.bsky.social/post/3mzsgbnati22w'],
};
// These are observation-only samples; landing/profile pages cannot justify a quarantine.
export const OBSERVATION_SAMPLES={
  furtrack:'https://furtrack.com/p/826598',
  reddit:'https://www.reddit.com/r/PublicFreakout/comments/fcim8n/',
  facebook:'https://facebook.com/reel/1134423309335584/',threads:'https://threads.com/@zuck/post/DTa3-B1EbTp',
  piviv:'https://pixiv.net/en',tumblr:'https://tumblr.com/staff',bilibili:'https://bilibili.com/video/BV1xx411c7mD',
  snapchat:'https://snapchat.com/add/team.snapchat',spotify:'https://open.spotify.com/track/4PTG3Z6ehGkBFwjybzWkR8',
  twitch:'https://twitch.tv/nasa',ifunny:'https://ifunny.co/',furaffinity:'https://furaffinity.net/user/fender/',
  deviantart:'https://deviantart.com/team',dribbble:'https://dribbble.com/dribbble',kick:'https://kick.com/xqc',
  weibo:'https://weibo.com/rmrb',xiaohongshu:'https://xhslink.com/',pinterest:'https://pinterest.com/',
};
export {quarantined,pickHealthy,eligibleAlternatives,healthLabel} from './provider-policy.js';
const videoType = /^video\//i;
const mediaType = /^(video|image|audio)\//i;
const tiktokVideoHosts=new Set(['v16m.tiktokcdn-us.com','v16m-default.tiktokcdn-us.com','v19.tiktokcdn-us.com']);
export const isTikTokVideoHost=host=>tiktokVideoHosts.has(host);
const redirectHosts = new Map([
  ['zzinstagram.com', 'hhinstagram.com'],
  ['xeezz.com', 'embedez.com'],
  ['tiktokez.com', 'embedez.com'],
  ['redditez.com', 'embedez.com'],
]);

export function expectsVideo(platform, raw) {
  const url = new URL(raw),path = providerPostPath(url,PROVIDERS[platform]);
  return (platform === 'instagram' && /^\/(?:[^/]+\/)?(?:reels?|tv)\/[^/]+/i.test(path)) ||
    (platform === 'facebook' && (/^\/(?:[^/]+\/)?(?:reels?|videos)\/[^/]+|^\/share\/[rv]\/[^/]+/i.test(path) ||
      (/^\/watch\/?$/i.test(path) && !!url.searchParams.get('v')))) ||
    (platform === 'tiktok' && /^\/@[^/]*\/video\/\d+(?:\/|$)/i.test(path));
}

export async function prefix(stream,limit=8192) {
  if(!stream)return {body:'',truncated:false};
  const reader=stream.getReader(),parts=[];let size=0;
  try {while(size<limit){const {done,value}=await reader.read();if(done)break;const part=value.subarray(0,limit-size);parts.push(part);size+=part.length;}
    if(size>=limit)await reader.cancel();}
  finally{reader.releaseLock();}
  const data=new Uint8Array(size);let at=0;for(const p of parts){data.set(p,at);at+=p.length;}
  return {body:new TextDecoder().decode(data),truncated:size>=limit};
}
export function openGraph(body, images) {
  const values=Object.create(null);
  for(const tag of body.match(/<meta\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi)??[]) {
    const attrs=Object.create(null);
    for (const [,name,doubleQuoted,singleQuoted,unquoted] of tag.matchAll(/\s([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g)) {
      attrs[name.toLowerCase()] = doubleQuoted ?? singleQuoted ?? unquoted;
    }
    const key=(attrs.property||attrs.name||'').toLowerCase();
    const value=attrs.content?.trim();
    if (!value) continue;
    values[key] = value;
    if (images && key==='og:image' && images.length<4) images.push(value);
  }
  return values;
}
export function usableMetadata(body,type='text/html',requireVideo=false,values) {
  if(mediaType.test(type))return !requireVideo||videoType.test(type);
  values??=openGraph(body);
  const title=(values['og:title']||values['twitter:title']||'').trim().replace(/&#(?:0*39|x0*27);|&apos;|’/gi,"'");
  const description=(values['og:description']||values['twitter:description']||'').replace(/&#(?:0*39|x0*27);|&apos;|’/gi, "'");
  const video=values['og:video']||values['og:video:url']||values['og:video:secure_url']||values['twitter:player:stream'];
  if(/^(?:fxinstagram|embed fixer|embed fixes|embedez)$/i.test(title)&&!video)return false;
  if(/^couldn't load this post\s*\|\s*embedez$/i.test(title))return false;
  if(/^(?:fix instagram embeds|furtrack)$/i.test(title)&&/^post not found\b/i.test(description))return false;
  if (/^embeds\.now$/i.test(title)&&/^(?:sorry, this link couldn't be loaded|this doesn't exist anymore, is private)\b/i.test(description)) return false;
  if (/^instagramfix$/i.test(title)&&/^sorry, this post couldn't be loaded\b/i.test(description)) return false;
  if (/^facebook post$/i.test(title)&&/^open this public post on facebook\.$/i.test(description)) return false;
  if (/^(?:fxtwitter|fixupx)$/i.test(title)&&/^sorry, that post doesn.t exist/i.test(description))return false;
  if (/^vxreddit$/i.test(title)&&/^failed to get data from reddit\b/i.test(description))return false;
  if(/^unknown$/i.test(title)&&/purpose of EmbedEZ/i.test(description))return false;
  if(/log\s*in|sign\s*up|not found|unavailable|access denied|something went wrong|^notice$|^embed failed$|^failed to get post\b|^couldn.t load this (?:instagram|facebook) post\b/i.test(title))return false;
  return !!(video||(!requireVideo&&title&&(values['og:image']||values['og:image:url']||
    values['og:image:secure_url']||values['twitter:image']||description)));
}
export async function probeURL(url,net=fetch,requireVideo=false) {
  const origin = new URL(url).hostname.replace(/^www\./,'');
  let current=url;
  for(let hop=0;hop<2;hop++) {
    try {
      const response=await net(current,{redirect:'manual',headers:{'User-Agent':'KkInstafix/3.0 (+https://github.com/hmm-lab/KkInstafix)'},signal:AbortSignal.timeout(2500)});
      const status=response.status;
      if(status>=300&&status<400) {
        await response.body?.cancel();
        const location=response.headers.get('location');
        const next=location?new URL(location,current):null;
        const host=next?.hostname.replace(/^www\./,'');
        const knownRedirect = next&&(origin==='kktiktok.com'?isTikTokVideoHost(next.hostname):
          host===redirectHosts.get(origin)&&(host!=='embedez.com'||next.pathname==='/download'));
        if(hop===0&&next?.protocol==='https:'&&!next.port&&!next.username&&!next.password&&
            (host===origin||knownRedirect)){current=next.href;continue;}
        return {status,kind:'uncertain',evidence:'redirect_needs_review'};
      }
      if([401,403,429].includes(status)){await response.body?.cancel();return {status,kind:'uncertain',evidence:'access_blocked_or_limited'};}
      if(status!==200){await response.body?.cancel();return {status,kind:'failure',evidence:'http_error'};}
      const type=response.headers.get('Content-Type')??'';
      if(mediaType.test(type)){
        await response.body?.cancel();
        return !requireVideo||videoType.test(type)?{status,kind:'success',evidence:'content_metadata'}:
          {status,kind:'failure',evidence:'no_video_metadata'};
      }
      if(origin==='kktiktok.com'&&hop>0){
        await response.body?.cancel();
        return {status,kind:'failure',evidence:'no_usable_metadata'};
      }
      const {body,truncated}=await prefix(response.body);
      return usableMetadata(body,type,requireVideo)?{status,kind:'success',evidence:'content_metadata'}:
        truncated?{status,kind:'uncertain',evidence:'metadata_prefix_truncated'}:
          {status,kind:'failure',evidence:requireVideo?'no_video_metadata':'no_usable_metadata'};
    }catch{return {status:null,kind:'uncertain',evidence:'network_or_timeout'};}
  }
  return {status:null,kind:'uncertain',evidence:'redirect_needs_review'};
}
export const probePlan=()=>Object.entries(PROVIDERS).flatMap(([platform,cfg])=>Object.keys(cfg.options)
  .filter(key=>key!=='native'&&!Object.hasOwn(cfg.noauth_embed??{},key)).map(provider=>({platform,provider})));
export async function runHealthChecks(store,{net=fetch,stamp=Math.floor(Date.now()/1000),batchSize=PROBE_BATCH_SIZE}={}) {
  const plan=probePlan();
  const lease=await store.stmt(`INSERT INTO provider_probe_cursor VALUES(1,?,?) ON CONFLICT(id)
    DO UPDATE SET cursor=provider_probe_cursor.cursor+?,slot=excluded.slot WHERE provider_probe_cursor.slot<excluded.slot RETURNING cursor,slot`,batchSize,Math.floor(stamp/3600),batchSize).first();
  if(!lease)return {checked:0};
  const oldRows=(await store.stmt('SELECT * FROM provider_health').all()).results;
  const scheduled=Array.from({length:Math.min(batchSize,plan.length)},(_,n)=>plan[(lease.cursor-batchSize+n)%plan.length]);
  const recheck=oldRows.filter(row=>row.cooldown_until>stamp-3600&&row.checked_at<=stamp-3*3600 &&
    plan.some(item=>row.platform===item.platform&&row.provider===item.provider))
    .sort((a,b)=>a.cooldown_until-b.cooldown_until||a.checked_at-b.checked_at)[0];
  if(recheck&&scheduled.length>1&&!scheduled.some(item=>item.platform===recheck.platform&&item.provider===recheck.provider)){
    scheduled[scheduled.length-1]=recheck;
    await store.stmt('UPDATE provider_probe_cursor SET cursor=cursor-1 WHERE id=1 AND slot=?',lease.slot).run();
  }
  const statements=[];
  for(const item of scheduled) {
    const cfg=PROVIDERS[item.platform];
    const curated=CONTENT_SAMPLES[item.platform],samples=curated??[OBSERVATION_SAMPLES[item.platform]??'https://'+cfg.domains[0]+'/'];
    const results=[];
    // Only the curated Reddit clip is known to be a video from its post ID.
    const probe=(raw,key)=>probeURL(applyProvider(raw,item.platform,key),net,
      raw===OBSERVATION_SAMPLES.reddit||expectsVideo(item.platform,raw));
    for(const raw of samples)results.push(await probe(raw,item.provider));
    const previous=oldRows.find(r=>r.platform===item.platform&&r.provider===item.provider);
    let failures=previous?.failures??0,cooldown=previous?.cooldown_until??0,lastSuccess=previous?.last_success_at??0;
    let evidence='sample_needs_review';
    if(curated&&results.some(r=>r.kind==='success')){failures=0;cooldown=0;lastSuccess=stamp;evidence='content_metadata';}
    else if(curated&&results.length>=2&&results.every(r=>r.kind==='failure')) {
      const control=Object.keys(cfg.options).find(k=>k!==item.provider&&!Object.hasOwn(cfg.noauth_embed??{},k));
      const controls=[];if(control)for(const raw of samples)controls.push(await probe(raw,control));
      if(controls.length===samples.length&&controls.every(r=>r.kind==='success')) {
        failures=(previous?.checked_at>stamp-48*3600?failures:0)+1;evidence='confirmed_sample_failure';
        if(failures>=FAILURE_THRESHOLD)cooldown=stamp+COOLDOWN_SECONDS;
      }else evidence='control_inconclusive';
    }else if(!curated)evidence=results.some(r=>r.kind==='success')?'observation_only':'sample_needs_review';
    else evidence=results.find(r=>r.kind==='uncertain')?.evidence??'sample_needs_review';
    statements.push(store.stmt('INSERT OR REPLACE INTO provider_health VALUES(?,?,?,?,?,?,?,?)',item.platform,item.provider,failures,cooldown,stamp,lastSuccess,results[0]?.status??null,evidence));
  }
  if(statements.length)await store.db.batch(statements);
  await store.cache?.remove('health','all');
  console.log(JSON.stringify({event:'provider_health_batch',checked:statements.length}));
  return {checked:statements.length};
}
