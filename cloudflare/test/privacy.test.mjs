import {after,before,test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {Miniflare} from 'miniflare';
import {approvedChats,officialLink,telegramOnly} from '../src/privacy.js';
import {VERSION} from '../src/version.js';

const origin='https://bot.example',secret='webhook-secret-test',calls=[];
const digest=text=>createHash('sha256').update(text).digest('hex');
const bundle=new URL('../dist/worker.js',import.meta.url);
const mf=new Miniflare({modules:true,unsafeTriggerHandlers:true,scriptPath:bundle.pathname,
  d1Databases:{DB:'privacy-test'},r2Buckets:{MEDIA_BUCKET:'must-stay-unused'},compatibilityDate:'2026-08-06',
  bindings:{ALLOWED_CHAT_IDS:'-101,-102',CONFIG_KEY:'ab'.repeat(32),SETUP_HASH:digest('setup'),RELEASE_BUILD:'b'.repeat(40),
    ADMIN_HASH:digest('admin'),RELEASE_CHAT_ID:'-101',RELEASE_DRILL:'a'.repeat(32),WEBHOOK_SECRET:secret,WEBHOOK_URL:origin+'/webhook'},
  outboundService:async request=>{
    const url=new URL(request.url),method=url.pathname.split('/').at(-1);
    calls.push({host:url.hostname,method,data:await request.json()});
    const result=method==='getMe'?{id:765,is_bot:true,username:'ExampleBot',can_read_all_group_messages:false}:
      method==='getWebhookInfo'?{url:origin+'/webhook',allowed_updates:['message']}:
      method==='getChatMember'?{status:calls.at(-1).data.chat_id===-101?'administrator':'member'}:
      method==='sendMessage'?{message_id:128}:true;
    return Response.json({ok:true,result});
  }});
const send=(path,payload,headers={})=>mf.dispatchFetch(origin+path,{method:'POST',
  headers:{'Content-Type':'application/json',...headers},body:JSON.stringify(payload)});
let db,seq=0;
const msg=(text,chat=-101,extra={})=>({message_id:11,text,from:{id:45,is_bot:false},
  chat:{type:chat<0?'supergroup':'private',id:chat},...extra});
const hook=body=>send('/webhook',body,{'X-Telegram-Bot-Api-Secret-Token':secret});
async function update(message,fields={}) {
  calls.length=0;
  const r=await hook({update_id:++seq,message,...fields});
  assert.equal(r.status,200);
  assert.ok(calls.every(c=>c.host==='api.telegram.org'&&c.method==='sendMessage'));
  assert.ok(calls.length<=1);
  return calls[0]?.data;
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
  assert.doesNotMatch(text,/sendVideo|sendPhoto|sendMediaGroup|TelegramBot \(like TwitterBot\)|function instagramPost\(|function redditVideo\(/);
  const health=await (await mf.dispatchFetch(origin+'/health')).json();
  assert.equal(health.version,VERSION);
  assert.equal(health.mode,'automatic-official-links');
  assert.equal(health.approved_groups,2);
  assert.equal(health.saved_media,false);
  assert.equal(health.provider_options,0);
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

test('pasting posts automatically returns the official destination in both groups without saving content',async()=>{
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
    const r=await update(message);
    assert.equal(r.text,url+keep);
    assert.equal(r.chat_id,chat);
    assert.equal(r.message_thread_id,14);
    assert.equal(r.reply_parameters.message_id,message.message_id);
    assert.equal(r.reply_parameters.allow_sending_without_reply,false);
    assert.deepEqual(r.link_preview_options,{is_disabled:false,url:r.text,prefer_large_media:true});
    assert.equal((await (await hook({update_id:seq,message})).json()).duplicate,true);
    assert.equal(calls.length,1);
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
  assert.equal(result.text,a+'\n'+b);
  assert.equal(result.link_preview_options.url,a);
  const r=await update(msg('('+a+'), '+a+'?s=1\n'+b.slice(8)+'?igsh=secret'));
  assert.equal(r.text,a+'\n'+b);
  assert.equal(await update(msg((a+' ').repeat(9))),undefined);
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
  assert.equal((await update(msg(raw,-101,{from:{id:46}}))).text,raw);
  assert.equal((await update(msg(raw,-102))).text,raw);
  assert.equal((await update(msg('/clean '+raw))).text,raw);
  await update(msg('/optin',-101,{from:{id:46}}));
  assert.equal(await update(msg(raw)),undefined);
  assert.match((await update(msg('/optin'))).text,/on in this group/);
  assert.equal(await count('optout_users'),0);
  calls.length=0;
  assert.equal((await (await hook({update_id:skipped,message:msg(raw)})).json()).duplicate,true);
  assert.equal(calls.length,0);
  assert.equal((await update(msg(raw))).text,raw);
  await db.prepare('INSERT INTO blocked_users VALUES(-101,45)').run();
  assert.equal(await update(msg(raw)),undefined);
  await db.prepare('DELETE FROM blocked_users').run();
  await db.prepare('INSERT INTO chat_settings(chat_id,enabled) VALUES(-101,0)').run();
  assert.equal(await update(msg(raw)),undefined);
  await db.prepare('DELETE FROM chat_settings').run();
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
  assert.match(html,/\/optout/);
  assert.match(html,/\/optin/);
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
  assert.equal(receipt.nonce,'delivery:webhook=1:active=2:admins=1:privacyOff=0');
  calls.length=0;
  assert.equal((await schedule()).status,200);
  assert.deepEqual(calls,[]);
});
