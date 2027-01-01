import {stripTracking,trim} from './links.js';
import {VERSION} from './version.js';
import {richPreview} from './embeds.js';
import {previewMetadataPath,checkRichPreview} from './instagram-card.js';
import {TelegramError} from './telegram.js';

const HELP='Paste a public link and I’ll reply with a preview and compact official-site link. After Telegram confirms the reply, I remove the original if it contains only supported links. Messages with other text or media stay. Telegram decides whether to show a preview above the link. Age-restricted, private or login-only posts may not have one. Share only links you have permission to share.\n\nThird-party previews are on by default. /embeds explains the services, /embeds off uses native previews. /clean always uses the original site and keeps your post.\n/optout stops automatic replies and external previews here. /optin resumes automatic replies with native previews.\n/privacy · /report · /deleteme';
const REPORT='For a copyright, privacy or removal request, message a group admin privately. Give the message date and a reference to the post. Do not send sensitive material here. This command gives instructions and does not file a report.';
const PRIVATE='Link cleaning is available only in the approved groups. Send /embeds, /optout or /optin inside the group you want to change. Use /privacy, /report or /deleteme here.';
const EMBEDS_INFO='For public posts you are allowed to share, Telegram can request a richer preview from FxInstagram and mBedFX (Instagram), Embeds.now (Facebook Reels and videos, Reddit and TikTok videos) or FxTwitter (X). The service gets the post ID and any selected media position. It may log requests or cache content. Anyone in the group can see the card. For Instagram, Facebook or TikTok share links, the bot may send the cleaned share code to the original site in a header-only request to obtain the post ID. It does not follow the redirect or download the post. For the first eligible Instagram Reel, Facebook video, Reddit post, TikTok video or X post, the bot can request public preview HTML from the selected service and, for an Instagram Reel with no usable video, mBedFX. It reads only bounded metadata, never the media URLs. A reported age or login restriction is not bypassed; only a cover-only card may be used. The bot cannot check whether a post is public. Age-restricted, private or login-only posts may have no preview; open the official link in the original app.';
const POLICY=[
  ['Who runs this bot','KkInstafix is a private link cleaner run for approved Telegram groups. Contact a group admin privately to reach the operator.'],
  ['Automatic replies','In approved groups the bot replies to supported public post links by default. Share only links you are entitled to share. It never downloads, hosts or uploads media.'],
  ['Sender attribution','Automatic replies can show your Telegram username or first name in the group. Tapping the name opens the original post. The bot honours saved attribution opt-outs and does not store your name or include it in preview URLs.'],
  ['Link-only messages','After Telegram confirms an automatic reply containing all the cleaned links, the bot can permanently delete the original link-only message. Messages with other text, unsupported links, captions or media stay in place. If an attempted share-link resolution fails, a checked card has no usable or confirmed preview metadata, a rich preview is rejected, or Telegram explicitly rejects the native preview, the original is kept. An explicit disabled-preview result or mismatched preview URL also preserves the original. The bot keeps no copy for undo. Use /optout before posting to keep your originals, or use /clean for a manual reply.'],
  ['Your choice','Send /optout in a group to stop automatic replies to your posts there and turn external previews off. Send /optin to resume with native previews. These choices do not change the settings of other members or groups. You can still use /clean for an individual reply with a native preview.'],
  ['What is processed','Telegram may deliver ordinary group messages, captions, sender details, chat IDs and replies to a Cloudflare Worker. It checks the group and looks for commands or supported visible links, discarding unrelated updates. For matching posts it uses your Telegram ID to check your preference and message and group IDs to reply. It can read a link from your own message when you reply to it with /clean.'],
  ['Where links go','The bot cleans URLs locally and replies with compact, clickable official-site links in the same group. For the first Instagram, Facebook or TikTok share link in an automatic reply with external previews enabled, it may read one redirect header from the original site without following it. If Telegram rejects the rich preview of a resolved Instagram, Facebook or TikTok share, it can use the direct post URL for the native preview. Telegram may contact the original website to create a preview. External previews are on by default for supported posts in approved groups. Use /embeds off before posting if you prefer the original site. Telegram, the original site and Cloudflare operate under their own privacy policies. Group members may copy or forward a post.'],
  ['External previews',EMBEDS_INFO],
  ['How to control previews','Send /embeds off in an approved group to use native previews for future automatic replies to your posts there. Send /embeds on to re-enable external previews. Only the first link is eligible. The preview services are fxinstagram.com, mbedfx.app, r.embeds.now, tt.embeds.now, fb.embeds.now and fxtwitter.com. The preview URL excludes Telegram names, user and group IDs, captions and tracking codes. Opening a preview may connect you to the service. Changes do not erase existing previews or provider caches.'],
  ['Storage and deletion','New links, names, message bodies and per-user statistics are not added to the bot database. An opt-out stores your Telegram user ID and group ID until you opt back in or delete the preference. An explicit preview preference stores those IDs and either an off marker or the time you enabled previews until you change or delete your preferences. The default does not store a preference. The bot stores approved group IDs for access control, update numbers and delivery states for duplicate prevention, and daily usage totals to manage limits. Hourly cleanup targets delivery records after 24 hours and usage totals after seven days.'],
  ['Earlier versions','Earlier versions saved original posts, user IDs, counts, preferences and media. Cleanup now targets old posts and counts after 24 hours. Old media links have been disabled. Cloudflare removes files on its storage schedule. Cleanup can take longer and database backups may persist for up to seven days on the Free plan.'],
  ['Your controls','Use /deleteme in a private chat with the bot to remove legacy records, opt-outs and external preview choices tied to your Telegram ID. Automatic replies then resume using the current default (external previews for supported posts). Contact a group admin privately to request access, correction, deletion, or to raise an objection. This cannot erase other people’s copies or Telegram chat history. You can also raise a data protection concern with the UK Information Commissioner’s Office.'],
  ['Reports',REPORT],
];

export function privacyPage(request) {
  const page='<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">'+
    '<title>KkInstafix privacy notice</title><style>body{font:1.04rem/1.6 system-ui,sans-serif;max-width:42rem;margin:auto;padding:2rem 1.3rem 4rem;color:#153039}h1,h2{line-height:1.2}h2{font-size:1.22rem;margin:1.8rem 0 .4rem}p{margin:.45rem 0}small{color:#43666b}</style>'+
    '<main><small>KkInstafix · 31 December 2026</small><h1>Privacy and link sharing</h1>'+
    POLICY.map(([title,text])=>'<h2>'+title+'</h2><p>'+text+'</p>').join('')+'</main></html>';
  return new Response(request.method==='HEAD'?null:page,{headers:{
    'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','Referrer-Policy':'no-referrer',
    'X-Content-Type-Options':'nosniff','Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"}});
}

// A fixed secret binding, never populated or expanded by a Telegram command.
export function approvedChats(env) {
  const list=String(env.ALLOWED_CHAT_IDS??'').split(',');
  if(list.length>2||new Set(list).size!==list.length||
     !list.every(id=>/^-[1-9]\d*$/.test(id)&&Number.isSafeInteger(Number(id))))return [];
  return list.map(Number);
}

export function telegramOnly(url,init) {
  const u=new URL(url);
  if(u.origin!=='https://api.telegram.org'||u.username||u.password||u.search||u.hash||
     !/^\/bot\d+:[\w-]+\/(?:sendMessage|deleteMessage|getMe|getChatMember|getWebhookInfo|setWebhook)$/.test(u.pathname)||
     init.method!=='POST')throw new Error('Unsupported request');
  return fetch(u.href,{...init,redirect:'manual'});
}

// Only an exact cleaned Instagram, Facebook or TikTok share path can leave the Worker.
// No authorization, cookies, referrer, query, body, redirects or other hosts.
function instagramShare(link) {
  let u;
  try {u=new URL(link);}catch{return null;}
  if(u.protocol!=='https:'||!['instagram.com','www.instagram.com'].includes(u.hostname)||
      u.username||u.password||u.port||u.search||u.hash||!instagramSharePath.test(u.pathname))return null;
  return 'https://www.instagram.com'+u.pathname;
}

function facebookShare(link) {
  let u;
  try {u=new URL(link);}catch{return null;}
  if(u.protocol!=='https:'||!['facebook.com','www.facebook.com','m.facebook.com'].includes(u.hostname)||
      u.username||u.password||u.port||u.search||u.hash||!facebookSharePath.test(u.pathname))return null;
  return 'https://www.facebook.com'+u.pathname;
}

function tiktokShare(link) {
  let u;
  try {u=new URL(link);}catch{return null;}
  if(u.protocol!=='https:'||u.username||u.password||u.port||u.search||u.hash)return null;
  if(['vm.tiktok.com','vt.tiktok.com'].includes(u.hostname)&&tiktokShortPath.test(u.pathname))
    return 'https://'+u.hostname+u.pathname;
  if(['tiktok.com','www.tiktok.com'].includes(u.hostname)&&tiktokSharePath.test(u.pathname))
    return 'https://www.tiktok.com'+u.pathname;
  return null;
}

export function privacyNetwork(url,init) {
  if(init?.method==='GET'&&previewMetadataPath(url)) {
    return fetch(url,{method:'GET',redirect:'manual',signal:init.signal,
      headers:{'User-Agent':'TelegramBot (like TwitterBot)','Accept':'text/html'}});
  }
  if(init?.method!=='HEAD')return telegramOnly(url,init);
  const share=instagramShare(url)??facebookShare(url)??tiktokShare(url);
  if(!share)throw new Error('Unsupported request');
  return fetch(share,{method:'HEAD',redirect:'manual',signal:init.signal,
    headers:{'User-Agent':'Mozilla/5.0','Accept':'text/html','Cache-Control':'no-cache'}});
}

export async function resolveInstagramShare(link,net) {
  const share=instagramShare(link);
  if(!share)return null;
  try {
    const res=await net(share,{method:'HEAD',redirect:'manual',signal:AbortSignal.timeout(5000)});
    if(![301,302,303,307,308].includes(res.status))return null;
    const location=res.headers.get('Location');
    if(!location||location.length>4096)return null;
    const target=new URL(location,share);
    if(target.protocol!=='https:'||!['instagram.com','www.instagram.com'].includes(target.hostname)||
      target.username||target.password||target.port||instagramSharePath.test(target.pathname))return null;
    const cleaned=officialLink(target.href);
    const rich=cleaned&&richPreview(cleaned);
    if(!rich)return null;
    // Reuse only the validated post path and carousel index. Never forward the
    // raw Location, tracking parameters or author handle as a fallback.
    const post=new URL(rich.url);
    return {...rich,nativeUrl:'https://www.instagram.com'+post.pathname+post.search};
  } catch {return null;}
}

// Resolve one official share header. Only validated numeric Reel or Watch/video
// routes may generate an external card; login pages, other shares and posts stay native.
export async function resolveFacebookShare(link,net) {
  const share=facebookShare(link);
  if(!share)return null;
  try {
    const res=await net(share,{method:'HEAD',redirect:'manual',signal:AbortSignal.timeout(5000)});
    if(![301,302,303,307,308].includes(res.status))return null;
    const location=res.headers.get('Location');
    if(!location||location.length>4096)return null;
    const target=new URL(location,share);
    if(target.protocol!=='https:'||!['facebook.com','www.facebook.com','m.facebook.com'].includes(target.hostname)||
       target.username||target.password||target.port)return null;
    const cleaned=officialLink(target.href);
    const rich=cleaned&&richPreview(cleaned);
    if(!rich)return null;
    const post=new URL(rich.url);
    return {...rich,nativeUrl:'https://www.facebook.com'+post.pathname+post.search};
  } catch {return null;}
}

// Check the public shortener once. A homepage, photo, login page, cross-host
// redirect or another short link is not a verified TikTok video destination.
export async function resolveTikTokShare(link,net) {
  const share=tiktokShare(link);
  if(!share)return null;
  try {
    const res=await net(share,{method:'HEAD',redirect:'manual',signal:AbortSignal.timeout(5000)});
    if(![301,302,303,307,308].includes(res.status))return null;
    const location=res.headers.get('Location');
    if(!location||location.length>4096)return null;
    const target=new URL(location,share);
    if(target.protocol!=='https:'||!['tiktok.com','www.tiktok.com'].includes(target.hostname)||
       target.username||target.password||target.port||!/^\/@[\w.-]+\/video\/\d{15,20}\/?$/.test(target.pathname))return null;
    const cleaned=officialLink(target.href);
    const rich=cleaned&&richPreview(cleaned);
    if(!rich)return null;
    return {...rich,nativeUrl:'https://www.tiktok.com'+target.pathname};
  } catch{return null;}
}

const allowed=new Set(['start','help','about','privacy','report','deleteme','clean','version','status','optout','optin','embeds']);
export function parseCommand(msg,env,username) {
  const body=msg?.text??msg?.caption;
  if(typeof body!=='string'||!Number.isSafeInteger(msg.from?.id)||msg.from.id<=0||msg.from.is_bot||
      msg.sender_chat||msg.via_bot||msg.forward_origin||msg.forward_date||msg.is_automatic_forward||
      msg.forward_from||msg.forward_from_chat||!Number.isSafeInteger(msg.chat?.id))return null;
  const direct=msg.chat.type==='private'&&msg.chat.id===msg.from.id;
  const group=['group','supergroup'].includes(msg.chat.type)&&approvedChats(env).includes(msg.chat.id);
  if(!group&&!direct)return null;
  if(!body.trimStart().startsWith('/')) {
    if(!group)return null;
    const links=automaticLinks(msg,body);
    return links?{name:'automatic',direct:false,links}:null;
  }
  if(typeof msg.text!=='string')return null;
  const match=msg.text.trim().match(/^\/([a-z]+)(?:@([a-z0-9_]+))?(?:\s+([\s\S]*))?$/i);
  if(!match||(match[2]&&username!==undefined&&match[2].toLowerCase()!==username.toLowerCase()))return null;
  const name=match[1].toLowerCase();
  if(name==='releasecheck'&&String(msg.chat.id)===String(env.RELEASE_CHAT_ID))return {name,direct};
  if(!allowed.has(name)||(direct&&name==='clean'))return null;
  return {name,direct,args:match[3]?.trim()??''};
}

// Only defined post routes can generate a preview. Eligible share codes
// can be checked with one HEAD request; no redirect is followed.
const instagramSharePath=/^\/share\/(?:(?:p|reel|reels)\/)?[A-Za-z0-9_-]{5,32}\/?$/;
const facebookSharePath=/^\/share\/(?:(?:r|v|p)\/)?[A-Za-z0-9_-]{5,32}\/?$/;
const tiktokShortPath=/^\/[a-zA-Z0-9]{5,24}\/?$/;
const tiktokSharePath=/^\/t\/[a-zA-Z0-9]{5,24}\/?$/;
const routes=[
  [['facebook.com','m.facebook.com'],facebookSharePath,[]],
  [['instagram.com'],instagramSharePath,[]],
  [['instagram.com'],/^\/(?:[\w.]+\/)?(?:p|reels?|tv)\/[\w-]+\/?$/,['img_index']],
  [['reddit.com','old.reddit.com','new.reddit.com'],/^\/(?:(?:r\/\w+\/)?comments|gallery)\/[a-z\d]+(?:\/[\w%-]+){0,2}\/?$/i,[]],
  [['reddit.com'],/^\/r\/\w+\/s\/[a-zA-Z0-9]{5,24}\/?$/,[]],
  [['redd.it'],/^\/[a-z\d]{5,8}\/?$/i,[]],
  [['youtube.com','m.youtube.com','music.youtube.com'],/^\/(?:watch|(?:shorts|live|embed)\/[\w-]+)\/?$/,['v','t','start','list','index']],
  [['youtu.be'],/^\/[\w-]+\/?$/,['t','start','list','index']],
  [['x.com','twitter.com','mobile.twitter.com'],/^\/(?:\w+|i\/web)\/status\/\d+(?:\/(?:photo|video)\/\d+)?\/?$/,[]],
  [['facebook.com','m.facebook.com','fb.com'],/^\/(?:reel\/\d+|[\w.]+\/(?:videos|posts)\/[\w-]+|watch|photo)\/?$/,['v','fbid']],
  [['tiktok.com'],/^\/@[\w.-]+\/(?:video|photo)\/\d+\/?$/,[]],
  [['vm.tiktok.com','vt.tiktok.com'],tiktokShortPath,[]],
  [['tiktok.com'],tiktokSharePath,[]],
  [['threads.net','threads.com'],/^\/@[\w.]+\/post\/[\w-]+\/?$/,[]],
  [['bsky.app'],/^\/profile\/[\w.:-]+\/post\/[\w-]+\/?$/,[]],
  [['open.spotify.com'],/^\/(?:intl-[a-z]+\/)?(?:episode|show|track|album|playlist|artist)\/[a-zA-Z0-9]+\/?$/,[]],
  [['twitch.tv'],/^\/(?:videos\/\d+|\w+\/clip\/[\w-]+)\/?$/,['t']],
  [['clips.twitch.tv'],/^\/[\w-]+\/?$/,[]],
  [['bilibili.com'],/^\/video\/[\w-]+\/?$/,['p','t']],
  [['pixiv.net'],/^\/(?:en\/)?artworks\/\d+\/?$/,[]],
  [['pinterest.com'],/^\/pin\/\d+\/?$/,[]],
  [['tumblr.com'],/^\/[\w-]+\/\d+(?:\/[\w-]+)?\/?$/,[]],
  [['dribbble.com'],/^\/shots\/[\w-]+\/?$/,[]],
  [['deviantart.com'],/^\/[\w-]+\/art\/[\w-]+\/?$/,[]],
  [['weibo.com'],/^\/\d+\/[\w-]+\/?$/,[]],
  [['kick.com'],/^\/[\w-]+\/(?:videos|clips)\/[\w-]+\/?$/,[]],
];
export function officialLink(raw) {
  if(typeof raw!=='string'||raw.length>2048||/[\s\\<>\u0000-\u001f]/.test(raw))return null;
  let u;
  try {u=new URL(/^https?:\/\//i.test(raw)?raw:'https://'+raw);}catch{return null;}
  if(!['http:','https:'].includes(u.protocol)||u.username||u.password||u.port||/[%]/.test(u.hostname))return null;
  const domain=u.hostname.replace(/^www\./,'');
  if(domain==='instagram.com'&&/^\/share\//i.test(u.pathname)&&!instagramSharePath.test(u.pathname))return null;
  const route=routes.find(([hosts,path])=>hosts.includes(domain)&&path.test(u.pathname));
  if(!route||/%(?:2f|5c|25|3f|23)/i.test(u.pathname))return null;
  const query=new URLSearchParams();
  for(const [key,value] of u.searchParams) {
    if(/^(?:access_token|token|key|auth|password|signature|sig|expires|private|x-amz-.+)$/i.test(key))return null;
    if(!route[2].includes(key))continue;
    if(value.length>80)return null;
    const valid=key==='t'?/^(?:\d{1,8}[hms]?){1,3}$/:key==='list'||(key==='v'&&domain.endsWith('youtube.com'))?/^[\w-]{1,80}$/:/^\d{1,20}$/;
    if(!valid.test(value)||query.has(key)||(['img_index','p'].includes(key)&&!Number(value)))return null;
    query.set(key,value);
  }
  if(/^\/watch\/?$/.test(u.pathname)&&!query.has('v')||/^\/photo\/?$/.test(u.pathname)&&!query.has('fbid'))return null;
  u.protocol='https:';
  u.search=query.toString();
  u.hash=/^#t=\d{1,8}[hms]?(?:\d{1,8}[ms]?){0,2}$/.test(u.hash)&&route[2].includes('t')?u.hash:'';
  return stripTracking(u.href);
}

function protectedSource(source) {
  return source.has_protected_content||source.has_media_spoiler||source.external_reply||
    [...(source.entities??[]),...(source.caption_entities??[])].some(e=>
      ['spoiler','text_link','code','pre','blockquote','expandable_blockquote'].includes(e.type));
}

// Inspect only the current message. Never promote a quoted or hidden destination,
// forward accompanying text, follow redirects or inspect an attached file.
function automaticLinks(msg,body) {
  if(msg.link_preview_options?.is_disabled||msg.quote||protectedSource(msg))return null;
  const entities=msg.entities??msg.caption_entities??[];
  if(entities.some(e=>e.type==='bot_command'))return null;
  const spans=entities.filter(e=>e.type==='url');
  // Telegram indexes entities in UTF-16 code units, as does JS slice.
  const candidates=spans.length?spans.map(e=>body.slice(e.offset,e.offset+e.length)):
    body.split(/\s+/).map(s=>s.replace(/^[([<]+/,'')).filter(s=>/^(?:https?:\/\/|(?:[\w-]+\.)+[a-z]{2,}\/)/i.test(s));
  if(!candidates.length||candidates.length>8)return null;
  const links=[...new Set(candidates.map(s=>officialLink(trim(s)[0])).filter(Boolean))];
  return links.length&&links.join('\n').length<=4096?links:null;
}

// Automatic extraction can ignore surrounding text and unsupported links.
// Deletion needs a separate, exhaustive check of every source character.
const plainFields=new Set(['message_id','message_thread_id','is_topic_message','from','sender_boost_count',
  'sender_tag','date','chat','text','entities','link_preview_options','reply_to_message']);
function linkOnly(msg,links) {
  if(typeof msg?.text!=='string'||Object.keys(msg).some(key=>!plainFields.has(key))||
      msg.link_preview_options?.is_disabled||msg.from?.is_bot)return false;
  const tokens=[...msg.text.matchAll(/\S+/gu)];
  if(!tokens.length||tokens.length>8)return false;
  if(msg.entities?.length) {
    // URL entities use UTF-16 offsets. Reject partial coverage and hidden links.
    if(msg.entities.length!==tokens.length||!tokens.every(([token],i)=>{
      const e=msg.entities[i];
      return e.type==='url'&&e.offset===tokens[i].index&&e.length===token.length;
    }))return false;
  }
  const cleaned=[];
  for(const [token] of tokens) {
    if(trim(token)[0]!==token||/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2060-\u206f]/u.test(token))return false;
    const url=officialLink(token);
    if(!url)return false;
    if(!cleaned.includes(url))cleaned.push(url);
  }
  return cleaned.length===links.length&&cleaned.every((url,i)=>url===links[i]);
}

// The caption stays compact; the full cleaned destination is a Telegram
// text_link, never the third-party preview URL. Use labels from allowlisted hosts.
function senderCredit(from) {
  if(typeof from.username==='string'&&/^[a-zA-Z0-9_]{1,32}$/.test(from.username))return '@'+from.username;
  if(typeof from.first_name!=='string')return '';
  const first=from.first_name.replace(/[\u0000-\u001f\u007f-\u009f\u061c\u200b\u200e\u200f\u202a-\u202e\u2066-\u2069]/g,' ')
    .replace(/\s+/gu,' ').trim();
  // Avoid turning user-supplied URLs or account-like display names into labels.
  return first.length<=96&&!/[.@:/\\<>]/.test(first)&&/[\p{L}\p{N}\p{Extended_Pictographic}]/u.test(first)?first:'';
}

async function compactLinks(links,msg,store) {
  const names={
    'instagram.com':'Instagram','reddit.com':'Reddit','old.reddit.com':'Reddit','new.reddit.com':'Reddit','redd.it':'Reddit',
    'youtube.com':'YouTube','m.youtube.com':'YouTube','music.youtube.com':'YouTube','youtu.be':'YouTube',
    'x.com':'X','twitter.com':'X','mobile.twitter.com':'X',
    'facebook.com':'Facebook','m.facebook.com':'Facebook','fb.com':'Facebook',
    'tiktok.com':'TikTok','vm.tiktok.com':'TikTok','vt.tiktok.com':'TikTok',
    'threads.net':'Threads','threads.com':'Threads','bsky.app':'Bluesky','open.spotify.com':'Spotify',
    'twitch.tv':'Twitch','clips.twitch.tv':'Twitch','bilibili.com':'Bilibili','pixiv.net':'Pixiv',
    'pinterest.com':'Pinterest','tumblr.com':'Tumblr','dribbble.com':'Dribbble',
    'deviantart.com':'DeviantArt','weibo.com':'Weibo','kick.com':'Kick',
  };
  const platforms=links.map(url=>names[new URL(url).hostname.replace(/^www\./,'')]??'original site');
  let credit=(links.length===1||platforms.includes('Instagram'))?senderCredit(msg.from):'';
  if(credit&&!await store.showAttribution(msg.chat.id,msg.from.id))credit='';
  let text='';
  const entities=[];
  links.forEach((url,i)=>{
    if(i)text+='\n';
    const platform=platforms[i];
    const repeated=platforms.filter(p=>p===platform).length>1;
    const suffix=repeated?' ('+(platforms.slice(0,i+1).filter(p=>p===platform).length)+')':'';
    const attributed=(links.length===1||platform==='Instagram')&&credit;
    const prefix=attributed?'Shared by ':'';
    const label=(attributed?credit:'Open on '+platform)+suffix;
    if(attributed)entities.push({type:'italic',offset:text.length,length:prefix.length+label.length});
    entities.push({type:'text_link',offset:text.length+prefix.length,length:label.length,url});
    text+=prefix+label;
  });
  return {text,entities};
}

// Telegram may split an italic line at the clickable name and trim the
// preceding space. Accept only the whole span or that exact two-part form.
// Links still have to match in order, including their UTF-16 ranges and URLs.
export function matchesCompactReceipt(sent,expected) {
  if(sent?.text!==expected.text||!Array.isArray(sent.entities)||
      sent.entities.length>expected.entities.length*2)return false;
  const links=sent.entities.filter(e=>e?.type==='text_link');
  const styles=sent.entities.filter(e=>e?.type==='italic'&&e.url===undefined);
  if(links.length+styles.length!==sent.entities.length)return false;
  let i=0,j=0;
  for(const want of expected.entities) {
    if(want.type==='text_link') {
      const link=links[i++];
      if(link?.url!==want.url||link.offset!==want.offset||link.length!==want.length)return false;
    } else {
      const style=styles[j++];
      if(style?.offset!==want.offset)return false;
      if(style.length===want.length)continue;
      const prefix='Shared by '.length,name=styles[j++];
      if((style.length!==prefix&&style.length!==prefix-1)||
          name?.offset!==want.offset+prefix||name.length!==want.length-prefix)return false;
    }
  }
  return i===links.length&&j===styles.length;
}

// Telegram may add or remove a single trailing slash, including before a
// functional query. Accept only that spelling variation of the requested URL.
export function matchesPreviewUrl(actual,expected) {
  if(typeof actual!=='string'||typeof expected!=='string')return false;
  const normalized=raw=>{
    const i=raw.search(/[?#]/),head=i<0?raw:raw.slice(0,i),tail=i<0?'':raw.slice(i);
    return head.replace(/\/$/,'')+tail;
  };
  return normalized(actual)===normalized(expected);
}

function confirmedReplacement(msg,links,sent,botId,expected) {
  const source=sent?.reply_to_message;
  if(!Number.isSafeInteger(msg.message_id)||msg.message_id<=0||!Number.isSafeInteger(sent?.message_id)||
      sent.message_id<=0||sent.message_id===msg.message_id||sent.chat?.id!==msg.chat.id||
      !sent.from?.is_bot||sent.from.id!==botId||!matchesCompactReceipt(sent,expected)||
      (msg.is_topic_message&&sent.message_thread_id!==msg.message_thread_id))return false;
  // Telegram returns the replied-to message in the send receipt. Require a
  // matching, unedited snapshot immediately before the single deletion attempt.
  return source?.message_id===msg.message_id&&source.chat?.id===msg.chat.id&&
    source.from?.id===msg.from.id&&source.date===msg.date&&source.text===msg.text&&
    linkOnly(msg,links)&&linkOnly(source,links);
}

function cleanLinks(command,msg) {
  const source=command.args?msg:msg.reply_to_message;
  if(!source||source.from?.id!==msg.from.id||source.sender_chat||source.forward_origin||source.forward_date||
      source.via_bot||protectedSource(source))return null;
  const input=command.args||source.text||source.caption||'';
  const tokens=input.trim().split(/\s+/);
  if(!tokens.length||tokens.length>8)return null;
  const links=tokens.map(token=>officialLink(trim(token)[0]));
  if(links.some(link=>!link)||links.join('\n').length>4096)return null;
  return [...new Set(links)];
}

async function eraseOwnRecords(store,user) {
  // Remove dependent legacy rows before the records identifying their owner.
  const owner='SELECT chat_id,bot_msg_id FROM post_controls WHERE user_id=? UNION SELECT chat_id,bot_msg_id FROM message_originals WHERE json_valid(original_json) AND json_extract(original_json,\'$.user_id\')=?';
  const dependent=table=>store.stmt('DELETE FROM '+table+' WHERE (chat_id,bot_msg_id) IN ('+owner+')',user,user);
  await store.db.batch([
    dependent('rewritten_messages'),dependent('post_activity'),dependent('post_operations'),dependent('message_originals'),
    store.stmt("DELETE FROM post_operations WHERE CASE WHEN json_valid(desired_json) THEN json_extract(desired_json,'$.original.user_id')=? ELSE 0 END",user),
    store.stmt('DELETE FROM post_controls WHERE user_id=?',user),
    store.stmt('DELETE FROM chat_stats WHERE sender_id=?',user),
    ...['rate_events','user_settings','optout_users'].map(table=>store.stmt('DELETE FROM '+table+' WHERE user_id=?',user)),
  ]);
}

async function previewChoice(action,msg,store) {
  const chat=msg.chat.id,user=msg.from.id;
  if(action==='off') {
    await store.disableEmbeds(chat,user).run();
    return 'External previews are off for your posts in this group. Your automatic reply setting is unchanged.';
  }
  if(action==='on'&&!protectedSource(msg)&&!msg.quote&&Number.isSafeInteger(msg.date)) {
    if(!await store.enableEmbeds(chat,user,msg.date))return 'Automatic replies are paused for you here. Use /optin first, then /embeds on if you want external previews.';
    return 'External previews are on for your posts in this group. Use /embeds off to switch back or /clean for one native preview.\n\n'+EMBEDS_INFO;
  }
  const enabled=await store.embedsEnabled(chat,user,Math.floor(Date.now()/1000));
  return 'External previews for you in this group are '+(enabled?'on':'off')+'.\n\n'+EMBEDS_INFO+
    '\n\nThird-party previews are on by default. Send /embeds off to stop or /embeds on to re-enable. Use /clean for a native preview. See /privacy for details.';
}

export async function handleCommand(command,msg,store,tg,env,ctx) {
  const {name,direct,args}=command,chat=msg.chat.id;
  let text=direct?PRIVATE:HELP,preview,compact;
  if(name==='automatic'||name==='clean') {
    const links=name==='automatic'?command.links:cleanLinks(command,msg);
    if(links) {
      compact=name==='automatic'?await compactLinks(links,msg,store):null;
      text=compact?.text??links.join('\n');preview=links[0];
    }
    else text='Send /clean with up to 8 supported public post URLs, or reply to your own plain link. Private, hidden, shortened and unsupported links cannot be resolved.';
  } else if(name==='privacy') {
    text='Approved groups get automatic replies to supported links. Once Telegram confirms the reply, the bot removes the original link-only message. Other text and media stay. No new links or message bodies are saved. Third-party previews are on by default for supported links. Use /embeds off for native previews. Use /optout to stop automatic replies and removal, /embeds for preview choices or /report for help.\n'+new URL('/privacy',env.WEBHOOK_URL).href;
  } else if(name==='embeds') {
    text=direct?PRIVATE:await previewChoice(args.toLowerCase(),msg,store);
  } else if(name==='optout'||name==='optin') {
    if(!direct) {
      await store.opt(chat,msg.from.id,name==='optout',{nativeOnResume:true});
      text=name==='optout'?'Automatic replies to your posts are off in this group. External previews were turned off. You can still use /clean or send /optin to resume.':
        'Automatic replies to your posts are on in this group. /embeds shows your preview choice. Send /optout to pause replies.';
    }
  } else if(name==='report')text=REPORT;
  else if(name==='deleteme') {
    if(!direct)text='Open a private chat with this bot and send /deleteme. Do not post personal details here.';
    else if(args!=='confirm')text='This removes legacy posts, statistics and preferences across chats, including opt-outs and external preview choices. Automatic replies resume with the current default (external previews for supported posts). Telegram messages and other people’s copies are unaffected. Send /deleteme confirm here to proceed.';
    else {
      await eraseOwnRecords(store,msg.from.id);
      text='Removed your legacy records, opt-outs and external preview choices. Automatic replies resume with the current default (external previews for supported posts). Send /optout in a group to pause automatic replies again. Telegram messages, backups and other people’s copies are separate. Use /report for help.';
    }
  } else if(name==='version'||name==='status')text='KkInstafix '+VERSION+' · Automatic link cleaning in approved groups. Media downloads are off. Use /embeds to manage external previews (on by default) and /optout or /optin for replies.';
  const fbShare=name==='automatic'&&facebookShare(preview);
  const ttShare=name==='automatic'&&tiktokShare(preview);
  const share=fbShare||ttShare||(name==='automatic'&&instagramShare(preview));
  const candidate=name==='automatic'?richPreview(preview):null;
  const enabled=(candidate||share)&&await store.embedsEnabled(chat,msg.from.id,msg.date);
  const resolved=enabled?(candidate??await (fbShare?resolveFacebookShare(preview,env.REQUEST_FETCH):ttShare?resolveTikTokShare(preview,env.REQUEST_FETCH):resolveInstagramShare(preview,env.REQUEST_FETCH))):null;
  const {rich,reason,accessDenied}=await checkRichPreview(resolved,env.REQUEST_FETCH);
  const nativePreview=resolved?.nativeUrl??preview;
  let keepReason=reason??((share&&enabled&&!rich)||(resolved&&!rich)?'preview_unresolved':null);
  if(reason)ctx.previewCheck=reason;
  // Keep the compact clickable attribution; a restricted card is different
  // from a timeout and cannot be made playable by another embed provider.
  if(name==='automatic'&&reason==='preview_restricted') {
    const note='\n\nPreview restricted by the source platform.';
    if(text.length+note.length<=4096)text+=note;
  }
  if(accessDenied)ctx.previewAccessDenied=true;
  await store.finishUpdate(ctx.updateId,'sending',Math.floor(Date.now()/1000));
  let requestedPreview;
  const send=(url,body=text)=>{
    requestedPreview=url;
    return tg.send(chat,body,{message_thread_id:msg.message_thread_id,
      ...(compact?{entities:compact.entities}:{}),
      reply_parameters:{message_id:msg.message_id,allow_sending_without_reply:false},
      link_preview_options:url?{is_disabled:false,url,prefer_large_media:true,...(compact?{show_above_text:true}:{})}:{is_disabled:true}});
  };
  // Only retry definite Telegram preview errors, never accepted or ambiguous
  // sends. A native rejection must not prevent delivery of a plain official link.
  const previewRejected=error=>error instanceof TelegramError&&error.code===400&&
    /web.?page|link.?preview|wrong (?:http )?url|invalid url/i.test(error.message);
  let sent;
  try {
    if(rich) {
      try {sent=await send(rich.url);}
      catch(error) {
        if(!previewRejected(error))throw error;
        keepReason='rich_rejected';
        sent=await send(nativePreview);
      }
    } else sent=await send(nativePreview);
  } catch(error) {
    if(!preview||!previewRejected(error))throw error;
    keepReason='preview_rejected';
    const note='\n\nPreview unavailable. Open the original link in its app or website.';
    sent=await send(undefined,text.length+note.length<=4096?text+note:text);
  }
  ctx.sent=true;
  // Telegram may omit the options entirely. An explicit disable or wrong URL
  // is a negative signal. Never repeat an accepted send to check card rendering.
  if(name==='automatic'&&requestedPreview&&sent?.link_preview_options?.is_disabled===true)keepReason='preview_disabled';
  const returnedPreview=sent?.link_preview_options?.url;
  if(name==='automatic'&&requestedPreview&&returnedPreview!==undefined&&
      !matchesPreviewUrl(returnedPreview,requestedPreview))keepReason='preview_mismatch';
  if(name==='automatic'&&keepReason)ctx.deliveryState=keepReason;
  else if(name==='automatic'&&confirmedReplacement(msg,command.links,sent,ctx.botId,compact)) {
    // The durable 'sending' claim prevents replay even if Telegram times out
    // during cleanup. Never retry a delete or resend the replacement.
    try {
      const removed=await tg.call('deleteMessage',{chat_id:chat,message_id:msg.message_id},4000);
      ctx.deliveryState=removed===true?'link_removed':'delete_unconfirmed';
    } catch(error) {
      ctx.deliveryState=error instanceof TelegramError&&[400,403].includes(error.code)?'delete_denied':'delete_unconfirmed';
    }
  }
  // Staging records a receipt only after Telegram accepts the cleaned reply.
  if(ctx.releaseDrill&&preview&&name==='clean') {
    await store.stmt('INSERT OR REPLACE INTO release_checks VALUES(?,?,?)',
      'clean:'+ctx.releaseDrill.id,ctx.releaseDrill.build,Math.floor(Date.now()/1000)).run();
  }
}
