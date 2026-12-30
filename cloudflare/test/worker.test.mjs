import worker from '../src/worker.js';
import {test,after,before} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {Miniflare} from 'miniflare';
import {applyProvider,fixLink,processText,stripTracking,platformFor} from '../src/links.js';
import {PROVIDERS} from '../src/config.js';
import {InvocationBudget,BudgetedDB,BudgetError,FREE_BUDGET} from '../src/budget.js';
import {JsonCache} from '../src/cache.js';
import {VERSION} from '../src/version.js';
import {Store} from '../src/store.js';
import {entityHTML,rewriteEntities,captureOriginal} from '../src/formatting.js';
import {runHealthChecks,probeURL,usableMetadata,probePlan,CONTENT_SAMPLES,OBSERVATION_SAMPLES} from '../src/health.js';
import {pickHealthy,quarantined} from '../src/provider-policy.js';
import {diagnosticURL} from '../src/diagnostics.js';
import {linkIdentity,messageSource,formatRepost,providerMatches} from '../src/messages.js';
import {musicLink} from '../src/music.js';
import {postCallback} from '../src/posts.js';
import {permissionStatus} from '../src/status.js';
import {Telegram,TelegramError} from '../src/telegram.js';

const bootstrap='private-test-setup-key-32-characters';
const adminKey='private-test-admin-key-32-characters';
const releaseChat=-9001;
const releaseBuild='a'.repeat(40);
const releaseDrill='d'.repeat(32);
const hash=s=>createHash('sha256').update(s).digest('hex');
const token='123456:abcdefghijklmnopqrstuvwxyz123456789';
const providerCalls=[];let providerResponse=null;
const calls=[];let failure=null,editFailure=null,deleteFail=false,backup={};
const mf=new Miniflare({modules:true,unsafeTriggerHandlers:true,scriptPath:new URL('../dist/legacy-fixture.js',import.meta.url).pathname,
  // The installed workerd binary supports compatibility through 2026-08-06.
  compatibilityDate:'2026-08-06',d1Databases:{DB:'kkinstafix-test'},
  bindings:{CONFIG_KEY:'a1'.repeat(32),SETUP_HASH:hash(bootstrap),ADMIN_HASH:hash(adminKey),RELEASE_CHAT_ID:String(releaseChat),RELEASE_BUILD:releaseBuild,RELEASE_DRILL:releaseDrill,WEBHOOK_SECRET:'webhook-test-secret',WEBHOOK_URL:'https://bot.example/webhook'},
  outboundService:async request=>{
    const url=new URL(request.url);
    if(url.host!=='api.telegram.org'&&providerResponse){providerCalls.push(url.href);return providerResponse(url);}
    assert.equal(url.host,'api.telegram.org','tests must not make external provider requests');
    if(url.pathname.startsWith('/file/'))return Response.json(backup);
    const method=url.pathname.split('/').at(-1),data=await request.json();calls.push({method,data});
    const visibleText=data.parse_mode==='HTML'?data.text?.replace(/<[^>]*>/g,'').replace(/&(amp|lt|gt|quot|#39);/g,'x'):data.text;
    if(['sendMessage','editMessageText'].includes(method)&&visibleText.length>4096)return Response.json({ok:false,error_code:400,description:'message is too long'});
    if(method==='getFile')return Response.json({ok:true,result:{file_id:'backup',file_path:'test.json',file_size:1000}});
    if(method==='getWebhookInfo')return Response.json({ok:true,result:{url:'https://bot.example/webhook',pending_update_count:0}});
    if(method==='getMe')return Response.json({ok:true,result:{id:123456,is_bot:true,username:'KkInstaFixBot'}});
    if(method==='getChatMember')return Response.json({ok:true,result:{status:data.user_id===7?'administrator':'member'}});
    if(method==='editMessageText'&&editFailure){const value=editFailure;if(value.once)editFailure=null;return Response.json({ok:false,error_code:value.code,description:value.description??'cannot edit',parameters:{retry_after:5}});}
    if(method==='deleteMessage'&&deleteFail)return Response.json({ok:false,error_code:403,description:'cannot delete'});
    if(method==='sendMessage'&&failure){const value=failure;if(failure.once)failure=null;return Response.json({ok:false,error_code:value.code,description:value.description??'cannot send',parameters:{retry_after:5}});}
    return Response.json({ok:true,result:method==='sendMessage'?{message_id:1000+calls.length,chat:{id:data.chat_id,type:'supergroup'},text:data.text}:true});
  }});
let db;
before(async()=>{
  db=await mf.getD1Database('DB');
  const schema=await readFile(new URL('../schema.sql',import.meta.url),'utf8');
  // D1 exec accepts one complete statement per line; SQL has no semicolons in literals.
  for(const statement of schema.split(';').map(s=>s.trim()).filter(Boolean))await db.prepare(statement).run();
});
after(()=>mf.dispose());
const dispatch=(path,body,headers={})=>mf.dispatchFetch('https://bot.example'+path,{method:body?'POST':'GET',headers:{'Content-Type':'application/json',...headers},body:body?JSON.stringify(body):undefined});
let id=0;
const message=(text,user=5,chat=-1001,extra={})=>({message_id:++id,chat:{id:chat,type:'supergroup'},from:{id:user,first_name:'Alice <3 & Bob'},text,...extra});
const update=async m=>{
  // Tests mutate D1 health rows directly; invalidate the edge copy to observe those writes.
  await mf.purgeCache();
  const body=m.update_id?m:{update_id:++id,message:m};
  const response=await dispatch('/webhook',body,{'X-Telegram-Bot-Api-Secret-Token':'webhook-test-secret'});
  return {response,body};
};

for(const [raw,expected] of [
  ['https://twitter.com/u/status/1?s=20&t=tracking','https://twitter.com/u/status/1'],
  ['https://instagram.com/reel/abc?igsh=xyz','https://instagram.com/reel/abc'],
  ['https://youtu.be/abc?si=tracking&t=30','https://www.youtube.com/watch?v=abc&t=30'],
  ['https://youtube.com/shorts/abc?si=tracking','https://www.youtube.com/watch?v=abc'],
  ['https://amazon.co.uk/title/dp/B00ABC1234?tag=x','https://amazon.co.uk/dp/B00ABC1234'],
  ['https://example.com/a?keep=1&utm_source=x#frag','https://example.com/a?keep=1#frag'],
  ['https://weibo.com/123','https://weibo.com/123'],
  ['https://instagram.com/user/','https://instagram.com/user/'],
  ['https://vxtwitter.com/u/status/1','https://twitter.com/u/status/1'],
])test('link parity: '+raw,async()=>assert.equal((await fixLink(raw)).url,expected));

test('disabled platforms remain completely unchanged',async()=>assert.equal((await fixLink('https://twitter.com/u/status/1?t=x',{}, {}, {twitter:0})).url,'https://twitter.com/u/status/1?t=x'));
test('no-account frontend retains separate preview',async()=>assert.deepEqual(await fixLink('https://twitter.com/u/status/1',{}, {twitter:'xcancel'}),{url:'https://xcancel.com/u/status/1',preview:'https://vxtwitter.com/u/status/1',platform:'twitter',key:'xcancel',previewKey:'vx',raw:'https://twitter.com/u/status/1'}));
test('multiple URLs keep message context, punctuation and fragments',async()=>{
  const r=await processText('See https://twitter.com/u/status/1, and https://example.com/a?utm_source=x#frag.',{}, {}, {});
  assert.equal(r.text,'See https://twitter.com/u/status/1, and https://example.com/a#frag.');
});
test('YouTube timestamps and functional generic parameters survive cleaning',()=>assert.equal(stripTracking('https://youtube.com/watch?v=id&t=30&si=x'),'https://youtube.com/watch?v=id&t=30'));
test('provider matching refuses lookalike domains',()=>assert.equal(platformFor(new URL('https://twitter.com.evil.example/u')),null));
test('share links expand under bounded redirects',async()=>{
  const calls=[];const r=await fixLink('https://vm.tiktok.com/abc',{}, {}, {},async url=>{calls.push(url);return new Response(null,{status:302,headers:{location:'https://www.tiktok.com/@u/video/1'}});});
  assert.equal(r.url,'https://tiktokez.com/@u/video/1');assert.equal(r.preview,'https://tnktok.com/@u/video/1');assert.equal(calls.length,1);
});
test('Reddit post IDs work without a redirect and respect the selected provider and disabled chats',async()=>{
  const calls=[];
  const blocked=async url=>{calls.push(url);throw new Error('No redirect');};
  const raw='https://redd.it/1ab2cde/?share_id=secret&utm_source=share';
  const canonical='https://www.reddit.com/comments/1ab2cde';
  const fixed=await fixLink(raw,{}, {}, {},blocked);
  assert.equal(fixed.platform,'reddit');
  assert.equal(fixed.url,canonical);
  assert.equal(fixed.preview,'https://vxreddit.com/comments/1ab2cde');
  assert.equal((await fixLink(raw,{}, {}, {},blocked,true)).url,canonical);
  assert.deepEqual(await fixLink(raw,{}, {}, {reddit:0},blocked),{url:raw});
  const privacy=await fixLink(raw,{}, {reddit:'redlib'}, {},blocked);
  assert.equal(privacy.url,'https://redlib.org/comments/1ab2cde');
  assert.equal(privacy.preview,fixed.preview);
  const mixed=await processText('Watch https://redd.it/fcim8n, then https://youtu.be/abc?t=15.',{}, {}, {},blocked);
  assert.equal(mixed.text,'Watch https://www.reddit.com/comments/fcim8n, then https://www.youtube.com/watch?v=abc&t=15.');
  assert.deepEqual(calls,[]);
});
test('Reddit media hosts, opaque shares and ambiguous paths do not become guessed post IDs',async()=>{
  const calls=[];
  const blocked=async url=>{calls.push(url);return new Response(null,{status:503});};
  for(const url of ['https://v.redd.it/1ab2cde','https://i.redd.it/1ab2cde','https://redd.it.example.org/1ab2cde']) {
    assert.equal((await fixLink(url,{}, {}, {},blocked)).url,url);
  }
  assert.deepEqual(calls,[]);
  const unresolved=['https://redd.it/login','https://redd.it/1ab2cde/more','https://redd.it/fcim8n?comment=abc',
    'https://redd.it/fcim8n#reply','https://www.reddit.com/r/test/s/1ab2cde'];
  for(const url of unresolved)assert.equal((await fixLink(url,{}, {}, {},blocked)).url,url);
  assert.deepEqual(calls,unresolved);
  const resolved=await fixLink('https://redd.it/abcdef',{}, {}, {},async url=>{
    calls.push(url);return new Response(null,{status:301,headers:{location:'https://www.reddit.com/comments/abcdef'}});
  });
  assert.equal(calls.at(-1),'https://redd.it/abcdef');
  assert.equal(resolved.preview,'https://vxreddit.com/comments/abcdef');
});
test('TikTok short links get an equivalent proxy when expansion fails',async()=>{
  const blocked=async()=>new Response(null,{status:403});
  for(const [input,target] of [
    ['https://vm.tiktok.com/abc/?_t=secret','https://vm.tiktokez.com/abc/'],
    ['https://vt.tiktok.com/abc/','https://vt.tiktokez.com/abc/'],
    ['https://www.tiktok.com/t/abc/','https://tiktokez.com/t/abc/'],
    ['https://vm.tiktokez.com/abc/?_t=secret','https://vm.tiktokez.com/abc/'],
  ]) {
    const result=await fixLink(input,{},{},{},blocked);
    assert.equal(result.url,target);
    assert.equal(result.preview,target);
  }
});
test('TikTok landing pages never replace the share code or poison the expansion cache',async()=>{
  const raw='https://vm.tiktok.com/ZNew2Xa1j/?_t=private';
  const cache=new JsonCache(memoryCache(),'https://bot.example');
  let calls=0;
  const redirect=location=>async()=>{
    calls++;
    return new Response(null,{status:302,headers:{location}});
  };
  for(const destination of ['https://www.tiktok.com/?_r=1','https://www.tiktok.com/login?redirect=home',
    'https://tiktok.com.example.org/@name/video/456','https://www.tiktok.com:8888/@name/video/456']){
    const result=await fixLink(raw,{},{},{},redirect(destination),false,{},cache);
    assert.equal(result.url,'https://vm.tiktokez.com/ZNew2Xa1j/');
    assert.equal(result.preview,result.url);
  }
  const valid=redirect('https://www.tiktok.com/@u/video/456?_r=1');
  assert.equal((await fixLink(raw,{},{},{},valid,false,{},cache)).url,'https://tiktokez.com/@u/video/456');
  assert.equal((await fixLink(raw,{},{},{},valid,false,{},cache)).url,'https://tiktokez.com/@u/video/456');
  assert.equal(calls,5);
  const home=redirect('https://www.tiktok.com/?_r=1');
  for(const link of ['https://vt.tiktok.com/abc/','https://www.tiktok.com/t/abc/']){
    assert.equal((await fixLink(link+'?_t=private',{},{},{},home,true)).url,link);
  }
});
test('same-host social shares stop on a real post and keep the original on a login redirect',async()=>{
  for(const [raw,path] of [
    ['https://www.tiktok.com/t/code/','/@artist/photo/123'],
    ['https://www.instagram.com/share/reel/code/','/reel/ABC/'],
    ['https://www.reddit.com/r/example/s/code/','/r/example/comments/abc/post/'],
  ]){
    const calls=[];
    const resolve=location=>fixLink(raw,{},{},{},async url=>{
      calls.push(url);
      return new Response(null,{status:302,headers:{location}});
    },true);
    assert.equal((await resolve(path)).url,new URL(path,raw).href);
    assert.equal((await resolve('/accounts/login/?next=private')).url,raw);
    assert.deepEqual(calls,[raw,raw]);
  }
});
test('TikTok click-through is independent of preview health, while /clean keeps the input host',async()=>{
  const input='https://www.tiktok.com/@u/video/123?_t=secret';
  const stamp=Math.floor(Date.now()/1000);
  const health={tiktok:Object.fromEntries(Object.keys(PROVIDERS.tiktok.options).map(key=>[key,{checked_at:stamp,cooldown_until:stamp+600}]))};
  assert.equal((await fixLink(input,{},{},{},fetch,false,health)).url,'https://tiktokez.com/@u/video/123');
  assert.equal((await fixLink(input,{},{},{},fetch,true)).url,'https://www.tiktok.com/@u/video/123');
  assert.equal((await fixLink(input,{},{},{tiktok:0})).url,input);
});
test('HTTP 403 on a provider does not prematurely declare a link failed',async()=>{
  let count=0;const r=await fixLink('https://twitter.com/u/status/1',{}, {}, {},async()=>{count++;return new Response(null,{status:403});});
  assert.equal(r.url,'https://twitter.com/u/status/1');assert.equal(r.preview,'https://vxtwitter.com/u/status/1');assert.equal(count,0);
});
test('too many links are bounded below Worker subrequest limits',async()=>assert.equal((await processText(Array.from({length:9},(_,i)=>`https://x.com/u/status/${i}`).join(' '),{}, {}, {})).tooMany,true));
test('webhook rejects forged requests before activation',async()=>assert.equal((await dispatch('/webhook',{update_id:123})).status,403));
test('private setup requires authorization',async()=>assert.equal((await dispatch('/setup',{token})).status,403));
test('setup page renders without leaking activation keys',async()=>{const r=await dispatch('/setup');assert.equal(r.status,200);assert.match(await r.text(),/Telegram bot token/);assert.equal(r.headers.get('Referrer-Policy'),'no-referrer');});
test('activation verifies bot and registers authenticated webhook without dropping updates',async()=>{
  const r=await dispatch('/setup',{token},{Authorization:'Bearer '+bootstrap});const activation=await r.json();assert.equal(r.status,200,JSON.stringify(activation));assert.equal(activation.username,'KkInstaFixBot');
  const call=calls.find(c=>c.method==='setWebhook');assert.equal(call.data.url,'https://bot.example/webhook');assert.equal(call.data.drop_pending_updates,false);assert.equal(call.data.max_connections,1);
  const stored=await db.prepare('SELECT * FROM runtime_config').first();assert.equal(stored.activated,1);assert.ok(!stored.token_cipher.includes(token));
});
test('activation link is closed after success',async()=>assert.equal((await dispatch('/setup',{token},{Authorization:'Bearer '+bootstrap})).status,409));
test('public health reports the build without D1 or secrets',async()=>{
  const response=await worker.fetch(new Request('https://bot.example/health'), {RELEASE_BUILD:releaseBuild});
  const body=await response.json();
  assert.equal(body.build,releaseBuild);
  assert.equal(body.version,VERSION);
  assert.equal(body.active,undefined);
});
test('normal rewrite sends first, escapes HTML and deletes original once',async()=>{
  calls.length=0;const {response}=await update(message('https://twitter.com/u/status/100'));assert.equal(response.status,200);
  const send=calls.find(c=>c.method==='sendMessage');assert.match(send.data.text,/href="https:\/\/twitter.com\//);assert.match(send.data.text,/Alice &lt;3 &amp; Bob/);
  assert.equal(send.data.link_preview_options.url,'https://vxtwitter.com/u/status/100');assert.match(send.data.reply_markup.inline_keyboard.flat().find(b=>b.callback_data).callback_data,/^e:twitter:/);
  assert.deepEqual(calls.map(c=>c.method),['sendMessage','deleteMessage']);
});
test('duplicate webhook delivery never sends twice',async()=>{
  calls.length=0;const body={update_id:++id,message:message('https://twitter.com/u/status/101')};await update(body);await update(body);
  assert.equal(calls.filter(c=>c.method==='sendMessage').length,1);
});
test('opt-out persists per user and chat while others continue',async()=>{
  await update(message('/optout',6,-1002));calls.length=0;
  await update(message('https://twitter.com/u/status/102',6,-1002));assert.equal(calls.length,0);
  await update(message('https://twitter.com/u/status/103',5,-1002));assert.equal(calls.filter(c=>c.method==='sendMessage').length,1);
  assert.ok(await db.prepare('SELECT * FROM optout_users WHERE chat_id=-1002 AND user_id=6').first());
  await update(message('/optin',6,-1002));calls.length=0;await update(message('https://twitter.com/u/status/104',6,-1002));assert.equal(calls.filter(c=>c.method==='sendMessage').length,1);
});
test('send permission failure preserves original and releases dedup for a new attempt',async()=>{
  failure={code:403};calls.length=0;const m=message('https://twitter.com/u/status/105',5,-1003);await update(m);
  assert.deepEqual(calls.map(c=>c.method),['sendMessage']);assert.equal((await db.prepare("SELECT * FROM recent_events WHERE kind='fix' AND chat_id=-1003").all()).results.length,0);
  failure=null;calls.length=0;await update({...m,message_id:++id});assert.deepEqual(calls.map(c=>c.method),['sendMessage','deleteMessage']);
});
test('flood control requests Telegram retry without a burst or premature deletion',async()=>{
  failure={code:429};calls.length=0;const {response,body}=await update(message('https://twitter.com/u/status/106',5,-1004));
  assert.equal(response.status,503);assert.equal(response.headers.get('Retry-After'),'5');assert.equal(calls.length,1);
  assert.equal(await db.prepare('SELECT * FROM deliveries WHERE update_id=?').bind(body.update_id).first(),null);failure=null;
});
test('format rejection falls back to useful rewritten text',async()=>{
  failure={code:400,once:true};calls.length=0;await update(message('https://twitter.com/u/status/107',5,-1005));
  const sends=calls.filter(c=>c.method==='sendMessage');assert.equal(sends.length,2);assert.ok(sends[1].data.entities.some(e=>e.type==='text_link'&&e.url.startsWith('https://twitter.com/')));assert.ok(!sends[1].data.parse_mode);
});
test('delete permission failure does not resend or erase delivery',async()=>{
  deleteFail=true;calls.length=0;await update(message('https://twitter.com/u/status/108',5,-1006));
  assert.deepEqual(calls.map(c=>c.method),['sendMessage','deleteMessage']);deleteFail=false;
});
for(const kind of ['edited_message','channel_post','edited_channel_post'])test(kind+' reaches link rewrite',async()=>{
  calls.length=0;await update({update_id:++id,[kind]:message('https://twitter.com/u/status/'+id,5,-2000-id)});
  assert.equal(calls.filter(c=>c.method==='sendMessage').length,1);assert.equal(calls.filter(c=>c.method==='deleteMessage').length,0);
});
test('caption preserves media and reply/thread context',async()=>{
  calls.length=0;await update(message(undefined,5,-2008,{caption:'Photo https://twitter.com/u/status/111',message_thread_id:42}));
  const send=calls.find(c=>c.method==='sendMessage');assert.equal(send.data.message_thread_id,42);assert.ok(send.data.reply_parameters.message_id);assert.ok(!calls.some(c=>c.method==='deleteMessage'));
});
test('regular users cannot change providers',async()=>{
  calls.length=0;await update(message('/setprovider twitter fx',5,-2009));assert.match(calls.find(c=>c.method==='sendMessage').data.text,/Only admins/);
  assert.equal(await db.prepare('SELECT * FROM provider_settings WHERE chat_id=-2009').first(),null);
});
test('admin provider choice persists and is applied',async()=>{
  await update(message('/setprovider twitter fx',7,-2010));calls.length=0;await update(message('https://twitter.com/u/status/112',5,-2010));assert.equal(calls.find(c=>c.method==='sendMessage').data.link_preview_options.url,'https://fxtwitter.com/u/status/112');
});
test('per-message provider button edits the bot post',async()=>{
  calls.length=0;await update({update_id:++id,callback_query:{id:'callback1',from:{id:5},data:'e:twitter:1',message:{message_id:1000,chat:{id:-2010,type:'supergroup'},text:'https://vxtwitter.com/u/status/112'}}});
  assert.deepEqual(calls.map(c=>c.method),['editMessageText','answerCallbackQuery']);assert.equal(calls[0].data.link_preview_options.url,'https://fxtwitter.com/u/status/112');assert.match(calls[0].data.text,/twitter.com/);
});
test('inline links are answered without membership or deleting anything',async()=>{
  calls.length=0;await update({update_id:++id,inline_query:{id:'inline1',from:{id:5},query:'https://twitter.com/u/status/113'}});
  assert.equal(calls.length,1);assert.equal(calls[0].method,'answerInlineQuery');assert.match(calls[0].data.results[0].input_message_content.message_text,/twitter.com/);
});
test('transport timeout is not blindly retried by fallback chain',async()=>{
  let count=0;const tg=new Telegram(token,async()=>{count++;throw new Error('timeout');});
  await assert.rejects(()=>tg.deliver(-1,'html','plain'),e=>e instanceof TelegramError&&e.code===0);assert.equal(count,1);
});
test('saved URL deliveries share the full media deadline, including edits and album recovery',async t=>{
  let clock=1000;
  t.mock.method(Date,'now',()=>clock);
  const tg=new Telegram('test');
  const sent=[];
  const video={type:'video/mp4',size:12_600_000,url:'https://bot.example/saved/a'};
  const photo={...video,type:'image/jpeg',size:1234};
  const album={...photo,album:[photo.url,'https://bot.example/saved/b']};
  tg.call=async(method,body,timeout)=>{
    sent.push([method,timeout]);
    return method==='sendMediaGroup'?[{message_id:1},{message_id:2}]:{message_id:1};
  };
  for(const saved of [video,photo,album])await tg.sendSavedMedia(-1,saved,'caption',{});
  await tg.sendSavedMedia(-1,video,'caption',{},undefined,null,1);
  assert.deepEqual(sent,[['sendVideo',25000],['sendPhoto',25000],['sendMediaGroup',25000],['editMessageMedia',25000]]);
  for(const saved of [video,album]) {
    const times=[];
    tg.call=async(method,body,timeout)=>{
      times.push(timeout);
      if(times.length===1){clock+=6000;throw new TelegramError(400,'Invalid file id');}
      return saved.album?[{message_id:1},{message_id:2}]:{message_id:1};
    };
    await tg.sendSavedMedia(-1,saved,'caption',{},undefined,saved.album?['a','b']:['a']);
    assert.deepEqual(times,[25000,19000]);
  }
});
test('expired media deadline after a rejected cached ID does not start another transfer',async t=>{
  let clock=5000,attempts=0;
  t.mock.method(Date,'now',()=>clock);
  const tg=new Telegram('test');
  tg.call=async()=>{attempts++;clock+=25001;throw new TelegramError(400,'Invalid file id');};
  const saved={type:'video/mp4',size:1024,url:'https://bot.example/saved/a'};
  const result=await tg.sendSavedMedia(-1,saved,'',{},undefined,['stale']);
  assert.equal(result.messages,null);
  assert.equal(attempts,1);
});
test('media timeout and connection error remain distinct and neither triggers a resend',async t=>{
  const timeouts=[];
  let expired=true;
  t.mock.method(AbortSignal,'timeout',ms=>{
    timeouts.push(ms);
    return expired?AbortSignal.abort(new DOMException('Timed out','TimeoutError')):new AbortController().signal;
  });
  const tg=new Telegram('test',async()=>{throw Error('Offline');});
  const saved={type:'video/mp4',size:1024,url:'https://bot.example/saved/a'};
  for(expired of [true,false]) {
    await assert.rejects(tg.sendSavedMedia(-1,saved,'',{}),
      e=>e instanceof TelegramError&&e.code===0&&e.timedOut===expired);
  }
  await assert.rejects(tg.send(-1,'text'),e=>e.code===0);
  assert.equal(timeouts.length,3);
  assert.ok(timeouts.slice(0,2).every(ms=>ms>24000&&ms<=25000));
  assert.equal(timeouts[2],10000);
});
test('a progress edit omits an expired copy and never sends a second message',async t=>{
  const calls=[];
  t.mock.method(globalThis,'setTimeout',fn=>{fn();return undefined;});
  const tg=new Telegram('test');
  tg.call=async(method,body)=>{calls.push({method,body});return {message_id:12};};
  const finish=tg.previewProgress(-1,123,34);
  await finish(false,{url:'https://bot.example/old',expires:1});
  assert.deepEqual(calls.map(c=>c.method),['sendMessage','editMessageText']);
  assert.equal(calls[1].body.reply_markup,undefined);
});
test('partial or repeated album receipts and malformed send confirmations stop without retrying',async()=>{
  const saved={type:'image/jpeg',album:['https://example.org/a','https://example.org/b']};
  for(const result of [[{message_id:1}],[{message_id:1},{message_id:1}],[{message_id:1},{}]]){
    let count=0;
    const tg=new Telegram('test',async()=>{count++;return Response.json({ok:true,result});});
    await assert.rejects(()=>tg.sendSavedMedia(-1,saved,'caption',{}),e=>e instanceof TelegramError&&e.code===0);
    assert.equal(count,1);
  }
  let attempts=0;
  const tg=new Telegram('test',async()=>{attempts++;return new Response('Bad Request',{status:400});});
  await assert.rejects(()=>tg.deliver(-1,'html','plain'),e=>e instanceof TelegramError&&e.code===0);
  assert.equal(attempts,1);
});
test('a renewed copy with the same key and size cannot be uploaded for an older saved link',async()=>{
  const expires=Math.floor(Date.now()/1000)+3600;
  const saved={type:'video/mp4',key:'daily/sample',size:128,expires,url:'https://example.org/saved'};
  let cancelled=false;
  const tg=new Telegram('test',async()=>Response.json({ok:false,error_code:400,description:'WEBPAGE_CURL_FAILED'}));
  const result=await tg.sendSavedMedia(-1,saved,'caption',{},async()=>({
    body:new ReadableStream({cancel(){cancelled=true;}}),size:saved.size,
    customMetadata:{expires:String(expires+1)},httpMetadata:{contentType:saved.type},
  }));
  assert.equal(result.messages,null);
  assert.equal(cancelled,true);
});


test('album recovery refuses expired, replaced, missing or oversized photos and releases all reads',async()=>{
  const keys=['a','b','c','d'].map(c=>'daily/'+c.repeat(64));
  const expires=Math.floor(Date.now()/1000)+120;
  const album=keys.map(key=>'https://bot.example/saved/'+key+'/'+expires+'/'+'e'.repeat(64));
  const saved={key:keys[0],url:album[0],album,expires,type:'image/jpeg',size:100};
  for(const problem of ['expired','order','changed','missing','error','video','size','total']) {
    let requests=0,reads=0,opened=0,cancelled=0;
    const tg=new Telegram('test',async()=>{
      requests++;
      return Response.json({ok:false,error_code:400,description:'Bad Request: failed to get HTTP URL content'},{status:400});
    });
    const open=async key=>{
      reads++;
      const i=keys.indexOf(key);
      if(i===2&&problem==='missing')return null;
      if(i===2&&problem==='error')throw Error('Storage temporarily unavailable');
      opened++;
      return {body:new ReadableStream({cancel(){cancelled++;}}),
        size:i===2&&problem==='size'?5_000_001:i&&problem==='total'?4_500_000:100,
        httpMetadata:{contentType:i===2&&problem==='video'?'video/mp4':'image/jpeg'},
        customMetadata:{expires:String(expires+(i===2&&problem==='changed'?1:0)),
          album:(problem==='order'?keys.slice(1).reverse():keys.slice(1)).join(',')}};
    };
    const entry=problem==='expired'?{...saved,expires:expires-180}:saved;
    const result=await tg.sendSavedMedia(-1,entry,'caption',{},open);
    assert.equal(result.messages,null,problem);
    assert.equal(requests,1,problem);
    assert.equal(reads,problem==='expired'?0:problem==='order'?1:4,problem);
    assert.equal(cancelled,opened,problem);
  }
});

test('album errors unrelated to a URL download never trigger another upload',async()=>{
  const saved={album:['https://example.org/a','https://example.org/b'],expires:Math.floor(Date.now()/1000)+60};
  for(const [code,description] of [[400,'Caption is too long'],[403,'Forbidden'],[502,'WEBPAGE_CURL_FAILED']]) {
    let requests=0,reads=0;
    const tg=new Telegram('test',async()=>{
      requests++;
      return Response.json({ok:false,error_code:code,description},{status:code});
    });
    const send=tg.sendSavedMedia(-1,{...saved,url:saved.album[0]},'caption',{},async()=>{reads++;});
    if(code===502)await assert.rejects(send,e=>e instanceof TelegramError&&e.code===0);
    else assert.equal((await send).messages,null);
    assert.equal(requests,1);
    assert.equal(reads,0);
  }
});

test('interrupted pre-send processing remains retryable without concurrent duplicates',async()=>{
  const m=message('https://twitter.com/u/status/120',5,-2020),body={update_id:++id,message:m};
  await db.prepare("INSERT INTO deliveries VALUES(?,'processing',?)").bind(body.update_id,Math.floor(Date.now()/1000)).run();
  calls.length=0;assert.equal((await update(body)).response.status,503);assert.equal(calls.length,0);
  await db.prepare('UPDATE deliveries SET ts=ts-121 WHERE update_id=?').bind(body.update_id).run();
  assert.equal((await update(body)).response.status,200);assert.equal(calls.filter(c=>c.method==='sendMessage').length,1);
});
test('ambiguous in-flight send is not sent twice on webhook redelivery',async()=>{
  const body={update_id:++id,message:message('https://twitter.com/u/status/121',5,-2021)};
  await db.prepare("INSERT INTO deliveries VALUES(?,'sending',?)").bind(body.update_id,Math.floor(Date.now()/1000)-200).run();
  calls.length=0;assert.equal((await update(body)).response.status,200);assert.equal(calls.length,0);
});
test('admin JSON import preserves opt-outs and individual settings',async()=>{
  backup={version:1,chat_id:-2022,settings:{sender_mode:'none'},providers:{twitter:'fx'},
    muted_users:[],optout_users:[8],platform_overrides:{spotify:0},
    user_settings:[{user_id:8,chat_id:-2022,key:'sender_mode',value:'username'}]};
  const m=message('/import',7,-2022,{document:{file_id:'backup',file_size:1000}});calls.length=0;
  assert.equal((await update(m)).response.status,200);
  assert.match(calls.find(c=>c.method==='sendMessage').data.text,/Settings restored/);
  assert.ok(await db.prepare('SELECT * FROM optout_users WHERE chat_id=-2022 AND user_id=8').first());
  assert.equal((await db.prepare('SELECT * FROM user_settings WHERE chat_id=-2022 AND user_id=8').first()).value,'username');
});

test('diagnostics require the private admin key even after activation',async()=>{
  assert.equal((await dispatch('/admin/status',{})).status,403);
  assert.equal((await dispatch('/admin/status',{}, {Authorization:'Bearer '+bootstrap})).status,403);
  assert.equal((await dispatch('/admin/status',{}, {Authorization:adminKey})).status,403);
  const response=await dispatch('/admin/status',{}, {Authorization:'Bearer '+adminKey});
  assert.equal(response.status,200);const body=await response.text();assert.ok(!body.includes(token));assert.match(body,/expected_webhook/);
});

for(const [platform,key,raw,expected] of [
  ['instagram','zz','https://instagram.com/reel/abc?psln=tracking','https://zzinstagram.com/reel/abc'],
  ['instagram','uu','https://instagram.com/p/abc','https://uuinstagram.com/p/abc'],
  ['instagram','igfix','https://instagram.com/reel/123','https://instagramfix.com/reel/123'],
  ['twitter','embeds','https://x.com/u/status/1','https://x.embeds.now/u/status/1'],
  ['reddit','embeds','https://www.reddit.com/r/sub/comments/abc/?share_id=secret','https://r.embeds.now/r/sub/comments/abc/'],
  ['threads','fz','https://threads.net/@u/post/abc','https://fzthreads.com/@u/post/abc'],
  ['threads','embeds','https://threads.com/@u/post/abc','https://th.embeds.now/@u/post/abc'],
  ['tiktok','embeds','https://tiktok.com/@u/video/1','https://tt.embeds.now/@u/video/1'],
  ['bluesky','embeds','https://bsky.app/profile/u/post/abc','https://bs.embeds.now/profile/u/post/abc'],
  ['spotify','embeds','https://open.spotify.com/track/abc?si=secret','https://sp.embeds.now/track/abc'],
  ['twitter','ez','https://x.com/u/status/1','https://xeezz.com/u/status/1'],
  ['twitter','twittpr','https://x.com/u/status/1','https://twittpr.com/u/status/1'],
  ['tiktok','ez','https://tiktok.com/@u/video/1','https://tiktokez.com/@u/video/1'],
  ['tiktok','kk','https://tiktok.com/@u/video/1','https://kktiktok.com/@u/video/1'],
  ['tiktok','fix','https://tiktok.com/@u/video/1','https://fixtiktok.com/@u/video/1'],
  ['facebook','bed','https://facebook.com/reel/123','https://facebed.seria.moe/reel/123'],
  ['facebook','cot','https://facebook.com/share/r/abc/','https://facecot.com/share/r/abc/'],
  ['facebook','embeds','https://facebook.com/watch/?v=123','https://fb.embeds.now/watch/?v=123'],
  ['threads','fix','https://threads.net/@u/post/abc','https://fixthreads.seria.moe/@u/post/abc'],
  ['bilibili','ez','https://bilibili.com/video/BV1g4KKe3EoP','https://bilibiliez.com/video/BV1g4KKe3EoP'],
  ['pinterest','ez','https://pinterest.com/pin/123','https://pinterestez.com/pin/123'],
])test(`updated provider mapping: ${platform}/${key}`,async()=>{
  const fixed=await fixLink(raw,{}, {[platform]:key});
  assert.equal(fixed.preview,expected);
});
test('removed provider selection safely falls back to working default',async()=>{
  assert.equal((await fixLink('https://instagram.com/reel/abc',{}, {instagram:'ez'})).preview,'https://ig.embeds.now/reel/abc');
  assert.equal((await fixLink('https://tiktok.com/@u/video/1',{}, {tiktok:'vx'})).preview,'https://tnktok.com/@u/video/1');
});
test('mBedFX routes the shared host by platform prefix and preserves official link identity',async()=>{
  const choices={instagram:'mbed',facebook:'mbed'};
  for(const [platform,prefix,path,query,tracking] of [
    ['instagram','ig','/p/Carousel/','img_index=2','new_token=secret'],
    ['facebook','fb','/watch/','v=123','fbclid=secret'],
  ]) {
    const official=`https://${platform}.com${path}?${query}#media`;
    const preview=`https://mbedfx.app/${prefix}${path}?${query}#media`;
    const pasted=preview.replace('#media',`&${tracking}#media`);
    for(const input of [official,pasted]) {
      const fixed=await fixLink(input,{},choices);
      assert.equal(fixed.platform,platform);
      assert.equal(fixed.url,official);
      assert.equal(fixed.preview,preview);
    }
    assert.equal(stripTracking(pasted),preview);
    assert.equal(applyProvider(preview,platform,'mbed'),preview);
    assert.equal(linkIdentity(preview,platform),linkIdentity(official,platform));
    assert.equal(providerMatches(preview,PROVIDERS.instagram),platform==='instagram');
    assert.equal(providerMatches(preview,PROVIDERS.facebook),platform==='facebook');
  }
  assert.equal((await fixLink('https://mbedfx.app/igloo/p/abc')).platform,undefined);
  assert.equal((await fixLink('https://mbedfx.app/reel/abc')).platform,undefined);
});
test('LinkedIn is cleaned without rewriting to an unverified host',async()=>{
  assert.equal((await fixLink('https://linkedin.com/posts/test?trackingId=123&keep=x')).url,'https://linkedin.com/posts/test?keep=x');
});

// Review counterexamples: assertions describe the behaviour the bot should have.
test('REVIEW: preserve surrounding text before deleting a single-link message',async()=>{
  calls.length=0;const m=message('Please watch this before Friday: https://instagram.com/reel/Review123',5,-4101);
  await update(m);
  const sent=calls.find(c=>c.method==='sendMessage');
  assert.ok(calls.some(c=>c.method==='deleteMessage'),'reproduction must exercise original deletion');
  assert.ok(sent.data.text.includes('Please watch this before Friday'),'caption text is discarded before deleting original');
});
test('REVIEW: commands addressed to another bot must not change this bot',async()=>{
  calls.length=0;await update(message('/disable@SomeOtherBot',7,-4102));
  const row=await db.prepare('SELECT enabled FROM chat_settings WHERE chat_id=-4102').first();
  assert.ok(row===null||row.enabled===1,'command for another bot disabled KkInstafix');
  assert.equal(calls.length,0);
});
test('REVIEW: muted users must not trigger command replies',async()=>{
  await db.prepare('INSERT INTO blocked_users VALUES(-4103,5)').run();
  calls.length=0;await update(message('/start',5,-4103));
  assert.equal(calls.filter(c=>c.method==='sendMessage').length,0,'muted user can still trigger the full help reply');
});
test('REVIEW: valid long messages must not silently lose their rewrite',async()=>{
  calls.length=0;const m=message('a'.repeat(4030)+' https://x.com/a/status/1 https://x.com/b/status/2',5,-4104);
  m.from.first_name='Alice';
  assert.ok(m.text.length<=4096,'input must fit Telegram message limit');
  const {body}=await update(m);
  const result=await db.prepare('SELECT state FROM deliveries WHERE update_id=?').bind(body.update_id).first();
  assert.notEqual(result.state,'rejected','label and rewritten host expansion push output over the Telegram limit; all fallbacks are too long');
});
test('REVIEW: restore a real pre-refresh backup with retired provider keys',async()=>{
  backup={version:1,chat_id:-4105,settings:{enabled:1},providers:{instagram:'ez',facebook:'ez',pinterest:'vx'},muted_users:[],optout_users:[8],platform_overrides:{}};
  calls.length=0;await update(message('/import',7,-4105,{document:{file_id:'backup',file_size:1500}}));
  assert.match(calls.find(c=>c.method==='sendMessage').data.text,/Settings restored/,'a pre-refresh backup is rejected completely');
  assert.ok(await db.prepare('SELECT * FROM optout_users WHERE chat_id=-4105 AND user_id=8').first());
});

for(const host of ['www.instagram.com','eeinstagram.com'])test('Instagram share cleanup on '+host,async()=>{
  const raw=`https://${host}/reel/Token123/?dlrf=secret&psln=secret&igsh=secret&img_index=2`;
  const fixed=await fixLink(raw);
  assert.equal(new URL(fixed.url).search,'?img_index=2');
  assert.equal(new URL(fixed.preview).search,'?img_index=2');
  assert.equal(new URL(stripTracking(raw)).search,'?img_index=2');
});
test('sanitized clickable target, preview and provider cycle retain surrounding text',async()=>{
  calls.length=0;const chat=-4201;
  await update(message('Watch this: https://instagram.com/reel/Token999/?dlrf=secret&img_index=2',5,chat));
  const sent=calls.find(c=>c.method==='sendMessage');
  assert.ok(!sent.data.text.includes('dlrf'));assert.ok(!sent.data.link_preview_options.url.includes('dlrf'));
  const text='Alice: Watch this: https://eeinstagram.com/reel/Token999/?dlrf=old&img_index=2';
  const url=text.slice(text.indexOf('https:'));
  await update({update_id:++id,callback_query:{id:'preserve-text',from:{id:5},data:sent.data.reply_markup.inline_keyboard.flat().find(b=>b.callback_data).callback_data,
    message:{message_id:100,chat:{id:chat,type:'supergroup'},text,entities:[{type:'url',offset:text.indexOf('https:'),length:url.length}]}}});
  const edit=calls.find(c=>c.method==='editMessageText');
  assert.match(edit.data.text,/Watch this:/);assert.ok(!edit.data.text.includes('dlrf'));
  assert.ok(!edit.data.link_preview_options.url.includes('dlrf'));assert.match(edit.data.text,/img_index=2/);
});
test('long rewrite posts a companion reply and preserves the complete original',async()=>{
  calls.length=0;const m=message('a'.repeat(4030)+' https://x.com/a/status/71 https://x.com/b/status/72',5,-4202);
  await update(m);const send=calls.find(c=>c.method==='sendMessage');
  assert.ok(send);assert.ok(send.data.text.length<=4096);assert.equal(send.data.reply_parameters.message_id,m.message_id);
  assert.equal(calls.filter(c=>c.method==='deleteMessage').length,0);
});
test('commands accept our configured username without case sensitivity',async()=>{
  calls.length=0;await update(message('/disable@kKINstaFIXboT',7,-4203));
  assert.equal((await db.prepare('SELECT enabled FROM chat_settings WHERE chat_id=-4203').first()).enabled,0);
});
test('backup migration rejects unknown provider names atomically',async()=>{
  backup={version:1,chat_id:-4204,settings:{enabled:0},providers:{instagram:'madeup'},optout_users:[8]};
  calls.length=0;await update(message('/import',7,-4204,{document:{file_id:'backup',file_size:1000}}));
  assert.match(calls.find(c=>c.method==='sendMessage').data.text,/Invalid provider/);
  assert.equal(await db.prepare('SELECT enabled FROM chat_settings WHERE chat_id=-4204').first(),null);
});

test('bare Instagram link sanitizes the hidden clickable target and clean command',async()=>{
  calls.length=0;await update(message('https://www.instagram.com/reel/Bare123/?dlrf=secret&psln=secret',5,-4210));
  const sent=calls.find(c=>c.method==='sendMessage');
  assert.match(sent.data.text,/href="https:\/\/instagram.com\/reel\/Bare123\/"/);
  assert.equal(sent.data.link_preview_options.url,'https://ig.embeds.now/reel/Bare123/');
  calls.length=0;await update(message('/clean https://eeinstagram.com/reel/Clean123/?dlrf=secret&img_index=2',5,-4211));
  const cleaned=calls.find(c=>c.method==='sendMessage').data.text;
  assert.ok(!cleaned.includes('dlrf'));assert.match(cleaned,/img_index=2/);
});

test('REVIEW: switch the matching social link when an unchanged URL appears first',async()=>{
  calls.length=0;const chat=-5101;
  await update(message('Read https://example.com/info then https://instagram.com/reel/ReviewMix',5,chat));
  const sent=calls.find(c=>c.method==='sendMessage');
  const text='Alice: Read https://example.com/info then https://eeinstagram.com/reel/ReviewMix';
  const first='https://example.com/info',second='https://eeinstagram.com/reel/ReviewMix';
  await update({update_id:++id,callback_query:{id:'mixed-review',from:{id:5},data:sent.data.reply_markup.inline_keyboard.flat().find(b=>b.callback_data.startsWith('e:')).callback_data,
    message:{message_id:100,chat:{id:chat,type:'supergroup'},text,entities:[
      {type:'url',offset:text.indexOf(first),length:first.length},{type:'url',offset:text.indexOf(second),length:second.length}]}}});
  const edited=calls.find(c=>c.method==='editMessageText');
  assert.ok(edited.data.text.includes(first),'provider switch corrupts the unrelated URL');
  assert.ok(!edited.data.text.includes(second),'the Instagram URL was never switched');
});
test('REVIEW: linked text should trigger rewriting',async()=>{
  calls.length=0;const text='Watch this reel';
  await update(message(text,5,-5102,{entities:[{type:'text_link',offset:0,length:text.length,url:'https://instagram.com/reel/ReviewHidden?dlrf=secret'}]}));
  assert.ok(calls.some(c=>c.method==='sendMessage'),'a valid Instagram text_link is silently ignored');
});
test('REVIEW: preserve the URL attached to linked text when rewriting another URL',async()=>{
  calls.length=0;const text='Read details then https://instagram.com/reel/ReviewEntity';
  await update(message(text,5,-5103,{entities:[{type:'text_link',offset:5,length:7,url:'https://example.com/details'}]}));
  assert.ok(calls.some(c=>c.method==='deleteMessage'),'test must exercise deletion');
  const sent=calls.find(c=>c.method==='sendMessage');
  assert.ok(sent.data.text.includes('https://example.com/details')||sent.data.entities?.some(e=>e.url==='https://example.com/details'),'hidden hyperlink is lost when the original is deleted');
});
test('REVIEW: near-limit link alone should still produce a response',async()=>{
  calls.length=0;const prefix='https://x.com/u/status/Long?keep=';
  const text=prefix+'a'.repeat(4096-prefix.length);
  await update(message(text,5,-5104));
  assert.ok(calls.some(c=>c.method==='sendMessage'),'valid message silently skipped after provider expansion');
});

test('entity offsets preserve emoji, leading whitespace and caption hyperlinks',async()=>{
  const text='  📷 Watch this';
  const entities=[{type:'text_link',offset:text.indexOf('Watch'),length:10,url:'https://instagram.com/reel/CaptionEntity/?dlrf=secret'}];
  assert.equal(messageSource({caption:text,caption_entities:entities}),'  📷 Watch this (https://instagram.com/reel/CaptionEntity/?dlrf=secret)');
  calls.length=0;const m=message(undefined,5,-5201,{caption:text,caption_entities:entities,photo:[{file_id:'photo'}]});
  await update(m);const sent=calls.find(c=>c.method==='sendMessage');
  assert.match(sent.data.text,/Watch this/);assert.match(sent.data.text,/instagram.com/);assert.ok(!sent.data.text.includes('dlrf'));
  assert.equal(calls.filter(c=>c.method==='deleteMessage').length,0);
  assert.equal(sent.data.reply_parameters.message_id,m.message_id);
});
test('new button targets the correct post even with another provider link first',async()=>{
  calls.length=0;const chat=-5202;
  await update(message('Target https://instagram.com/reel/TargetPost.',5,chat));
  const sent=calls.find(c=>c.method==='sendMessage');
  const text='Earlier https://eeinstagram.com/reel/OtherPost then https://eeinstagram.com/reel/TargetPost.';
  await update({update_id:++id,callback_query:{id:'same-platform',from:{id:5},data:sent.data.reply_markup.inline_keyboard.flat().find(b=>b.callback_data).callback_data,
    message:{message_id:100,chat:{id:chat,type:'supergroup'},text}}});
  const edit=calls.find(c=>c.method==='editMessageText');
  assert.match(edit.data.text,/eeinstagram.com\/reel\/OtherPost/);
  assert.ok(!edit.data.text.includes('eeinstagram.com/reel/TargetPost'));
  assert.equal(edit.data.reply_markup.inline_keyboard.flat().find(b=>b.callback_data).callback_data.split(':')[3],sent.data.reply_markup.inline_keyboard.flat().find(b=>b.callback_data).callback_data.split(':')[3]);
});
test('legacy ambiguous button leaves every link untouched',async()=>{
  calls.length=0;await update({update_id:++id,callback_query:{id:'ambiguous',from:{id:5},data:'e:instagram:1',
    message:{message_id:100,chat:{id:-5203,type:'supergroup'},text:'https://eeinstagram.com/reel/One https://eeinstagram.com/reel/Two'}}});
  assert.equal(calls.filter(c=>c.method==='editMessageText').length,0);
  assert.match(calls.find(c=>c.method==='answerCallbackQuery').data.text,/send the link again/);
});
test('switching a hidden post preserves other hidden hyperlinks',async()=>{
  const text='📷 Details and Alice';
  const entities=[{type:'text_link',offset:text.indexOf('Details'),length:7,url:'https://example.com/details'},
    {type:'text_link',offset:text.indexOf('Alice'),length:5,url:'https://eeinstagram.com/reel/HiddenSwitch'}];
  calls.length=0;await update({update_id:++id,callback_query:{id:'hidden-other',from:{id:5},data:'e:instagram:0',
    message:{message_id:100,chat:{id:-5204,type:'supergroup'},text,entities}}});
  const edit=calls.find(c=>c.method==='editMessageText');
  assert.match(edit.data.text,/<a href="https:\/\/example.com\/details">Details<\/a>/);
  assert.match(edit.data.text,/<a href="https:\/\/instagram.com\/reel\/HiddenSwitch">Alice<\/a>/);
});
test('long URL uses a compact clickable label and retains the original',async()=>{
  calls.length=0;const prefix='http://x.com/u/status/VeryLong?keep=';
  const original=prefix+'z'.repeat(4096-prefix.length);const m=message(original,5,-5205);
  const {body}=await update(m);const sends=calls.filter(c=>c.method==='sendMessage');
  assert.equal(sends.length,1);assert.match(sends[0].data.text,/>Open fixed link 1<\/a>/);
  assert.ok(sends[0].data.text.includes('https://x.com/'));assert.equal(new URL(sends[0].data.link_preview_options.url).host,'vxtwitter.com');
  assert.equal(calls.filter(c=>c.method==='deleteMessage').length,0);
  assert.equal((await db.prepare('SELECT state FROM deliveries WHERE update_id=?').bind(body.update_id).first()).state,'done');
});
test('HTML fallback retains the destination of an unchanged hidden hyperlink',async()=>{
  calls.length=0;failure={code:400,once:true};
  const text='See details https://instagram.com/reel/FallbackEntity';
  await update(message(text,5,-5206,{entities:[{type:'text_link',offset:4,length:7,url:'https://example.com/details'}]}));
  const sends=calls.filter(c=>c.method==='sendMessage');
  assert.equal(sends.length,2);assert.ok(sends[1].data.entities.some(e=>e.url==='https://example.com/details'));
  assert.ok(sends[1].data.entities.some(e=>e.url?.includes('instagram.com')));
});

test('rewritten linked text retains its clickable label',async()=>{
  calls.length=0;const text='📷 Watch the reel';
  await update(message(text,5,-5210,{entities:[{type:'text_link',offset:3,length:14,url:'https://instagram.com/reel/KeepLabel/?dlrf=secret'}]}));
  const sent=calls.find(c=>c.method==='sendMessage');
  assert.match(sent.data.text,/<a href="https:\/\/instagram.com\/reel\/KeepLabel\/">Watch the reel<\/a>/);
});
test('Telegram rejection of an oversized URL produces an explanation and preserves original',async()=>{
  calls.length=0;failure={code:400,once:true};
  const prefix='http://x.com/u/status/RejectedLong?keep=';
  const m=message(prefix+'z'.repeat(4096-prefix.length),5,-5211);
  await update(m);const sends=calls.filter(c=>c.method==='sendMessage');
  assert.equal(sends.length,2);assert.match(sends[1].data.text,/original message was kept/);
  assert.equal(calls.filter(c=>c.method==='deleteMessage').length,0);
});

test('linked labels adjacent to other text still rewrite their actual destination',async()=>{
  calls.length=0;const text='Watchthis';
  await update(message(text,5,-5212,{entities:[{type:'text_link',offset:0,length:5,url:'https://instagram.com/reel/Adjacent/?dlrf=secret'}]}));
  const sent=calls.find(c=>c.method==='sendMessage');
  assert.match(sent.data.text,/<a href="https:\/\/instagram.com\/reel\/Adjacent\/">Watch<\/a>this/);
});


test('clean Instagram URL still receives a proxy preview when visible text is unchanged',async()=>{
  calls.length=0;const raw='https://instagram.com/reel/OfficialClean/';
  const processed=await processText(raw,{}, {}, {});
  assert.equal(processed.text,raw);assert.equal(processed.links.length,1);
  await update(message(raw,5,-5301));const sent=calls.find(c=>c.method==='sendMessage');
  assert.match(sent.data.text,/href="https:\/\/instagram.com\/reel\/OfficialClean\/"/);
  assert.equal(sent.data.link_preview_options.url,'https://ig.embeds.now/reel/OfficialClean/');
});
test('Instagram provider switching changes only the preview for official clickable links',async()=>{
  calls.length=0;const raw='https://instagram.com/reel/OfficialSwitch/?img_index=2';
  await update(message(raw,5,-5302));const sent=calls.find(c=>c.method==='sendMessage');
  const text='📷 Alice';const entity={type:'text_link',offset:3,length:5,url:raw};
  const data=sent.data.reply_markup.inline_keyboard.flat().find(b=>b.callback_data).callback_data;
  await update({update_id:++id,callback_query:{id:'official-switch',from:{id:5},data,
    message:{message_id:100,chat:{id:-5302,type:'supergroup'},text,entities:[entity]}}});
  const edited=calls.find(c=>c.method==='editMessageText');
  assert.equal(edited.data.text,'📷 <a href="https://instagram.com/reel/OfficialSwitch/?img_index=2">Alice</a>');
  assert.notEqual(edited.data.link_preview_options.url,sent.data.link_preview_options.url);
  assert.equal(new URL(edited.data.link_preview_options.url).pathname,'/reel/OfficialSwitch/');
  assert.equal(new URL(edited.data.link_preview_options.url).search,'?img_index=2');
});
test('Instagram proxy input becomes official and keeps the selected preview provider',async()=>{
  const fixed=await fixLink('http://eeinstagram.com:8080/reel/ProxyInput/?dlrf=secret&psln=secret&img_index=2',{}, {instagram:'zz'});
  assert.equal(fixed.url,'https://instagram.com/reel/ProxyInput/?img_index=2');
  assert.equal(fixed.preview,'https://zzinstagram.com/reel/ProxyInput/?img_index=2');
});
test('inline Instagram articles click through to official Instagram with proxy previews',async()=>{
  calls.length=0;await update({update_id:++id,inline_query:{id:'official-inline',from:{id:5},query:'https://instagram.com/reel/InlineOfficial/?dlrf=secret'}});
  const content=calls.find(c=>c.method==='answerInlineQuery').data.results[0].input_message_content;
  assert.equal(content.message_text,'https://instagram.com/reel/InlineOfficial/');
  assert.equal(content.link_preview_options.url,'https://ig.embeds.now/reel/InlineOfficial/');
});
test('plain fallback uses official Instagram and preserves the proxy preview',async()=>{
  calls.length=0;failure={code:400,once:true};
  await update(message('https://instagram.com/reel/FallbackOfficial/?dlrf=secret',5,-5303));
  const sends=calls.filter(c=>c.method==='sendMessage');
  assert.equal(sends.length,2);assert.ok(sends[1].data.entities.some(e=>e.url==='https://instagram.com/reel/FallbackOfficial/'));
  assert.ok(!sends[1].data.text.includes('ig.embeds.now'));assert.ok(!sends[1].data.text.includes('dlrf'));
  assert.equal(sends[1].data.link_preview_options.url,'https://ig.embeds.now/reel/FallbackOfficial/');
});

for(const host of ['www.instagram.com','eeinstagram.com'])for(const key of ['xtok','vrfl','NEW_SHARE_TOKEN'])
  test(`Instagram drops dynamic share token ${key} on ${host}`,async()=>{
    const raw=`https://${host}/reel/ChangingTokens/?${key}=secret&img_index=2`;
    const fixed=await fixLink(raw);
    assert.equal(fixed.url,'https://instagram.com/reel/ChangingTokens/?img_index=2');
    assert.equal(fixed.preview,'https://ig.embeds.now/reel/ChangingTokens/?img_index=2');
    assert.equal(new URL(stripTracking(raw)).search,'?img_index=2');
  });
test('dynamic share tokens are absent from message target, preview, inline result and switched provider',async()=>{
  const raw='https://www.instagram.com/reel/LatestTokens/?xtok=secret&vrfl=secret&next_token=secret&img_index=3';
  calls.length=0;await update(message(raw,5,-5401));
  const sent=calls.find(c=>c.method==='sendMessage');
  assert.match(sent.data.text,/href="https:\/\/instagram.com\/reel\/LatestTokens\/\?img_index=3"/);
  assert.equal(sent.data.link_preview_options.url,'https://ig.embeds.now/reel/LatestTokens/?img_index=3');
  const text='📷 Alice',url='https://instagram.com/reel/LatestTokens/?img_index=3';
  await update({update_id:++id,callback_query:{id:'latest-tokens',from:{id:5},data:sent.data.reply_markup.inline_keyboard.flat().find(b=>b.callback_data).callback_data,
    message:{message_id:100,chat:{id:-5401,type:'supergroup'},text,entities:[{type:'text_link',offset:3,length:5,url}]}}});
  const edit=calls.find(c=>c.method==='editMessageText');
  assert.match(edit.data.text,/instagram.com\/reel\/LatestTokens\/\?img_index=3/);
  assert.equal(new URL(edit.data.link_preview_options.url).search,'?img_index=3');
  calls.length=0;await update({update_id:++id,inline_query:{id:'latest-tokens-inline',from:{id:5},query:raw}});
  const content=calls.find(c=>c.method==='answerInlineQuery').data.results[0].input_message_content;
  assert.equal(content.message_text,url);assert.equal(new URL(content.link_preview_options.url).search,'?img_index=3');
});
test('clean command removes new Instagram share tokens while keeping image selection',async()=>{
  calls.length=0;await update(message('/clean https://instagram.com/p/CleanLatest/?vrfl=secret&xtok=secret&unseen=secret&img_index=4',5,-5402));
  assert.equal(calls.find(c=>c.method==='sendMessage').data.text,'https://instagram.com/p/CleanLatest/?img_index=4');
});
test('profile links remove known share tokens without using a post preview provider',async()=>{
  const fixed=await fixLink('https://instagram.com/example/?xtok=secret&vrfl=secret');
  assert.equal(fixed.url,'https://instagram.com/example/');assert.equal(fixed.preview,fixed.url);
});
test('unknown parameters on other sites remain functional',async()=>{
  const raw='https://example.com/reel/a?xtok=needed&vrfl=needed&unseen=needed';
  assert.equal((await fixLink(raw)).url,raw);
  assert.equal((await fixLink('https://youtube.com/watch?v=abc&t=30')).url,'https://youtube.com/watch?v=abc&t=30');
});

test('hidden Instagram links remove dynamic share tokens in HTML and plain fallback',async()=>{
  calls.length=0;failure={code:400,once:true};
  const raw='https://instagram.com/reel/HiddenDynamic/?xtok=secret&vrfl=secret&future_key=secret';
  const text='Watch this';
  await update(message(text,5,-5403,{entities:[{type:'text_link',offset:0,length:text.length,url:raw}]}));
  const sends=calls.filter(c=>c.method==='sendMessage');
  assert.equal(sends.length,2);
  for(const send of sends) {
    assert.ok(!/xtok|vrfl|future_key|secret/.test(send.data.text));
    assert.equal(new URL(send.data.link_preview_options.url).search,'');
  }
  assert.match(sends[0].data.text,/<a href="https:\/\/instagram.com\/reel\/HiddenDynamic\/">Watch this<\/a>/);
});
test('buttons created before dynamic token cleanup still switch and sanitize their link',async()=>{
  calls.length=0;const path='/reel/LegacyTokens/?vrfl=secret';
  await update({update_id:++id,callback_query:{id:'old-token-button',from:{id:5},data:'e:instagram:0:'+hash(path).slice(0,12),
    message:{message_id:100,chat:{id:-5404,type:'supergroup'},text:'Alice',entities:[{type:'text_link',offset:0,length:5,url:'https://instagram.com'+path}]}}});
  const edit=calls.find(c=>c.method==='editMessageText');
  assert.ok(edit);assert.equal(edit.data.text,'<a href="https://instagram.com/reel/LegacyTokens/">Alice</a>');
  assert.equal(new URL(edit.data.link_preview_options.url).search,'');
});


test('Instagram preview appears above linked attribution with only a retry button',async()=>{
  calls.length=0;const m=message('https://instagram.com/reel/VisualLayout/?xtok=secret',5,-5501);
  m.from.first_name='elSapo';await update(m);
  const sent=calls.find(c=>c.method==='sendMessage');
  assert.equal(sent.data.text,'<i>Shared by <a href="https://instagram.com/reel/VisualLayout/">elSapo</a></i>');
  assert.equal(sent.data.link_preview_options.show_above_text,true);
  assert.equal(sent.data.link_preview_options.prefer_large_media,true);
  assert.equal(sent.data.reply_markup.inline_keyboard.length,1);
  assert.equal(sent.data.reply_markup.inline_keyboard[0].length,1);
  const [retry]=sent.data.reply_markup.inline_keyboard[0];
  assert.ok(!retry.url);
  assert.match(retry.text,/^↻ Retry · EMBEDS · 1\/8$/);assert.match(retry.callback_data,/^e:instagram:/);
});
test('Instagram layout preserves surrounding text before sender attribution',async()=>{
  calls.length=0;await update(message('Please watch https://instagram.com/reel/ContextLayout/ before Friday.',5,-5502));
  const sent=calls.find(c=>c.method==='sendMessage');
  assert.ok(sent.data.text.startsWith('Please watch https://instagram.com/reel/ContextLayout/ before Friday.'));
  assert.match(sent.data.text,/\n\n<i>Shared by /);
  assert.equal(sent.data.link_preview_options.show_above_text,true);
});
test('retry keeps preview above text and removes the duplicate Instagram button',async()=>{
  calls.length=0;const url='https://instagram.com/reel/RetryLayout/';
  await update({update_id:++id,callback_query:{id:'layout-retry',from:{id:5},data:'e:instagram:0',
    message:{message_id:100,chat:{id:-5503,type:'supergroup'},text:'Shared by elSapo',
      entities:[{type:'text_link',offset:10,length:6,url}]}}});
  const edit=calls.find(c=>c.method==='editMessageText');
  assert.equal(edit.data.link_preview_options.show_above_text,true);
  assert.equal(edit.data.reply_markup.inline_keyboard[0].length,1);
  assert.match(edit.data.reply_markup.inline_keyboard[0][0].text,/^↻ Retry · EMBEDS · 1\/8$/);
  assert.ok(!edit.data.reply_markup.inline_keyboard[0][0].url);
  assert.match(edit.data.text,/Shared by <a href="https:\/\/instagram.com\/reel\/RetryLayout\/">elSapo<\/a>/);
});
test('sender mode none has no attribution and keeps official Instagram controls',async()=>{
  await db.prepare("INSERT INTO chat_settings(chat_id,sender_mode) VALUES(-5504,'none')").run();
  calls.length=0;await update(message('https://instagram.com/reel/AnonymousLayout/',5,-5504));
  const sent=calls.find(c=>c.method==='sendMessage');
  assert.ok(!sent.data.text.includes('Shared by'));assert.ok(!sent.data.text.includes('Alice'));
  assert.match(sent.data.text,/href="https:\/\/instagram.com\/reel\/AnonymousLayout\/"/);
  assert.equal(sent.data.reply_markup.inline_keyboard[0].length,1);
  assert.ok(!sent.data.reply_markup.inline_keyboard[0][0].url);
});

for (const [offset, key] of ['kkclip', 'kk', 'ee', 'revived', 'vx'].entries()) test('retired Instagram option falls back and backup restores: '+key,async()=>{
  const chat=-5604-offset;
  await db.prepare('INSERT INTO provider_settings VALUES(?,?,?)').bind(chat,'instagram',key).run();
  calls.length=0;await update(message('https://instagram.com/reel/RetiredProvider/',5,chat));
  const sent=calls.find(c=>c.method==='sendMessage');
  assert.equal(sent.data.link_preview_options.url,'https://ig.embeds.now/reel/RetiredProvider/');
  backup={version:1,chat_id:chat,providers:{instagram:key}};
  calls.length=0;await update(message('/import',7,chat,{document:{file_id:'backup',file_size:1000}}));
  assert.match(calls.find(c=>c.method==='sendMessage').data.text,/Settings restored/);
  assert.equal((await db.prepare('SELECT provider FROM provider_settings WHERE chat_id=? AND platform=?').bind(chat,'instagram').first()).provider,'embeds');
});
for(const host of ['kkclip.com','kkinstagram.com','eeinstagram.com','vxinstagram.com','fkinstagram.com','fxig.seria.moe'])test('retired Instagram host converts to official link and default preview: '+host,async()=>{
  const fixed=await fixLink(`https://${host}/reel/RetiredHost/?xtok=secret`);
  assert.equal(fixed.url,'https://instagram.com/reel/RetiredHost/');
  assert.equal(fixed.preview,'https://ig.embeds.now/reel/RetiredHost/');
});
test('Instagram retry rotation contains no retired providers',async()=>{
  calls.length=0;await update(message('/providers',5,-5603));
  const text=calls.find(c=>c.method==='sendMessage').data.text;
  const instagram=text.split('<b>instagram</b>:')[1].split('\n')[1];
  assert.match(instagram, /embeds, fx, mbed, igfix, zz, uu, to, ins/);
  assert.doesNotMatch(instagram, /\b(?:ee|revived|kk|kkclip|vx)\b/);
  const facebook=text.split('<b>facebook</b>:')[1].split('\n')[1];
  assert.match(facebook, /bed, cot, embeds, mbed/);
});


test('native YouTube stays default and uses the shared layout for a clean watch URL',async()=>{
  const raw='https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PLabc&t=30';
  assert.equal((await fixLink(raw)).url,raw);assert.equal((await fixLink(raw)).preview,raw);
  calls.length=0;await update(message(raw,5,-5701));
  const sent=calls.find(c=>c.method==='sendMessage');assert.match(sent.data.text,/^<i>Shared by /);assert.equal(sent.data.link_preview_options.url,raw);
});
test('optional Koutube preview preserves official YouTube link, video, playlist and timestamps',async()=>{
  const fixed=await fixLink('https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PLabc&index=2&t=30&si=secret&feature=shared',{}, {youtube:'koutube'});
  assert.equal(fixed.url,'https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PLabc&index=2&t=30');
  assert.equal(fixed.preview,'https://koutube.com/watch?v=dQw4w9WgXcQ&list=PLabc&index=2&t=30');
});
for(const raw of ['https://youtu.be/dQw4w9WgXcQ?t=30&si=secret','https://youtube.com/shorts/dQw4w9WgXcQ?t=30'])
 test('Koutube handles canonical short link: '+raw,async()=>{
  const fixed=await fixLink(raw,{}, {youtube:'koutube'});
  assert.equal(fixed.preview,'https://koutube.com/watch?v=dQw4w9WgXcQ&t=30');
  assert.equal(fixed.url,'https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=30');
 });
test('YouTube provider selection produces a Koutube preview without external probes',async()=>{
  const chat=-5702;await update(message('/setprovider youtube koutube',7,chat));
  calls.length=0;await update(message('https://www.youtube.com/watch?v=dQw4w9WgXcQ',5,chat));
  const sent=calls.find(c=>c.method==='sendMessage');
  assert.equal(sent.data.link_preview_options.url,'https://koutube.com/watch?v=dQw4w9WgXcQ');
  assert.match(sent.data.text,/href="https:\/\/www.youtube.com\/watch\?v=dQw4w9WgXcQ"/);
});
test('YouTube retry switches preview while keeping official destination',async()=>{
  calls.length=0;await update({update_id:++id,callback_query:{id:'youtube-retry',from:{id:5},data:'e:youtube:1',
    message:{message_id:100,chat:{id:-5703,type:'supergroup'},text:'Alice',entities:[{type:'text_link',offset:0,length:5,url:'https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=30'}]}}});
  const edit=calls.find(c=>c.method==='editMessageText');
  assert.equal(edit.data.link_preview_options.url,'https://koutube.com/watch?v=dQw4w9WgXcQ&t=30');
  assert.match(edit.data.text,/href="https:\/\/www.youtube.com\/watch\?v=dQw4w9WgXcQ&amp;t=30"/);
});
for(const [key,host] of [['boobsky','boobsky.app'],['vx','vxbsky.app']])test('verified Bluesky option: '+key,async()=>{
  const fixed=await fixLink('https://bsky.app/profile/bsky.app/post/3n22yg6lg2k2f',{}, {bluesky:key});
  assert.equal(fixed.preview,`https://${host}/profile/bsky.app/post/3n22yg6lg2k2f`);
});
test('YouTube opt-out and platform disabling remain effective with Koutube selected',async()=>{
  const raw='https://youtu.be/dQw4w9WgXcQ?si=secret';
  assert.equal((await fixLink(raw,{}, {youtube:'koutube'},{youtube:0})).url,raw);
  await update(message('/setprovider youtube koutube',7,-5704));await update(message('/optout',5,-5704));
  calls.length=0;await update(message(raw,5,-5704));assert.equal(calls.length,0);
});


for(const [key,host] of [['to','toinstagram.com'],['embeds','ig.embeds.now'],['fx','fxinstagram.com'],['ins','ins.so']])
 test('Kyrela Instagram provider preserves official URL and cleaned preview: '+key,async()=>{
  const raw='https://instagram.com/reel/C6bfaFzIqqR/?unknown_share=secret&img_index=2';
  const fixed=await fixLink(raw,{}, {instagram:key});
  assert.equal(fixed.url,'https://instagram.com/reel/C6bfaFzIqqR/?img_index=2');
  assert.equal(fixed.preview,`https://${host}/reel/C6bfaFzIqqR/?img_index=2`);
  const reused=await fixLink(`https://${host}/reel/C6bfaFzIqqR/?unknown_share=secret`);
  assert.equal(reused.url,'https://instagram.com/reel/C6bfaFzIqqR/');
  assert.equal(reused.preview,'https://ig.embeds.now/reel/C6bfaFzIqqR/');
 });
for(const path of ['/grimkujow/p/DKMv_h9o_Oj/','/olafurw/reel/C6bfaFzIqqR/','/reels/C6bfaFzIqqR/'])
 test('Instagram post path from comparison table is recognized and sanitized: '+path,async()=>{
  const fixed=await fixLink('https://instagram.com'+path+'?new_token=secret&img_index=2',{}, {instagram:'fx'});
  assert.equal(fixed.preview,'https://fxinstagram.com'+path+'?img_index=2');
  assert.equal(fixed.url,'https://instagram.com'+path+'?img_index=2');
  assert.equal(new URL(stripTracking('https://instagram.com'+path+'?new_token=secret&img_index=2')).search,'?img_index=2');
 });
test('old Instagram7 URLs move to official Instagram and the active preview default',async()=>{
  const fixed=await fixLink('https://instagram7.com/reel/C6bfaFzIqqR/?xtok=secret');
  assert.equal(fixed.url,'https://instagram.com/reel/C6bfaFzIqqR/');
  assert.equal(fixed.preview,'https://ig.embeds.now/reel/C6bfaFzIqqR/');
});
test('FxInstagram can be selected and retried with official linked attribution',async()=>{
  const chat=-5801;await update(message('/setprovider instagram fx',7,chat));
  calls.length=0;await update(message('https://instagram.com/reel/FxRuntime/?xtok=secret',5,chat));
  const sent=calls.find(c=>c.method==='sendMessage');
  assert.equal(sent.data.link_preview_options.url,'https://fxinstagram.com/reel/FxRuntime/');
  assert.match(sent.data.text,/href="https:\/\/instagram.com\/reel\/FxRuntime\/"/);
  const data=sent.data.reply_markup.inline_keyboard.flat().find(b=>b.callback_data).callback_data;
  await update({update_id:++id,callback_query:{id:'kyrela-retry',from:{id:5},data,
    message:{message_id:100,chat:{id:chat,type:'supergroup'},text:'Alice',entities:[{type:'text_link',offset:0,length:5,url:'https://instagram.com/reel/FxRuntime/'}]}}});
  const edit=calls.find(c=>c.method==='editMessageText');
  assert.ok(!/kkclip|kkinstagram/.test(edit.data.link_preview_options.url));
  assert.equal(edit.data.reply_markup.inline_keyboard[0].length,1);
  assert.match(edit.data.text,/href="https:\/\/instagram.com\/reel\/FxRuntime\/"/);
});


// Audit every configured provider, including optional frontends, against the
// same renderer and cleanup rules. External service health is tested separately.
for(const [platform,config] of Object.entries(PROVIDERS))for(const key of Object.keys(config.options))
 test(`shared layout and sanitization audit: ${platform}/${key}`,async()=>{
  const path=platform==='instagram'?'/reel/CatalogueAudit/':platform==='youtube'?'/watch?v=CatalogueAudit':'/content/CatalogueAudit';
  const separator=path.includes('?')?'&':'?';
  const raw=`https://${config.domains[0]}${path}${separator}si=secret&gclid=secret&utm_future=secret&keep=needed`;
  const result=await processText(raw,{}, {[platform]:key},{weibo:1},async()=>new Response(null,{status:200}));
  assert.equal(result.links.length,1);
  const link=result.links[0];
  for(const target of [link.url,link.preview]) {
    assert.ok(!target.includes('secret'));assert.ok(!/gclid|utm_future|[?&]si=/.test(target));
  }
  const browserKey=Object.hasOwn(config.noauth_embed??{},key)?key:config.browser_provider;
  assert.equal(new URL(link.url).hostname,browserKey?config.options[browserKey]:config.domains[0]);
  if(platform!=='instagram')assert.equal(new URL(link.url).searchParams.get('keep'),'needed');
  const formatted=formatRepost({text:raw,plainText:result.text,links:result.links,label:'Alice <3 & Bob'});
  assert.match(formatted.html,/^<i>Shared by <a href=/);
  assert.ok(!formatted.html.includes('secret'));assert.ok(!formatted.plain.includes('secret'));
 });
test('YouTube share analytics removed without losing video, playlist or playback position',async()=>{
  const raw='https://youtube.com/watch?v=abc&list=PL123&index=2&t=1m30s&start=90&end=120&si=secret&feature=shared&pp=secret&ab_channel=secret&source_ve_path=secret&gclid=secret&utm_new=secret';
  const fixed=await fixLink(raw,{}, {youtube:'koutube'});
  for(const target of [fixed.url,fixed.preview]) {
    const q=new URL(target).searchParams;
    assert.deepEqual([...q.keys()],['v','list','index','t','start','end']);
    assert.equal(q.get('t'),'1m30s');assert.equal(q.get('list'),'PL123');
  }
});
test('provider cleanup preserves query encoding, duplicate fields and the fragment',async()=>{
  const input='https://mbedfx.app/fb/watch/?token=a%20b&%75tm_id=secret&v=123&token=%2f&flag#t=10';
  const expected='?token=a%20b&v=123&token=%2f&flag#t=10';
  const fixed=await fixLink(input,{}, {facebook:'mbed'});
  assert.equal(fixed.url,'https://facebook.com/watch/'+expected);
  assert.equal(fixed.preview,'https://mbedfx.app/fb/watch/'+expected);
  assert.equal(stripTracking(input),'https://mbedfx.app/fb/watch/'+expected);
  const unrelated='https://example.com/?ref_src=needed&ref_url=https%3A%2F%2Fexample.org%2F';
  assert.equal(stripTracking(unrelated+'&utm_id=secret'),unrelated);
});
for(const host of ['koutube.com','koutu.be'])test('pasted YouTube proxy returns cleaned official URL: '+host,async()=>{
  const path=host==='koutu.be'?'/abc':'/watch?v=abc';
  const fixed=await fixLink(`https://${host}${path}${path.includes('?')?'&':'?'}si=secret&utm_new=secret&t=30`);
  assert.equal(fixed.url,'https://www.youtube.com/watch?v=abc&t=30');
  assert.equal(fixed.preview,fixed.url);
});
test('platform-specific host rules also clean provider URLs',async()=>{
  assert.equal(stripTracking('https://pinterestez.com/pin/1?rs=secret&amp=secret&keep=needed'),'https://pinterestez.com/pin/1?keep=needed');
  assert.equal(stripTracking('https://koutube.com/watch?v=abc&pp=secret&feature=secret&gclid=secret&t=30'),'https://koutube.com/watch?v=abc&t=30');
  assert.equal(stripTracking('https://xhslink.xky.us/note/1?xsec_token=needed&xsec_source=pc_share&utm_new=secret'),'https://xhslink.xky.us/note/1?xsec_token=needed&xsec_source=pc_share');
});
for(const [i,raw,expectedHost] of [
  [0,'https://youtube.com/shorts/RuntimeYoutube?si=secret&utm_new=secret','www.youtube.com'],
  [1,'https://x.com/a/status/RuntimeTwitter?gclid=secret&utm_new=secret','x.com'],
  [2,'https://tiktok.com/@a/video/123?gclid=secret&utm_new=secret','tiktokez.com'],
  [3,'https://reddit.com/r/a/comments/RuntimeReddit?rdt=secret&utm_new=secret','reddit.com'],
  [4,'https://facebook.com/reel/RuntimeFacebook?mibextid=secret&comment_id=10&reply_comment_id=20','facebook.com'],
  [5,'https://bsky.app/profile/a/post/RuntimeBluesky?utm_new=secret','bsky.app'],
]) {
  test('runtime shared presentation and sanitized target: '+expectedHost,async()=>{
    calls.length=0;await update(message(raw,5,-5900-i));
    const sent=calls.find(c=>c.method==='sendMessage');assert.ok(sent);
    assert.match(sent.data.text,/^<i>Shared by <a href=/);
    assert.ok(!sent.data.text.includes('secret'));assert.ok(!sent.data.link_preview_options.url.includes('secret'));
    assert.equal(sent.data.link_preview_options.show_above_text,true);
    const target=sent.data.text.match(/href="([^"]+)/)[1].replaceAll('&amp;','&');
    assert.equal(new URL(target).hostname,expectedHost);
    if(expectedHost==='facebook.com')assert.equal(new URL(target).searchParams.get('comment_id'),'10');
    if(sent.data.reply_markup)assert.equal(sent.data.reply_markup.inline_keyboard[0].length,1);
  });
}
test('retry upgrades a recorded legacy YouTube emoji header to shared attribution',async()=>{
  const chat=-5920,idMessage=777;
  await db.prepare('INSERT INTO rewritten_messages VALUES(?,?,?,?,?)').bind(chat,idMessage,'https://youtube.com/watch?v=abc','Alice',Math.floor(Date.now()/1000)).run();
  calls.length=0;await update({update_id:++id,callback_query:{id:'legacy-layout-upgrade',from:{id:5},data:'e:youtube:1',
    message:{message_id:idMessage,chat:{id:chat,type:'supergroup'},text:'▶️ Alice',entities:[{type:'text_link',offset:3,length:5,url:'https://youtube.com/watch?v=abc&si=secret'}]}}});
  const edit=calls.find(c=>c.method==='editMessageText');assert.ok(edit);
  assert.equal(edit.data.text,'<i>Shared by <a href="https://youtube.com/watch?v=abc">Alice</a></i>');
  assert.equal(edit.data.link_preview_options.show_above_text,true);
});
test('caption and multi-platform messages use the same bottom attribution',async()=>{
  calls.length=0;await update(message(undefined,5,-5921,{caption:'Compare https://x.com/a/status/1 and https://instagram.com/reel/Compare/',photo:[{file_id:'photo'}]}));
  const sent=calls.find(c=>c.method==='sendMessage');assert.ok(sent.data.text.startsWith('Compare '));
  assert.match(sent.data.text,/\n\n<i>Shared by /);assert.equal(sent.data.link_preview_options.show_above_text,true);
  assert.equal(calls.filter(c=>c.method==='deleteMessage').length,0);
});

test('YouTube canonicalization keeps playlist and playback settings on short links',async()=>{
  const fixed=await fixLink('https://youtu.be/abc?list=PL123&index=2&t=30&start=20&end=90&si=secret&utm_new=secret',{}, {youtube:'koutube'});
  for(const target of [fixed.url,fixed.preview]) {
    const q=new URL(target).searchParams;
    assert.equal(q.get('list'),'PL123');assert.equal(q.get('index'),'2');
    assert.equal(q.get('t'),'30');assert.equal(q.get('start'),'20');assert.equal(q.get('end'),'90');
    assert.ok(!target.includes('secret'));
  }
});

// Full-message formatting, inline delivery, recovery and read-only diagnostics.
test('nested formatting and UTF-16 ranges survive URL shortening and emoji',async()=>{
  const raw='https://instagram.com/reel/Nested/?xtok=secret';
  const text='📷 Watch '+raw+' now';
  const entities=[{type:'bold',offset:3,length:text.length-3},{type:'italic',offset:3,length:5},
    {type:'underline',offset:9,length:raw.length},{type:'url',offset:9,length:raw.length}];
  const result=await processText(messageSource({text,entities}),{}, {}, {});
  const formatted=formatRepost({text,entities,plainText:result.text,links:result.links,label:'Alice'});
  assert.match(formatted.html,/<b><i>Watch<\/i> /);assert.match(formatted.html,/<u>https:\/\/instagram.com\/reel\/Nested\/<\/u>/);
  assert.ok(!formatted.html.includes('secret'));
  const bold=formatted.fallback.entities.find(e=>e.type==='bold');
  assert.equal(formatted.fallback.text.slice(bold.offset,bold.offset+bold.length),'Watch https://instagram.com/reel/Nested/ now');
});
for(const [type,expected] of [['bold','<b>label</b>'],['italic','<i>label</i>'],['underline','<u>label</u>'],
  ['strikethrough','<s>label</s>'],['spoiler','<tg-spoiler>label</tg-spoiler>'],['code','<code>label</code>'],
  ['pre','<pre>label</pre>'],['blockquote','<blockquote>label</blockquote>'],['expandable_blockquote','<blockquote expandable>label</blockquote>']])
 test('preserves Telegram formatting: '+type,()=>assert.equal(entityHTML('label',[{type,offset:0,length:5}]),expected));
test('language code, text mentions and custom emoji are escaped and preserved',()=>{
  assert.equal(entityHTML('x < y',[{type:'pre',offset:0,length:5,language:'python'}]),'<pre><code class="language-python">x &lt; y</code></pre>');
  assert.equal(entityHTML('Alice',[{type:'text_mention',offset:0,length:5,user:{id:5}}]),'<a href="tg://user?id=5">Alice</a>');
  assert.equal(entityHTML('😀',[{type:'custom_emoji',offset:0,length:2,custom_emoji_id:'123'}]),'<tg-emoji emoji-id="123">😀</tg-emoji>');
});
test('code entities do not acquire forbidden nested URL entities',async()=>{
  const text='https://instagram.com/reel/Code/?xtok=secret',entities=[{type:'code',offset:0,length:text.length}];
  const result=await processText(messageSource({text,entities}),{}, {}, {});
  const formatted=formatRepost({text,entities,plainText:result.text,links:result.links,label:''});
  assert.equal(formatted.html,'<code>https://instagram.com/reel/Code/</code>');
  assert.deepEqual(formatted.fallback.entities.map(e=>e.type),['code']);
});
test('spoiler link disables preview, attribution hyperlink and retry control',async()=>{
  calls.length=0;const text='https://instagram.com/reel/SecretSpoiler/?xtok=secret';
  await update(message(text,5,-6101,{entities:[{type:'spoiler',offset:0,length:text.length}]}));
  const sent=calls.find(c=>c.method==='sendMessage');
  assert.match(sent.data.text,/<tg-spoiler>https:\/\/instagram.com\/reel\/SecretSpoiler\/<\/tg-spoiler>/);
  assert.equal(sent.data.link_preview_options.is_disabled,true);assert.ok(!sent.data.reply_markup);
  assert.ok(!sent.data.text.includes('<a href='));
});
test('format fallback preserves spoilers through native entities rather than exposing text',async()=>{
  calls.length=0;failure={code:400,once:true};
  const text='Hidden https://instagram.com/reel/FallbackSpoiler/?xtok=secret';
  await update(message(text,5,-6102,{entities:[{type:'spoiler',offset:0,length:text.length}]}));
  const sends=calls.filter(c=>c.method==='sendMessage');assert.equal(sends.length,2);
  assert.ok(sends[1].data.entities.some(e=>e.type==='spoiler'));
  assert.ok(!sends[1].data.text.includes('secret'));assert.equal(sends[1].data.link_preview_options.is_disabled,true);
  assert.ok(!('fallback_message' in sends[1].data));
});
test('inline mode preserves surrounding text and every supported URL',async()=>{
  calls.length=0;await update({update_id:++id,inline_query:{id:'inline-context-all',from:{id:5},query:'Compare https://x.com/a/status/99?si=secret with https://instagram.com/reel/InlineMulti/?xtok=secret please.'}});
  const content=calls.find(c=>c.method==='answerInlineQuery').data.results[0].input_message_content;
  assert.equal(content.message_text,'Compare https://x.com/a/status/99 with https://instagram.com/reel/InlineMulti/ please.');
  assert.equal(content.link_preview_options.show_above_text,true);
});
test('too many inline links return an explicit limit rather than just the first link',async()=>{
  calls.length=0;await update({update_id:++id,inline_query:{id:'inline-limit',from:{id:5},query:Array.from({length:9},(_,i)=>`https://x.co/${i}`).join(' ')}});
  const item=calls.find(c=>c.method==='answerInlineQuery').data.results[0];
  assert.equal(item.id,'limit');assert.match(item.input_message_content.message_text,/8 links/);
});
test('undo restores the entire original message and its formatting',async()=>{
  calls.length=0;const chat=-6110,text='📷 Remember this https://instagram.com/reel/FullUndo/?xtok=original';
  const entities=[{type:'bold',offset:3,length:8},{type:'spoiler',offset:3,length:8}];
  await update(message(text,5,chat,{entities}));
  const stored=await db.prepare('SELECT * FROM message_originals WHERE chat_id=?').bind(chat).first();
  assert.ok(stored);assert.equal(JSON.parse(stored.original_json).text,text);
  calls.length=0;await update(message('/undo',5,chat,{reply_to_message:{message_id:stored.bot_msg_id}}));
  const restored=calls.find(c=>c.method==='sendMessage');
  assert.equal(restored.data.text,text);assert.deepEqual(restored.data.entities,entities);
  assert.equal(restored.data.link_preview_options.is_disabled,true);assert.ok(!restored.data.parse_mode);
});
test('undo restores a captioned attachment using its Telegram file ID and spoiler flag',async()=>{
  const chat=-6111,caption='Caption https://instagram.com/reel/CaptionUndo/';
  const caption_entities=[{type:'italic',offset:0,length:7}];
  calls.length=0;await update(message(undefined,5,chat,{caption,caption_entities,photo:[{file_id:'small-photo'},{file_id:'large-photo'}],has_media_spoiler:true}));
  const stored=await db.prepare('SELECT * FROM message_originals WHERE chat_id=?').bind(chat).first();
  calls.length=0;await update(message('/undo',5,chat,{reply_to_message:{message_id:stored.bot_msg_id}}));
  const restored=calls.find(c=>c.method==='sendPhoto');
  assert.equal(restored.data.photo,'large-photo');assert.equal(restored.data.caption,caption);
  assert.deepEqual(restored.data.caption_entities,caption_entities);assert.equal(restored.data.has_spoiler,true);
});
test('undo snapshots are scoped to their original chat and expire after seven days',async()=>{
  const store=new Store(db),stamp=Math.floor(Date.now()/1000);
  await store.record(-6112,991,'https://example.com','Alice',[],5,stamp-8*86400,{original:{text:'old secret'},platform:null,provider:null});
  calls.length=0;await update(message('/undo',5,-6113,{reply_to_message:{message_id:991}}));
  assert.ok(!calls.find(c=>c.method==='sendMessage').data.text.includes('old secret'));
  await store.cleanup(stamp);assert.equal(await store.original(-6112,991),null);
});
test('older rewritten messages retain URL-only undo compatibility',async()=>{
  await db.prepare('INSERT INTO rewritten_messages VALUES(?,?,?,?,?)').bind(-6114,992,'https://example.com/old','Alice',Math.floor(Date.now()/1000)).run();
  calls.length=0;await update(message('/undo',5,-6114,{reply_to_message:{message_id:992}}));
  const sent=calls.find(c=>c.method==='sendMessage');assert.match(sent.data.text,/older post/);assert.match(sent.data.text,/https:\/\/example.com\/old/);
});
test('diagnose redacts query values and does not claim dedup or rate slots',async()=>{
  calls.length=0;const chat=-6120;
  await update(message('/diagnose https://youtube.com/watch?v=privateVideo&t=30&si=privateShare&utm_future=privateCampaign',5,chat));
  const sent=calls.find(c=>c.method==='sendMessage');
  assert.match(sent.data.text,/would send/);assert.match(sent.data.text,/Removed parameters:<\/b> si, utm_future/);
  assert.match(sent.data.text,/Retained parameters:<\/b> v, t/);
  assert.ok(!/privateVideo|privateShare|privateCampaign/.test(sent.data.text));
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM rate_events WHERE chat_id=?').bind(chat).first()).n,0);
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM recent_events WHERE chat_id=?').bind(chat).first()).n,0);
  assert.ok(!diagnosticURL('https://user:password@example.com/a?token=private#secret').includes('password'));
});
test('diagnose explains per-user opt-out, muted senders and forwarded messages',async()=>{
  const raw='https://instagram.com/reel/DiagnoseSkipped/';
  await update(message('/optout',5,-6121));calls.length=0;await update(message('/diagnose '+raw,5,-6121));
  assert.match(calls.find(c=>c.method==='sendMessage').data.text,/sender opted out/);
  await db.prepare('INSERT INTO blocked_users VALUES(-6122,5)').run();
  calls.length=0;await update(message('/diagnose',7,-6122,{reply_to_message:message(raw,5,-6122)}));
  assert.match(calls.find(c=>c.method==='sendMessage').data.text,/sender is muted/);
  calls.length=0;await update(message('/diagnose',7,-6123,{reply_to_message:message(raw,5,-6123,{forward_origin:{type:'user'}})}));
  assert.match(calls.find(c=>c.method==='sendMessage').data.text,/forwarded posts are disabled/);
});
test('diagnose explains disabled platforms, deduplication and active rate limiting',async()=>{
  const raw='https://instagram.com/reel/DiagnoseDedup/';
  await db.prepare("INSERT INTO platform_overrides VALUES(-6124,'instagram',0)").run();
  calls.length=0;await update(message('/diagnose '+raw,5,-6124));
  assert.match(calls.find(c=>c.method==='sendMessage').data.text,/platform disabled/);
  await update(message(raw,5,-6125));calls.length=0;await update(message('/diagnose '+raw,5,-6125));
  assert.match(calls.find(c=>c.method==='sendMessage').data.text,/duplicate within/);
  await db.prepare('INSERT INTO chat_settings(chat_id,rate_limit) VALUES(-6126,1)').run();
  await update(message(raw,5,-6126));calls.length=0;await update(message('/diagnose https://instagram.com/reel/NewRateDiagnosis/',5,-6126));
  assert.match(calls.find(c=>c.method==='sendMessage').data.text,/rate limit reached/);
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM rate_events WHERE chat_id=-6126').first()).n,1);
});
test('a stored full original is used when diagnosing a rewritten message',async()=>{
  const chat=-6127,text='See https://instagram.com/reel/DiagnoseOriginal/?xtok=private';
  await update(message(text,5,chat));
  const row=await db.prepare('SELECT * FROM message_originals WHERE chat_id=?').bind(chat).first();
  calls.length=0;await update(message('/diagnose',7,chat,{reply_to_message:{message_id:row.bot_msg_id,text:'Shared by Alice',from:{id:123456,is_bot:true}}}));
  const sent=calls.find(c=>c.method==='sendMessage');assert.match(sent.data.text,/xtok/);assert.ok(!sent.data.text.includes('another bot'));
});

// Conservative background health policy: public samples only, never user posts.
const publicCard=()=>new Response('<meta property="og:title" content="Author"><meta property="og:image" content="https://cdn.example/image.jpg">',{headers:{'Content-Type':'text/html'}});
const publicVideo=()=>new Response('<meta property="og:video:secure_url" content="https://cdn.example/video.mp4">',{headers:{'Content-Type':'text/html'}});
const healthStore=()=>new Store(db);
async function resetHealthAt(platform,provider,stamp) {
  await db.prepare('DELETE FROM provider_health').run();await db.prepare('DELETE FROM provider_probe_cursor').run();
  const start=probePlan().findIndex(p=>p.platform===platform&&p.provider===provider);
  assert.ok(start>=0);await db.prepare('INSERT INTO provider_probe_cursor VALUES(1,?,?)').bind(start,Math.floor(stamp/3600)-1).run();
}
test('three corroborated public-content failures are required before a temporary cooldown',async()=>{
  const stamp=Math.floor(Date.now()/1000)-7200,store=healthStore();await resetHealthAt('instagram','fx',stamp);
  const plan=probePlan(),start=plan.findIndex(p=>p.platform==='instagram'&&p.provider==='fx');
  const net=async url=>new URL(url).hostname==='fxinstagram.com'?new Response('',{status:404}):publicVideo();
  for(let n=0;n<3;n++) {
    if(n)await db.prepare('UPDATE provider_probe_cursor SET cursor=?').bind(start).run();
    await runHealthChecks(store,{net,stamp:stamp+n*3600,batchSize:1});
    const row=await db.prepare("SELECT * FROM provider_health WHERE platform='instagram' AND provider='fx'").first();
    assert.equal(row.failures,n+1);assert.equal(quarantined(row,stamp+n*3600),n===2);
  }
  const row=await db.prepare("SELECT * FROM provider_health WHERE platform='instagram' AND provider='fx'").first();
  assert.equal(row.cooldown_until,stamp+7200+6*3600);
  await db.prepare('DELETE FROM provider_health').run();
});
test('403s, unconfirmed failures and profile observations cannot quarantine providers',async()=>{
  const stamp=Math.floor(Date.now()/1000),store=healthStore();
  for(const kind of ['blocked','all-failed','profile']) {
    const platform=kind==='profile'?'facebook':'instagram',provider=kind==='profile'?'bed':'fx';
    await resetHealthAt(platform,provider,stamp);
    const index=probePlan().findIndex(p=>p.platform===platform&&p.provider===provider);
    for(let n=0;n<3;n++) {
      if(n)await db.prepare('UPDATE provider_probe_cursor SET cursor=?').bind(index).run();
      await runHealthChecks(store,{net:async()=>new Response('',{status:kind==='blocked'?403:404}),stamp:stamp+n*3600,batchSize:1});
    }
    const row=await db.prepare('SELECT * FROM provider_health WHERE platform=? AND provider=?').bind(platform,provider).first();
    assert.equal(row.failures,0);assert.equal(row.cooldown_until,0);
  }
  await db.prepare('DELETE FROM provider_health').run();
});
test('Reddit observation checks video content without treating a thumbnail as playback',async()=>{
  const stamp=Math.floor(Date.now()/1000),store=healthStore();
  for(const [card,evidence] of [[publicCard,'sample_needs_review'],[publicVideo,'observation_only']]) {
    await resetHealthAt('reddit','embeds',stamp);
    const seen=[];
    await runHealthChecks(store,{net:async url=>{seen.push(url);return card();},stamp,batchSize:1});
    assert.deepEqual(seen,['https://r.embeds.now/r/PublicFreakout/comments/fcim8n/']);
    const row=await db.prepare("SELECT * FROM provider_health WHERE platform='reddit' AND provider='embeds'").first();
    assert.equal(row.evidence,evidence);assert.equal(row.cooldown_until,0);
  }
  await db.prepare('DELETE FROM provider_health').run();
});
test('healthy samples recover a provider and repeated cron delivery is idempotent',async()=>{
  const stamp=Math.floor(Date.now()/1000),store=healthStore();await resetHealthAt('instagram','fx',stamp);
  await db.prepare("INSERT INTO provider_health VALUES('instagram','fx',3,?,?,0,404,'confirmed_sample_failure')").bind(stamp+3600,stamp-3600).run();
  let count=0;const net=async()=>{count++;return publicVideo();};
  await runHealthChecks(store,{net,stamp,batchSize:1});const firstCount=count;
  const row=await db.prepare("SELECT * FROM provider_health WHERE platform='instagram' AND provider='fx'").first();
  assert.equal(row.failures,0);assert.equal(row.cooldown_until,0);assert.equal(row.last_success_at,stamp);
  assert.equal((await runHealthChecks(store,{net,stamp,batchSize:1})).checked,0);assert.equal(count,firstCount);
  await db.prepare('DELETE FROM provider_health').run();
});
test('health-based selection respects explicit fallback-off and no-account browser preferences',async()=>{
  const stamp=Math.floor(Date.now()/1000),row={cooldown_until:stamp+3600,checked_at:stamp};
  const health={twitter:{vx:row},instagram:{embeds:row}};
  const fallback=await fixLink('https://instagram.com/reel/HealthFallback/',{}, {},{},fetch,false,health);
  assert.notEqual(fallback.preview,'https://ig.embeds.now/reel/HealthFallback/');
  const forced=await fixLink('https://instagram.com/reel/HealthForced/',{provider_fallback:0},{},{},fetch,false,health);
  assert.equal(forced.preview,'https://ig.embeds.now/reel/HealthForced/');
  const browser=await fixLink('https://twitter.com/a/status/1',{}, {twitter:'xcancel'},{},fetch,false,health);
  assert.equal(browser.url,'https://xcancel.com/a/status/1');assert.notEqual(browser.preview,'https://vxtwitter.com/a/status/1');
  assert.equal(pickHealthy('instagram','embeds',{embeds:{...row,cooldown_until:stamp-1}},stamp),'embeds');
});
test('runtime avoids quarantined previews and retry skips them without changing saved settings',async()=>{
  const stamp=Math.floor(Date.now()/1000),chat=-6130;
  await db.prepare('DELETE FROM provider_health').run();
  await db.prepare("INSERT INTO provider_health VALUES('instagram','embeds',3,?,?,0,404,'confirmed_sample_failure')").bind(stamp+3600,stamp).run();
  calls.length=0;await update(message('https://instagram.com/reel/RuntimeHealth/',5,chat));
  const sent=calls.find(c=>c.method==='sendMessage');assert.ok(sent);assert.ok(!sent.data.link_preview_options.url.includes('ig.embeds.now'));
  calls.length=0;await update({update_id:++id,callback_query:{id:'skip-health',from:{id:5},data:'e:instagram:1',message:{message_id:100,chat:{id:chat,type:'supergroup'},text:'https://instagram.com/reel/RuntimeHealth/'}}});
  assert.ok(!calls.find(c=>c.method==='editMessageText').data.link_preview_options.url.includes('ig.embeds.now'));
  assert.equal(await db.prepare('SELECT * FROM provider_settings WHERE chat_id=?').bind(chat).first(),null);
  await db.prepare('DELETE FROM provider_health').run();
});
test('probe response reads are bounded and external redirects are never followed',async()=>{
  let cancelled=false;
  const body=new ReadableStream({start(c){c.enqueue(new TextEncoder().encode('<meta property="og:video" content="https://cdn.example/v.mp4">'+'x'.repeat(200000)));},cancel(){cancelled=true;}});
  const result=await probeURL('https://eeinstagram.com/reel/Test',async()=>new Response(body,{headers:{'Content-Type':'text/html'}}));
  assert.equal(result.kind,'success');assert.equal(cancelled,true);
  let callsCount=0;const redirect=await probeURL('https://eeinstagram.com/reel/Test',async()=>{callsCount++;return new Response(null,{status:302,headers:{location:'http://127.0.0.1/private'}});});
  assert.equal(redirect.kind,'uncertain');assert.equal(callsCount,1);
  assert.equal(usableMetadata('<meta property="og:title" content="Log in"><meta property="og:image" content="logo.jpg">'),false);
});
test('provider probes follow one verified cross-host redirect and keep the media requirement',async()=>{
  for(const [origin,target] of [
    ['https://zzinstagram.com/reel/Fixture/','https://hhinstagram.com/reel/Fixture/'],
    ['https://tiktokez.com/@u/video/1','https://embedez.com/download?q=example'],
    ['https://kktiktok.com/@u/video/1','https://v16m.tiktokcdn-us.com/media.mp4'],
    ['https://kktiktok.com/@u/video/1','https://v19.tiktokcdn-us.com/abc/video/tos/sample/'],
  ]){
    const checked=[];
    const net=async url=>{
      checked.push(url);
      if(url===origin)return new Response(null,{status:302,headers:{location:target}});
      return target.includes('tiktokcdn')?new Response(null,{headers:{'Content-Type':'video/mp4'}}):publicVideo();
    };
    assert.equal((await probeURL(origin,net,true)).kind,'success');
    assert.deepEqual(checked,[origin,target]);
  }
  const origin='https://zzinstagram.com/reel/Fixture/';
  for(const target of ['https://hhinstagram.com.evil.example/', 'https://hhinstagram.com:8443/reel/Fixture/']){
    let count=0;
    const result=await probeURL(origin,async()=>{
      count++;
      return new Response(null,{status:302,headers:{location:target}});
    },true);
    assert.equal(result.kind,'uncertain');
    assert.equal(count,1);
  }
  const thumbnail=await probeURL(origin,async()=>new Response(null,{headers:{'Content-Type':'image/jpeg'}}),true);
  assert.equal(thumbnail.evidence,'no_video_metadata');
  const misleading='<meta name="og:description" content="Sorry, that post doesn&#x27;t exist :("><meta content="FxTwitter" property="og:title">';
  assert.equal(usableMetadata(misleading),false);
  assert.equal(usableMetadata('<meta property="og:title" content="Couldn&#x27;t load this post | EmbedEZ"><meta property="og:image" content="default.png">'),false);
  assert.equal(usableMetadata('<meta data-property="og:video" content="https://cdn.example/video.mp4">'),false);
  assert.equal(usableMetadata('<meta property="og:title" content="Author > example"><meta property="og:image" content="image.jpg">'),true);
});
test('all configured platforms have a public observation or content sample and no private input is persisted in health state',()=>{
  for(const platform of Object.keys(PROVIDERS))assert.ok(CONTENT_SAMPLES[platform]||OBSERVATION_SAMPLES[platform]);
  assert.ok(probePlan().every(p=>p.provider!=='native'&&!Object.hasOwn(PROVIDERS[p.platform].noauth_embed??{},p.provider)));
});

test('oversized spoiler links keep the original and return a non-revealing explanation',async()=>{
  const prefix='http://youtube.com/watch?v=abc&list=';
  const text=prefix+'z'.repeat(4096-prefix.length);
  calls.length=0;await update(message(text,5,-6140,{entities:[{type:'spoiler',offset:0,length:text.length}]}));
  const sent=calls.find(c=>c.method==='sendMessage');assert.ok(sent);
  assert.match(sent.data.text,/original message was kept/);
  assert.ok(!sent.data.text.includes('youtube.com'));assert.equal(sent.data.link_preview_options.is_disabled,true);
  assert.equal(calls.filter(c=>c.method==='deleteMessage').length,0);
});
test('snapshot storage failure preserves the original after a confirmed replacement',async()=>{
  await db.prepare('DROP TABLE message_originals').run();
  try {
    calls.length=0;const {response,body}=await update(message('https://instagram.com/reel/StorageFailure/',5,-6141));
    assert.equal(response.status,200);assert.equal(calls.filter(c=>c.method==='sendMessage').length,1);
    assert.equal(calls.filter(c=>c.method==='deleteMessage').length,0);
    assert.equal((await db.prepare('SELECT state FROM deliveries WHERE update_id=?').bind(body.update_id).first()).state,'delivered');
  }finally {
    const migration=await readFile(new URL('../migrations/0002-improvements.sql',import.meta.url),'utf8');
    for(const sql of migration.split(';').map(s=>s.trim()).filter(Boolean))await db.prepare(sql).run();
  }
});

// 2.2: durable post controls and edit synchronisation.
const click=async(sent,chat,data,user=5,{rapid=false}={})=>{
  // Existing interaction tests model deliberate, spaced clicks; rapid-tap tests opt out.
  if(!rapid)await db.prepare('DELETE FROM post_activity WHERE chat_id=? AND bot_msg_id=?').bind(chat,sent.botId).run();
  return update({update_id:++id,callback_query:{id:'post-'+id,from:{id:user},data,
    message:{message_id:sent.botId,chat:{id:chat,type:'supergroup'},text:sent.text??'Shared by Alice'}}});
};
async function createPost(text,chat,extra={}) {
  calls.length=0;const source=message(text,5,chat,extra);await update(source);
  const send=calls.find(c=>c.method==='sendMessage');assert.ok(send);
  const row=await db.prepare('SELECT * FROM post_controls WHERE chat_id=? AND source_msg_id=?').bind(chat,source.message_id).first();
  assert.ok(row);return {source,botId:row.bot_msg_id,text:send.data.text,keyboard:send.data.reply_markup,post:JSON.parse(row.state_json)};
}
test('retry cycles through all backends repeatedly across webhook requests',async()=>{
  const chat=-7001,sent=await createPost('https://x.com/a/status/RetryHistory',chat);
  const order=[sent.post.links[0].previewKey];
  const count=new Set(Object.keys(PROVIDERS.twitter.options).map(k=>PROVIDERS.twitter.noauth_embed?.[k]??k)).size;
  for(let n=0;n<count*2+1;n++) {
    const post=JSON.parse((await new Store(db).post(chat,sent.botId)).state_json);
    calls.length=0;await click(sent,chat,`e:twitter:0:${hash(linkIdentityForTest(post.links[0].url,'twitter')).slice(0,12)}`);
    assert.ok(calls.some(c=>c.method==='editMessageText'));
    const next=JSON.parse((await new Store(db).post(chat,sent.botId)).state_json).links[0];
    assert.equal(new URL(next.url).hostname,'x.com');order.push(next.previewKey);
  }
  assert.equal(new Set(order.slice(0,count)).size,count);
  assert.deepEqual(order.slice(count,count*2),order.slice(0,count));
  assert.equal(order[count*2],order[0]);
});
function linkIdentityForTest(url,p) {const u=new URL(stripTracking(url,p));return u.pathname+u.search+u.hash;}
test('multi-link preview selection is sender/admin-only and retains full text and formatting',async()=>{
  const chat=-7002,text='Compare https://x.com/a/status/ChoosePreview and https://instagram.com/reel/ChoosePreview/';
  const sent=await createPost(text,chat,{entities:[{type:'bold',offset:0,length:7}]});
  const choices=sent.keyboard.inline_keyboard.flat().filter(b=>b.callback_data.startsWith('p:'));assert.equal(choices.length,2);
  calls.length=0;await click(sent,chat,choices[1].callback_data,6);
  assert.ok(!calls.some(c=>c.method==='editMessageText'));assert.match(calls.find(c=>c.method==='answerCallbackQuery').data.text,/original sender/);
  calls.length=0;await click(sent,chat,choices[1].callback_data,5);
  const edited=calls.find(c=>c.method==='editMessageText');assert.match(edited.data.link_preview_options.url,/ig\.embeds\.now/);assert.match(edited.data.text,/<b>Compare<\/b>/);assert.match(edited.data.text,/x.com/);assert.match(edited.data.text,/Shared by <a href="https:\/\/instagram\.com\/reel\/ChoosePreview\/"/);
  calls.length=0;await click(sent,chat,choices[0].callback_data,7);assert.match(calls.find(c=>c.method==='editMessageText').data.link_preview_options.url,/vxtwitter/);
});
test('an outdated multi-link selector cannot change an edited post',async()=>{
  const chat=-7003,sent=await createPost('https://x.com/a/status/StaleChoice https://instagram.com/reel/StaleChoice/',chat);
  const stale=sent.keyboard.inline_keyboard.flat().find(b=>b.callback_data.startsWith('p:1:')).callback_data;
  await update({update_id:++id,edited_message:{...sent.source,text:'https://instagram.com/reel/ChangedChoice/',edit_date:100}});
  calls.length=0;await click(sent,chat,stale);assert.ok(!calls.some(c=>c.method==='editMessageText'));assert.match(calls.find(c=>c.method==='answerCallbackQuery').data.text,/outdated/);
});
test('caption edits update the existing repost, retain thread/formatting and refresh undo without extra stats',async()=>{
  const chat=-7004,sent=await createPost(undefined,chat,{caption:'First https://instagram.com/reel/EditCaption/?dlrf=private',photo:[{file_id:'edit-photo'}],message_thread_id:42});
  const before=await db.prepare('SELECT SUM(count) n FROM chat_stats WHERE chat_id=?').bind(chat).first();
  calls.length=0;await update({update_id:++id,edited_message:{...sent.source,caption:'Updated https://instagram.com/reel/EditCaption/?dlrf=private',caption_entities:[{type:'italic',offset:0,length:7}],edit_date:100}});
  assert.equal(calls.filter(c=>c.method==='editMessageText').length,1);assert.equal(calls.filter(c=>c.method==='sendMessage').length,0);assert.equal(calls.filter(c=>c.method==='deleteMessage').length,0);
  const edited=calls.find(c=>c.method==='editMessageText');assert.equal(edited.data.message_id,sent.botId);assert.match(edited.data.text,/<i>Updated<\/i>/);assert.ok(!edited.data.text.includes('dlrf'));
  assert.deepEqual(await db.prepare('SELECT SUM(count) n FROM chat_stats WHERE chat_id=?').bind(chat).first(),before);
  calls.length=0;await update(message('/undo',5,chat,{reply_to_message:{message_id:sent.botId}}));
  const undo=calls.find(c=>c.method==='sendPhoto');assert.equal(undo.data.photo,'edit-photo');assert.match(undo.data.caption,/^Updated/);assert.equal(undo.data.caption_entities[0].type,'italic');
});
test('text edits after deletion denial use the same repost and skip duplicate/rate reservations',async()=>{
  const chat=-7005;deleteFail=true;const sent=await createPost('https://x.com/a/status/EditText',chat);deleteFail=false;
  const rates=await db.prepare('SELECT COUNT(*) n FROM rate_events WHERE chat_id=?').bind(chat).first();
  calls.length=0;await update({update_id:++id,edited_message:{...sent.source,text:'Changed https://x.com/a/status/EditText',edit_date:100}});
  assert.equal(calls.filter(c=>c.method==='editMessageText').length,1);assert.ok(!calls.some(c=>c.method==='sendMessage'));
  assert.deepEqual(await db.prepare('SELECT COUNT(*) n FROM rate_events WHERE chat_id=?').bind(chat).first(),rates);
});
test('removing all links edits the repost and removes the old preview and controls',async()=>{
  const chat=-7006,sent=await createPost('https://x.com/a/status/RemovedLink',chat);
  calls.length=0;await update({update_id:++id,edited_message:{...sent.source,text:'Link removed',edit_date:100}});
  const edited=calls.find(c=>c.method==='editMessageText');assert.equal(edited.data.text,'Link removed');assert.equal(edited.data.link_preview_options.is_disabled,true);assert.deepEqual(edited.data.reply_markup.inline_keyboard,[]);
});
test('older edit timestamps cannot overwrite a newer edit or its undo snapshot',async()=>{
  const chat=-7007,sent=await createPost('https://x.com/a/status/EditOrder',chat);
  await update({update_id:++id,edited_message:{...sent.source,text:'New https://x.com/a/status/EditOrder',edit_date:200}});
  calls.length=0;await update({update_id:++id,edited_message:{...sent.source,text:'Old https://x.com/a/status/EditOrder',edit_date:100}});
  assert.ok(!calls.some(c=>c.method==='editMessageText'));assert.match(JSON.parse((await new Store(db).original(chat,sent.botId)).original_json).text,/^New/);
});
test('adding a spoiler on edit disables previews and buttons; forged retry cannot reveal it',async()=>{
  const chat=-7008,url='https://instagram.com/reel/EditSpoiler/',sent=await createPost(url,chat);
  calls.length=0;await update({update_id:++id,edited_message:{...sent.source,entities:[{type:'spoiler',offset:0,length:url.length}],edit_date:100}});
  const edited=calls.find(c=>c.method==='editMessageText');assert.equal(edited.data.link_preview_options.is_disabled,true);assert.deepEqual(edited.data.reply_markup.inline_keyboard,[]);
  calls.length=0;await click(sent,chat,'e:instagram:0');assert.ok(!calls.some(c=>c.method==='editMessageText'));assert.match(calls[0].data.text,/spoiler/);
});
test('post controls enforce chat scoping, expiry and a per-post edit lease',async()=>{
  const chat=-7009,sent=await createPost('https://x.com/a/status/EditLease',chat),store=new Store(db),now=Math.floor(Date.now()/1000);
  assert.equal(await store.post(chat-1,sent.botId),null);assert.equal(await store.sourcePost(chat-1,sent.source.message_id),null);
  assert.equal(await store.lockPost(chat,sent.botId,now),true);assert.equal(await store.lockPost(chat,sent.botId,now),false);
  calls.length=0;await click(sent,chat,'e:twitter:0');assert.match(calls[0].data.text,/in progress/);assert.ok(!calls.some(c=>c.method==='editMessageText'));await store.unlockPost(chat,sent.botId);
  await db.prepare('UPDATE post_controls SET ts=? WHERE chat_id=?').bind(now-8*86400,chat).run();assert.equal(await store.post(chat,sent.botId),null);
  await store.cleanup(now);assert.equal(await db.prepare('SELECT * FROM post_controls WHERE chat_id=?').bind(chat).first(),null);
});
test('inline multi-link results let the sender select each preview without losing surrounding text',async()=>{
  calls.length=0;await update({update_id:++id,inline_query:{id:'inline-choice',from:{id:5},query:'Compare https://x.com/a/status/InlineChoice with https://instagram.com/reel/InlineChoice/ please.'}});
  const results=calls.find(c=>c.method==='answerInlineQuery').data.results;assert.ok(results.length>2&&results.length<=24);assert.notEqual(results[0].input_message_content.link_preview_options.url,results[1].input_message_content.link_preview_options.url);assert.equal(results[0].input_message_content.message_text,results[1].input_message_content.message_text);assert.match(results[1].input_message_content.message_text,/Compare.*please/);
});

const sanitisationCases=JSON.parse(await readFile(new URL('./fixtures/sanitisation.json',import.meta.url),'utf8'));
test('sanitisation fixture coverage matches every configured platform',()=>assert.deepEqual(new Set(sanitisationCases.map(c=>c.platform)),new Set(Object.keys(PROVIDERS))));
for(const fixture of sanitisationCases)test('sanitisation corpus: '+fixture.name,async()=>{
  const noNetwork=async()=>new Response(null,{status:200});
  const fixed=await fixLink(fixture.input,{}, {},{weibo:1},noNetwork);
  assert.equal(fixed.url,fixture.expected);
  const again=await fixLink(fixed.url,{}, {},{weibo:1},noNetwork);assert.equal(again.url,fixture.expected);
  for(const key of Object.keys(PROVIDERS[fixture.platform].options)) {
    const configured=await fixLink(fixture.input,{}, {[fixture.platform]:key},{weibo:1},noNetwork);
    assert.ok(!configured.url.includes('secret'));assert.ok(!configured.preview.includes('secret'));
    const expected=new URL(fixture.expected),preview=new URL(configured.preview);
    const prefix=PROVIDERS[fixture.platform].path_prefixes?.[key]??'';
    assert.equal(preview.pathname,prefix+expected.pathname);assert.equal(preview.search,expected.search);assert.equal(preview.hash,expected.hash);
    const original=new URL(fixture.input);
    // Canonical short links can move the ID from a path to a query parameter.
    if(original.pathname===expected.pathname) {
      const dirtyProxy=preview.origin+preview.pathname+original.search+original.hash;
      assert.equal(stripTracking(dirtyProxy),preview.href);
    }
    if(!Object.hasOwn(PROVIDERS[fixture.platform].noauth_embed??{},key)) {
      const pasted=await fixLink(configured.preview,{}, {},{weibo:1},noNetwork);
      // Pasted proxy URLs normalise to the first official host (X has two).
      assert.equal(new URL(pasted.url).pathname,expected.pathname);assert.equal(new URL(pasted.url).search,expected.search);
    }
  }
});
for(const [name,type,me,member,info,expect] of [
  ['ordinary group member','supergroup',{}, {status:'member'}, {permissions:{can_send_messages:true,can_add_web_page_previews:false}}, [/Read all group messages: no/,/Add previews: no/,/BotFather/,/Delete messages/]],
  ['administrator','supergroup',{}, {status:'administrator',can_delete_messages:true},{}, [/Read all group messages: yes/,/Delete originals: yes/,/Add previews: yes/]],
  ['privacy-disabled member','supergroup',{can_read_all_group_messages:true},{status:'member'},{permissions:{can_send_messages:true,can_add_web_page_previews:true}}, [/Read all group messages: yes/,/Delete originals: no/]],
  ['restricted member','supergroup',{}, {status:'restricted',can_send_messages:false,can_add_web_page_previews:false},{}, [/Send messages: no/,/Allow “Send messages”/]],
  ['channel administrator without post rights','channel',{}, {status:'administrator',can_post_messages:false,can_delete_messages:true},{}, [/Send messages: no/,/Post messages/]],
  ['private chat','private',{},null,null,[/private chat/,/this reply/]],
])test('status capability guidance: '+name,async()=>{
  const tg={call:async method=>method==='getMe'?{id:123,...me}:method==='getChatMember'?member:info};
  const text=await permissionStatus({chat:{id:-1,type}},tg);for(const pattern of expect)assert.match(text,pattern);
});
test('status reports unavailable permissions without pretending checks passed',async()=>{
  const text=await permissionStatus({chat:{id:-1,type:'supergroup'}},{call:async method=>{if(method==='getMe')return{id:123};throw new Error('unavailable');}});
  assert.match(text,/unavailable/);assert.ok(!text.includes('Read all group messages: yes'));
});

test('an unchanged generic URL remains selectable alongside a fixed social link',async()=>{
  const chat=-7010,sent=await createPost('Read https://example.com/article then https://instagram.com/reel/GenericChoice/',chat);
  assert.equal(sent.post.links.length,2);assert.equal(sent.post.preview_index,1);
  calls.length=0;await click(sent,chat,sent.keyboard.inline_keyboard.flat().find(b=>b.callback_data.startsWith('p:0:')).callback_data);
  const edited=calls.find(c=>c.method==='editMessageText');assert.equal(edited.data.link_preview_options.url,'https://example.com/article');assert.ok(!edited.data.reply_markup.inline_keyboard.flat().some(b=>b.callback_data.startsWith('e:')));
});
test('manual retry preserves an explicitly selected browser frontend through multiple backends',async()=>{
  const chat=-7011;await new Store(db).choose(chat,'twitter','xcancel');
  const sent=await createPost('https://twitter.com/a/status/BrowserPreserve',chat);
  for(let n=0;n<2;n++){calls.length=0;await click(sent,chat,'e:twitter:0');const post=JSON.parse((await new Store(db).post(chat,sent.botId)).state_json);assert.equal(new URL(post.links[0].url).hostname,'xcancel.com');}
});
test('an edit from a different sender cannot overwrite the original author snapshot',async()=>{
  const chat=-7012,sent=await createPost('https://x.com/a/status/SenderCheck',chat);
  calls.length=0;await update({update_id:++id,edited_message:{...sent.source,from:{id:6,first_name:'Other'},text:'Changed https://x.com/a/status/SenderCheck',edit_date:300}});
  assert.ok(!calls.some(c=>c.method==='editMessageText'));assert.equal(JSON.parse((await new Store(db).original(chat,sent.botId)).original_json).user_id,5);
});
test('an edited channel post updates its existing repost without sending a duplicate',async()=>{
  const chat=-7013,source=message('https://x.com/a/status/ChannelEdit',5,chat,{chat:{id:chat,type:'channel'}});
  calls.length=0;await update({update_id:++id,channel_post:source});
  const row=await new Store(db).sourcePost(chat,source.message_id);assert.ok(row);
  calls.length=0;await update({update_id:++id,edited_channel_post:{...source,text:'Changed https://x.com/a/status/ChannelEdit',edit_date:100}});
  assert.equal(calls.filter(c=>c.method==='editMessageText').length,1);assert.ok(!calls.some(c=>c.method==='sendMessage'));assert.equal(calls[0].data.message_id,row.bot_msg_id);
});

test('rejected source edits never send a duplicate or advance the stored snapshot',async()=>{
  const chat=-7014,sent=await createPost('https://x.com/a/status/RejectEdit',chat);
  calls.length=0;editFailure={code:400};
  try {
    await update({update_id:++id,edited_message:{...sent.source,text:'Changed https://x.com/a/status/RejectEdit',edit_date:100}});
    assert.equal(calls.filter(c=>c.method==='editMessageText').length,2);assert.ok(!calls.some(c=>c.method==='sendMessage'));
    const row=await new Store(db).post(chat,sent.botId);assert.equal(row.lock_until,0);assert.equal(JSON.parse(row.state_json).original.text,sent.source.text);
  } finally {editFailure=null;}
});
test('spoiler-safe source edits retain native entities when Telegram rejects HTML',async()=>{
  const chat=-7015,url='https://instagram.com/reel/EditedFallback/',sent=await createPost(url,chat);
  calls.length=0;editFailure={code:400,once:true};
  try {
    await update({update_id:++id,edited_message:{...sent.source,entities:[{type:'spoiler',offset:0,length:url.length}],edit_date:100}});
    const edits=calls.filter(c=>c.method==='editMessageText');assert.equal(edits.length,2);assert.equal(edits[1].data.parse_mode,undefined);assert.ok(edits[1].data.entities.some(e=>e.type==='spoiler'));assert.equal(edits[1].data.link_preview_options.is_disabled,true);assert.ok(!calls.some(c=>c.method==='sendMessage'));
  } finally {editFailure=null;}
});
test('new post controls and source snapshots share the initial seven-day retention window',async()=>{
  const chat=-7016,sent=await createPost('https://x.com/a/status/Retention',chat);
  const before=await new Store(db).post(chat,sent.botId);
  await update({update_id:++id,edited_message:{...sent.source,text:'Edit https://x.com/a/status/Retention',edit_date:100}});
  assert.equal((await new Store(db).post(chat,sent.botId)).ts,before.ts);
  assert.equal((await new Store(db).original(chat,sent.botId)).ts,before.ts);
});

// 2.2.1: Reddit share attribution must not survive in clickable destinations.
const redditScreenshot='https://www.reddit.com/r/IndiaTodayLIVE/comments/1xtbamu/two_men_posing_as_customers_allegedly_stole_a/';
test('Reddit share_id cleanup is case-insensitive, repeated-key safe and platform-scoped',async()=>{
  assert.equal(stripTracking(redditScreenshot+'?share_id=one&SHARE_ID=two&context=3&sort=new#comment'),redditScreenshot+'?context=3&sort=new#comment');
  assert.equal(stripTracking('https://example.com/post?share_id=needed'),'https://example.com/post?share_id=needed');
  assert.equal((await fixLink(redditScreenshot+'?share_id=secret',{}, {},{reddit:0})).url,redditScreenshot+'?share_id=secret');
});
test('Reddit screenshot link is clean in attribution, previews, /clean and inline results',async()=>{
  const chat=-7101,raw=redditScreenshot+'?share_id=secret';calls.length=0;await update(message(raw,5,chat));
  const sent=calls.find(c=>c.method==='sendMessage');assert.ok(!JSON.stringify(sent.data).includes('share_id'));assert.match(sent.data.text,/href="https:\/\/www.reddit.com/);
  calls.length=0;await update(message('/clean '+raw,5,chat));assert.ok(!calls.find(c=>c.method==='sendMessage').data.text.includes('share_id'));
  calls.length=0;await update({update_id:++id,inline_query:{id:'reddit-clean',from:{id:5},query:raw}});assert.ok(!JSON.stringify(calls.find(c=>c.method==='answerInlineQuery').data.results).includes('share_id'));
});
test('X embedded post referrers are removed in Telegram messages, inline results, /clean and old Retry buttons',async()=>{
  const fixture=sanitisationCases.find(c=>c.name==='X embedded post referrers');
  const raw=fixture.input,expected=fixture.expected,chat=-7110;
  const sent=await createPost(raw,chat);
  assert.ok(sent.text.includes(expected));
  assert.equal(new URL(sent.post.links[0].preview).search,'');
  assert.doesNotMatch(sent.text,/ref_src|ref_url/i);
  calls.length=0;await update(message('/clean '+raw,5,chat));
  const cleaned=calls.find(c=>c.method==='sendMessage').data.text;
  assert.ok(cleaned.includes(expected));
  assert.doesNotMatch(cleaned,/ref_src|ref_url/i);
  calls.length=0;await update({update_id:++id,inline_query:{id:'x-embed-referrers',from:{id:5},query:raw}});
  const results=calls.find(c=>c.method==='answerInlineQuery').data.results;
  assert.ok(results.length>1);
  assert.doesNotMatch(JSON.stringify(results),/ref_src|ref_url/i);
  calls.length=0;
  const old=new URL(raw),fingerprint=hash(old.pathname+old.search).slice(0,12);
  await update({update_id:++id,callback_query:{id:'old-x-referrer',from:{id:5},data:'e:twitter:1:'+fingerprint,
    message:{message_id:108,chat:{id:chat,type:'supergroup'},text:'Alice',entities:[{type:'text_link',offset:0,length:5,url:raw}]}}});
  const edit=calls.find(c=>c.method==='editMessageText');
  assert.ok(edit.data.text.includes(expected));
  assert.equal(new URL(edit.data.link_preview_options.url).search,'');
});
for(const exhausted of [false,true])test('retry cleans stored Reddit targets from before the fix; exhausted='+exhausted,async()=>{
  const chat=exhausted?-7103:-7102,sent=await createPost(redditScreenshot,chat),store=new Store(db);
  const row=await store.post(chat,sent.botId),post=JSON.parse(row.state_json),link=post.links[0];
  link.url=redditScreenshot+'?share_id=old';link.preview='https://vxreddit.com'+new URL(link.url).pathname+'?share_id=old';link.original=link.url;link.raw=link.url;
  post.original.text=link.url;
  const oldKey='reddit:'+new URL(link.url).pathname+'?share_id=old';
  post.tried={[oldKey]:exhausted?Object.keys(PROVIDERS.reddit.options).map(k=>PROVIDERS.reddit.noauth_embed?.[k]??k):['vx']};
  await store.savePost(chat,sent.botId,row.source_msg_id,row.user_id,post,row.ts);
  const fingerprint=hash(new URL(link.url).pathname+'?share_id=old').slice(0,12);
  calls.length=0;await click(sent,chat,'e:reddit:1:'+fingerprint);
  const edited=calls.find(c=>c.method==='editMessageText');assert.ok(edited);assert.ok(!JSON.stringify(edited.data).includes('share_id'));
  assert.equal(new URL(edited.data.link_preview_options.url).hostname,'r.embeds.now');
  const updated=JSON.parse((await store.post(chat,sent.botId)).state_json);assert.ok(!updated.links[0].url.includes('share_id'));assert.match(updated.original.text,/share_id=old/);
  const key='reddit:'+new URL(link.url).pathname;if(exhausted)assert.deepEqual(updated.tried[key],['embeds']);else assert.ok(updated.tried[key].includes('vx'));assert.equal(updated.tried[oldKey],undefined);
  if(exhausted)assert.match(calls.find(c=>c.method==='answerCallbackQuery').data.text,/Provider: embeds/);
});

test('cycling skips quarantined backends on every round and resumes after recovery',async()=>{
  const chat=-7104,sent=await createPost('https://twitter.com/a/status/CycleHealth',chat),now=Math.floor(Date.now()/1000),store=new Store(db);
  const rows=await db.prepare('SELECT * FROM provider_health WHERE platform=?').bind('twitter').all();
  try {
    for(const key of Object.keys(PROVIDERS.twitter.options).filter(k=>!PROVIDERS.twitter.noauth_embed?.[k]))await db.prepare('INSERT OR REPLACE INTO provider_health VALUES(?,?,?,?,?,?,?,?)').bind('twitter',key,3,now+3600,now,0,500,'confirmed_sample_failure').run();
    calls.length=0;await click(sent,chat,'e:twitter:0');assert.ok(!calls.some(c=>c.method==='editMessageText'));assert.match(calls.find(c=>c.method==='answerCallbackQuery').data.text,/temporarily unavailable/);
    await db.prepare('DELETE FROM provider_health WHERE platform=?').bind('twitter').run();
    calls.length=0;await click(sent,chat,'e:twitter:0');assert.ok(calls.some(c=>c.method==='editMessageText'));assert.equal(JSON.parse((await store.post(chat,sent.botId)).state_json).links[0].previewKey,'fx');
  } finally {
    await db.prepare('DELETE FROM provider_health WHERE platform=?').bind('twitter').run();
    for(const r of rows.results)await db.prepare('INSERT INTO provider_health VALUES(?,?,?,?,?,?,?,?)').bind(r.platform,r.provider,r.failures,r.cooldown_until,r.checked_at,r.last_success_at,r.last_status,r.evidence).run();
  }
});

// 2.3: actionable feedback, idempotent edit recovery, bounded caching and compact UI.
test('failed retry reports failure after rejected edits and never announces provider success',async()=>{
  const chat=-7201,sent=await createPost('https://x.com/a/status/FailedNotice',chat);calls.length=0;editFailure={code:400};
  try {
    await click(sent,chat,'e:twitter:0');
    assert.deepEqual(calls.map(c=>c.method),['editMessageText','editMessageText','answerCallbackQuery']);
    assert.match(calls.at(-1).data.text,/could not update/);
    assert.equal(JSON.parse((await new Store(db).post(chat,sent.botId)).state_json).links[0].previewKey,'vx');
  } finally {editFailure=null;}
});
for(const data of ['e:twitter:0','p:0:old','m:back','test'])test('muted users cannot operate callback '+data,async()=>{
  const chat=-7220-['e:twitter:0','p:0:old','m:back','test'].indexOf(data),sent=await createPost('https://x.com/a/status/MutedButtons',chat);await new Store(db).mute(chat,6,true);calls.length=0;
  await click(sent,chat,data,6);assert.deepEqual(calls.map(c=>c.method),['answerCallbackQuery']);assert.match(calls[0].data.text,/muted/);
});
async function withCommitFault(chat,task) {
  await db.prepare(`CREATE TRIGGER fail_operation_commit BEFORE UPDATE ON message_originals WHEN OLD.chat_id=${chat} BEGIN SELECT RAISE(FAIL,'simulated storage outage'); END`).run();
  try {await task();}finally {await db.prepare('DROP TRIGGER fail_operation_commit').run();}
}
test('a post-edit database failure replays the same desired provider and commits all snapshots atomically',async()=>{
  const chat=-7203,sent=await createPost('https://x.com/a/status/CommitRecovery',chat),store=new Store(db);
  const body={update_id:++id,callback_query:{id:'recover-callback',from:{id:5},data:'e:twitter:0',message:{message_id:sent.botId,chat:{id:chat,type:'supergroup'}}}};
  calls.length=0;
  await withCommitFault(chat,async()=>{
    assert.equal((await update(body)).response.status,503);
    assert.equal(calls.filter(c=>c.method==='editMessageText').length,1);
    assert.ok(!calls.some(c=>c.method==='answerCallbackQuery'));
    assert.equal(JSON.parse((await store.post(chat,sent.botId)).state_json).links[0].previewKey,'vx');
    assert.equal((await store.operation('callback:recover-callback')).state,'pending');
  });
  calls.length=0;assert.equal((await update(body)).response.status,200);
  assert.match(calls.find(c=>c.method==='editMessageText').data.link_preview_options.url,/fxtwitter/);
  assert.equal(JSON.parse((await store.post(chat,sent.botId)).state_json).links[0].previewKey,'fx');
  assert.equal((await store.original(chat,sent.botId)).provider,'fx');
  assert.equal((await store.operation('callback:recover-callback')).state,'done');
  assert.equal(calls.at(-1).method,'answerCallbackQuery');
  // Even if final webhook acknowledgement storage was lost, the operation receipt prevents another edit.
  await db.prepare('DELETE FROM deliveries WHERE update_id=?').bind(body.update_id).run();calls.length=0;await update(body);
  assert.ok(!calls.some(c=>c.method==='editMessageText'));
});
test('source-edit recovery refreshes undo and controls together after a storage failure',async()=>{
  const chat=-7204,sent=await createPost(undefined,chat,{caption:'Original https://x.com/a/status/UndoRecovery',photo:[{file_id:'recover-photo'}]}),store=new Store(db);
  const body={update_id:++id,edited_message:{...sent.source,caption:'Updated https://x.com/a/status/UndoRecovery',edit_date:200}};
  await withCommitFault(chat,async()=>{assert.equal((await update(body)).response.status,503);assert.match(JSON.parse((await store.original(chat,sent.botId)).original_json).caption,/^Original/);});
  calls.length=0;await update(body);assert.equal(calls.filter(c=>c.method==='editMessageText').length,1);
  assert.match(JSON.parse((await store.original(chat,sent.botId)).original_json).caption,/^Updated/);
  assert.match(JSON.parse((await store.post(chat,sent.botId)).state_json).original.caption,/^Updated/);
});
test('ambiguous Telegram edit timeout is safely reconciled without advancing a second provider',async()=>{
  const chat=-7205,sent=await createPost('https://x.com/a/status/TimeoutRecovery',chat);
  const body={update_id:++id,callback_query:{id:'timeout-recovery',from:{id:5},data:'e:twitter:0',message:{message_id:sent.botId,chat:{id:chat,type:'supergroup'}}}};
  calls.length=0;editFailure={code:0,once:true};try{assert.equal((await update(body)).response.status,503);}finally{editFailure=null;}
  calls.length=0;assert.equal((await update(body)).response.status,200);
  assert.match(calls.find(c=>c.method==='editMessageText').data.link_preview_options.url,/fxtwitter/);
  assert.equal(JSON.parse((await new Store(db).post(chat,sent.botId)).state_json).links[0].previewKey,'fx');
});
test('rapid taps are coalesced while later intentional clicks keep cycling',async()=>{
  const chat=-7206,sent=await createPost('https://x.com/a/status/TapCooldown',chat);
  await click(sent,chat,'e:twitter:0');calls.length=0;await click(sent,chat,'e:twitter:0',5,{rapid:true});
  assert.ok(!calls.some(c=>c.method==='editMessageText'));assert.match(calls.at(-1).data.text,/Wait a moment/);
  assert.equal(await new Store(db).tapAllowed(chat,sent.botId,Date.now()+1001),true);
  calls.length=0;await click(sent,chat,'e:twitter:0');assert.ok(calls.some(c=>c.method==='editMessageText'));
});
test('formatting fallback retains valid controls and disabled spoiler previews throughout retries',async()=>{
  const requests=[];let count=0;const tg=new Telegram('test',async(_url,init)=>{const data=JSON.parse(init.body);requests.push(data);return Response.json(++count===1?{ok:false,error_code:400,description:'bad entities'}:{ok:true,result:{message_id:1}});});
  const keyboard={inline_keyboard:[[{text:'Retry',callback_data:'e:test:0'}]]};
  await tg.deliver(1,'<bad>text</bad>','text',{reply_markup:keyboard,link_preview_options:{is_disabled:true},fallback_message:{text:'text',entities:[{type:'spoiler',offset:0,length:4}]}});
  assert.deepEqual(requests[1].reply_markup,keyboard);assert.equal(requests[1].link_preview_options.is_disabled,true);assert.equal(requests[1].entities[0].type,'spoiler');
});
test('same-provider /refresh changes only preview URL and preserves original destinations',async()=>{
  const chat=-7207,sent=await createPost('https://instagram.com/reel/RefreshSame/?share=tracking',chat),before=JSON.parse((await new Store(db).post(chat,sent.botId)).state_json);
  calls.length=0;await update(message('/refresh',5,chat,{reply_to_message:{message_id:sent.botId}}));
  const edit=calls.find(c=>c.method==='editMessageText');assert.ok(edit);assert.ok(new URL(edit.data.link_preview_options.url).searchParams.has('_kk_refresh'));assert.ok(!edit.data.text.includes('_kk_refresh'));
  const after=JSON.parse((await new Store(db).post(chat,sent.botId)).state_json);assert.equal(after.links[0].previewKey,before.links[0].previewKey);assert.equal(after.links[0].url,before.links[0].url);assert.deepEqual(after.original,before.original);
  assert.match(calls.at(-1).data.text,/refresh requested/);
});
test('TikTok inline results and older posts keep the proxy click target when preview providers change',async()=>{
  const chat=-7422, raw='https://www.tiktok.com/@u/video/123?_t=secret';
  const target='https://tiktokez.com/@u/video/123';
  const sent=await createPost(raw,chat), store=new Store(db);
  const row=await store.post(chat,sent.botId), post=JSON.parse(row.state_json);
  post.links[0].url='https://www.tiktok.com/@u/video/123';
  await store.savePost(chat,row.bot_msg_id,row.source_msg_id,row.user_id,post,row.ts);
  calls.length=0;
  await update(message('/refresh',5,chat,{reply_to_message:{message_id:sent.botId}}));
  const edited=calls.find(c=>c.method==='editMessageText').data;
  assert.ok(edited.text.includes(target));
  assert.equal(new URL(edited.link_preview_options.url).hostname,'tnktok.com');
  const saved=JSON.parse((await store.post(chat,sent.botId)).state_json);
  assert.equal(saved.links[0].url,target);
  assert.deepEqual(saved.original,post.original);
  calls.length=0;
  await click(sent,chat,edited.reply_markup.inline_keyboard[0][0].callback_data);
  const retried=calls.find(c=>c.method==='editMessageText').data;
  assert.ok(retried.text.includes(target));
  assert.equal(new URL(retried.link_preview_options.url).hostname,'kktiktok.com');
  calls.length=0;
  await update({update_id:++id,inline_query:{id:'tiktok-click-proxy',from:{id:5},query:raw}});
  const results=calls.find(c=>c.method==='answerInlineQuery').data.results;
  assert.ok(results.length>1);
  assert.ok(results.every(r=>r.input_message_content.message_text===target));
});
test('/refresh moves a stored retired provider to the default and preserves undo',async()=>{
  const chat=-7421,sent=await createPost('https://instagram.com/reel/RefreshRetired/?img_index=2',chat),store=new Store(db);
  const row=await store.post(chat,sent.botId),post=JSON.parse(row.state_json);
  const link=post.links[0];
  link.key='vx';link.previewKey='vx';link.preview='https://fxig.seria.moe/reel/RefreshRetired/?img_index=2';
  await store.savePost(chat,row.bot_msg_id,row.source_msg_id,row.user_id,post,row.ts);
  calls.length=0;providerCalls.length=0;
  await update(message('/refresh',5,chat,{reply_to_message:{message_id:sent.botId}}));
  const edited=calls.find(call=>call.method==='editMessageText').data;
  const preview=new URL(edited.link_preview_options.url);
  assert.equal(preview.hostname,'ig.embeds.now');
  assert.equal(preview.searchParams.get('img_index'),'2');
  assert.ok(preview.searchParams.has('_kk_refresh'));
  assert.equal(providerCalls.length,0);
  const saved=JSON.parse((await store.post(chat,sent.botId)).state_json);
  assert.equal(saved.links[0].url,link.url);
  assert.deepEqual(saved.original,post.original);
  assert.match(calls.at(-1).data.text,/previous provider was retired/);
});
test('new chats leave ordinary duplicate messages alone until textspam is explicitly enabled',async()=>{
  const chat=-7208,store=new Store(db);await store.setSetting(chat,'enabled',1);
  assert.equal((await store.settings(chat)).settings.text_spam,0);
  calls.length=0;await update(message('thanks',5,chat));await update(message('thanks',6,chat));assert.ok(!calls.some(c=>c.method==='deleteMessage'));
  await store.setSetting(chat,'text_spam',1);calls.length=0;await update(message('thanks again',5,chat));await update(message('thanks again',6,chat));assert.equal(calls.filter(c=>c.method==='deleteMessage').length,1);
});
test('oversized edits explain the limit once without replacing or leaking their links',async()=>{
  const chat=-7209,sent=await createPost('https://x.com/a/status/LimitEdit',chat);
  const source=Array.from({length:9},(_,n)=>`https://x.com/a/status/${n}?share_id=private`).join(' ');
  calls.length=0;await update({update_id:++id,edited_message:{...sent.source,text:source,edit_date:200}});
  assert.ok(!calls.some(c=>c.method==='editMessageText'));const notice=calls.find(c=>c.method==='sendMessage');assert.match(notice.data.text,/more than eight/);assert.ok(!notice.data.text.includes('private'));
  calls.length=0;await update({update_id:++id,edited_message:{...sent.source,text:source,edit_date:201}});assert.ok(!calls.some(c=>c.method==='sendMessage'));
});
test('provider menus have six friendly platform choices per page and complete navigation',async()=>{
  const chat=-7210;calls.length=0;await update(message('/menu',7,chat));
  const first=calls.find(c=>c.method==='sendMessage').data.reply_markup.inline_keyboard;
  assert.equal(first.length,7);assert.ok(first.at(-1).some(b=>b.callback_data==='m:list:1'));
  const seen=new Set(first.flat().filter(b=>b.callback_data.startsWith('m:p:')).map(b=>b.callback_data));
  for(let page=1;page<4;page++){
    calls.length=0;await update({update_id:++id,callback_query:{id:'menu-page-'+page,from:{id:7},data:'m:list:'+page,message:{message_id:100,chat:{id:chat,type:'supergroup'}}}});
    const rows=calls.find(c=>c.method==='editMessageText').data.reply_markup.inline_keyboard;
    for(const b of rows.flat().filter(b=>b.callback_data.startsWith('m:p:')))seen.add(b.callback_data);
  }
  assert.equal(seen.size,Object.keys(PROVIDERS).length);
});
function memoryCache() {
  const entries=new Map();return {entries,match:async req=>entries.get(req.url)?.clone(),put:async(req,res)=>entries.set(req.url,res.clone()),delete:async req=>entries.delete(req.url)};
}
test('short-link cache expires, hashes keys, bounds entry size and does not cache failed expansions',async()=>{
  let clock=1000,requests=0;const backing=memoryCache(),cache=new JsonCache(backing,'https://bot.example',()=>clock);
  const net=async()=>{requests++;return new Response(null,{status:302,headers:{location:'https://www.tiktok.com/@u/video/123'}});};
  const raw='https://vm.tiktok.com/CacheProof?token=private';
  await fixLink(raw,{}, {},{},net,false,{},cache);await fixLink(raw,{}, {},{},net,false,{},cache);assert.equal(requests,1);
  assert.ok([...backing.entries.keys()].every(k=>!k.includes('private')));
  clock+=301000;await fixLink(raw,{}, {},{},net,false,{},cache);assert.equal(requests,2);
  await cache.put('test','large','x'.repeat(9000),60);assert.equal(await cache.get('test','large'),null);
  let blocked=0;const blockedNet=async()=>{blocked++;return new Response(null,{status:403});};
  await fixLink('https://vm.tiktok.com/Blocked',{}, {},{},blockedNet,false,{},cache);await fixLink('https://vm.tiktok.com/Blocked',{}, {},{},blockedNet,false,{},cache);assert.equal(blocked,2);
});
test('database health caching avoids repeat scans while settings use four queries and live mute checks',async()=>{
  const cache=new JsonCache(memoryCache(),'https://bot.example'),real=new Store(db,cache);let batches=[],scans=0;
  const wrapped={prepare:sql=>{if(sql==='SELECT * FROM provider_health')scans++;return db.prepare(sql);},batch:async statements=>{batches.push(statements.length);return db.batch(statements);}};
  const store=new Store(wrapped,cache);await store.settings(-7211,5,{includeHealth:false});assert.deepEqual(batches,[4]);assert.equal(scans,0);
  await store.health();await store.health();assert.equal(scans,1);
  await real.mute(-7211,5,true);assert.equal(await store.isMuted(-7211,5),true);await real.mute(-7211,5,false);assert.equal(await store.isMuted(-7211,5),false);
});

test('spoiler preview suppression survives every delivery fallback attempt',async()=>{
  const requests=[];const tg=new Telegram('test',async(_url,init)=>{requests.push(JSON.parse(init.body));return Response.json(requests.length<5?{ok:false,error_code:400,description:'rejected'}:{ok:true,result:{message_id:1}});});
  await tg.deliver(1,'<tg-spoiler>https://example.com/secret</tg-spoiler>','hidden',{link_preview_options:{is_disabled:true},fallback_message:{text:'https://example.com/secret',entities:[{type:'spoiler',offset:0,length:26}]}});
  assert.equal(requests.length,5);assert.ok(requests.every(r=>r.link_preview_options?.is_disabled===true));
});
test('short-link expansion has a shared request budget across a multi-link message',async()=>{
  let requests=0;const net=async raw=>{requests++;const u=new URL(raw);return new Response(null,{status:302,headers:{location:u.origin+u.pathname+'x'}});};
  const text=Array.from({length:8},(_,i)=>'https://bit.ly/chain'+i).join(' ');
  const result=await processText(text,{}, {},{},net);assert.equal(requests,16);assert.ok(!result.tooMany);
});

test('completed edit receipts omit original text and expire with their post',async()=>{
  const chat=-7212,sent=await createPost('Private words https://x.com/a/status/ReceiptRetention',chat),store=new Store(db);
  await click(sent,chat,'e:twitter:0');const row=await db.prepare('SELECT * FROM post_operations WHERE chat_id=?').bind(chat).first();
  assert.equal(row.state,'done');assert.ok(!row.desired_json.includes('Private words'));assert.ok(!row.desired_json.includes('https://'));
  assert.equal(row.ts,(await store.post(chat,sent.botId)).ts);
  await db.prepare('UPDATE post_controls SET ts=0 WHERE chat_id=?').bind(chat).run();
  await db.prepare('UPDATE post_operations SET ts=0 WHERE chat_id=?').bind(chat).run();await store.cleanup(Math.floor(Date.now()/1000));
  assert.equal(await db.prepare('SELECT * FROM post_operations WHERE chat_id=?').bind(chat).first(),null);
  assert.equal(await db.prepare('SELECT * FROM post_activity WHERE chat_id=?').bind(chat).first(),null);
});

test('per-invocation database guard counts batch statements and leaves accounting headroom',async()=>{
  const budget=new InvocationBudget({...FREE_BUDGET,queries:4}),guarded=new BudgetedDB(db,budget);
  await guarded.prepare('SELECT 1 AS value').first();assert.equal(budget.queries,2);
  await guarded.batch([guarded.prepare('SELECT 2'),guarded.prepare('SELECT 3')]);assert.equal(budget.queries,4);
  await assert.rejects(()=>guarded.prepare('SELECT 4').first(),BudgetError);
  assert.ok(budget.rowsRead>=0);assert.equal(budget.workQueries,3);
});
test('external requests and optional cache operations stop before their safety budgets',async()=>{
  const budget=new InvocationBudget({...FREE_BUDGET,fetches:2,cacheCalls:1});let calls=0;
  const net=budget.network(async()=>{calls++;return new Response('ok');});
  await net('https://example.com');await net('https://example.com');assert.throws(()=>net('https://example.com'),BudgetError);assert.equal(calls,2);
  assert.equal(budget.cache(),true);assert.equal(budget.cache(),false);
});
test('the shared expansion budget uses no more than four simultaneous connections',async()=>{
  let active=0,max=0;const net=async()=>{active++;max=Math.max(max,active);await new Promise(r=>setTimeout(r,3));active--;return new Response(null,{status:302,headers:{location:'https://tiktok.com/@u/video/1'}});};
  await processText(Array.from({length:8},(_,n)=>'https://vm.tiktok.com/c'+n).join(' '),{}, {},{},net);assert.equal(max,4);
});
test('large metadata prefixes remain inconclusive and are bounded to eight KiB',async()=>{
  let bytes=0,cancelled=false;const stream=new ReadableStream({pull(c){const b=new Uint8Array(2048).fill(120);bytes+=b.length;c.enqueue(b);},cancel(){cancelled=true;}});
  const result=await probeURL('https://eeinstagram.com/reel/PrefixBudget',async()=>new Response(stream,{headers:{'Content-Type':'text/html'}}));
  assert.equal(result.kind,'uncertain');assert.equal(result.evidence,'metadata_prefix_truncated');assert.equal(cancelled,true);assert.ok(bytes<=10240);
});
test('daily row allowances pause message processing without deleting or reposting originals',async()=>{
  const day=new Date().toISOString().slice(0,10),prior=await db.prepare('SELECT * FROM free_daily_usage WHERE day=?').bind(day).first();
  try {
    await db.prepare('INSERT OR REPLACE INTO free_daily_usage VALUES(?,0,0,?,0)').bind(day,FREE_BUDGET.rowsWritten).run();
    calls.length=0;const response=await update(message('https://x.com/a/status/PausedBudget',5,-7301));
    assert.equal(response.response.status,200);assert.equal((await response.response.json()).paused,true);assert.equal(calls.length,0);
    const maintenance=new InvocationBudget();assert.equal(await maintenance.admit(db,true),true);
    const normal=new InvocationBudget();assert.equal(await normal.admit(db),false);
    const tomorrow=new InvocationBudget();tomorrow.day='2099-01-01';assert.equal(await tomorrow.admit(db),true);
  }finally{if(prior)await db.prepare('INSERT OR REPLACE INTO free_daily_usage VALUES(?,?,?,?,?)').bind(prior.day,prior.requests,prior.rows_read,prior.rows_written,prior.storage_bytes).run();else await db.prepare('DELETE FROM free_daily_usage WHERE day=?').bind(day).run();}
});
test('daily safety accounting includes SQL metadata and its own bookkeeping',async()=>{
  const budget=new InvocationBudget();budget.day='2099-02-01';const guarded=new BudgetedDB(db,budget);
  assert.equal(await budget.admit(db),true);await guarded.prepare('SELECT * FROM provider_health').all();await budget.persist(db);
  const row=await db.prepare('SELECT * FROM free_daily_usage WHERE day=?').bind(budget.day).first();assert.equal(row.requests,1);assert.ok(row.rows_read>=budget.rowsRead+4);assert.ok(row.rows_written>=2);
  await db.prepare('DELETE FROM free_daily_usage WHERE day=?').bind(budget.day).run();
});
test('cleanup bounds every expired-table delete instead of bursting through write limits',async()=>{
  const old=1,chat=-7302;
  await db.batch(Array.from({length:300},(_,n)=>db.prepare('INSERT INTO recent_events VALUES(?,?,?,?)').bind('bounded',chat,String(n),old)));
  await new Store(db).cleanup(Math.floor(Date.now()/1000));
  const remaining=await db.prepare("SELECT COUNT(*) count FROM recent_events WHERE kind='bounded' AND chat_id=?").bind(chat).first();assert.equal(remaining.count,50);
  await db.prepare("DELETE FROM recent_events WHERE kind='bounded' AND chat_id=?").bind(chat).run();
});
test('protected diagnostics expose the bot safety budget without credentials',async()=>{
  const r=await dispatch('/admin/status',{}, {Authorization:'Bearer '+adminKey});const body=await r.json();
  assert.equal(body.free_tier.soft_limits.rowsWritten,25000);assert.equal(body.free_tier.soft_limits.queries,45);
  assert.ok(!JSON.stringify(body).includes(token));
});

test('storage safety carries across UTC days while daily row allowances reset',async()=>{
  const day='2099-06-01';
  try {
    await db.prepare('INSERT INTO free_daily_usage VALUES(?,1,0,0,?)').bind(day,FREE_BUDGET.storageBytes).run();
    const budget=new InvocationBudget();budget.day='2099-06-02';assert.equal(await budget.admit(db),false);assert.equal(await budget.admit(db,true),true);
  }finally{await db.prepare('DELETE FROM free_daily_usage WHERE day=?').bind(day).run();}
});

// 2.4: on-demand repair, inline choices, personal layout and music.
test('repair checks alternatives and edits once, preserving the original destination and undo',async()=>{
  const chat=-7401,sent=await createPost('Context https://instagram.com/reel/RepairMe/?share_id=secret',chat),store=new Store(db);
  const before=await store.original(chat,sent.botId);providerCalls.length=0;calls.length=0;
  providerResponse=url=>url.hostname==='fxinstagram.com'?publicVideo():new Response('',{status:403});
  try {
    const response=await update(message('/repair',5,chat,{reply_to_message:{message_id:sent.botId}}));assert.equal(response.response.status,200);
    assert.equal(providerCalls.length,1);const edit=calls.find(c=>c.method==='editMessageText');assert.ok(edit);assert.match(edit.data.text,/href="https:\/\/instagram.com\/reel\/RepairMe\/"/);
    assert.equal(edit.data.link_preview_options.url,'https://fxinstagram.com/reel/RepairMe/');assert.ok(!calls.some(c=>c.method==='deleteMessage'));
    assert.equal((await store.original(chat,sent.botId)).original_json,before.original_json);
    assert.match(calls.at(-1).data.text,/repaired/);
    await db.prepare('DELETE FROM post_activity WHERE chat_id=?').bind(chat).run();calls.length=0;await update(message('/repair',5,chat,{reply_to_message:{message_id:sent.botId}}));assert.ok(!calls.some(c=>c.method==='editMessageText'));assert.match(calls.at(-1).data.text,/30 seconds/);assert.equal(providerCalls.length,1);
  }finally{providerResponse=null;}
});

test('repair skips an Instagram error card served with HTTP 200', async () => {
  const chat = -7420;
  const sent = await createPost('https://instagram.com/reel/DgKDChjK7IP/', chat);
  const errorCard = '<meta property="og:title" content="fix instagram embeds">' +
    '<meta property="og:description" content="Post not found">';
  const unavailableCard = '<meta property="og:title" content="embeds.now">' +
    '<meta property="og:description" content="This doesn&#39;t exist anymore, is private, or isn&#39;t available in every region, so it can&#39;t be loaded.">';
  const errorCards = {'fxinstagram.com': errorCard, 'mbedfx.app': unavailableCard};
  providerCalls.length = 0;
  calls.length = 0;
  providerResponse = url => Object.hasOwn(errorCards, url.hostname)
    ? new Response(errorCards[url.hostname]) : publicVideo();
  try {
    await update(message('/repair', 5, chat, {reply_to_message: {message_id: sent.botId}}));
    assert.deepEqual(providerCalls.map(url => new URL(url).hostname), ['fxinstagram.com', 'mbedfx.app', 'instagramfix.com']);
    const edit = calls.find(call => call.method === 'editMessageText');
    assert.equal(edit.data.link_preview_options.url, 'https://instagramfix.com/reel/DgKDChjK7IP/');
    assert.match(edit.data.text, /instagram\.com\/reel\/DgKDChjK7IP\//);
  } finally {
    providerResponse = null;
  }
});

test('Facebook repair skips generic and thumbnail-only cards, then uses the mBedFX video route', async () => {
  const chat = -7432;
  const sent = await createPost('https://facebook.com/reel/123/?fbclid=secret', chat);
  const genericCard = '<meta property="og:title" content="Facebook post">' +
    '<meta property="og:description" content="Open this public post on Facebook.">' +
    '<meta property="og:image" content="placeholder.png">';
  assert.equal(usableMetadata(genericCard), false);
  assert.equal(usableMetadata('<meta property="og:title" content="Instagramfix">' +
    '<meta property="og:description" content="Sorry, this post couldn&#39;t be loaded.">'), false);
  assert.equal(usableMetadata('<meta property="og:title" content="Couldn’t load this Facebook post">' +
    '<meta property="og:image" content="placeholder.png">'), false);
  providerCalls.length = 0;
  providerResponse = url => ({
    'facecot.com': () => new Response(genericCard),
    'fb.embeds.now': publicCard,
    'mbedfx.app': publicVideo,
  })[url.hostname]();
  try {
    await update(message('/repair', 5, chat, {reply_to_message: {message_id: sent.botId}}));
    assert.deepEqual(providerCalls, [
      'https://facecot.com/reel/123/',
      'https://fb.embeds.now/reel/123/',
      'https://mbedfx.app/fb/reel/123/',
    ]);
    const edit = calls.find(call => call.method === 'editMessageText');
    assert.equal(edit.data.link_preview_options.url, 'https://mbedfx.app/fb/reel/123/');
    assert.match(edit.data.text, /href="https:\/\/facebook\.com\/reel\/123\/"/);
  } finally {
    providerResponse = null;
  }
});

test('inconclusive repair preserves the preview and continues with the next providers', async () => {
  const chat = -7402;
  const sent = await createPost('https://instagram.com/reel/RepairBlocked/', chat);
  const store = new Store(db);
  const before = JSON.parse((await store.post(chat, sent.botId)).state_json);
  providerCalls.length = 0;
  providerResponse = url => url.hostname === 'zzinstagram.com'
    ? publicVideo()
    : url.hostname === 'fxinstagram.com' ? publicCard() : new Response('', {status: 429});
  const repair = () => update(message('/repair', 5, chat, {reply_to_message: {message_id: sent.botId}}));
  try {
    calls.length = 0;
    await repair();
    assert.deepEqual(providerCalls.map(url => new URL(url).hostname), ['fxinstagram.com', 'mbedfx.app', 'instagramfix.com']);
    assert.ok(!calls.some(call => call.method === 'editMessageText'));
    const saved = JSON.parse((await store.post(chat, sent.botId)).state_json);
    assert.equal(saved.links[0].repairAfter, 'igfix');
    delete saved.links[0].repairAfter;
    assert.deepEqual(saved, before);
    assert.match(calls.at(-1).data.text, /Could not verify/);
    await db.prepare("UPDATE recent_events SET ts=1 WHERE kind='repair' AND chat_id=?").bind(chat).run();
    calls.length = 0;
    await repair();
    assert.equal(providerCalls.length, 4);
    assert.match(calls.find(call => call.method === 'editMessageText').data.link_preview_options.url, /zzinstagram\.com/);
  } finally {
    providerResponse = null;
  }
});
test('repair never probes spoiler links',async()=>{
  const chat=-7403,url='https://instagram.com/reel/RepairSpoiler/',sent=await createPost(url,chat,{entities:[{type:'spoiler',offset:0,length:url.length}]});
  calls.length=0;providerCalls.length=0;providerResponse=()=>{throw new Error('must not probe');};
  try{await update(message('/repair',5,chat,{reply_to_message:{message_id:sent.botId}}));assert.equal(providerCalls.length,0);assert.match(calls.at(-1).data.text,/spoiler/);}
  finally{providerResponse=null;}
});
test('repair replay reconciles its frozen edit without probing the providers again',async()=>{
  const chat=-7404,sent=await createPost('https://instagram.com/reel/RepairReplay/',chat),store=new Store(db),query={from:{id:5},command_id:987,message:{message_id:sent.botId,chat:{id:chat,type:'supergroup'}},data:'a:repair'};
  let probes=0,edits=0;const tg={net:async()=>{probes++;return publicVideo();},call:async()=>{edits++;},send:async()=>{}};
  const original=store.commitOperation.bind(store);let fail=true;store.commitOperation=async op=>{if(fail){fail=false;throw new Error('database temporarily unavailable');}return original(op);};
  await assert.rejects(postCallback(query,store,tg,{operation_id:'repair-replay'}));await postCallback(query,store,tg,{operation_id:'repair-replay'});assert.equal(probes,1);assert.equal(edits,2);assert.equal((await store.operation('repair-replay')).state,'done');
});
test('appearance overrides apply only to the sender and survive someone else retrying',async()=>{
  const chat=-7405;await update(message('/appearance attribution off',5,chat));await update(message('/appearance preview compact',5,chat));
  const sent=await createPost('https://x.com/a/status/PersonalLayout',chat);assert.ok(!sent.text.includes('Shared by'));assert.equal(sent.post.preview_size,'compact');
  calls.length=0;await click(sent,chat,sent.keyboard.inline_keyboard.flat().find(b=>b.callback_data.startsWith('e:')).callback_data,6);
  const edit=calls.find(c=>c.method==='editMessageText').data;assert.equal(edit.link_preview_options.prefer_small_media,true);assert.ok(!edit.text.includes('Shared by'));
  await update(message('https://x.com/a/status/OtherLayout',6,chat));const other=calls.filter(c=>c.method==='sendMessage').at(-1).data;assert.ok(other.text.includes('Shared by'));assert.equal(other.link_preview_options.prefer_large_media,true);
  await update(message('/appearance reset',5,chat));assert.equal((await new Store(db).settings(chat,5)).settings.attribution,1);
});
test('private appearance defaults inherit into groups and inline, while group overrides win',async()=>{
  const user=84,chat=-7406;await update(message('/appearance preview compact',user,user,{chat:{id:user,type:'private'}}));
  const store=new Store(db);assert.equal((await store.settings(chat,user)).settings.preview_size,'compact');assert.equal((await store.settings(chat,user+1)).settings.preview_size,'large');
  await update(message('/appearance preview large',user,chat));assert.equal((await store.settings(chat,user)).settings.preview_size,'large');
  calls.length=0;await update({update_id:++id,inline_query:{id:'personal-inline',from:{id:user},query:'https://instagram.com/reel/PersonalInline/'}});
  const results=calls.find(c=>c.method==='answerInlineQuery').data.results;assert.ok(results.length>1);assert.ok(results.every(r=>r.input_message_content.link_preview_options.prefer_small_media));
  await store.stmt('DELETE FROM user_settings WHERE user_id=?',user).run();
});
test('inline alternatives preserve all text and official links and avoid provider fetches',async()=>{
  calls.length=0;providerCalls.length=0;providerResponse=()=>{throw new Error('inline must not probe');};
  try {await update({update_id:++id,inline_query:{id:'provider-choices',from:{id:5},query:'Here https://instagram.com/reel/InlineProviders/?igsh=secret and https://x.com/a/status/InlineProviders?s=20 thanks'}});
    const results=calls.find(c=>c.method==='answerInlineQuery').data.results;assert.equal(providerCalls.length,0);assert.ok(results.some(r=>r.title==='instagram · EMBEDS'));assert.ok(results.some(r=>r.title==='instagram · FX'));
    assert.ok(results.every(r=>r.input_message_content.message_text==='Here https://instagram.com/reel/InlineProviders/ and https://x.com/a/status/InlineProviders thanks'));assert.ok(new Set(results.map(r=>r.id)).size===results.length);
  }finally{providerResponse=null;}
});
test('inline cap keeps a default result for every link',async()=>{
  calls.length=0;await update({update_id:++id,inline_query:{id:'many-choices',from:{id:5},query:Array.from({length:8},(_,n)=>`https://instagram.com/reel/Inline${n}/`).join(' ')}});
  const results=calls.find(c=>c.method==='answerInlineQuery').data.results;assert.equal(results.length,24);for(let n=0;n<8;n++)assert.equal(results[n].input_message_content.link_preview_options.url,`https://ig.embeds.now/reel/Inline${n}/`);
});
test('music sharing removes tracking, selects albums and retains Apple song identifiers',()=>{
  const song=musicLink('https://open.spotify.com/track/4PTG3Z6ehGkBFwjybzWkR8?si=private&utm_source=private');assert.equal(song,'https://song.link/'+encodeURIComponent('https://open.spotify.com/track/4PTG3Z6ehGkBFwjybzWkR8'));
  assert.ok(musicLink('https://open.spotify.com/album/abc?si=secret').startsWith('https://album.link/'));
  assert.equal(decodeURIComponent(musicLink('https://music.apple.com/gb/album/name/123?i=456&at=secret')).split('https://song.link/')[1],'https://music.apple.com/gb/album/name/123?i=456');
  for(const u of ['https://evil.example/track/abc','https://open.spotify.com.evil.example/track/abc','https://open.spotify.com/user/a','https://a:b@open.spotify.com/track/abc'])assert.equal(musicLink(u),null);
});
test('music command and inline universal option require no API calls and leave normal Spotify default intact',async()=>{
  calls.length=0;await update(message('/music https://open.spotify.com/track/4PTG3Z6ehGkBFwjybzWkR8?si=secret',5,-7407));assert.match(calls[0].data.text,/song.link/);assert.ok(!calls[0].data.text.includes('secret'));assert.equal(calls.length,1);
  calls.length=0;await update({update_id:++id,inline_query:{id:'music-share',from:{id:5},query:'Listen https://open.spotify.com/track/4PTG3Z6ehGkBFwjybzWkR8?si=secret'}});const results=calls[0].data.results;
  assert.equal(results[0].input_message_content.link_preview_options.url,'https://fxspotify.com/track/4PTG3Z6ehGkBFwjybzWkR8');assert.ok(results.some(r=>r.title==='Listen on your music service'&&r.input_message_content.message_text.startsWith('Listen https://song.link/')));
});
test('status reports remaining bot allowances even during a normal processing pause',async()=>{
  const day=new Date().toISOString().slice(0,10),prior=await db.prepare('SELECT * FROM free_daily_usage WHERE day=?').bind(day).first();
  try{
    await db.prepare('INSERT OR REPLACE INTO free_daily_usage VALUES(?,10000,0,25000,1000)').bind(day).run();calls.length=0;
    const response=await update(message('/status',5,-7408));assert.equal(response.response.status,200);const text=calls.find(c=>c.method==='sendMessage').data.text;
    assert.match(text,/Bot safety allowances · paused/);assert.match(text,/Requests remaining: 0/);assert.match(text,/written remaining: 0/);assert.match(text,/00:00:00 UTC/);assert.match(text,/not account-wide/);
    calls.length=0;const paused=await update(message('/music https://open.spotify.com/track/abc',5,-7408));assert.equal((await paused.response.json()).paused,true);assert.equal(calls.length,0);
    const unauthorized=await dispatch('/webhook',{update_id:++id,message:message('/status')});assert.equal(unauthorized.status,403);assert.equal(calls.length,0);
    await db.prepare('UPDATE free_daily_usage SET requests=10100 WHERE day=?').bind(day).run();const exhausted=await update(message('/status',5,-7408));assert.equal((await exhausted.response.json()).paused,true);assert.equal(calls.length,0);
  }finally{if(prior)await db.prepare('INSERT OR REPLACE INTO free_daily_usage VALUES(?,?,?,?,?)').bind(prior.day,prior.requests,prior.rows_read,prior.rows_written,prior.storage_bytes).run();else await db.prepare('DELETE FROM free_daily_usage WHERE day=?').bind(day).run();}
});
test('FurTrack photos use the verified proxy while profiles stay native and missing metadata is rejected',async()=>{
  const fixed=await fixLink('https://www.furtrack.com/p/826598?utm_source=secret');assert.equal(fixed.url,'https://www.furtrack.com/p/826598');assert.equal(fixed.preview,'https://furtrack.owo.lgbt/p/826598');
  const profile=await fixLink('https://furtrack.com/user/Aero');assert.equal(profile.platform,undefined);assert.equal(profile.preview,'https://furtrack.com/user/Aero');
  assert.equal(usableMetadata('<meta property="og:title" content="FurTrack"><meta property="og:description" content="Post not found.">'),false);
});

test('inline alternatives keep sentence punctuation outside preview URLs and music replacements',async()=>{
  calls.length=0;await update({update_id:++id,inline_query:{id:'punctuated-choice',from:{id:5},query:'Photo https://instagram.com/reel/Punctuation/. Music https://open.spotify.com/track/4PTG3Z6ehGkBFwjybzWkR8?si=secret.'}});
  const results=calls.find(c=>c.method==='answerInlineQuery').data.results;
  for(const article of results.filter(r=>r.title.startsWith('instagram')))assert.ok(article.input_message_content.link_preview_options.url.endsWith('/Punctuation/'));
  const music=results.find(r=>r.title==='Listen on your music service');assert.ok(music);assert.ok(music.input_message_content.message_text.endsWith('.'));assert.ok(!music.input_message_content.link_preview_options.url.endsWith('.'));assert.match(music.input_message_content.message_text,/Punctuation\/\. Music/);
});
test('music share short hosts are passed to Songlink without fetching them',()=>{
  assert.equal(musicLink('https://spotify.link/abc123?si=secret'),'https://song.link/'+encodeURIComponent('https://spotify.link/abc123'));
  assert.equal(musicLink('https://open.spotify.com/playlist/abc'),null);
});

test('repair never reports its unchanged current provider as a verified alternative',async()=>{
  const chat=-7410,sent=await createPost('https://youtube.com/watch?v=RepairAlternative',chat);providerCalls.length=0;providerResponse=url=>new Response('',{status:url.hostname==='www.youtube.com'?200:403});calls.length=0;
  try {await update(message('/repair',5,chat,{reply_to_message:{message_id:sent.botId}}));assert.equal(providerCalls.length,1);assert.ok(providerCalls.every(u=>new URL(u).hostname!=='www.youtube.com'));assert.ok(!calls.some(c=>c.method==='editMessageText'));assert.match(calls.at(-1).data.text,/Could not verify/);}
  finally{providerResponse=null;}
});
test('repair explains sole-provider posts without probing or editing',async()=>{
  const chat=-7411,sent=await createPost('https://furtrack.com/p/826598',chat);calls.length=0;providerCalls.length=0;providerResponse=()=>new Response('');
  try {await update(message('/repair',5,chat,{reply_to_message:{message_id:sent.botId}}));assert.equal(providerCalls.length,0);assert.ok(!calls.some(c=>c.method==='editMessageText'));assert.match(calls.at(-1).data.text,/No alternative.*refresh/);}
  finally{providerResponse=null;}
});


test('Telegram URL entities without a scheme are recognised and cleaned in text and captions', async () => {
  const bare = 'instagram.com/reel/EntityWithoutScheme/?igsh=remove';
  const text = 'Watch ' + bare;
  const entities = [{type: 'url', offset: 6, length: bare.length}];
  calls.length = 0;
  await update(message(text, 5, -7501, {entities}));
  const sent = calls.find(c => c.method === 'sendMessage');
  assert.match(sent.data.text, /Watch https:\/\/instagram\.com\/reel\/EntityWithoutScheme\//);
  assert.doesNotMatch(sent.data.text, /igsh/);
  assert.match(sent.data.link_preview_options.url, /ig\.embeds\.now/);
  assert.ok(calls.some(c => c.method === 'deleteMessage'));

  calls.length = 0;
  await update(message(undefined, 5, -7502, {caption: text, caption_entities: entities, photo: [{file_id: 'photo'}]}));
  assert.doesNotMatch(calls.find(c => c.method === 'sendMessage').data.text, /igsh/);
  assert.ok(!calls.some(c => c.method === 'deleteMessage'));
});

test('/clean supports scheme-less URL entities and never echoes raw over-limit inputs', async () => {
  const reddit = 'reddit.com/r/demo/comments/entity/test/?share_id=discard';
  calls.length = 0;
  await update(message('/clean ' + reddit, 5, -7503, {entities: [{type: 'url', offset: 7, length: reddit.length}]}));
  assert.equal(calls.find(c => c.method === 'sendMessage').data.text, 'https://reddit.com/r/demo/comments/entity/test/');
  const links = Array.from({length: 9}, (_, n) => `https://reddit.com/r/demo/comments/post${n}/?share_id=discard`).join(' ');
  for (const name of ['clean', 'preview']) {
    calls.length = 0;
    await update(message(`/${name} ${links}`, 5, -7503));
    const answer = calls.find(c => c.method === 'sendMessage').data;
    assert.match(answer.text, /up to 8 links/);
    assert.doesNotMatch(answer.text, /share_id|reddit\.com/);
    assert.equal(answer.link_preview_options.is_disabled, true);
  }
});

test('tracking variants share a duplicate key while carousel selection and playback time keep distinct keys', async () => {
  for (const [chat, url, tracking, position] of [
    [-7504, 'https://instagram.com/p/CarouselDedup/?img_index=', 'igsh', '1'],
    [-7505, 'https://www.youtube.com/watch?v=TimeDedup&t=', 'si', '30'],
  ]) {
    calls.length = 0;
    await update(message(url + position + '&' + tracking + '=first', 5, chat));
    assert.equal(calls.filter(c => c.method === 'sendMessage').length, 1);
    await update(message(url + position + '&' + tracking + '=second', 5, chat));
    assert.equal(calls.filter(c => c.method === 'sendMessage').length, 1);
    assert.equal(calls.filter(c => c.method === 'deleteMessage').length, 1);
    await update(message(url + (Number(position) + 1) + '&' + tracking + '=third', 5, chat));
    assert.equal(calls.filter(c => c.method === 'sendMessage').length, 2);
  }
});

test('a whole exported backup round-trips beyond the old statement limit and removes stale settings', async () => {
  const chat = -7506, store = new Store(db);
  for (let user = 40; user < 60; user++) await store.mute(chat, user, true);
  await store.choose(chat, 'instagram', 'fx');
  await store.opt(chat, 60, true);
  await store.setAppearance(chat, 60, 'attribution', 0);
  backup = await store.export(chat);
  await store.mute(chat, 40, false);
  await store.mute(chat, 62, true);
  await store.choose(chat, 'reddit', 'rx');
  await store.setAppearance(chat, 60, 'attribution', 1);
  calls.length = 0;
  await update(message('/import', 7, chat, {document: {file_id: 'backup', file_size: 2000}}));
  assert.match(calls.find(c => c.method === 'sendMessage').data.text, /Settings restored/);
  assert.deepEqual(await store.export(chat), backup);
});

test('partial backups merge and an invalid full backup makes no changes', async () => {
  const chat = -7507, store = new Store(db);
  const importFile = () => update(message('/import', 7, chat, {document: {file_id: 'backup', file_size: 1000}}));
  for (const muted_users of [[100, 101], [102, 103]]) {
    backup = {version: 1, chat_id: chat, muted_users};
    calls.length = 0;
    await importFile();
    assert.match(calls.find(c => c.method === 'sendMessage').data.text, /Partial backup merged/);
  }
  const prior = await store.export(chat);
  assert.deepEqual(prior.muted_users, [100, 101, 102, 103]);
  backup = {...prior, muted_users: [104], user_settings: [null]};
  calls.length = 0;
  await importFile();
  assert.match(calls.find(c => c.method === 'sendMessage').data.text, /Invalid user setting/);
  assert.deepEqual(await store.export(chat), prior);
});

test('unauthenticated webhook and unknown POST routes are rejected without needing a database binding', async () => {
  const env = {WEBHOOK_SECRET: 'test-local'};
  assert.equal((await worker.fetch(new Request('https://bot.example/webhook', {method: 'POST'}), env)).status, 403);
  assert.equal((await worker.fetch(new Request('https://bot.example/missing', {method: 'POST'}), env)).status, 404);
});

test('a backup restore respects the remaining daily write allowance and leaves settings intact', async () => {
  const day = new Date().toISOString().slice(0, 10);
  const prior = await db.prepare('SELECT * FROM free_daily_usage WHERE day=?').bind(day).first();
  const chat = -7508, store = new Store(db);
  await store.mute(chat, 99, true);
  const original = await store.export(chat);
  backup = {...original, muted_users: Array.from({length: 40}, (_, n) => 100 + n)};
  try {
    await db.prepare('INSERT OR REPLACE INTO free_daily_usage VALUES(?,10,100,24900,1000)').bind(day).run();
    calls.length = 0;
    await update(message('/import', 7, chat, {document: {file_id: 'backup', file_size: 2000}}));
    assert.match(calls.find(c => c.method === 'sendMessage').data.text, /insufficient database write allowance/);
    assert.deepEqual(await store.export(chat), original);
  } finally {
    if (prior) {
      await db.prepare('INSERT OR REPLACE INTO free_daily_usage VALUES(?,?,?,?,?)')
        .bind(prior.day, prior.requests, prior.rows_read, prior.rows_written, prior.storage_bytes).run();
    } else {
      await db.prepare('DELETE FROM free_daily_usage WHERE day=?').bind(day).run();
    }
  }
});

test('a replay after restore confirmation failure preserves later settings', async () => {
  const chat=-7509,store=new Store(db);
  await store.mute(chat,99,true);
  backup=await store.export(chat);
  const body={update_id:++id,message:message('/import',7,chat,{document:{file_id:'backup',file_size:500}})};
  calls.length=0;
  failure={code:429,once:true};
  assert.equal((await update(body)).response.status,503);
  await store.mute(chat,100,true);
  calls.length=0;
  assert.equal((await update(body)).response.status,200);
  assert.deepEqual((await store.export(chat)).muted_users,[99,100]);
  assert.deepEqual(calls.map(call=>call.method),['getChatMember','sendMessage']);
});

test('concurrent bulk restores cannot reserve the same remaining writes', async () => {
  const day='2099-06-03';
  const first=new InvocationBudget(),second=new InvocationBudget();
  first.day=second.day=day;
  const budgets=[first,second].map(budget=>new BudgetedDB(db,budget));
  try {
    await db.prepare('INSERT INTO free_daily_usage VALUES(?,1,0,24000,0)').bind(day).run();
    assert.deepEqual((await Promise.all(budgets.map(budget=>budget.reserveWrites(900)))).sort(),[false,true]);
    assert.equal(await db.prepare('SELECT rows_written FROM free_daily_usage WHERE day=?').bind(day).first('rows_written'),24900);
    await Promise.all([first.persist(db),second.persist(db)]);
    const reconciled=await db.prepare('SELECT rows_written FROM free_daily_usage WHERE day=?').bind(day).first('rows_written');
    assert.ok(reconciled>=24000&&reconciled<24100);
  } finally {
    await db.prepare('DELETE FROM free_daily_usage WHERE day=?').bind(day).run();
  }
});

test('paused quota returns an explicit failure for setup and provider administration', async () => {
  const day = new Date().toISOString().slice(0,10);
  const row = await db.prepare('SELECT * FROM free_daily_usage WHERE day=?').bind(day).first();
  try {
    await db.prepare('UPDATE free_daily_usage SET requests=? WHERE day=?').bind(FREE_BUDGET.dailyRequests,day).run();
    for (const [path,key] of [['/setup',bootstrap],['/admin/check-providers',adminKey]]) {
      const result=await dispatch(path,{token},{Authorization:'Bearer '+key});
      assert.equal(result.status,503);
      assert.equal((await result.json()).paused,true);
    }
  } finally {
    await db.prepare('UPDATE free_daily_usage SET requests=? WHERE day=?').bind(row.requests,day).run();
  }
});

test('the release check requires the configured Telegram chat and a delivered reply', async () => {
  const nonce='e'.repeat(32);
  const path='/admin/status?release_check='+nonce;
  const status=async()=>await (await dispatch(path,{}, {Authorization:'Bearer '+adminKey})).json();
  const text='/releasecheck '+nonce;
  await update(message(text,5,-9002));
  assert.equal((await status()).confirmed,false);
  failure={code:429,once:true};
  const body={update_id:++id,message:message(text,5,releaseChat)};
  assert.equal((await update(body)).response.status,503);
  assert.equal((await status()).confirmed,false);
  calls.length=0;
  assert.equal((await update(body)).response.status,200);
  assert.match(calls.find(call=>call.method==='sendMessage').data.text,new RegExp(releaseBuild));
  assert.deepEqual(await status(),{build:releaseBuild,confirmed:true});
});

test('staging records a representative full restore in the same transaction', async () => {
  const store=new Store(db);
  const key='restore:'+releaseDrill;
  const evidence=()=>store.stmt('SELECT build FROM release_checks WHERE nonce=?',key).first();
  const user_settings=Array.from({length:500},(_,n)=>({
    user_id:8000000000+n,chat_id:releaseChat,key:'sender_mode',value:'first_name'
  }));
  const importFile=()=>update(message('/import',7,releaseChat,{document:{file_id:'backup'}}));
  backup={version:1,chat_id:releaseChat,user_settings};
  await importFile();
  assert.equal(await evidence(),null);
  backup=await store.export(releaseChat);
  assert.ok(Buffer.byteLength(JSON.stringify(backup))>=32768);
  await store.stmt('DELETE FROM user_settings WHERE chat_id=?',releaseChat).run();
  await importFile();
  assert.deepEqual(await evidence(),{build:releaseBuild});
  assert.equal((await store.export(releaseChat)).user_settings.length,500);
});

test('the staging schedule records evidence after cleanup and a provider probe', async () => {
  const store=new Store(db);
  const now=Math.floor(Date.now()/1000);
  await store.stmt('INSERT INTO release_checks VALUES(?,?,?)','expired-evidence',releaseBuild,now-90000).run();
  await store.stmt('DELETE FROM provider_probe_cursor').run();
  providerResponse=()=>publicCard();
  try {
    const response=await mf.dispatchFetch('https://bot.example/cdn-cgi/handler/scheduled?cron=17+*+*+*+*');
    assert.equal(response.status,200);
    assert.deepEqual(await store.stmt('SELECT build FROM release_checks WHERE nonce=?','cron:'+releaseDrill).first(),{build:releaseBuild});
    assert.equal(await store.stmt('SELECT ts FROM release_checks WHERE nonce=?','expired-evidence').first(),null);
    assert.ok(await store.stmt('SELECT 1 FROM provider_health WHERE checked_at>=?',now).first());
  } finally {
    providerResponse=null;
  }
});

test('all-quarantined automatic fallback uses the original and respects fallback-off', async () => {
  const stamp=Math.floor(Date.now()/1000);
  const health={twitter:Object.fromEntries(Object.keys(PROVIDERS.twitter.options).map(key=>[key,{checked_at:stamp,cooldown_until:stamp+600}]))};
  const url='https://x.com/a/status/Quarantined';
  assert.equal((await fixLink(url,{}, {twitter:'xcancel'}, {},fetch,false,health)).preview,url);
  assert.equal((await fixLink(url,{provider_fallback:0},{}, {},fetch,false,health)).preview,'https://vxtwitter.com/a/status/Quarantined');
});

test('legacy Retry keeps the current provider when only its browser alias is eligible', async () => {
  const stamp=Math.floor(Date.now()/1000),chat=-7510;
  const rows=await db.prepare("SELECT * FROM provider_health WHERE platform='twitter'").all();
  try {
    for (const key of Object.keys(PROVIDERS.twitter.options).filter(key=>!['vx','xcancel'].includes(key))) {
      await db.prepare('INSERT OR REPLACE INTO provider_health VALUES(?,?,?,?,?,?,?,?)')
        .bind('twitter',key,3,stamp+3600,stamp,0,500,'confirmed_sample_failure').run();
    }
    calls.length=0;
    await update({update_id:++id,callback_query:{id:'legacy-alias',from:{id:5},data:'e:twitter:1',
      message:{message_id:7123,chat:{id:chat,type:'supergroup'},text:'https://x.com/a/status/LegacyAlias'}}});
    assert.equal(calls.some(call=>call.method==='editMessageText'),false);
    assert.match(calls.find(call=>call.method==='answerCallbackQuery').data.text,/temporarily unavailable/);
  } finally {
    await db.prepare("DELETE FROM provider_health WHERE platform='twitter'").run();
    for (const row of rows.results) {
      await db.prepare('INSERT INTO provider_health VALUES(?,?,?,?,?,?,?,?)').bind(
        row.platform,row.provider,row.failures,row.cooldown_until,row.checked_at,row.last_success_at,row.last_status,row.evidence).run();
    }
  }
});
