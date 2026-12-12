import {after,before,test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {Miniflare} from 'miniflare';

const secret='webhook-test-secret',origin='https://bot.example';
const setupKey='saved-media-test-setup-key-with-entropy';
const digest=value=>createHash('sha256').update(value).digest('hex');
const video=Uint8Array.of(0,0,0,16,102,116,121,112,105,115,111,109,0,0,0,0);
const image=Uint8Array.of(255,216,255,224,0,16,255,217);
const methods=[],downloads=[];
let mediaResponse;
const mf=new Miniflare({modules:true,scriptPath:new URL('../dist/worker.js',import.meta.url).pathname,
  compatibilityDate:'2026-08-06',d1Databases:{DB:'saved-media-test'},r2Buckets:{MEDIA_BUCKET:'saved-media-test'},
  bindings:{CONFIG_KEY:'d1'.repeat(32),SETUP_HASH:digest(setupKey),ADMIN_HASH:digest('admin'),RELEASE_CHAT_ID:'-456',
    WEBHOOK_SECRET:secret,WEBHOOK_URL:origin+'/webhook'},
  outboundService:async request=>{
    const url=new URL(request.url);
    if(url.hostname==='api.telegram.org') {
      const method=url.pathname.split('/').at(-1),body=await request.json();
      methods.push({method,body});
      const result=method==='getMe'?{id:33,is_bot:true,username:'KkInstaFixBot'}:
        method==='sendMessage'?{message_id:200+methods.length}:true;
      return Response.json({ok:true,result});
    }
    downloads.push(url.href);
    return mediaResponse?.(url)??new Response(null,{status:503});
  },
});
let db,id=0;
const request=(path,method='GET',headers={},body)=>mf.dispatchFetch(origin+path,{method,headers,body:body&&JSON.stringify(body)});
async function post(text,chat=-456,extra={}) {
  methods.length=0;
  const result=await request('/webhook','POST',{'Content-Type':'application/json','X-Telegram-Bot-Api-Secret-Token':secret},
    {update_id:++id,message:{message_id:id,chat:{id:chat,type:'supergroup'},from:{id:45,first_name:'Alex'},text,...extra}});
  assert.equal(result.status,200);
  return methods.find(entry=>entry.method==='sendMessage')?.body;
}
const file=(bytes,type,length=bytes.length)=>new Response(bytes,{headers:{'Content-Type':type,'Content-Length':String(length)}});
const card=(field,url)=>new Response(`<meta property="og:title" content="Example post"><meta property="${field}" content="${url}">`,{headers:{'Content-Type':'text/html; charset=utf-8'}});
before(async()=>{
  db=await mf.getD1Database('DB');
  for(const sql of (await readFile(new URL('../schema.sql',import.meta.url),'utf8')).split(';').map(s=>s.trim()).filter(Boolean))await db.prepare(sql).run();
  const result=await request('/setup','POST',{'Content-Type':'application/json','Authorization':'Bearer '+setupKey},{token:'123456:test-only-telegram-token'});
  assert.equal(result.status,200);
});
after(()=>mf.dispose());

test('saves a complete video, serves ranges and prefers it on repost and repair during an outage',async()=>{
  const url='https://instagram.com/reel/StoredVideo/';
  downloads.length=0;
  mediaResponse=u=>u.pathname.startsWith('/ig/')?card('og:video','https://mbedfx.app/_media/test.mp4'):file(video,'video/mp4');
  const sent=await post(url);
  assert.deepEqual(downloads,['https://mbedfx.app/ig/reel/StoredVideo/','https://mbedfx.app/_media/test.mp4']);
  assert.match(sent.text,/href="https:\/\/instagram\.com\/reel\/StoredVideo\/"/);
  const saved=new URL(sent.link_preview_options.url);
  assert.match(saved.pathname,/^\/saved\//);
  assert.equal(sent.reply_markup.inline_keyboard[0][0].url,saved.href);
  const html=await request(saved.pathname);
  assert.match(await html.text(),/property="og:video".*<video controls/s);
  const fetched=await request(saved.pathname+'/file');
  assert.equal(fetched.headers.get('content-type'),'video/mp4');
  assert.deepEqual(new Uint8Array(await fetched.arrayBuffer()),video);
  const partial=await request(saved.pathname+'/file','GET',{'Range':'bytes=4-7'});
  assert.equal(partial.status,206);
  assert.equal(partial.headers.get('content-range'),'bytes 4-7/16');
  assert.deepEqual(new Uint8Array(await partial.arrayBuffer()),video.slice(4,8));
  const parts=saved.pathname.split('/');
  parts[4]=(parts[4][0]==='0'?'1':'0')+parts[4].slice(1);
  assert.equal((await request(parts.join('/')+'/file')).status,404);
  downloads.length=0;mediaResponse=undefined;
  const repeated=await post(url,-457);
  assert.equal(repeated.link_preview_options.url,saved.href);
  const row=await db.prepare('SELECT bot_msg_id FROM post_controls WHERE chat_id=?').bind(-457).first();
  await post('/repair',-457,{reply_to_message:{message_id:row.bot_msg_id}});
  assert.equal(downloads.length,0);
  assert.equal(methods.find(({method})=>method==='editMessageText').body.link_preview_options.url,saved.href);
});

test('saves a photo and skips thumbnail-only videos, redirects, oversized files and spoilers',async()=>{
  const reset=()=>db.prepare("DELETE FROM recent_events WHERE kind='saved-media-write'").run();
  await reset();downloads.length=0;
  mediaResponse=u=>u.hostname==='fxtwitter.com'?card('og:image','https://pbs.twimg.com/media/example.jpg'):file(image,'image/jpeg');
  const sent=await post('https://x.com/a/status/12345',-458);
  const pathname=new URL(sent.link_preview_options.url).pathname;
  assert.match(await (await request(pathname)).text(),/property="og:image"/);
  assert.deepEqual(new Uint8Array(await (await request(pathname+'/file')).arrayBuffer()),image);
  assert.equal((await post('https://x.com/a/status/23456',-459)).link_preview_options.url,'https://vxtwitter.com/a/status/23456');
  assert.equal(downloads.length,2);
  await reset();downloads.length=0;
  mediaResponse=()=>card('og:image','https://mbedfx.app/_media/thumbnail.jpg');
  const reel='https://instagram.com/reel/Thumbnail/';
  assert.equal((await post(reel,-460)).link_preview_options.url,'https://ig.embeds.now/reel/Thumbnail/');
  assert.equal(downloads.length,1);
  await reset();downloads.length=0;
  mediaResponse=u=>u.pathname.startsWith('/ig/')?card('og:video','https://mbedfx.app/_media/redirect.mp4'):
    new Response(null,{status:302,headers:{Location:'https://unapproved.example/test.mp4'}});
  await post('https://instagram.com/reel/Redirect/',-461);
  assert.equal(downloads.length,2);
  await reset();downloads.length=0;
  mediaResponse=u=>u.pathname.startsWith('/ig/')?card('og:video','https://mbedfx.app/_media/oversized.mp4'):
    file(video,'video/mp4',13*1024*1024);
  assert.equal((await post('https://instagram.com/reel/Oversized/',-463)).link_preview_options.url,'https://ig.embeds.now/reel/Oversized/');
  assert.equal(downloads.length,2);
  await reset();downloads.length=0;
  const spoiler=await post(reel,-462,{entities:[{type:'spoiler',offset:0,length:reel.length}]});
  assert.equal(spoiler.link_preview_options.is_disabled,true);
  assert.equal(downloads.length,0);
});
