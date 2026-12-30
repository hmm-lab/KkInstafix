import {stripTracking,trim} from './links.js';
import {VERSION} from './version.js';

const HELP='KkInstafix now cleans links only on request. Send /clean followed by a public post URL, or reply to your own link with /clean. Telegram may show a preview from the original site. Use only links you have permission to share.\n\n/privacy · /report · /deleteme';
const REPORT='For a copyright, privacy or removal request, message a group admin privately. Give the message date and a reference to the post. Do not send sensitive material here. This command gives instructions and does not file a report.';
const PRIVATE='Link cleaning is available only in the approved groups. Use /privacy, /report or /deleteme here.';
const POLICY=[
  ['Who runs this bot','KkInstafix is a private link cleaner run for approved Telegram groups. Contact a group admin privately to reach the operator.'],
  ['Your choice','Use /clean only for public links you are entitled to share. The bot never rewrites ordinary posts. Stop using the command at any time. No automatic downloads, media hosting, reposts or third-party preview services are enabled.'],
  ['What is processed','Telegram sends updates to a Cloudflare Worker. Depending on your chat settings these may include ordinary messages, sender details, chat IDs, captions and replies. The Worker discards unrelated updates. It uses command text, message and chat IDs and your Telegram ID to check access, process requests and reply. It can read a link from your own message when you reply to it with /clean.'],
  ['Where links go','The bot cleans URLs locally and replies in the same group. Telegram may contact the original website to create a preview. Telegram, the original site and Cloudflare operate under their own privacy policies. Group members may copy or forward a post.'],
  ['Storage and deletion','New links, names, message bodies and per-user statistics are not added to the bot database. The bot stores approved group IDs for access control, update numbers and delivery states for duplicate prevention, and daily usage totals to manage limits. Hourly cleanup targets delivery records after 24 hours and usage totals after seven days.'],
  ['Earlier versions','Earlier versions saved original posts, user IDs, counts, preferences and media. Cleanup now targets old posts and counts after 24 hours. Old media links have been disabled. Cloudflare removes files on its storage schedule. Cleanup can take longer and database backups may persist for up to seven days on the Free plan.'],
  ['Your controls','Use /deleteme in a private chat with the bot to remove legacy records tied to your Telegram ID. Contact a group admin privately to request access, correction, deletion, or to raise an objection. This cannot erase other people’s copies or Telegram chat history. You can also raise a data protection concern with the UK Information Commissioner’s Office.'],
  ['Reports',REPORT],
];

export function privacyPage(request) {
  const page='<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">'+
    '<title>KkInstafix privacy notice</title><style>body{font:1.04rem/1.6 system-ui,sans-serif;max-width:42rem;margin:auto;padding:2rem 1.3rem 4rem;color:#153039}h1,h2{line-height:1.2}h2{font-size:1.22rem;margin:1.8rem 0 .4rem}p{margin:.45rem 0}small{color:#43666b}</style>'+
    '<main><small>KkInstafix · 30 December 2026</small><h1>Privacy and link sharing</h1>'+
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
     !/^\/bot\d+:[\w-]+\/(?:sendMessage|getMe|getWebhookInfo|setWebhook)$/.test(u.pathname)||
     init.method!=='POST')throw new Error('Unsupported request');
  return fetch(u.href,{...init,redirect:'manual'});
}

const allowed=new Set(['start','help','about','privacy','report','deleteme','clean','version','status','optout']);
export function parseCommand(msg,env,username) {
  if(typeof msg?.text!=='string'||!Number.isSafeInteger(msg.from?.id)||msg.from.id<=0||msg.from.is_bot||
      msg.sender_chat||msg.via_bot||msg.forward_origin||msg.forward_date||!Number.isSafeInteger(msg.chat?.id))return null;
  const direct=msg.chat.type==='private'&&msg.chat.id===msg.from.id;
  const group=['group','supergroup'].includes(msg.chat.type)&&approvedChats(env).includes(msg.chat.id);
  if(!group&&!direct)return null;
  const match=msg.text.trim().match(/^\/([a-z]+)(?:@([a-z0-9_]+))?(?:\s+([\s\S]*))?$/i);
  if(!match||(match[2]&&username!==undefined&&match[2].toLowerCase()!==username.toLowerCase()))return null;
  const name=match[1].toLowerCase();
  if(name==='releasecheck'&&String(msg.chat.id)===String(env.RELEASE_CHAT_ID))return {name,direct};
  if(!allowed.has(name)||(direct&&name==='clean'))return null;
  return {name,direct,args:match[3]?.trim()??''};
}

// Only defined post routes can generate a preview. Never resolve a redirect,
// pass a provider URL through, or forward arbitrary query strings to Telegram.
const routes=[
  [['instagram.com'],/^\/(?:[\w.]+\/)?(?:p|reels?|tv)\/[\w-]+\/?$/,['img_index']],
  [['reddit.com','old.reddit.com','new.reddit.com'],/^\/(?:(?:r\/\w+\/)?comments|gallery)\/[a-z\d]+(?:\/[\w%-]+){0,2}\/?$/i,[]],
  [['redd.it'],/^\/[a-z\d]{5,8}\/?$/i,[]],
  [['youtube.com','m.youtube.com','music.youtube.com'],/^\/(?:watch|(?:shorts|live|embed)\/[\w-]+)\/?$/,['v','t','start','list','index']],
  [['youtu.be'],/^\/[\w-]+\/?$/,['t','start','list','index']],
  [['x.com','twitter.com','mobile.twitter.com'],/^\/(?:\w+|i\/web)\/status\/\d+(?:\/(?:photo|video)\/\d+)?\/?$/,[]],
  [['facebook.com','m.facebook.com','fb.com'],/^\/(?:reel\/\d+|[\w.]+\/(?:videos|posts)\/[\w-]+|watch|photo)\/?$/,['v','fbid']],
  [['tiktok.com'],/^\/@[\w.-]+\/(?:video|photo)\/\d+\/?$/,[]],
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

function cleanLinks(command,msg) {
  const source=command.args?msg:msg.reply_to_message;
  if(!source||source.from?.id!==msg.from.id||source.sender_chat||source.forward_origin||source.has_protected_content||
      source.has_media_spoiler||source.via_bot||source.external_reply||
      [...(source.entities??[]),...(source.caption_entities??[])].some(e=>['spoiler','text_link'].includes(e.type)))return null;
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

export async function handleCommand(command,msg,store,tg,env,ctx) {
  const {name,direct,args}=command,chat=msg.chat.id;
  let text=direct?PRIVATE:HELP,preview;
  if(name==='clean') {
    const links=cleanLinks(command,msg);
    if(links) {text=links.join('\n');preview=links[0];}
    else text='Send /clean with up to 8 supported public post URLs, or reply to your own plain link. Private, hidden, shortened and unsupported links cannot be resolved.';
  } else if(name==='privacy') {
    text='Cleaning is optional. Only official links are returned to this group. Telegram may fetch a preview. No new links or message bodies are saved by the bot. /report gives contact instructions.\n'+new URL('/privacy',env.WEBHOOK_URL).href;
  } else if(name==='report')text=REPORT;
  else if(name==='deleteme') {
    if(!direct)text='Open a private chat with this bot and send /deleteme. Do not post personal details here.';
    else if(args!=='confirm')text='This removes legacy posts, statistics and preferences tied to your Telegram ID across chats. Telegram messages and other people’s copies are unaffected. Send /deleteme confirm here to proceed.';
    else {
      await eraseOwnRecords(store,msg.from.id);
      text='Removed the legacy records linked to your ID from the active bot database. Telegram messages, backups and other people’s copies are separate. Use /report for help.';
    }
  } else if(name==='version'||name==='status')text='KkInstafix '+VERSION+' · Manual link cleaning only. Automatic reposts and media downloads are off.';
  else if(name==='optout')text='There is no automatic processing of shared links. You can stop using /clean at any time.';
  await store.finishUpdate(ctx.updateId,'sending',Math.floor(Date.now()/1000));
  await tg.send(chat,text,{message_thread_id:msg.message_thread_id,
    reply_parameters:{message_id:msg.message_id,allow_sending_without_reply:false},
    link_preview_options:preview?{is_disabled:false,url:preview,prefer_large_media:true}:{is_disabled:true}});
  ctx.sent=true;
  // Staging records a receipt only after Telegram accepts the cleaned reply.
  if(ctx.releaseDrill&&preview) {
    await store.stmt('INSERT OR REPLACE INTO release_checks VALUES(?,?,?)',
      'clean:'+ctx.releaseDrill.id,ctx.releaseDrill.build,Math.floor(Date.now()/1000)).run();
  }
}
