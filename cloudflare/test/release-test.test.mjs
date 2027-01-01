import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {Miniflare} from 'miniflare';

const digest=text=>createHash('sha256').update(text).digest('hex');
const build='a'.repeat(40),drill='d'.repeat(32);
const staging='https://kkinstafix-staging.legend-mysterio.workers.dev';
async function fixture(t,{origin=staging,username='KkInstafixTest_bot',groups='-101',release='-101',silent=false,fault}={}) {
  const calls=[],sent=[],me={id:765,is_bot:true,username};
  const mf=new Miniflare({modules:true,scriptPath:new URL('../dist/worker.js',import.meta.url).pathname,
    d1Databases:{DB:'release-test'},compatibilityDate:'2026-08-06',
    bindings:{CONFIG_KEY:'ab'.repeat(32),SETUP_HASH:digest('setup'),ADMIN_HASH:digest('admin'),
      WEBHOOK_SECRET:'secret',WEBHOOK_URL:origin+'/webhook',RELEASE_CHAT_ID:release,ALLOWED_CHAT_IDS:groups,
      RELEASE_BUILD:build,...(silent?{}:{RELEASE_DRILL:drill})},
    outboundService:async request=>{
      if(request.method==='GET'){
        calls.push({method:'GET',url:request.url});
        if(request.url==='https://fxinstagram.com/reel/Dhh7nWQIiGi/')return new Response(null,{status:502});
        const cards={
          'https://fb.embeds.now/reel/2727954357720978/':'https://www.facebook.com/reel/2727954357720978/',
          'https://tt.embeds.now/v/7708770474159033608.html':'https://www.tiktok.com/@gudsed/video/7708770474159033608',
          'https://r.embeds.now/comments/fcim8n/':'https://redd.it/fcim8n',
          'https://fxtwitter.com/i/status/2122864712539132270':'https://x.com/i/web/status/2122864712539132270'
        };
        if(cards[request.url])return fault==='facebook-access'&&request.url.includes('fb.embeds.now')?new Response(null,{status:403}):fault==='reddit-metadata'&&request.url.includes('r.embeds.now')?new Response(null,{status:503}):
          new Response('<html><head><meta property="og:url" content="'+cards[request.url]+'">'+
            '<meta property="og:title" content="Public Post"><meta property="og:video" content="https://example.com/video.mp4"></head></html>',
            {headers:{'Content-Type':'text/html'}});
        assert.equal(request.url,'https://mbedfx.app/ig/reel/Dhh7nWQIiGi/');
        return fault==='instagram-metadata'?new Response(null,{status:502}):new Response(
          '<html><head><meta property="og:url" content="https://www.instagram.com/reel/Dhh7nWQIiGi/">'+
          '<meta property="og:title" content="Public Reel"><meta property="og:description" content="🔞 Age-restricted on Instagram. Sign-in required to watch, so this is only its cover.">'+
          '<meta property="og:image" content="https://example.com/cover.jpg"></head></html>',{headers:{'Content-Type':'text/html'}});
      }
      if(request.method==='HEAD'){
        calls.push({method:'HEAD',url:request.url});
        if(request.url==='https://www.facebook.com/share/r/1EhbtyNJnP/')
          return fault==='facebook-head'?new Response(null,{status:403}):
            new Response(null,{status:302,headers:{Location:'https://www.facebook.com/reel/2727954357720978/?rdid=tracking'}});
        assert.equal(request.url,'https://vm.tiktok.com/ZGdX34HQg/');
        return fault==='tiktok-head'?new Response(null,{status:302,headers:{Location:'https://www.tiktok.com/'}}):
          new Response(null,{status:301,headers:{Location:'https://www.tiktok.com/@gudsed/video/7708770474159033608?_t=tracking'}});
      }
      const method=new URL(request.url).pathname.split('/').at(-1),data=await request.json();
      calls.push({method,data});
      let result=true;
      if(method==='getMe')result=me;
      if(method==='getWebhookInfo')result={url:origin+'/webhook',allowed_updates:['message']};
      if(method==='getChatMember')result={status:'administrator',can_delete_messages:fault!=='permissions'};
      if(method==='deleteMessage'&&fault==='cleanup')return Response.json({ok:false,error_code:403},{status:403});
      if(method==='sendMessage'){
        result={message_id:11+sent.length,from:me,chat:{id:data.chat_id},text:data.text,
          entities:data.entities,link_preview_options:data.link_preview_options,reply_to_message:sent.find(m=>m.message_id===data.reply_parameters?.message_id)};
        if(data.reply_parameters){
          if(fault==='split'){
            const [style,link]=result.entities;
            result.entities=[{...style,length:10},link,{...style,offset:10,length:link.length}];
            result.link_preview_options.url=result.link_preview_options.url.replace(/\/$/,'');
          }
          if(fault==='missing')delete result.link_preview_options.url;
          if(fault==='redirect')result.link_preview_options.url='https://example.com/';
          if(fault==='timeout')return new Response('unknown',{status:502});
          if(fault==='sender')result.from={id:123,is_bot:false};
          if(fault==='url')result.entities[1].url='https://example.com/';
          if(fault==='preview')result.link_preview_options.is_disabled=true;
        }
        sent.push(result);
      }
      return Response.json({ok:true,result});
    }});
  t.after(()=>mf.dispose());
  const db=await mf.getD1Database('DB');
  for(const sql of (await readFile(new URL('../schema.sql',import.meta.url),'utf8')).split(';').filter(s=>s.trim()))await db.prepare(sql).run();
  const post=(path,proof)=>mf.dispatchFetch(origin+path,{method:'POST',
    headers:{Authorization:'Bearer '+proof},body:JSON.stringify({token:'123456:abcdefghijklmnopqrstuvwxyz',chat_id:-999})});
  assert.equal((await post('/setup','setup')).status,200);
  calls.length=0;
  const token=digest('proof');
  const issue=(id=build,age=0)=>db.prepare("INSERT OR REPLACE INTO release_checks VALUES(?,?,unixepoch()-?)")
    .bind('verify-release:'+digest(token),id,age).run();
  return {issue,calls,sent,check:()=>post('/admin/release-test',token),
    deletes:()=>calls.filter(c=>c.method==='deleteMessage').map(c=>c.data),
    receipt:()=>db.prepare("SELECT nonce FROM release_checks WHERE nonce LIKE 'tested:%'").first()};
}

test('release proof is build-bound, short-lived, and single-use. Only the test bot’s six confirmed messages are deleted',async t=>{
  const f=await fixture(t,{fault:'split'});
  assert.equal((await f.check()).status,403);
  await f.issue(build,310);
  assert.equal((await f.check()).status,403);
  await f.issue('b'.repeat(40));
  assert.equal((await f.check()).status,403);
  assert.deepEqual(f.calls,[]);
  await f.issue();
  assert.deepEqual(await (await f.check()).json(),{ok:true,build,mode:'staging'});
  assert.ok(f.calls.length<=24);
  assert.equal((await f.check()).status,403);
  await f.issue();
  assert.equal((await f.check()).status,502);
  assert.deepEqual(f.sent.map(m=>m.text),['https://www.instagram.com/reel/Dhh7nWQIiGi/','Shared by @KkInstafixTest_bot','https://www.facebook.com/share/r/1EhbtyNJnP/','Shared by @KkInstafixTest_bot','https://vm.tiktok.com/ZGdX34HQg/','Shared by @KkInstafixTest_bot']);
  assert.ok(f.calls.filter(c=>c.method==='sendMessage').every(c=>c.data.disable_notification&&c.data.chat_id===-101));
  assert.deepEqual(f.deletes(),[{chat_id:-101,message_id:12},{chat_id:-101,message_id:11},{chat_id:-101,message_id:14},{chat_id:-101,message_id:13},{chat_id:-101,message_id:16},{chat_id:-101,message_id:15}]);
  assert.deepEqual(await f.receipt(),{nonce:'tested:'+drill});
  assert.deepEqual(f.calls.filter(c=>c.method==='GET').map(c=>c.url),['https://fxinstagram.com/reel/Dhh7nWQIiGi/','https://mbedfx.app/ig/reel/Dhh7nWQIiGi/','https://fb.embeds.now/reel/2727954357720978/','https://tt.embeds.now/v/7708770474159033608.html','https://r.embeds.now/comments/fcim8n/','https://fxtwitter.com/i/status/2122864712539132270']);
  assert.deepEqual(f.calls.filter(c=>c.method==='HEAD').map(c=>c.url),['https://www.facebook.com/share/r/1EhbtyNJnP/','https://vm.tiktok.com/ZGdX34HQg/']);
});

test('failed Facebook header lookup stops the drill and leaves no Instagram test messages',async t=>{
  const f=await fixture(t,{fault:'facebook-head'});
  await f.issue();
  const response=await f.check();
  assert.equal(response.status,502);
  assert.deepEqual(await response.json(),{ok:false,report:{platform:'Facebook',step:'render',network:[{method:'HEAD',status:403}],diagnostic:'preview_unresolved'}});
  assert.equal(await f.receipt(),null);
  assert.deepEqual(f.deletes().map(c=>c.message_id),[12,11]);
  assert.equal(f.calls.filter(c=>c.method==='HEAD').length,1);
});

test('unavailable Instagram Reel metadata fails before posting any test message',async t=>{
  const f=await fixture(t,{fault:'instagram-metadata'});
  await f.issue();
  const response=await f.check();
  assert.equal(response.status,502);
  assert.deepEqual(await response.json(),{ok:false,report:{platform:'Instagram',step:'render',network:[{method:'GET',status:502},{method:'GET',status:502}],diagnostic:'preview_unconfirmed'}});
  assert.equal(f.sent.length,0);
  assert.deepEqual(f.deletes(),[]);
  assert.equal(await f.receipt(),null);
});

test('expired TikTok share stops the drill and cleans only the preceding confirmed test messages',async t=>{
  const f=await fixture(t,{fault:'tiktok-head'});
  await f.issue();
  const response=await f.check();
  assert.equal(response.status,502);
  assert.deepEqual(await response.json(),{ok:false,report:{platform:'TikTok',step:'render',network:[{method:'HEAD',status:302}],diagnostic:'preview_unresolved'}});
  assert.equal(await f.receipt(),null);
  assert.deepEqual(f.deletes().map(c=>c.message_id),[12,11,14,13]);
  assert.equal(f.calls.filter(c=>c.method==='HEAD').length,2);
});

test('metadata-only Reddit and X checks are part of staging and must be confirmed without sending their links',async t=>{
  const f=await fixture(t,{fault:'reddit-metadata'});
  await f.issue();
  const response=await f.check();
  assert.equal(response.status,502);
  assert.deepEqual(await response.json(),{ok:false,report:{platform:'Reddit',step:'render',network:[{method:'GET',status:503}],diagnostic:'preview_unconfirmed'}});
  assert.equal(f.sent.length,6);
  assert.deepEqual(f.deletes().map(c=>c.message_id),[12,11,14,13,16,15]);
  assert.equal(await f.receipt(),null);
});

test('Worker provider access denial keeps normal Telegram routing but never records an unconditional staging pass',async t=>{
  const f=await fixture(t,{fault:'facebook-access'});
  await f.issue();
  const response=await f.check();
  assert.equal(response.status,502);
  assert.deepEqual(await response.json(),{ok:false,build,mode:'staging',warnings:[{platform:'Facebook',reason:'worker_access_denied'}],telegramReceipts:true});
  assert.equal(f.sent.length,6);
  assert.equal(f.deletes().length,6);
  assert.equal(await f.receipt(),null);
});

test('production checks run silently even with two approved groups',async t=>{
  const f=await fixture(t,{origin:'https://live.example',silent:true,groups:'-101,-102',username:'LiveBot',release:'123'});
  await f.issue();
  assert.deepEqual(await (await f.check()).json(),{ok:true,build,mode:'silent'});
  assert.deepEqual(f.calls.map(c=>c.method).sort(),['getChatMember','getChatMember','getMe','getWebhookInfo']);
  assert.equal(await f.receipt(),null);
});

for(const options of [{origin:'https://live.example'},{groups:'-101,-102'},{release:'-102'},{username:'LiveBot'},
  {fault:'permissions'},{fault:'sender'},{fault:'timeout'},{fault:'preview'},{fault:'missing'},{fault:'redirect'},{fault:'url'},{fault:'cleanup'}]){
  test('release test fails closed '+JSON.stringify(options),async t=>{
    const f=await fixture(t,options);
    await f.issue();
    assert.equal((await f.check()).status,502);
    assert.equal(await f.receipt(),null);
    const expected=['sender','timeout'].includes(options.fault)?[11]:
      ['url','preview','missing','redirect','cleanup'].includes(options.fault)?[12,11]:[];
    assert.deepEqual(f.deletes().map(c=>c.message_id),expected);
    assert.equal(f.calls.filter(c=>c.method==='sendMessage').length,expected.length?2:0);
  });
}
