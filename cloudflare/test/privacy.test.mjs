import {after,before,test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {Miniflare} from 'miniflare';
import {approvedChats,officialLink,telegramOnly,privacyNetwork,resolveInstagramShare,resolveFacebookShare,resolveTikTokShare,matchesPreviewUrl} from '../src/privacy.js';
import {instagramMetadataPath,previewMetadataPath,checkRichPreview,selectInstagramCard} from '../src/instagram-card.js';
import {richPreview} from '../src/embeds.js';
import {VERSION} from '../src/version.js';

const origin='https://bot.example',secret='webhook-secret-test',calls=[],cardCalls=[];
const digest=text=>createHash('sha256').update(text).digest('hex');
const bundle=new URL('../dist/worker.js',import.meta.url);
let nextError,replyReceipt,deleteFailure,shareResponse,cardResponse;
const mf=new Miniflare({modules:true,unsafeTriggerHandlers:true,scriptPath:bundle.pathname,
  d1Databases:{DB:'privacy-test'},r2Buckets:{MEDIA_BUCKET:'must-stay-unused'},compatibilityDate:'2026-08-06',
  bindings:{ALLOWED_CHAT_IDS:'-101,-102',CONFIG_KEY:'ab'.repeat(32),SETUP_HASH:digest('setup'),RELEASE_BUILD:'b'.repeat(40),
    ADMIN_HASH:digest('admin'),RELEASE_CHAT_ID:'-101',RELEASE_DRILL:'a'.repeat(32),WEBHOOK_SECRET:secret,WEBHOOK_URL:origin+'/webhook'},
  outboundService:async request=>{
    const url=new URL(request.url),method=url.pathname.split('/').at(-1);
    if(request.method==='GET') {
      cardCalls.push(url.href);
      const code=instagramMetadataPath(url.href);
      assert.ok(previewMetadataPath(url.href));
      assert.equal(request.headers.get('authorization'),null);
      assert.equal(request.headers.get('cookie'),null);
      assert.equal(request.headers.get('referer'),null);
      assert.equal(request.headers.get('accept'),'text/html');
      return cardResponse?cardResponse(url,code):code?cardHtml(code):otherCard(url);
    }
    if(request.method==='HEAD') {
      calls.push({host:url.hostname,method:'HEAD',url:url.href});
      assert.ok(['www.instagram.com','www.facebook.com','vm.tiktok.com','vt.tiktok.com','www.tiktok.com'].includes(url.hostname));
      assert.equal(url.search,'');
      assert.equal(url.hash,'');
      assert.equal(request.headers.get('authorization'),null);
      assert.equal(request.headers.get('cookie'),null);
      assert.equal(request.headers.get('referer'),null);
      return shareResponse?shareResponse(request):new Response(null,{status:403});
    }
    calls.push({host:url.hostname,method,data:await request.json()});
    if(method==='sendMessage'&&nextError) {
      const error=Array.isArray(nextError)?nextError.shift():nextError;
      if(!Array.isArray(nextError)||!nextError.length)nextError=null;
      if(error==='unconfirmed')return new Response('Unknown result',{status:502});
      return Response.json({ok:false,error_code:400,description:error},{status:400});
    }
    if(method==='sendMessage'&&replyReceipt) {
      return Response.json({ok:true,result:replyReceipt(calls.at(-1).data)});
    }
    if(method==='deleteMessage'&&deleteFailure) {
      if(deleteFailure==='timeout')return new Response('Unknown result',{status:502});
      return Response.json({ok:false,error_code:403,description:'Forbidden'},{status:403});
    }
    const result=method==='getMe'?{id:765,is_bot:true,username:'ExampleBot',can_read_all_group_messages:false}:
      method==='getWebhookInfo'?{url:origin+'/webhook',allowed_updates:['message']}:
      method==='getChatMember'?calls.at(-1).data.chat_id===-101?{status:'administrator',can_delete_messages:true}:{status:'member'}:
      method==='sendMessage'?{message_id:128}:true;
    return Response.json({ok:true,result});
  }});
function otherCard(url,{wrong=false,cover=false}={}) {
  const id=url.searchParams.get('v')??url.pathname.match(/[a-z0-9]+(?=\/?$|\.html$)/)?.[0];
  const canonical={
    'r.embeds.now':'https://redd.it/'+id,
    'fb.embeds.now':url.search?'https://www.facebook.com/watch/?v='+id:'https://www.facebook.com/reel/'+id+'/',
    'tt.embeds.now':'https://www.tiktok.com/@test/video/'+id,
    'fxtwitter.com':'https://x.com/a/status/'+url.pathname.split('/')[3]
  }[url.hostname];
  return new Response('<html><head><meta property="og:url" content="'+(wrong?'https://example.com/':canonical)+'">'+
    '<meta property="og:title" content="Public Post">'+
    (cover?'<meta property="og:image" content="https://example.com/cover.jpg">':'<meta property="og:video" content="https://example.com/video.mp4">')+
    '</head></html>',{headers:{'Content-Type':'text/html'}});
}
function cardHtml(code,{cover=false,restricted=false,wrong=false}={}) {
  const canonical='https://www.instagram.com/reel/'+(wrong?'DifferentCode9':code)+'/';
  return new Response('<html><head><meta property="og:url" content="'+canonical+'">'+
    '<meta property="og:title" content="Public Reel">'+
    (restricted?'<meta name="og:description" content="🔞 Age-restricted on Instagram. Sign-in required to watch, so this is only its cover.">':'')+
    (cover?'<meta content="https://example.com/cover.jpg" property="og:image">':'<meta property="og:video" content="https://example.com/video.mp4">')+
    '</head><body></body></html>',{headers:{'Content-Type':'text/html; charset=utf-8'}});
}
const send=(path,payload,headers={})=>mf.dispatchFetch(origin+path,{method:'POST',
  headers:{'Content-Type':'application/json',...headers},body:JSON.stringify(payload)});
let db,seq=0;
const msg=(text,chat=-101,extra={})=>({message_id:11,date:1750000000,text,from:{id:45,is_bot:false,username:"TestSender",first_name:"Sam"},
  chat:{type:chat<0?'supergroup':'private',id:chat},...extra});
const hook=body=>send('/webhook',body,{'X-Telegram-Bot-Api-Secret-Token':secret});
async function update(message,fields={},expectHeader=false) {
  calls.length=0;cardCalls.length=0;
  const r=await hook({update_id:++seq,message,...fields});
  assert.equal(r.status,200);
  if(expectHeader) {
    assert.deepEqual(calls.map(c=>c.method),['HEAD','sendMessage']);
    assert.equal(calls[0].host,'vm.tiktok.com');
    assert.equal(calls[1].host,'api.telegram.org');
  } else {
    assert.ok(calls.every(c=>c.host==='api.telegram.org'&&c.method==='sendMessage'));
    assert.ok(calls.length<=1);
  }
  return calls.at(-1)?.data;
}
function assertCompact(data,urls) {
  assert.doesNotMatch(data.text,/https?:\/\//);
  assert.deepEqual(data.entities?.filter(e=>e.type==='text_link').map(e=>e.url),urls);
  for(const e of data.entities) {
    if(e.type==='italic')continue;
    assert.equal(e.type,'text_link');
    assert.match(data.text.slice(e.offset,e.offset+e.length),/^(?:Open on [A-Za-z]+|@[A-Za-z0-9_]+)(?: \(\d+\))?$/);
  }
}
const count=async table=>(await db.prepare('SELECT COUNT(*) AS n FROM '+table).first()).n;
before(async()=>{
  db=await mf.getD1Database('DB');
  for(const sql of (await readFile(new URL('../schema.sql',import.meta.url),'utf8')).split(';').filter(s=>s.trim()))await db.prepare(sql).run();
  const response=await send('/setup',{token:'123456:abcdefghijklmnopqrstuvwxyz'},{Authorization:'Bearer setup'});
  assert.equal(response.status,200);
  assert.deepEqual(calls.map(c=>c.method),['getMe','setWebhook']);
  assert.deepEqual(calls[1].data.allowed_updates,['message']);
  calls.length=0;
});
after(()=>mf.dispose());

test('deployed bundle excludes media senders, rejects saved URLs even with R2 and exposes no chat IDs',async()=>{
  const text=await readFile(bundle,'utf8');
  assert.doesNotMatch(text,/sendVideo|sendPhoto|sendMediaGroup|function instagramPost\(|function redditVideo\(/);
  const health=await (await mf.dispatchFetch(origin+'/health')).json();
  assert.equal(health.version,VERSION);
  assert.equal(health.mode,'automatic-official-links');
  assert.equal(health.approved_groups,2);
  assert.equal(health.saved_media,false);
  assert.equal(health.provider_options,6);
  assert.equal(health.external_previews,'default-on');
  assert.equal(health.remove_original,'confirmed-link-only');
  assert.doesNotMatch(JSON.stringify(health),/-101|-102/);
  for(const method of ['GET','HEAD'])assert.equal((await mf.dispatchFetch(origin+'/saved/daily/example/file',{method})).status,410);
  assert.equal((await send('/admin/check-providers',{},{Authorization:'Bearer admin'})).status,410);
  assert.equal((await send('/webhook',{update_id:56,message:msg('/clean https://x.com/u/status/12')})).status,403);
  assert.deepEqual(calls,[]);
});

test('both approved groups get a single official preview, no provider call, stats or content record',async()=>{
  for(const chat of [-101,-102]) {
    const message=msg('/clean@ExampleBot https://www.instagram.com/p/ABC/?igsh=hidden&img_index=2 https://youtu.be/AbC123?t=44&si=secret',chat,{message_thread_id:27});
    const result=await update(message);
    assert.equal(result.chat_id,chat);
    assert.equal(result.message_thread_id,27);
    assert.equal(result.text,'https://www.instagram.com/p/ABC/?img_index=2\nhttps://youtu.be/AbC123?t=44');
    assert.deepEqual(result.link_preview_options,{is_disabled:false,url:result.text.split('\n')[0],prefer_large_media:true});
    assert.equal(result.reply_parameters.message_id,message.message_id);
    assert.equal((await (await hook({update_id:seq,message})).json()).duplicate,true);
    assert.equal(calls.length,1);
  }
  for(const table of ['chat_stats','rewritten_messages','message_originals','post_controls','post_operations',
    'rate_events','telegram_media_ids','recent_events','user_settings'])assert.equal(await count(table),0,table);
  assert.deepEqual((await (await mf.getR2Bucket('MEDIA_BUCKET')).list()).objects,[]);
});

test('ordinary conversation, unrelated groups, DMs, inline requests, former commands and buttons do nothing',async()=>{
  const raw='https://www.reddit.com/r/videos/comments/abc123/title/';
  const clean='/clean '+raw,before=await count('deliveries');
  for(const message of [msg('hello'),msg(''),msg(raw,-999),msg(raw,45),msg(clean,-999),msg(clean,45),msg(clean,-101,{sender_chat:{id:-101}}),
    msg(clean,-101,{forward_origin:{type:'user'}}),msg(clean,-101,{from:{id:100,is_bot:true}}),
    msg('/clean@DifferentBot '+raw),msg('/export'),msg('/import'),msg('/testall reddit '+raw),msg('/undo'),
    msg('/repair'),msg('/preview '+raw),msg('/mehrab'),msg('/mo'),msg('/genius'),msg('/enable'),msg('/stats')]){
    assert.equal(await update(message),undefined);
  }
  for(const fields of [{edited_message:msg(clean)},{channel_post:msg(clean)},{inline_query:{query:raw}},
    {callback_query:{data:'a:media',message:msg(raw)}}])assert.equal(await update(undefined,fields),undefined);
  assert.equal(await count('deliveries'),before);
  for(const ids of [undefined,'','-101,-101','0','1','-101,','-101,-102,-103','-9999999999999999999'])
    assert.deepEqual(approvedChats({ALLOWED_CHAT_IDS:ids}),[]);
});

test('pasting posts automatically returns official destinations and rich previews in both groups without saving content',async()=>{
  const samples=[
    ['https://www.instagram.com/reel/DgrnhZuxR28/','?igsh=abc',''],
    ['https://instagram.com/p/ABC/','?img_index=2&utm_source=abc','?img_index=2'],
    ['https://www.reddit.com/r/videos/comments/abc123/title/','?share_id=abc',''],
    ['https://www.reddit.com/r/videos/s/Test12345','?utm_medium=abc',''],
    ['https://www.tiktok.com/@account/video/123','?is_from_webapp=1',''],
    ['https://vm.tiktok.com/ZExample1/','?t=abc',''],
    ['https://x.com/name/status/987','?s=20',''],
    ['https://youtu.be/AbC123','?t=43&si=tracking','?t=43'],
    ['https://instagram.com/reel/DgvA7Vbhc6P/','',''],
  ];
  for(const [i,[url,query,keep]] of samples.entries()) {
    const chat=i%2?-101:-102;
    const message=msg('See this '+url+query+' today',chat,{message_thread_id:14});
    const short=url.startsWith('https://vm.tiktok.com/');
    const r=await update(message,{},short);
    assertCompact(r,[url+keep]);
    assert.equal(r.chat_id,chat);
    assert.equal(r.message_thread_id,14);
    assert.equal(r.reply_parameters.message_id,message.message_id);
    assert.equal(r.reply_parameters.allow_sending_without_reply,false);
    assert.deepEqual(r.link_preview_options,{is_disabled:false,url:richPreview(url+keep)?.url??url+keep,prefer_large_media:true,show_above_text:true});
    assert.equal((await (await hook({update_id:seq,message})).json()).duplicate,true);
    assert.equal(calls.length,short?2:1);
  }
  for(const table of ['chat_stats','rewritten_messages','message_originals','post_controls','post_operations',
    'rate_events','telegram_media_ids','recent_events','user_settings','optout_users'])assert.equal(await count(table),0,table);
  assert.deepEqual((await (await mf.getR2Bucket('MEDIA_BUCKET')).list()).objects,[]);
});

test('automatic extraction handles UTF-16 captions, bare links, punctuation, duplicates and multi-post replies',async()=>{
  const prefix='🎵 See ',a='https://x.com/a/status/987',b='https://www.instagram.com/p/abc/';
  const caption=prefix+a+' ('+b+')';
  const result=await update(msg(undefined,-101,{caption,photo:[{file_id:'do-not-download'}],
    caption_entities:[{type:'url',offset:prefix.length,length:a.length},{type:'url',offset:caption.indexOf(b),length:b.length}]}));
  assertCompact(result,[a,b]);
  assert.equal(result.text,'Open on X\nShared by @TestSender');
  assert.equal(result.link_preview_options.url,'https://fxtwitter.com/i/status/987');
  const r=await update(msg('('+a+'), '+a+'?s=1\n'+b.slice(8)+'?igsh=secret'));
  assertCompact(r,[a,b]);
  assert.equal(await update(msg((a+' ').repeat(9))),undefined);
});

test('compact layout distinguishes multiple same-platform links and retains their exact destinations',async()=>{
  const a='https://instagram.com/reel/Dgp27zQpqFh/';
  const b='https://www.instagram.com/p/DKMv_h9o_Oj/?img_index=2';
  const c='https://youtu.be/AbC123?t=44';
  const r=await update(msg(a+' '+b+' '+c));
  assertCompact(r,[a,b,c]);
  assert.equal(r.text,'Shared by @TestSender (1)\nShared by @TestSender (2)\nOpen on YouTube');
  assert.equal(r.link_preview_options.show_above_text,true);
  assert.equal(r.link_preview_options.url,'https://fxinstagram.com/reel/Dgp27zQpqFh/');
  const manual=await update(msg('/clean '+a+' '+b+' '+c));
  assert.equal(manual.text,[a,b,c].join('\n'));
  assert.equal(manual.entities,undefined);
});

test('automatic replies skip protected, embedded, forwarded and suppressed links before D1',async()=>{
  const raw='https://www.instagram.com/reel/ABC/';
  const before=await count('deliveries');
  for(const extra of [{forward_origin:{}},{forward_date:123},{is_automatic_forward:true},{via_bot:{id:99}},
    {has_protected_content:true},{has_media_spoiler:true},{sender_chat:{id:-101}},{from:{id:99,is_bot:true}},
    {external_reply:{}},{quote:{}},{link_preview_options:{is_disabled:true}},
    ...['text_link','code','pre','spoiler','blockquote','expandable_blockquote','bot_command'].map(type=>({entities:[{type}]}))])
    assert.equal(await update(msg(raw,-101,extra)),undefined);
  for(const text of ['https://other.invalid/?url='+raw,'/other '+raw,raw+'?access_token=secret',
    'https://www.instagram.com.evil.example/reel/abc/','https://fxinstagram.com/reel/abc/','https://t.me/+secret',
    'https://user:pass@x.com/u/status/1','https://example.net'])assert.equal(await update(msg(text)),undefined);
  assert.equal(await update(msg('What do you think?',-101,{reply_to_message:msg(raw)})),undefined);
  assert.equal(await update(undefined,{edited_message:msg(raw)}),undefined);
  assert.equal(await count('deliveries'),before);
});

test('opt-out is scoped to the sender and group, permits explicit cleaning and respects opt-in',async()=>{
  const raw='https://x.com/test/status/123';
  assert.match((await update(msg('/optout',45))).text,/inside the group/);
  assert.equal(await count('optout_users'),0);
  assert.match((await update(msg('/optout@ExampleBot'))).text,/off in this group/);
  await update(msg('/optout'));
  assert.equal(await count('optout_users'),1);
  assert.equal(await update(msg(raw)),undefined);
  const skipped=seq;
  assertCompact(await update(msg(raw,-101,{from:{id:46}})),[raw]);
  assertCompact(await update(msg(raw,-102)),[raw]);
  assert.equal((await update(msg('/clean '+raw))).text,raw);
  await update(msg('/optin',-101,{from:{id:46}}));
  assert.equal(await update(msg(raw)),undefined);
  assert.match((await update(msg('/optin'))).text,/on in this group/);
  assert.equal(await count('optout_users'),0);
  calls.length=0;
  assert.equal((await (await hook({update_id:skipped,message:msg(raw)})).json()).duplicate,true);
  assert.equal(calls.length,0);
  assertCompact(await update(msg(raw)),[raw]);
  await db.prepare('INSERT INTO blocked_users VALUES(-101,45)').run();
  assert.equal(await update(msg(raw)),undefined);
  await db.prepare('DELETE FROM blocked_users').run();
  await db.prepare('INSERT INTO chat_settings(chat_id,enabled) VALUES(-101,0)').run();
  assert.equal(await update(msg(raw)),undefined);
  await db.prepare('DELETE FROM chat_settings').run();
  assert.equal((await update(msg(raw))).link_preview_options.url,raw);
  await db.prepare("DELETE FROM user_settings WHERE key='external_previews_v1'").run();
});

test('rich previews default on and individual explicit off choices remain scoped',async()=>{
  const raw='https://x.com/CreatorName/status/987654321';
  const preview=async message=>(await update(message))?.link_preview_options.url;
  const rich='https://fxtwitter.com/i/status/987654321';
  assert.equal(await preview(msg(raw)),rich);
  assert.match((await update(msg('/embeds on',45))).text,/inside the group/);
  for(const input of [msg('/embeds off',-300),msg('/embeds off',-101,{forward_origin:{}}),
    msg('/embeds off',-101,{via_bot:{id:32}}),msg('/embeds off',-101,{sender_chat:{id:-101}}),
    msg('/embeds off',-101,{from:{is_bot:true,id:99}}),msg('/embeds@WrongBot off')])
    assert.equal(await update(input),undefined);
  for(const input of [msg('/embeds'),msg('/embeds on please'),msg('/embeds on',-101,{entities:[{type:'code'}]})])
    assert.match((await update(input)).text,/are on/);
  assert.equal(await count('user_settings'),0);
  await update(msg('/embeds off'));
  assert.equal(await count('user_settings'),1);
  assert.match((await update(msg('/embeds'))).text,/are off/);
  assert.equal(await preview(msg(raw)),raw);
  assert.equal(await preview(msg(raw,-102)),rich);
  assert.equal(await preview(msg(raw,-101,{from:{id:46}})),rich);
  await update(msg('/optin')); // An idempotent opt-in must not override explicit off.
  assert.equal(await preview(msg(raw)),raw);
  const choice=await update(msg('/embeds@ExampleBot on'));
  assert.match(choice.text,/on for your posts/);
  assert.match(choice.text,/FxInstagram.*Embeds.now.*FxTwitter/);
  assert.equal(choice.link_preview_options.is_disabled,true);
  assert.equal(await preview(msg(raw)),rich);
  assert.equal(await preview(msg(raw,-101,{date:1749999900})),raw);
  assert.equal(await preview(msg('/clean '+raw)),raw);
  assert.equal(await preview(msg('/clean',-101,{reply_to_message:msg(raw)})),raw);
  // A pre-upgrade positive timestamp remains valid.
  await db.prepare("UPDATE user_settings SET value='1749999900' WHERE user_id=45 AND chat_id=-101 AND key='external_previews_v1'").run();
  assert.equal(await preview(msg(raw)),rich);
  await db.prepare("UPDATE user_settings SET value='invalid' WHERE user_id=45 AND chat_id=-101 AND key='external_previews_v1'").run();
  assert.equal(await preview(msg(raw)),raw);
  await db.prepare("DELETE FROM user_settings WHERE key='external_previews_v1'").run();
});

test('the first eligible destination uses just a post ID and optional media position, with official links in the reply',async()=>{
  const cases=[
    ['https://www.instagram.com/SomeAccount/reel/C6bfaFzIqqR/?igsh=tracking','https://fxinstagram.com/reel/C6bfaFzIqqR/'],
    ['https://instagram.com/p/DKMv_h9o_Oj/?utm_source=tracking&img_index=5','https://fxinstagram.com/p/DKMv_h9o_Oj/?img_index=5'],
    ['https://www.reddit.com/r/SomeSub/comments/fcim8n/SomeTitle/?share_id=tracking','https://r.embeds.now/comments/fcim8n/'],
    ['https://redd.it/fcim8n','https://r.embeds.now/comments/fcim8n/'],
    ['https://www.tiktok.com/@SomeAccount/video/7354154112285527339?is_from_webapp=1','https://tt.embeds.now/v/7354154112285527339.html'],
    ['https://x.com/SomeAccount/status/266031293945503744/photo/1?s=20','https://fxtwitter.com/i/status/266031293945503744/photo/1'],
    ['https://twitter.com/i/web/status/20','https://fxtwitter.com/i/status/20'],
    ['https://www.facebook.com/reel/2727954357720978/?mibextid=wwXIfr','https://fb.embeds.now/reel/2727954357720978/'],
    ['https://www.facebook.com/watch/?v=1664876787784263&mibextid=tracking','https://fb.embeds.now/watch/?v=1664876787784263'],
    ['https://www.facebook.com/SomeAccount/videos/1664876787784263/?fbclid=tracking','https://fb.embeds.now/watch/?v=1664876787784263'],
  ];
  const next='https://x.com/AnotherAuthor/status/123';
  for(const [raw,want] of cases) {
    const message=msg(undefined,-102,{caption:'private note '+raw+' '+next,message_thread_id:16,from:{id:45,username:'TelegramName'}});
    const r=await update(message);
    assertCompact(r,[officialLink(raw),next]);
    assert.equal(r.message_thread_id,16);
    assert.deepEqual(r.link_preview_options,{is_disabled:false,url:want,prefer_large_media:true,show_above_text:true});
    assert.doesNotMatch(want,/SomeAccount|SomeSub|SomeTitle|AnotherAuthor|tracking|TelegramName|private note/);
    assert.equal(calls.length,1);
    assert.equal((await (await hook({update_id:seq,message})).json()).duplicate,true);
    assert.equal(calls.length,1);
  }
  for(const raw of ['https://youtu.be/Q1rA02?t=11','https://vm.tiktok.com/ZExample1/',
    'https://www.reddit.com/r/videos/s/Test12345','https://open.spotify.com/track/AbCd1']) {
    const r=await update(msg(raw+' '+next,-102),{},raw.startsWith('https://vm.tiktok.com/'));
    assert.equal(r.link_preview_options.url,raw);
  }
  for(const extra of [{entities:[{type:'spoiler'}]},{has_protected_content:true},{link_preview_options:{is_disabled:true}}])
    assert.equal(await update(msg(next,-102,extra)),undefined);
  for(const table of ['chat_stats','rewritten_messages','message_originals','post_controls','post_operations',
    'rate_events','telegram_media_ids','recent_events'])assert.equal(await count(table),0,table);
  const settings=await db.prepare('SELECT * FROM user_settings').all();
  assert.deepEqual(settings.results,[]);
});

test('untrusted destinations and sensitive parameters never become provider URLs',()=>{
  for(const input of ['https://instagram.com.evil.example/reel/ABC123/','https://user@instagram.com/p/ABC123/',
    'https://x.com/account/status/234?token=secret','http://x.com/account/status/234',
    'https://fxinstagram.com/reel/ABC123/','https://x.com:3000/account/status/123',
    'https://instagram.com/stories/SomeAccount/123','https://instagram.com/reel/ABC123/?img_index=2&key=secret',
    'https://www.reddit.com/r/videos/s/abcdef','https://tt.embeds.now/v/7354154112285527339.html',
    'https://instagram.com/p/ABC123/#private','https://t.me/+Token','https://instagram.com/p/ABC123/?img_index=-1'])
    assert.equal(richPreview(input),null,input);
});

test('opt-out stops replies and resumption keeps native previews including legacy opt-outs',async()=>{
  const raw='https://x.com/SomeAccount/status/123456789';
  await update(msg('/embeds on'));
  await update(msg('/optout'));
  assert.equal(await count('user_settings'),1);
  assert.match((await update(msg('/embeds on'))).text,/paused/);
  assert.equal(await update(msg(raw)),undefined);
  await update(msg('/optin'));
  assert.equal((await update(msg(raw))).link_preview_options.url,raw);
  await db.prepare("DELETE FROM user_settings WHERE key='external_previews_v1'").run();
  await db.prepare('INSERT INTO optout_users VALUES(-101,45)').run();
  assert.equal(await update(msg(raw)),undefined);
  await update(msg('/optin'));
  assert.equal((await update(msg(raw))).link_preview_options.url,raw);
  await db.prepare("DELETE FROM user_settings WHERE key='external_previews_v1'").run();
});

test('only a confirmed preview rejection retries once using the official link',async()=>{
  const raw='https://instagram.com/reel/C6bfaFzIqqR/';
  calls.length=0;
  nextError='Bad Request: WEBPAGE_CURL_FAILED';
  const body={update_id:++seq,message:msg(raw)};
  assert.equal((await hook(body)).status,200);
  assert.deepEqual(calls.map(c=>c.data.link_preview_options.url),['https://fxinstagram.com/reel/C6bfaFzIqqR/',raw]);
  assert.ok(calls.every(c=>c.host==='api.telegram.org'&&c.method==='sendMessage'));
  for(const c of calls)assertCompact(c.data,[raw]);
  assert.equal((await (await hook(body)).json()).duplicate,true);
  assert.equal(calls.length,2);
  for(const reason of ['unconfirmed','Bad Request: message to be replied not found']) {
    nextError=reason;
    await update(msg(raw));
    assert.equal(calls.length,1);
    assert.equal((await (await hook({update_id:seq,message:msg(raw)})).json()).duplicate,true);
    assert.equal(calls.length,1);
  }
});

// Exercise the deployed bundle with the same-chat reply snapshot returned
// by Telegram. Other tests deliberately use a minimal receipt with no snapshot.
async function deliver(source,{change,sendError,deleteError}={}) {
  const body={update_id:++seq,message:source};
  calls.length=0;cardCalls.length=0;
  replyReceipt=data=>{
    const sent={message_id:128,chat:source.chat,from:{id:765,is_bot:true},text:data.text,
      message_thread_id:data.message_thread_id,entities:data.entities,reply_to_message:source};
    return change?change(sent):sent;
  };
  nextError=sendError;
  deleteFailure=deleteError;
  try {
    const res=await hook(body);
    assert.equal(res.status,200);
    assert.ok(calls.every(c=>c.host==='api.telegram.org'||(['www.instagram.com','www.facebook.com','vm.tiktok.com','vt.tiktok.com','www.tiktok.com'].includes(c.host)&&c.method==='HEAD')));
    const state=await db.prepare('SELECT state FROM deliveries WHERE update_id=?').bind(seq).first();
    return {body,methods:calls.map(c=>c.method),state:state?.state};
  } finally {replyReceipt=undefined;nextError=undefined;deleteFailure=undefined;}
}

test('only a confirmed automatic replacement removes the sender’s link-only message in either group',async()=>{
  const raw='https://www.instagram.com/reel/C6bfaFzIqqR/?igsh=tracking',clean=raw.split('?')[0];
  for(const chat of [-101,-102]) {
    const source=msg(raw,chat,{message_id:72,entities:[{type:'url',offset:0,length:raw.length}],
      message_thread_id:7,is_topic_message:true,reply_to_message:{message_id:64,text:'parent'}});
    const {methods,state,body}=await deliver(source);
    assert.deepEqual(methods,['sendMessage','deleteMessage']);
    assertCompact(calls[0].data,[clean]);
    assert.equal(calls[0].data.text,'Shared by @TestSender');
    assert.equal(calls[0].data.reply_parameters.message_id,source.message_id);
    assert.equal(calls[0].data.message_thread_id,7);
    assert.deepEqual(calls[1].data,{chat_id:chat,message_id:72});
    assert.equal(state,'link_removed');
    assert.equal((await (await hook(body)).json()).duplicate,true);
    assert.equal(calls.length,2);
  }
  const second='https://youtu.be/Q1rA02?t=11';
  const multi=msg('  '+raw+'\n'+second+'  ', -101,{chat:{id:-101,type:'group'}});
  assert.deepEqual((await deliver(multi)).methods,['sendMessage','deleteMessage']);
  assertCompact(calls[0].data,[clean,second]);
  assert.equal(calls[0].data.text,'Shared by @TestSender\nOpen on YouTube');
  assert.deepEqual(calls[1].data,{chat_id:-101,message_id:11});
});

test('preserves originals with any surrounding text, partial links, media, captions or commands',async()=>{
  const raw='https://x.com/name/status/123';
  const span={type:'url',offset:0,length:raw.length};
  for(const source of [
    msg('Look '+raw),msg(raw+' here'),msg(raw+' 😊'),msg(raw+'!'),msg('('+raw+')'),
    msg(raw+' https://other.example/abc'),msg(raw+' https://instagram.com/p/ABC/?token=secret'),
    msg(raw+' https://x.com/other/status/123',-101,{entities:[span]}),
    msg(raw+'comment',-101,{entities:[span]}),msg(raw+' words',-101,{entities:[span]}),
    msg(raw,-101,{entities:[span,{...span,type:'bold'}]}),
    msg(undefined,-101,{caption:raw,photo:[{file_id:'image'}],caption_entities:[span]}),
    msg(undefined,-101,{caption:raw,video:{file_id:'video'}}),
    msg(raw,-101,{photo:[{}]}),msg(raw,-101,{document:{}}),msg(raw,-101,{caption:'keep this'}),
    msg(raw,-101,{media_group_id:'album'}),msg(raw,-101,{animation:{}}),msg(raw,-101,{live_photo:{}}),
    msg(raw,-101,{edit_date:1750000001}),msg(raw,-101,{unrecognised_attachment:{}}),
    msg('/clean '+raw),msg('/clean',-101,{reply_to_message:msg(raw)}),msg('/help')
  ]) {
    const {methods}=await deliver(source);
    assert.ok(!methods.includes('deleteMessage'),source.text??'caption');
  }
  for(const source of [msg(raw,-999),msg(raw,45),msg(raw,-101,{forward_origin:{}}),
    msg(raw,-101,{entities:[{...span,type:'spoiler'}]}),msg(raw,-101,{has_protected_content:true})])
    assert.deepEqual((await deliver(source)).methods,[]);
  await update(msg('/optout'));
  assert.deepEqual((await deliver(msg(raw))).methods,[]);
  await update(msg('/optin'));
  await db.prepare("DELETE FROM user_settings WHERE key='external_previews_v1'").run();
});

test('Instagram credits the Telegram sender and links only their name to the cleaned post',async()=>{
  const post='https://www.instagram.com/creator/reel/ReelSample9/';
  const source=msg(post+'?igsh=tracking',-101,{from:{id:45,username:'real_sender',first_name:'Sam'}});
  const result=await deliver(source);
  const sent=calls[0].data;
  assert.equal(sent.text,'Shared by @real_sender');
  assert.deepEqual(sent.entities,[
    {type:'italic',offset:0,length:sent.text.length},
    {type:'text_link',offset:10,length:'@real_sender'.length,url:post}
  ]);
  assert.equal(sent.link_preview_options.show_above_text,true);
  assert.equal(sent.link_preview_options.url,'https://fxinstagram.com/reel/ReelSample9/');
  assert.deepEqual(result.methods,['sendMessage','deleteMessage']);
  for(const change of [m=>({...m,text:'Shared by @fake_sender'}),
    m=>({...m,entities:[m.entities[0]]}),
    m=>({...m,entities:[m.entities[0],{...m.entities[1],url:'https://example.com/'}]})])
    assert.deepEqual((await deliver(source,{change})).methods,['sendMessage']);
  const manual=await update({...source,text:'/clean '+source.text});
  assert.equal(manual.text,post);
  assert.equal(manual.entities,undefined);
});

test('all single-link platforms use the same sender credit, while keeping native destinations and attribution preferences',async()=>{
  for(const [post,preview,platform] of [
    ['https://www.reddit.com/r/videos/comments/abc123/title/','https://r.embeds.now/comments/abc123/','Reddit'],
    ['https://www.facebook.com/reel/2727954357720978/','https://fb.embeds.now/reel/2727954357720978/','Facebook'],
    ['https://x.com/a/status/123','https://fxtwitter.com/i/status/123','X'],
    ['https://youtu.be/AbC123','https://youtu.be/AbC123','YouTube'],
    ['https://www.tiktok.com/@a/video/7354154112285527339','https://tt.embeds.now/v/7354154112285527339.html','TikTok']
  ]) {
    const source=msg(post);
    const {state}=await deliver(source);
    assert.equal(state,'link_removed');
    assert.equal(calls[0].data.text,'Shared by @TestSender');
    assert.deepEqual(calls[0].data.entities,[
      {type:'italic',offset:0,length:'Shared by @TestSender'.length},
      {type:'text_link',offset:10,length:'@TestSender'.length,url:post}
    ]);
    assert.equal(calls[0].data.link_preview_options.url,preview);
    assert.equal((await update(msg(post,-101,{from:{id:78,first_name:'Ana 🦊'}}))).text,'Shared by Ana 🦊');
    await db.prepare("INSERT INTO user_settings VALUES(78,0,'attribution','0')").run();
    try {
      assert.equal((await update(msg(post,-101,{from:{id:78,username:'TestSender'}}))).text,'Open on '+platform);
    } finally {await db.prepare("DELETE FROM user_settings WHERE user_id=78").run();}
    assert.equal((await update(msg('/clean '+post))).text,post);
  }
  const a='https://reddit.com/r/videos/comments/abc123/',b='https://facebook.com/reel/2727954357720978/';
  const multi=await update(msg(a+' '+b));
  assert.equal(multi.text,'Open on Reddit\nOpen on Facebook');
  assertCompact(multi,[a,b]);
});

test('Telegram split italics still require the exact name, link and full credit',async()=>{
  const source=msg('https://instagram.com/reel/Example8/');
  const split=(a,b,patch={})=>m=>{
    const [style,link]=m.entities;
    return {...m,entities:[{...style,length:a},{...link,...patch},{...style,offset:b,length:m.text.length-b}]};
  };
  for(const change of [split(9,10),split(10,10)])
    assert.equal((await deliver(source,{change})).state,'link_removed');
  for(const change of [split(8,10),split(10,11),split(10,10,{offset:9}),split(10,10,{url:'https://example.com/'})])
    assert.deepEqual((await deliver(source,{change})).methods,['sendMessage']);
});

test('Instagram first-name fallback keeps emoji offsets and respects hidden attribution',async()=>{
  const post='https://instagram.com/p/PostSample8/',other='https://youtu.be/AbC123';
  const from={id:78,first_name:'Ana 🦊',last_name:'Private'};
  const r=await update(msg(post+' '+other,-101,{from}));
  assert.equal(r.text,'Shared by Ana 🦊\nOpen on YouTube');
  assert.deepEqual(r.entities.filter(e=>e.type==='text_link').map(e=>[r.text.slice(e.offset,e.offset+e.length),e.url]),
    [['Ana 🦊',post],['Open on YouTube',other]]);
  for(const first_name of ['https://evil.example/','@other_user','  '])
    assert.equal((await update(msg(post,-101,{from:{id:78,first_name}}))).text,'Open on Instagram');
  await db.prepare("INSERT INTO user_settings VALUES(78,0,'attribution','0')").run();
  try {
    assert.equal((await update(msg(post,-101,{from}))).text,'Open on Instagram');
    await db.prepare("INSERT INTO user_settings VALUES(78,-101,'attribution','1')").run();
    assert.equal((await update(msg(post,-101,{from}))).text,'Shared by Ana 🦊');
    assert.equal((await update(msg(post,-102,{from}))).text,'Open on Instagram');
    await db.prepare("INSERT INTO chat_settings(chat_id,sender_mode) VALUES(-101,'none')").run();
    assert.equal((await update(msg(post,-101,{from}))).text,'Open on Instagram');
  } finally {
    await db.prepare("DELETE FROM user_settings WHERE user_id=78").run();
    await db.prepare("DELETE FROM chat_settings WHERE chat_id=-101").run();
  }
});

test('uncertain, mismatched and edited reply receipts cannot trigger deletion',async()=>{
  const source=msg('https://x.com/name/status/123');
  for(const fields of [{message_id:0},{message_id:source.message_id},{chat:{id:-102}},{from:{id:76,is_bot:true}},
    {text:'partial'},{entities:undefined},{entities:[]},
    {entities:[{type:'text_link',url:'https://x.com/other/status/123',offset:0,length:9}]},
    {entities:[{type:'text_link',url:source.text,offset:1,length:9}]},
    {entities:[{type:'text_link',url:source.text,offset:0,length:8}]},
    {entities:[{type:'url',url:source.text,offset:0,length:9}]},{reply_to_message:undefined},{reply_to_message:{...source,text:source.text+' extra'}},
    {reply_to_message:{...source,edit_date:1750000001}},{reply_to_message:{...source,photo:[{}]}},
    {reply_to_message:{...source,chat:{id:-102}}},{reply_to_message:{...source,from:{id:88}}},
    {reply_to_message:{...source,message_id:33}},{reply_to_message:{...source,date:1750000001}}]) {
    assert.deepEqual((await deliver(source,{change:sent=>({...sent,...fields})})).methods,['sendMessage']);
  }
  for(const sendError of ['unconfirmed','Bad Request: chat not found'])
    assert.deepEqual((await deliver(source,{sendError})).methods,['sendMessage']);
});

test('a successful reply explicitly marked preview-disabled keeps the original without resending',async()=>{
  const raw='https://www.instagram.com/reel/C6bfaFzIqqR/';
  const {methods,state,body}=await deliver(msg(raw),{
    change:sent=>({...sent,link_preview_options:{is_disabled:true}})});
  assert.deepEqual(methods,['sendMessage']);
  assertCompact(calls[0].data,[raw]);
  assert.equal(state,'preview_disabled');
  assert.equal((await (await hook(body)).json()).duplicate,true);
  assert.equal(calls.length,1);
  for(const options of [undefined,{}, {is_disabled:false,show_above_text:true}]) {
    const sent=await deliver(msg(raw),{change:message=>({...message,link_preview_options:options})});
    assert.deepEqual(sent.methods,['sendMessage','deleteMessage']);
  }
});

test('an accepted but mismatched preview URL retains the source without another send',async()=>{
  const source=msg('https://www.facebook.com/watch/?v=1664876787784263');
  const requested='https://fb.embeds.now/watch/?v=1664876787784263';
  for(const url of [
    'https://fb.embeds.now/watch/?v=2727954357720978','https://example.com/watch/?v=1664876787784263',
    requested+'&tracking=unexpected',null,''
  ]) {
    const {methods,state,body}=await deliver(source,{change:sent=>({...sent,link_preview_options:{url}})});
    assert.equal(state,'preview_mismatch');
    assert.deepEqual(methods,['sendMessage']);
    assert.equal((await (await hook(body)).json()).duplicate,true);
    assert.equal(calls.length,1);
  }
  for(const url of [requested,'https://fb.embeds.now/watch?v=1664876787784263']) {
    assert.equal(matchesPreviewUrl(url,requested),true);
    assert.equal((await deliver(source,{change:sent=>({...sent,link_preview_options:{url}})})).state,'link_removed');
  }
  const fallback=await deliver(source,{sendError:'Bad Request: WEBPAGE_CURL_FAILED',
    change:sent=>({...sent,link_preview_options:{url:requested}})});
  assert.equal(fallback.state,'preview_mismatch');
  assert.deepEqual(fallback.methods,['sendMessage','sendMessage']);
  // A real rich rejection preserves the source even if the native fallback is accepted.
  assert.equal((await deliver(source,{sendError:'Bad Request: WEBPAGE_CURL_FAILED',
    change:sent=>({...sent,link_preview_options:{url:'https://www.facebook.com/watch?v=1664876787784263'}})})).state,'rich_rejected');
});

test('a failed delete never duplicates a reply or retries deletion on webhook replay',async()=>{
  for(const deleteError of ['forbidden','timeout']) {
    const {methods,state,body}=await deliver(msg('https://x.com/name/status/123'),{deleteError});
    assert.deepEqual(methods,['sendMessage','deleteMessage']);
    assert.equal(state,deleteError==='forbidden'?'delete_denied':'delete_unconfirmed');
    assert.equal((await (await hook(body)).json()).duplicate,true);
    assert.equal(calls.length,2);
  }
});

test('rich and native fallback replies delete only after Telegram confirms a full replacement',async()=>{
  const raw='https://instagram.com/reel/C6bfaFzIqqR/';
  await update(msg('/embeds on'));
  assert.deepEqual((await deliver(msg(raw))).methods,['sendMessage','deleteMessage']);
  assert.equal(calls[0].data.link_preview_options.url,'https://fxinstagram.com/reel/C6bfaFzIqqR/');
  const sendError='Bad Request: WEBPAGE_CURL_FAILED';
  assert.deepEqual((await deliver(msg(raw),{sendError})).methods,['sendMessage','sendMessage']);
  assert.equal(calls[1].data.link_preview_options.url,raw);
  assert.deepEqual((await deliver(msg(raw),{sendError,change:()=>({message_id:0})})).methods,['sendMessage','sendMessage']);
  await update(msg('/embeds off'));
  assert.deepEqual((await deliver(msg(raw))).methods,['sendMessage','deleteMessage']);
  assert.equal(calls[0].data.link_preview_options.url,raw);
  await db.prepare("DELETE FROM user_settings WHERE key='external_previews_v1'").run();
});

test('when rich and native previews are both rejected, send the official link once without a preview',async()=>{
  const raw='https://www.instagram.com/reel/Dgp27zQpqFh/';
  const error='Bad Request: WEBPAGE_CURL_FAILED';
  const {methods,state,body}=await deliver(msg(raw),{sendError:[error,error]});
  assert.deepEqual(methods,['sendMessage','sendMessage','sendMessage']);
  assert.deepEqual(calls.map(c=>c.data.link_preview_options),[
    {is_disabled:false,url:'https://fxinstagram.com/reel/Dgp27zQpqFh/',prefer_large_media:true,show_above_text:true},
    {is_disabled:false,url:raw,prefer_large_media:true,show_above_text:true},{is_disabled:true}]);
  assert.match(calls[2].data.text,/Preview unavailable/);
  assertCompact(calls[2].data,[raw]);
  assert.ok(calls[2].data.text.startsWith('Shared by @TestSender'));
  assert.equal(state,'preview_rejected');
  assert.equal((await (await hook(body)).json()).duplicate,true);
  assert.equal(calls.length,3);

  // A native-only request gets the same recovery, without re-enabling third parties.
  await update(msg('/embeds off'));
  assert.deepEqual((await deliver(msg(raw),{sendError:error})).methods,['sendMessage','sendMessage']);
  assert.deepEqual(calls[1].data.link_preview_options,{is_disabled:true});
  await db.prepare("DELETE FROM user_settings WHERE key='external_previews_v1'").run();
  assert.deepEqual((await deliver(msg('/clean '+raw),{sendError:error})).methods,['sendMessage','sendMessage']);
  assert.equal(calls[0].data.link_preview_options.url,raw);

  // An uncertain second attempt cannot trigger a third send or source deletion.
  assert.deepEqual((await deliver(msg(raw),{sendError:[error,'unconfirmed']})).methods,
    ['sendMessage','sendMessage']);
  // Telegram accepting the request does not establish whether its card renders.
  assert.deepEqual((await deliver(msg(raw))).methods,['sendMessage','deleteMessage']);
});

test('Instagram share codes are resolved with one header-only request and the official share destination remains in the reply',async()=>{
  const canonical='https://www.instagram.com/reel/ReelSample9/?igsh=discard&avpt=discard';
  shareResponse=()=>new Response(null,{status:302,headers:{Location:canonical}});
  try {
    for(const [chat,path] of [[-101,'/share/CodeAa-01'],[-102,'/share/reel/CodeBb_02/'],[-101,'/share/p/CodeCc-03/']]) {
      const source=msg('https://www.instagram.com'+path+'?igsh=tracking',chat);
      const {methods,state,body}=await deliver(source);
      assert.deepEqual(methods,['HEAD','sendMessage','deleteMessage']);
      assert.equal(calls[0].url,'https://www.instagram.com'+path);
      assertCompact(calls[1].data,['https://www.instagram.com'+path]);
      assert.equal(calls[1].data.link_preview_options.url,'https://fxinstagram.com/reel/ReelSample9/');
      assert.equal(state,'link_removed');
      assert.equal((await (await hook(body)).json()).duplicate,true);
      assert.equal(calls.length,3);
    }
    const direct='https://x.com/name/status/123';
    const share='https://instagram.com/share/CodeDd-04';
    assert.deepEqual((await deliver(msg(direct+' '+share))).methods,['sendMessage','deleteMessage']);
    assert.equal(calls[0].data.link_preview_options.url,'https://fxtwitter.com/i/status/123');
    assert.deepEqual((await deliver(msg(share+' '+direct))).methods,['HEAD','sendMessage','deleteMessage']);
    assertCompact(calls[1].data,[share,direct]);
  } finally {shareResponse=undefined;}
});

test('rejected share previews use the resolved Instagram post for the native card only',async()=>{
  const raw='https://instagram.com/share/CodeAa-01';
  const rejected='Bad Request: WEBPAGE_CURL_FAILED';
  try {
    for(const [location,path] of [
      ['/reel/ReelSample9/?igsh=drop','/reel/ReelSample9/'],
      ['https://www.instagram.com/some.author/p/SamplePost7/?img_index=2&utm_source=drop','/p/SamplePost7/?img_index=2']
    ]) {
      shareResponse=()=>new Response(null,{status:302,headers:{Location:location}});
      const {methods,state,body}=await deliver(msg(raw),{sendError:rejected});
      assert.deepEqual(methods,['HEAD','sendMessage','sendMessage']);
      assert.equal(calls[1].data.link_preview_options.url,'https://fxinstagram.com'+path);
      assert.equal(calls[2].data.link_preview_options.url,'https://www.instagram.com'+path);
      assert.equal(calls[2].data.link_preview_options.show_above_text,true);
      assertCompact(calls[2].data,[raw]);
      assert.equal(state,'rich_rejected');
      assert.equal((await (await hook(body)).json()).duplicate,true);
      assert.equal(calls.length,3);
    }
    const fallback=await deliver(msg(raw),{sendError:[rejected,rejected]});
    assert.deepEqual(fallback.methods,['HEAD','sendMessage','sendMessage','sendMessage']);
    assert.equal(fallback.state,'preview_rejected');
    assertCompact(calls[3].data,[raw]);
    assert.equal(calls[3].data.link_preview_options.is_disabled,true);
  } finally {shareResponse=undefined;}
});

test('unresolved, denied or unsafe Instagram share redirects fall back without deleting the original',async()=>{
  const raw='https://instagram.com/share/CodeAa-01';
  const candidates=[
    [302,'https://evil.example/reel/ReelSample9/'],
    [302,'https://www.instagram.com.evil.example/reel/ReelSample9/'],
    [302,'http://instagram.com/reel/ReelSample9/'],
    [302,'https://user:password@instagram.com/reel/ReelSample9/'],
    [302,'https://instagram.com/accounts/login/?next=/reel/ReelSample9/'],
    [302,'/share/reel/OtherCode0'],
    [302,'https://instagram.com/reel/ReelSample9/?access_token=private'],
    [200,'https://instagram.com/reel/ReelSample9/'],
    [429,null],[403,null],[302,null]
  ];
  try {
    for(const [status,location] of candidates) {
      shareResponse=()=>new Response(null,{status,headers:location?{Location:location}:{}});
      const {methods,state}=await deliver(msg(raw));
      assert.deepEqual(methods,['HEAD','sendMessage']);
      assertCompact(calls[1].data,[raw]);
      assert.equal(calls[1].data.link_preview_options.url,raw);
      assert.equal(state,'preview_unresolved');
    }
    assert.equal(await resolveInstagramShare(raw,()=>{throw Error('timeout');}),null);
    shareResponse=()=>new Response(null,{status:302,headers:{Location:'/reel/ReelSample9/'}});
    assert.deepEqual((await deliver(msg(raw),{sendError:'Bad Request: WEBPAGE_CURL_FAILED'})).methods,['HEAD','sendMessage','sendMessage']);
    assert.equal(calls[2].data.link_preview_options.url,'https://www.instagram.com/reel/ReelSample9/');
  } finally {shareResponse=undefined;}
});

test('manual cleaning, opt-outs, protected sources and arbitrary destinations never initiate Instagram header checks',async()=>{
  const link='https://www.instagram.com/share/CodeAa-01';
  assert.equal((await update(msg('/clean '+link))).link_preview_options.url,link);
  await update(msg('/embeds off'));
  assert.equal((await update(msg(link))).link_preview_options.url,link);
  await update(msg('/optout'));
  assert.equal(await update(msg(link)),undefined);
  await update(msg('/optin'));
  assert.equal((await update(msg(link))).link_preview_options.url,link);
  await db.prepare("DELETE FROM user_settings WHERE key='external_previews_v1'").run();
  for(const message of [msg(link,-999),msg(link,45),msg(link,-101,{has_protected_content:true}),
    msg(link,-101,{link_preview_options:{is_disabled:true}}),msg(link+'?access_token=private'),
    msg('https://instagram.com/share/reel/Bad'),msg('https://instagram.com/share/CodeAa-01/extra'),
    msg('https://instagram.com.evil.example/share/CodeAa-01')])assert.equal(await update(message),undefined);
  for(const url of ['https://instagram.com/reel/ReelSample9/','https://evil.example/share/CodeAa-01',
    'https://www.instagram.com/share/CodeAa-01?igsh=private','https://user@instagram.com/share/CodeAa-01',
    'https://instagram.com/share/../../../reel/ReelSample9/'])assert.throws(()=>privacyNetwork(url,{method:'HEAD'}),/Unsupported/);
  assert.throws(()=>privacyNetwork(link,{method:'GET'}),/Unsupported/);
});

test('the reported Instagram Reel falls back to its public cover without fetching media or bypassing the restriction',async()=>{
  const raw='https://www.instagram.com/reel/Dhh7nWQIiGi/?igsh=tracking';
  const clean=raw.split('?')[0],first='https://fxinstagram.com/reel/Dhh7nWQIiGi/',backup='https://mbedfx.app/ig/reel/Dhh7nWQIiGi/';
  try {
    cardResponse=(url,code)=>url.hostname==='fxinstagram.com'?new Response(null,{status:502}):cardHtml(code,{cover:true,restricted:true});
    const {state,methods,body}=await deliver(msg(raw));
    assert.deepEqual(cardCalls,[first,backup]);
    assert.deepEqual(methods,['sendMessage','deleteMessage']);
    assert.equal(state,'link_removed');
    assert.equal(calls[0].data.text,'Shared by @TestSender');
    assertCompact(calls[0].data,[clean]);
    assert.equal(calls[0].data.link_preview_options.url,backup);
    assert.equal(calls[0].data.link_preview_options.show_above_text,true);
    assert.equal((await (await hook(body)).json()).duplicate,true);
    assert.deepEqual(cardCalls,[first,backup]);
    // A real preview rejection falls back to native without losing the source.
    const rejected=await deliver(msg(raw),{sendError:'Bad Request: WEBPAGE_CURL_FAILED'});
    assert.deepEqual(rejected.methods,['sendMessage','sendMessage']);
    assert.equal(rejected.state,'rich_rejected');
    assert.equal(calls[1].data.link_preview_options.url,clean);
    // Primary metadata is still preferred for working public posts.
    cardResponse=(url,code)=>cardHtml(code);
    assert.equal((await deliver(msg(raw))).state,'link_removed');
    assert.deepEqual(cardCalls,[first]);
    assert.equal(calls[0].data.link_preview_options.url,first);
    // A real restrictive notice on primary must not trigger another provider.
    cardResponse=(url,code)=>cardHtml(code,{restricted:true});
    assert.equal((await deliver(msg(raw))).state,'preview_restricted');
    assert.deepEqual(cardCalls,[first]);
    assert.equal(calls[0].data.link_preview_options.url,clean);
    cardResponse=(url,code)=>cardHtml(code,{cover:true,restricted:true});
    assert.equal((await deliver(msg(raw))).state,'link_removed');
    assert.deepEqual(cardCalls,[first]);
    // No reliable metadata: preserve original and try only native preview.
    for(const [response,expected] of [
      [()=>new Response(null,{status:502}),'preview_unconfirmed'],
      [()=>new Response(null,{status:302,headers:{Location:'https://example.com/private.mp4'}}),'preview_unresolved'],
      [(url,code)=>cardHtml(code,{wrong:true}),'preview_unresolved'],
      [()=>new Response('<html><head>'+'x'.repeat(33000)+'</head></html>',{headers:{'Content-Type':'text/html'}}),'preview_unconfirmed'],
      [()=>new Response(null,{headers:{'Content-Type':'video/mp4'}}),'preview_unresolved']
    ]) {
      cardResponse=response;
      const result=await deliver(msg(raw));
      assert.equal(result.state,expected);
      assert.deepEqual(result.methods,['sendMessage']);
      assert.deepEqual(cardCalls,[first,backup]);
      assert.equal(calls[0].data.link_preview_options.url,clean);
    }
    // A fallback for a resolved share keeps the official share destination.
    cardResponse=(url,code)=>url.hostname==='fxinstagram.com'?new Response(null,{status:404}):cardHtml(code,{cover:true,restricted:true});
    shareResponse=()=>new Response(null,{status:302,headers:{Location:clean+'?igsh=tracking'}});
    const share='https://instagram.com/share/reel/SampleShare1/';
    assert.equal((await deliver(msg(share))).state,'link_removed');
    assert.deepEqual(cardCalls,[first,backup]);
    assertCompact(calls[1].data,[share]);
    assert.equal(calls[1].data.link_preview_options.url,backup);
    // Manual and disabled modes incur zero probes; only the first eligible rich link is checked.
    assert.equal((await update(msg('/clean '+raw))).text,clean);
    assert.deepEqual(cardCalls,[]);
    await update(msg('/embeds off'));
    assert.equal((await update(msg(raw))).link_preview_options.url,clean);
    assert.deepEqual(cardCalls,[]);
    await update(msg('/optout'));
    assert.equal(await update(msg(raw)),undefined);
    assert.deepEqual(cardCalls,[]);
    await update(msg('/optin'));
    await db.prepare("DELETE FROM user_settings WHERE key='external_previews_v1'").run();
    cardResponse=undefined;
    await update(msg('https://x.com/a/status/123 '+raw));
    assert.deepEqual(cardCalls,['https://fxtwitter.com/i/status/123']);
    await update(msg('https://instagram.com/p/PhotoABC1/'));
    assert.deepEqual(cardCalls,[]);
  } finally {cardResponse=undefined;shareResponse=undefined;await db.prepare("DELETE FROM user_settings WHERE key='external_previews_v1'").run();}
});

test('reported age-restricted Reel gets a compact native fallback and stops external probes',async()=>{
  const official='https://www.instagram.com/reel/DhoqC-vthZ5/';
  const raw=official+'?knvt=fixture';
  const first='https://fxinstagram.com/reel/DhoqC-vthZ5/';
  const backup='https://mbedfx.app/ig/reel/DhoqC-vthZ5/';
  const restriction=()=>new Response('<html><head><meta property="og:title" content="🔞 This post is age-restricted">'+
    '<meta property="og:description" content="Can&#39;t preview age-restricted posts."></head></html>',{headers:{'Content-Type':'text/html'}});
  try {
    cardResponse=url=>url.hostname==='fxinstagram.com'?new Response(null,{status:502}):restriction();
    const result=await deliver(msg(raw));
    assert.equal(result.state,'preview_restricted');
    assert.deepEqual(result.methods,['sendMessage']);
    assert.deepEqual(cardCalls,[first,backup]);
    assert.equal(calls[0].data.text,'Shared by @TestSender\n\nPreview restricted by the source platform.');
    assert.equal(calls[0].data.entities.find(e=>e.type==='text_link').url,official);
    assert.equal(calls[0].data.link_preview_options.url,official);
    assert.equal((await (await hook(result.body)).json()).duplicate,true);
    // If the first response itself reports a restriction, never try another service.
    cardResponse=restriction;
    assert.equal((await deliver(msg(raw))).state,'preview_restricted');
    assert.deepEqual(cardCalls,[first]);
    // Transport failure is not proof of an age restriction.
    cardResponse=()=>new Response(null,{status:503});
    assert.equal((await deliver(msg(raw))).state,'preview_unconfirmed');
    assert.equal(calls[0].data.text,'Shared by @TestSender');
    // Worker access denial alone remains inconclusive, with no second probe.
    cardResponse=()=>new Response(null,{status:403});
    assert.equal((await deliver(msg(raw))).state,'preview_unconfirmed');
    assert.deepEqual(cardCalls,[first]);
    assert.equal(calls[0].data.link_preview_options.url,first);
  } finally {cardResponse=undefined;}
});

test('a slower public Reel remains eligible, and unrestricted stills prefer a verified video fallback',async()=>{
  const rich=richPreview('https://instagram.com/reel/DgvA7Vbhc6P/');
  const primary=rich.url,backup='https://mbedfx.app/ig/reel/DgvA7Vbhc6P/';
  let seen=[];
  const slow=await selectInstagramCard(rich,(url,{signal})=>new Promise((resolve,reject)=>{
    seen.push(url);
    const timer=setTimeout(()=>resolve(cardHtml('DgvA7Vbhc6P')),2700);
    signal.addEventListener('abort',()=>{clearTimeout(timer);reject(Error('timeout'));},{once:true});
  }));
  assert.equal(slow.url,primary);
  assert.deepEqual(seen,[primary]);
  try {
    cardResponse=(url,code)=>cardHtml(code,{cover:url.hostname==='fxinstagram.com'});
    const result=await deliver(msg('https://instagram.com/reel/DgvA7Vbhc6P/'));
    assert.equal(result.state,'link_removed');
    assert.deepEqual(cardCalls,[primary,backup]);
    assert.equal(calls[0].data.link_preview_options.url,backup);
    cardResponse=(url,code)=>url.hostname==='fxinstagram.com'?cardHtml(code,{cover:true}):new Response(null,{status:503});
    assert.equal((await deliver(msg('https://instagram.com/reel/DgvA7Vbhc6P/'))).state,'link_removed');
    assert.equal(calls[0].data.link_preview_options.url,primary);
    cardResponse=(url,code)=>cardHtml(code,{cover:true,restricted:true});
    await deliver(msg('https://instagram.com/reel/DgvA7Vbhc6P/'));
    assert.deepEqual(cardCalls,[primary]);
  } finally {cardResponse=undefined;}
});

test('each representative short Instagram link is resolved to the validated ID and keeps its official share target',async()=>{
  for(const [share,code,restricted] of [['ShareTestA9','Restricted9',true],['ShareTestB9','VideoTest09',false]]) {
    const raw='https://www.instagram.com/share/'+share;
    try {
      shareResponse=()=>new Response(null,{status:302,headers:{Location:'https://www.instagram.com/reel/'+code+'/?igsh=discard'}});
      cardResponse=(url,c)=>restricted&&url.hostname==='fxinstagram.com'?new Response(null,{status:502}):cardHtml(c,{cover:restricted,restricted});
      const result=await deliver(msg(raw+'?igsh=discard'));
      assert.equal(result.state,'link_removed');
      assertCompact(calls[1].data,[raw]);
      assert.equal(calls[1].data.link_preview_options.url,(restricted?'https://mbedfx.app/ig/':'https://fxinstagram.com/')+'reel/'+code+'/');
    } finally {shareResponse=undefined;cardResponse=undefined;}
  }
});

test('other rich platforms preflight the exact public card and protect the source on missing, mismatched or uncertain metadata',async()=>{
  const cases=[
    ['https://redd.it/fcim8n','https://r.embeds.now/comments/fcim8n/'],
    ['https://www.facebook.com/reel/2727954357720978/','https://fb.embeds.now/reel/2727954357720978/'],
    ['https://www.tiktok.com/@a/video/7354154112285527339','https://tt.embeds.now/v/7354154112285527339.html'],
    ['https://x.com/i/web/status/2122864712539132270','https://fxtwitter.com/i/status/2122864712539132270']
  ];
  try {
    for(const [official,provider] of cases) {
      cardResponse=undefined;
      const success=await deliver(msg(official));
      assert.equal(success.state,'link_removed');
      assert.deepEqual(cardCalls,[provider]);
      assertCompact(calls[0].data,[official]);
      for(const response of [url=>otherCard(url,{wrong:true}),()=>new Response(null,{status:404})]) {
        cardResponse=response;
        const result=await deliver(msg(official));
        assert.equal(result.state,'preview_unresolved');
        assert.deepEqual(result.methods,['sendMessage']);
        assert.deepEqual(cardCalls,[provider]);
        assert.equal(calls[0].data.link_preview_options.url,official);
      }
      cardResponse=()=>new Response(null,{status:403});
      const denied=await deliver(msg(official));
      assert.equal(denied.state,'preview_unconfirmed');
      assert.deepEqual(denied.methods,['sendMessage']);
      assert.equal(calls[0].data.link_preview_options.url,provider);
      cardResponse=()=>new Response(null,{status:503});
      const result=await deliver(msg(official));
      assert.equal(result.state,'preview_unconfirmed');
      assert.deepEqual(result.methods,['sendMessage']);
      assert.equal(calls[0].data.link_preview_options.url,provider);
      assert.equal((await (await hook(result.body)).json()).duplicate,true);
      assert.deepEqual(cardCalls,[provider]);
    }
  } finally {cardResponse=undefined;}
});

test('only exact existing rich preview paths may be probed; unknown routes and unconfirmed bodies cannot cause a replacement',async()=>{
  for(const url of [
    'https://r.embeds.now/comments/abc123/?tracking=x','https://r.embeds.now/video/abc123.mp4',
    'https://fb.embeds.now/watch/?v=123&token=secret','https://fb.embeds.now.evil.example/reel/123/',
    'https://tt.embeds.now/v/7354154112285527339.mp4','https://fxtwitter.com/i/status/123?key=secret',
    'https://user@fxtwitter.com/i/status/123'
  ]) {
    assert.equal(previewMetadataPath(url),false);
    assert.throws(()=>privacyNetwork(url,{method:'GET'}),/Unsupported/);
  }
  const rich=richPreview('https://redd.it/fcim8n');
  assert.deepEqual(await checkRichPreview(rich,async()=>new Response('<html><head>'+'x'.repeat(33000),{headers:{'Content-Type':'text/html'}})),{rich,reason:'preview_unconfirmed'});
  assert.deepEqual(await checkRichPreview(rich,async()=>{throw Error('timeout');}),{rich,reason:'preview_unconfirmed'});
});

test('text-only Reddit and X discussions retain valid matching text cards but not generic error cards',async()=>{
  for(const [post,valid] of [['https://redd.it/fcim8n',true],['https://x.com/i/web/status/2122864712539132270',true],
    ['https://facebook.com/reel/2727954357720978/',false]]) {
    const rich=richPreview(post);
    const html=(title)=>new Response('<html><head><meta property="og:url" content="'+post+'">'+
      '<meta property="og:title" content="'+title+'"><meta property="og:description" content="Public discussion"></head></html>',
      {headers:{'Content-Type':'text/html'}});
    assert.deepEqual(await checkRichPreview(rich,async()=>html('Discussion')),valid?{rich,reason:null}:{rich:null,reason:'preview_unresolved'});
    assert.deepEqual(await checkRichPreview(rich,async()=>html('Post not found')),{rich:null,reason:'preview_unresolved'});
  }
});

test('metadata network permits only the two exact Reel paths and does not read video bodies',async()=>{
  for(const url of [
    'https://fxinstagram.com/video/Dhh7nWQIiGi.mp4','https://mbedfx.app/ig/reel/Dhh7nWQIiGi/?secret=value',
    'https://fxinstagram.com.evil.example/reel/Dhh7nWQIiGi/','https://user@fxinstagram.com/reel/Dhh7nWQIiGi/',
    'https://mbedfx.app/ig/p/Dhh7nWQIiGi/','https://www.instagram.com/reel/Dhh7nWQIiGi/'
  ])assert.throws(()=>privacyNetwork(url,{method:'GET'}),/Unsupported/);
  const primary={name:'FxInstagram',url:'https://fxinstagram.com/reel/Dhh7nWQIiGi/'};
  const calls=[];
  assert.equal(await selectInstagramCard(primary,async url=>{
    calls.push(url);return new Response(null,{status:403});
  }),primary);
  assert.deepEqual(calls,[primary.url]);
  assert.equal(await selectInstagramCard(primary,async()=>{throw Error('timeout');}),null);
});

test('the reported Facebook share Reel is cleaned, resolved once, previewed and safely replaced',async()=>{
  const link='https://www.facebook.com/share/r/1EhbtyNJnP/';
  const raw=link+'?mibextid=wwXIfr';
  const reel='https://www.facebook.com/reel/2727954357720978/';
  const preview='https://fb.embeds.now/reel/2727954357720978/';
  assert.equal(officialLink(raw),link);
  assert.equal(richPreview(link),null);
  assert.equal(richPreview(reel).url,preview);
  shareResponse=()=>new Response(null,{status:302,headers:{Location:reel+'?fs=e&rdid=tracking&share_url=discard'}});
  try {
    const clean=await update(msg('/clean '+raw));
    assert.equal(clean.text,link);
    assert.equal(clean.link_preview_options.url,link);
    for(const chat of [-101,-102]) {
      const source=msg(raw,chat);
      const {methods,state,body}=await deliver(source);
      assert.deepEqual(methods,['HEAD','sendMessage','deleteMessage']);
      assert.equal(calls[0].url,link);
      assert.equal(calls[1].data.text,'Shared by @TestSender');
      assertCompact(calls[1].data,[link]);
      assert.deepEqual(calls[1].data.link_preview_options,{is_disabled:false,url:preview,prefer_large_media:true,show_above_text:true});
      assert.equal(state,'link_removed');
      assert.equal((await (await hook(body)).json()).duplicate,true);
      assert.equal(calls.length,3);
    }
    assert.deepEqual((await deliver(msg('Look '+raw))).methods,['HEAD','sendMessage']);
    const failure=await deliver(msg(raw),{sendError:'Bad Request: WEBPAGE_CURL_FAILED'});
    assert.deepEqual(failure.methods,['HEAD','sendMessage','sendMessage']);
    assert.equal(failure.state,'rich_rejected');
    assert.equal(calls[2].data.link_preview_options.url,reel);
    assertCompact(calls[2].data,[link]);
    const disabled=await deliver(msg(raw),{change:receipt=>({...receipt,link_preview_options:{is_disabled:true}})});
    assert.deepEqual(disabled.methods,['HEAD','sendMessage']);
    assert.equal(disabled.state,'preview_disabled');
    const second='https://x.com/name/status/123';
    assert.deepEqual((await deliver(msg(second+' '+raw))).methods,['sendMessage','deleteMessage']);
    assertCompact(calls[0].data,[second,link]);
    await update(msg('/embeds off'));
    assert.equal((await update(msg(raw))).link_preview_options.url,link);
    await update(msg('/optout'));
    assert.equal(await update(msg(raw)),undefined);
    await update(msg('/optin'));
  } finally {
    shareResponse=undefined;
    await db.prepare("DELETE FROM user_settings WHERE key='external_previews_v1'").run();
  }
});

test('Facebook share resolution rejects unsafe, private or unsupported destinations without removing the source',async()=>{
  const link='https://m.facebook.com/share/r/1EhbtyNJnP/';
  const reel='/reel/2727954357720978/';
  try {
    for(const [status,location] of [
      [302,'https://evil.example'+reel],[302,'https://facebook.com.evil.example'+reel],
      [302,'http://facebook.com'+reel],[302,'https://user@facebook.com'+reel],
      [302,'https://facebook.com:8000'+reel],[302,'/login/?next='+reel],
      [302,'/share/r/OtherCode0'],[302,'/photo/?fbid=123'],[302,reel+'?access_token=private'],
      [200,reel],[429,null],[403,null],[302,null]
    ]) {
      shareResponse=()=>new Response(null,{status,headers:location?{Location:location}:{}});
      const {methods,state}=await deliver(msg(link));
      assert.deepEqual(methods,['HEAD','sendMessage']);
      assert.equal(calls[0].url,'https://www.facebook.com/share/r/1EhbtyNJnP/');
      assert.equal(calls[1].data.link_preview_options.url,link);
      assertCompact(calls[1].data,[link]);
      assert.equal(state,'preview_unresolved');
    }
    assert.equal(await resolveFacebookShare(link,()=>{throw Error('timeout');}),null);
    for(const message of [msg(link,-999),msg(link,45),msg(link,-101,{has_protected_content:true}),
      msg(link,-101,{link_preview_options:{is_disabled:true}}),msg(link+'?access_token=private'),
      msg('https://facebook.com/share/r/Bad'),msg('https://facebook.com/share/r/1EhbtyNJnP/extra'),
      msg('https://facebook.com.evil.example/share/r/1EhbtyNJnP')])assert.equal(await update(message),undefined);
    for(const url of ['https://www.facebook.com'+reel,'https://evil.example/share/r/1EhbtyNJnP',
      link+'?mibextid=private','https://user@facebook.com/share/r/1EhbtyNJnP',
      'https://facebook.com/share/r/../../reel/12345'])assert.throws(()=>privacyNetwork(url,{method:'HEAD'}),/Unsupported/);
    for(const path of ['/share/v/VideoCode0/','/share/p/PostCode00/','/share/ShareCode0/']) {
      const raw='https://www.facebook.com'+path+'?mibextid=tracking';
      assert.equal((await update(msg('/clean '+raw))).text,'https://www.facebook.com'+path);
    }
  } finally {shareResponse=undefined;}
});

test('TikTok short share links resolve a verified video with one cleaned official HEAD',async()=>{
  const id='7708770474159033608',direct='https://www.tiktok.com/@gudsed/video/'+id;
  const preview='https://tt.embeds.now/v/'+id+'.html';
  shareResponse=()=>new Response(null,{status:301,headers:{Location:direct+'?_r=1&_t=tracking'}});
  try {
    for(const share of ['https://vm.tiktok.com/ZGdX34HQg/','https://vt.tiktok.com/ZGdX34HQg/','https://www.tiktok.com/t/ZGdX34HQg/']) {
      const raw=share+'?_t=tracking';
      assert.equal(officialLink(raw),share);
      const {state,methods,body}=await deliver(msg(raw));
      assert.deepEqual(methods,['HEAD','sendMessage','deleteMessage']);
      assert.equal(calls[0].url,share);
      assert.equal(calls[1].data.text,'Shared by @TestSender');
      assertCompact(calls[1].data,[share]);
      assert.deepEqual(calls[1].data.link_preview_options,{is_disabled:false,url:preview,prefer_large_media:true,show_above_text:true});
      assert.equal(state,'link_removed');
      assert.equal((await (await hook(body)).json()).duplicate,true);
      assert.equal(calls.length,3);
      const rejected=await deliver(msg(raw),{sendError:'Bad Request: WEBPAGE_CURL_FAILED'});
      assert.deepEqual(rejected.methods,['HEAD','sendMessage','sendMessage']);
      assert.equal(rejected.state,'rich_rejected');
      assert.equal(calls[2].data.link_preview_options.url,direct);
      assertCompact(calls[2].data,[share]);
      assert.equal((await update(msg('/clean '+raw))).text,share);
      assert.equal((await deliver(msg('https://x.com/a/status/123 '+raw))).methods[0],'sendMessage');
    }
    const raw='https://vm.tiktok.com/ZGdX34HQg/';
    await update(msg('/embeds off'));
    assert.equal((await update(msg(raw))).link_preview_options.url,raw);
    await update(msg('/optout'));
    assert.equal(await update(msg(raw)),undefined);
    await update(msg('/optin'));
  } finally {shareResponse=undefined;await db.prepare("DELETE FROM user_settings WHERE key='external_previews_v1'").run();}
});

test('TikTok missing, expired, photo, login and untrusted redirects are never promoted or deleted',async()=>{
  const short='https://vm.tiktok.com/ZNew2Xa1j/';
  const path='/@gudsed/video/7708770474159033608';
  const direct='https://www.tiktok.com'+path;
  try {
    for(const [status,location] of [[302,'https://www.tiktok.com/?_r=1'],[302,'https://www.tiktok.com/login'],
      [302,'https://www.tiktok.com/@gudsed/photo/7708770474159033608'],[302,'https://vm.tiktok.com/AnotherCode/'],
      [302,'https://tiktok.com.evil.example'+path],[302,'https://evil.example'+path],[302,'http://tiktok.com'+path],
      [302,'https://user@tiktok.com'+path],[302,'https://tiktok.com:8000'+path],
      [302,direct+'?access_token=secret'],[403,null],[429,null],[200,direct],[302,null]]) {
      shareResponse=()=>new Response(null,{status,headers:location?{Location:location}:{}});
      const {methods,state}=await deliver(msg(short));
      assert.deepEqual(methods,['HEAD','sendMessage']);
      assert.equal(state,'preview_unresolved');
      assert.equal(calls[1].data.link_preview_options.url,short);
      assertCompact(calls[1].data,[short]);
    }
    assert.equal(await resolveTikTokShare(short,()=>{throw Error('timeout');}),null);
    for(const message of [msg(short,-999),msg(short,45),msg(short,-101,{has_protected_content:true}),
      msg(short,-101,{link_preview_options:{is_disabled:true}}),msg(short+'?access_token=private'),
      msg('https://vm.tiktok.com/Bad/'),msg('https://vm.tiktok.com/ZNew2Xa1j/extra'),
      msg('https://vm.tiktok.com.evil.example/ZNew2Xa1j/')])assert.equal(await update(message),undefined);
    for(const url of [direct,'https://evil.example/t/ZNew2Xa1j/',short+'?_t=secret',
      'https://user@vm.tiktok.com/ZNew2Xa1j/','https://vm.tiktok.com:8080/ZNew2Xa1j/',
      'https://www.tiktok.com/t/../../@gudsed/video/7708770474159033608'])assert.throws(()=>privacyNetwork(url,{method:'HEAD'}),/Unsupported/);
  } finally {shareResponse=undefined;}
});

test('Facebook video share and Watch links use verified ID-only routes and preserve the original destination',async()=>{
  const id='1664876787784263',watch='https://www.facebook.com/watch/?v='+id,provider='https://fb.embeds.now/watch/?v='+id;
  const owner='https://www.facebook.com/icefrost.vn/videos/'+id+'/';
  for(const raw of [watch+'&mibextid=tracking',owner+'?fbclid=tracking']) {
    const {state,methods}=await deliver(msg(raw));
    assert.deepEqual(methods,['sendMessage','deleteMessage']);
    assert.equal(state,'link_removed');
    assert.equal(calls[0].data.link_preview_options.url,provider);
    assertCompact(calls[0].data,[officialLink(raw)]);
  }
  const share='https://www.facebook.com/share/v/VideoCode0/';
  try {
    for(const location of [watch+'&fs=tracker',owner+'?mibextid=tracking']) {
      shareResponse=()=>new Response(null,{status:302,headers:{Location:location}});
      const {state,methods}=await deliver(msg(share+'?mibextid=tracking'));
      assert.deepEqual(methods,['HEAD','sendMessage','deleteMessage']);
      assert.equal(state,'link_removed');
      assert.equal(calls[1].data.link_preview_options.url,provider);
      assertCompact(calls[1].data,[share]);
      const rejected=await deliver(msg(share),{sendError:'Bad Request: WEBPAGE_CURL_FAILED'});
      assert.equal(rejected.state,'rich_rejected');
      assert.equal(calls[2].data.link_preview_options.url,watch);
    }
    for(const location of [watch+'&access_token=private','/watch/?v=123&v=456','/watch/','/some/profile','/photo/?fbid=123']) {
      shareResponse=()=>new Response(null,{status:302,headers:{Location:location}});
      assert.equal((await deliver(msg(share))).state,'preview_unresolved');
      assert.equal(calls[1].data.link_preview_options.url,share);
    }
  } finally {shareResponse=undefined;}
});

test('manual replies accept own plain posts and never echo private, hidden or unsupported input',async()=>{
  const link='https://reddit.com/r/videos/comments/abc123/view/?share_id=tracking';
  const reply=extra=>update(msg('/clean',-101,{reply_to_message:msg(link,-101,extra)}));
  assert.equal((await reply({})).text,link.split('?')[0]);
  for(const extra of [{from:{id:99}},{entities:[{type:'spoiler'}]},{has_media_spoiler:true},
    {has_protected_content:true},{entities:[{type:'text_link'}]},{forward_origin:{type:'user'}}]) {
    const r=await reply(extra);
    assert.equal(r.link_preview_options.is_disabled,true);
    assert.ok(!r.text.includes('abc123'));
  }
  for(const source of ['https://instagram.com.evil.example/p/SECRET/','https://user@instagram.com/p/SECRET/',
    'https://instagram.com:9090/p/SECRET/','https://instagram.com/direct/SECRET','https://fxinstagram.com/reel/SECRET/',
    'https://youtu.be/SECRET?access_token=secret','https://youtube.com/redirect?q=SECRET','https://t.me/+SECRET',
    'https://instagram.com/p/SECRET/?img_index=1&img_index=2','https://example.net/SECRET','secret '+link,
    'https://youtube.com/watch?v=SECRET&t='+'1'.repeat(1400)]) {
    const r=await update(msg('/clean '+source));
    assert.equal(r.link_preview_options.is_disabled,true);
    assert.doesNotMatch(r.text,/SECRET|tracking|abc123/i);
  }
  assert.equal(officialLink('www.youtube.com/watch?v=Qwerty&t=1m30s&feature=share'),'https://www.youtube.com/watch?v=Qwerty&t=1m30s');
  assert.equal(officialLink('https://x.com/name/status/987?utm_campaign=x'),'https://x.com/name/status/987');
  assert.equal(officialLink('https://www.tiktok.com/@name/video/123?is_from_webapp=1'),'https://www.tiktok.com/@name/video/123');
  assert.equal(officialLink('https://facebook.com/watch/?v=4321&fbclid=extra'),'https://facebook.com/watch/?v=4321');
});

test('privacy and reporting work privately without forwarding a report or exposing user input',async()=>{
  const page=await mf.dispatchFetch(origin+'/privacy');
  assert.equal(page.status,200);
  const html=await page.text();
  assert.match(html,/group admin privately/);
  assert.match(html,/Automatic replies/);
  assert.match(html,/permanently delete the original link-only message/);
  assert.match(html,/\/optout/);
  assert.match(html,/\/optin/);
  assert.match(html,/\/embeds on/);
  assert.match(html,/\/embeds off/);
  assert.match(html,/External previews are on by default/);
  assert.match(html,/header-only request/);
  assert.match(html,/fxinstagram.com.*mbedfx.app.*r.embeds.now.*tt.embeds.now.*fb.embeds.now.*fxtwitter.com/);
  assert.match(html,/24 hours/);
  assert.doesNotMatch(html,/<script|<iframe|-101|-102|webhook-secret-test/i);
  const info=await update(msg('/privacy',45));
  assert.ok(info.text.includes(origin+'/privacy'));
  const r=await update(msg('/report private details',45));
  assert.match(r.text,/admin privately/);
  assert.doesNotMatch(r.text,/private details/);
  assert.equal(r.link_preview_options.is_disabled,true);
  assert.equal(calls.length,1);
});

test('private deletion requires confirmation, resolves ownership across groups and leaves others alone',async()=>{
  const now=Math.floor(Date.now()/1000);
  for(const [chat,user] of [[-101,45],[-102,46]]) {
    await db.prepare('INSERT INTO post_controls VALUES(?,2,3,?,\'{}\',?,0)').bind(chat,user,now).run();
    await db.prepare('INSERT INTO message_originals VALUES(?,2,?,NULL,NULL,?)').bind(chat,JSON.stringify({user_id:user}),now).run();
    await db.prepare('INSERT INTO rewritten_messages VALUES(?,2,\'link\',NULL,?)').bind(chat,now).run();
    await db.prepare('INSERT INTO post_operations VALUES(?,?,2,\'{}\',\'callback\',\'done\',?)').bind('op'+user,chat,now).run();
    await db.prepare('INSERT INTO chat_stats VALUES(?,\'reddit\',?,1,?)').bind(chat,user,now).run();
    await db.prepare('INSERT INTO user_settings VALUES(?,0,\'key\',\'value\')').bind(user).run();
  }
  await db.prepare("INSERT INTO post_operations VALUES('pending',-101,20,?,'callback','pending',?)")
    .bind(JSON.stringify({original:{user_id:45}}),now).run();
  await update(msg('/deleteme confirm',-101));
  await update(msg('/embeds on',-102));
  assert.equal(await count('user_settings'),3);
  await update(msg('/optout'));
  assert.match((await update(msg('/deleteme',45))).text,/opt-outs/);
  await update(msg('/deleteme confirm',46));
  assert.equal(await count('post_controls'),2);
  const done=await update(msg('/deleteme confirm',45));
  assert.match(done.text,/Removed/);
  assert.equal(await count('optout_users'),0);
  for(const table of ['chat_stats','post_controls','message_originals','post_operations','rewritten_messages','user_settings'])
    assert.equal(await count(table),1,table);
  assert.equal((await db.prepare('SELECT user_id FROM post_controls').first()).user_id,46);
  assert.match((await update(msg('/deleteme confirm',45))).text,/Removed/);
  assert.equal(await count('post_controls'),1);
  assert.equal((await update(msg('https://x.com/name/status/123'))).link_preview_options.url,'https://fxtwitter.com/i/status/123');
});

test('the scheduled task prunes old history and stats without any provider requests',async()=>{
  const cutoff=Math.floor(Date.now()/1000)-86600;
  await db.prepare('UPDATE message_originals SET ts=?').bind(cutoff).run();
  await db.prepare('UPDATE chat_stats SET last_ts=?').bind(cutoff).run();
  await db.prepare('INSERT INTO deliveries VALUES(9001,\'done\',?)').bind(cutoff).run();
  calls.length=0;
  assert.equal((await mf.dispatchFetch(origin+'/cdn-cgi/handler/scheduled?cron=17+*+*+*+*')).status,200);
  assert.equal(await count('message_originals'),0);
  assert.equal(await count('chat_stats'),0);
  assert.equal((await db.prepare('SELECT * FROM deliveries WHERE update_id=9001').first()),null);
  assert.deepEqual(calls,[]);
});

test('the production network guard rejects media calls, third-party hosts and redirects',()=>{
  for(const url of ['https://api.telegram.org/bot123:test/sendVideo','https://api.telegram.org/bot123:test/getFile',
    'https://api.telegram.org.example/bot123:test/sendMessage','https://other.invalid/example','http://api.telegram.org/bot123:test/sendMessage'])
    assert.throws(()=>telegramOnly(url,{method:'POST'}),/Unsupported/);
});

test('staging requires a successful clean reply in the designated group',async()=>{
  await db.prepare('DELETE FROM release_checks').run();
  await update(msg('/clean https://www.youtube.com/watch?v=AbC123',-102));
  await update(msg('https://www.youtube.com/watch?v=AbC123'));
  await update(msg('/clean https://invalid.example'));
  assert.equal(await count('release_checks'),0);
  await update(msg('/clean https://www.youtube.com/watch?v=AbC123&utm_source=test'));
  const check=await db.prepare('SELECT nonce,build FROM release_checks').first();
  assert.deepEqual(check,{nonce:'clean:'+'a'.repeat(32),build:'b'.repeat(40)});
});

test('one queued delivery check only inspects the bot itself and stores aggregate flags',async()=>{
  const schedule=()=>mf.dispatchFetch(origin+'/cdn-cgi/handler/scheduled?cron=17+*+*+*+*');
  calls.length=0;
  const revision='b'.repeat(40);
  await db.prepare('INSERT INTO release_checks VALUES(?,?,?)').bind('check-delivery:'+revision,revision,Math.floor(Date.now()/1000)).run();
  assert.equal((await schedule()).status,200);
  assert.deepEqual(calls.map(c=>c.method).sort(),['getChatMember','getChatMember','getMe','getWebhookInfo']);
  const members=calls.filter(c=>c.method==='getChatMember');
  assert.ok(members.every(c=>c.data.user_id===765));
  assert.deepEqual(members.map(c=>c.data.chat_id).sort(),[-101,-102]);
  const receipt=await db.prepare("SELECT nonce FROM release_checks WHERE nonce LIKE 'delivery:%'").first();
  assert.equal(receipt.nonce,'delivery:webhook=1:active=2:admins=1:privacyOff=0:delete=1');
  calls.length=0;
  assert.equal((await schedule()).status,200);
  assert.deepEqual(calls,[]);
});

test('the immediate delivery check is single-use, short-lived, build-specific and read-only on Telegram',async()=>{
  calls.length=0;
  const token=digest('test-challenge'),revision='b'.repeat(40);
  const probe=t=>send('/admin/check-delivery',{},{Authorization:'Bearer '+t});
  const insert=(build,ts)=>db.prepare('INSERT OR REPLACE INTO release_checks VALUES(?,?,?)')
    .bind('verify-delivery:'+digest(token),build,ts).run();
  const now=Math.floor(Date.now()/1000);
  assert.equal((await probe(token)).status,403);
  await insert(revision,now-310);
  assert.equal((await probe(token)).status,403);
  await insert('c'.repeat(40),now);
  assert.equal((await probe(token)).status,403);
  await insert(revision,now);
  assert.equal((await probe(digest('wrong'))).status,403);
  assert.equal((await send('/admin/status',{},{Authorization:'Bearer '+token})).status,403);
  assert.deepEqual(calls,[]);
  assert.deepEqual(await (await probe(token)).json(),{ok:true});
  assert.equal((await probe(token)).status,403);
  assert.deepEqual(calls.map(c=>c.method).sort(),['getChatMember','getChatMember','getMe','getWebhookInfo']);
  assert.ok(calls.filter(c=>c.method==='getChatMember').every(c=>c.data.user_id===765));
});
