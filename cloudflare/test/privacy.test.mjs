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
  bindings:{ALLOWED_CHAT_IDS:'-101,-102',CONFIG_KEY:'ab'.repeat(32),SETUP_HASH:digest('setup'),
    ADMIN_HASH:digest('admin'),RELEASE_CHAT_ID:'-101',RELEASE_DRILL:'a'.repeat(32),WEBHOOK_SECRET:secret,WEBHOOK_URL:origin+'/webhook'},
  outboundService:async request=>{
    const url=new URL(request.url),method=url.pathname.split('/').at(-1);
    calls.push({host:url.hostname,method,data:await request.json()});
    const result=method==='getMe'?{id:765,is_bot:true,username:'ExampleBot'}:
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
  assert.equal(health.mode,'manual-official-links');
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

test('normal messages, unrelated groups, DMs, inline requests, former commands and buttons do nothing',async()=>{
  const raw='https://www.reddit.com/r/videos/comments/abc123/title/';
  const clean='/clean '+raw,before=await count('deliveries');
  for(const message of [msg(raw),msg(''),msg(clean,-999),msg(clean,45),msg(clean,-101,{sender_chat:{id:-101}}),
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
  await update(msg('/deleteme',45));
  await update(msg('/deleteme confirm',46));
  assert.equal(await count('post_controls'),2);
  const done=await update(msg('/deleteme confirm',45));
  assert.match(done.text,/Removed/);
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
  await update(msg('/clean https://invalid.example'));
  assert.equal(await count('release_checks'),0);
  await update(msg('/clean https://www.youtube.com/watch?v=AbC123&utm_source=test'));
  const check=await db.prepare('SELECT nonce,build FROM release_checks').first();
  assert.deepEqual(check,{nonce:'clean:'+'a'.repeat(32),build:'local'});
});
