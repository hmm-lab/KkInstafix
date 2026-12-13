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
const progressText='⏳ Preparing your preview…';
let mediaResponse,nativeError,nativeDelay=0;
const mf=new Miniflare({modules:true,scriptPath:new URL('../dist/worker.js',import.meta.url).pathname,
  compatibilityDate:'2026-08-06',d1Databases:{DB:'saved-media-test'},r2Buckets:{MEDIA_BUCKET:'saved-media-test'},
  bindings:{CONFIG_KEY:'d1'.repeat(32),SETUP_HASH:digest(setupKey),ADMIN_HASH:digest('admin'),RELEASE_CHAT_ID:'-456',
    WEBHOOK_SECRET:secret,WEBHOOK_URL:origin+'/webhook'},
  outboundService:async request=>{
    const url=new URL(request.url);
    if(url.hostname==='api.telegram.org') {
      const method=url.pathname.split('/').at(-1);
      let body;
      if(request.headers.get('content-type')?.startsWith('multipart/form-data')) {
        const form=await request.formData(),attachment=form.get('video');
        body={caption:form.get('caption'),chat_id:form.get('chat_id'),parse_mode:form.get('parse_mode'),
          supports_streaming:form.get('supports_streaming'),upload:{name:attachment.name,size:attachment.size,type:attachment.type,
            prefix:[...new Uint8Array(await attachment.slice(0,16).arrayBuffer())],last:[...new Uint8Array(await attachment.slice(-1).arrayBuffer())]}};
      } else body=await request.json();
      const call={method,body};
      methods.push(call);
      const messageId=200+methods.length;
      if(method==='sendVideo'&&nativeDelay)await new Promise(resolve=>setTimeout(resolve,nativeDelay));
      if(['sendPhoto','sendVideo'].includes(method)&&nativeError) {
        if(nativeError===503)return new Response(null,{status:503});
        return Response.json({ok:false,error_code:nativeError,description:'Attachment rejected'});
      }
      const result=method==='getMe'?{id:33,is_bot:true,username:'KkInstaFixBot'}:
        ['sendMessage','sendPhoto','sendVideo'].includes(method)?{message_id:messageId}:true;
      call.result=result;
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
  return methods.find(entry=>(entry.method==='sendMessage'&&entry.body.text!==progressText)||(!nativeError&&['sendPhoto','sendVideo'].includes(entry.method)))?.body;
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
  assert.ok(!methods.some(entry=>entry.body.text===progressText));
  assert.deepEqual(downloads,['https://mbedfx.app/ig/reel/StoredVideo/','https://mbedfx.app/_media/test.mp4']);
  assert.match(sent.caption,/href="https:\/\/instagram\.com\/reel\/StoredVideo\/"/);
  assert.equal(sent.supports_streaming,true);
  const saved=new URL(sent.video.replace(/\/file$/,''));
  assert.match(saved.pathname,/^\/saved\/daily\//);
  const expires=Number(saved.pathname.split('/')[4]);
  assert.ok(expires>Math.floor(Date.now()/1000)+86390&&expires<=Math.floor(Date.now()/1000)+86400);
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
  parts[5]=(parts[5][0]==='0'?'1':'0')+parts[5].slice(1);
  assert.equal((await request(parts.join('/')+'/file')).status,404);
  downloads.length=0;mediaResponse=undefined;
  const repeated=await post(url,-457);
  assert.equal(repeated.video,saved.href+'/file');
  const archived=await db.prepare('SELECT bot_msg_id FROM message_originals WHERE chat_id=?').bind(-457).first();
  const undo=await post('/undo',-457,{reply_to_message:{message_id:archived.bot_msg_id}});
  assert.equal(undo.text,url);
  const contextual=await post('Here is the video '+url,-464);
  assert.equal(contextual.link_preview_options.url,saved.href);
  const row=await db.prepare('SELECT bot_msg_id FROM post_controls WHERE chat_id=?').bind(-464).first();
  await post('/repair',-464,{reply_to_message:{message_id:row.bot_msg_id}});
  assert.equal(downloads.length,0);
  assert.equal(methods.find(({method})=>method==='editMessageText').body.link_preview_options.url,saved.href);
});

test('saves a photo and skips thumbnail-only videos, redirects, oversized files and spoilers',async()=>{
  const reset=()=>db.prepare("DELETE FROM recent_events WHERE kind='saved-media-write'").run();
  await reset();downloads.length=0;
  mediaResponse=u=>u.hostname==='fxtwitter.com'?card('og:image','https://pbs.twimg.com/media/example.jpg'):file(image,'image/jpeg');
  const sent=await post('https://x.com/a/status/12345',-458);
  const pathname=new URL(sent.photo.replace(/\/file$/,'')).pathname;
  assert.match(await (await request(pathname)).text(),/property="og:image"/);
  assert.deepEqual(new Uint8Array(await (await request(pathname+'/file')).arrayBuffer()),image);
  try {
    nativeError=400;
    const fallback=await post('https://x.com/a/status/12345',-465);
    assert.equal(new URL(fallback.link_preview_options.url).pathname,pathname);
    assert.ok(methods.some(({method})=>method==='sendPhoto'));
  } finally {nativeError=undefined;}
  try {
    nativeError=503;
    assert.equal(await post('https://x.com/a/status/12345',-466),undefined);
    assert.deepEqual(methods.map(({method})=>method),['sendPhoto']);
  } finally {nativeError=undefined;}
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
    file(video,'video/mp4',40*1024*1024+1);
  assert.equal((await post('https://instagram.com/reel/Oversized/',-463)).link_preview_options.url,'https://ig.embeds.now/reel/Oversized/');
  assert.equal(downloads.length,2);
  await reset();downloads.length=0;
  const spoiler=await post(reel,-462,{entities:[{type:'spoiler',offset:0,length:reel.length}]});
  assert.equal(spoiler.link_preview_options.is_disabled,true);
  assert.equal(downloads.length,0);
});

test('a Reel matching the reported 14.6 MB file size is saved and sent as a Telegram video',async()=>{
  await db.prepare("DELETE FROM recent_events WHERE kind='saved-media-write'").run();
  const bytes=new Uint8Array(14570687);
  bytes.set(video);
  mediaResponse=u=>u.pathname.startsWith('/ig/')?card('og:video','https://mbedfx.app/_media/reel.mp4'):file(bytes,'video/mp4');
  try {
    const sent=await post('https://www.instagram.com/reel/DgrnhZuxR28/?fqnt=share-token',-467);
    assert.match(sent.caption,/href="https:\/\/instagram\.com\/reel\/DgrnhZuxR28\/"/);
    assert.equal(sent.supports_streaming,true);
    const url=new URL(sent.video);
    const head=await request(url.pathname,'HEAD');
    assert.equal(head.headers.get('content-length'),String(bytes.length));
    const tail=await request(url.pathname,'GET',{'Range':'bytes=-16'});
    assert.equal(tail.status,206);
    assert.equal(tail.headers.get('content-range'),'bytes 14570671-14570686/14570687');
    await tail.arrayBuffer();
  } finally {mediaResponse=undefined;}
});

test('a 22 MB Reel is streamed as a native multipart upload with its caption',async()=>{
  await db.prepare("DELETE FROM recent_events WHERE kind='saved-media-write'").run();
  const bytes=new Uint8Array(22022143);
  bytes.set(video);bytes[bytes.length-1]=19;
  mediaResponse=u=>u.pathname.startsWith('/ig/')?card('og:video','https://mbedfx.app/_media/large.mp4'):file(bytes,'video/mp4');
  try {
    const sent=await post('https://instagram.com/reel/DgvA7Vbhc6P/',-475);
    assert.equal(sent.chat_id,'-475');
    assert.equal(sent.supports_streaming,'true');
    assert.equal(sent.parse_mode,'HTML');
    assert.match(sent.caption,/Example post\n\n.*href="https:\/\/instagram\.com\/reel\/DgvA7Vbhc6P\/"/);
    assert.deepEqual(sent.upload,{name:'video.mp4',size:bytes.length,type:'video/mp4',prefix:[...video],last:[19]});
    assert.ok(!methods.some(({method})=>method==='sendMessage'));
    assert.ok(methods.some(({method})=>method==='deleteMessage'));
  } finally {mediaResponse=undefined;}
});

test('slow delivery posts a quiet progress reply and removes it after the video arrives',async()=>{
  nativeDelay=2900;
  try {
    const url='https://instagram.com/reel/StoredVideo/';
    const sent=await post(url,-468,{message_thread_id:23});
    assert.match(sent.video,/\/file$/);
    const notice=methods.find(entry=>entry.body.text===progressText);
    assert.ok(notice);
    assert.equal(notice.body.message_thread_id,23);
    assert.equal(notice.body.disable_notification,true);
    assert.equal(notice.body.reply_parameters.message_id,id);
    assert.ok(methods.some(entry=>entry.method==='deleteMessage'&&entry.body.message_id===notice.result.message_id));
  } finally {nativeDelay=0;}
});

test('a slow unconfirmed delivery updates the progress reply and preserves the original',async()=>{
  nativeDelay=2900;nativeError=503;
  try {
    const sent=await post('https://instagram.com/reel/StoredVideo/',-469);
    assert.equal(sent,undefined);
    const notice=methods.find(entry=>entry.body.text===progressText);
    const edit=methods.find(entry=>entry.method==='editMessageText');
    assert.equal(edit.body.message_id,notice.result.message_id);
    assert.match(edit.body.text,/original link was kept/);
    assert.ok(!methods.some(entry=>entry.method==='deleteMessage'));
  } finally {nativeDelay=0;nativeError=undefined;}
});

test('Reddit photos keep the title and description in Telegram and on the saved page',async()=>{
  await db.prepare("DELETE FROM recent_events WHERE kind='saved-media-write'").run();
  const raw='https://www.reddit.com/r/pics/comments/abcde/post_slug/?share_id=private';
  const cardUrl='https://vxreddit.com/r/pics/comments/abcde/';
  const imageUrl='https://i.redd.it/sample.jpeg';
  downloads.length=0;
  mediaResponse=u=>u.href===cardUrl?new Response('<meta property="og:title" content="The view &amp; the walk">'+
    '<meta property="og:description" content="At sunrise &#x1f305; &lt;b&gt;from the coast&lt;/b&gt;">'+
    `<meta property="og:image" content="${imageUrl}">`,{headers:{'Content-Type':'text/html'}}):file(image,'image/jpeg');
  try {
    const sent=await post(raw,-470);
    assert.deepEqual(downloads,[cardUrl,imageUrl]);
    assert.match(sent.caption,/The view &amp; the walk\nAt sunrise 🌅 &lt;b&gt;from the coast&lt;\/b&gt;/);
    assert.match(sent.caption,/href="https:\/\/www\.reddit\.com\/r\/pics\/comments\/abcde\/post_slug\/"/);
    const saved=new URL(sent.photo.replace(/\/file$/,''));
    const page=await (await request(saved.pathname)).text();
    assert.match(page,/<meta property="og:description" content="At sunrise 🌅 &lt;b&gt;from the coast&lt;\/b&gt;">/);
    downloads.length=0;mediaResponse=undefined;
    assert.equal((await post(raw,-471)).caption,sent.caption);
    await post('https://reddit.com/r/pics/comments/abcde/post_slug/abcdef/',-472);
    assert.deepEqual(downloads,[]);
  } finally {mediaResponse=undefined;}
});

test('Reddit videos use the validated audio-and-video render and reject altered redirects',async()=>{
  const reset=()=>db.prepare("DELETE FROM recent_events WHERE kind='saved-media-write'").run();
  await reset();downloads.length=0;
  const params=new URLSearchParams({video_url:'https://v.redd.it/abcdef/CMAF_720.m3u8',audio_url:'https://v.redd.it/abcdef/CMAF_AUDIO_128.m3u8'});
  const relay=`https://vxreddit.com/redditvideo.mp4?${params}`;
  const converter=`https://ujzvxmd24pyrqqrffpjzcrw6240jjoio.lambda-url.us-east-1.on.aws/?${params}`;
  const render='https://renders.vxreddit.com/abcdef.mp4';
  let ready=false;
  mediaResponse=u=>{
    if(u.href===render)return ready?file(video,'video/mp4'):new Response(null,{status:404});
    if(u.href===relay)return new Response(null,{status:307,headers:{Location:converter}});
    if(u.href===converter){ready=true;return new Response(null,{status:307,headers:{Location:render}});}
    return card('og:video',relay.replaceAll('&','&amp;'));
  };
  try {
    const sent=await post('https://www.reddit.com/r/videos/comments/abc123/a_video/',-473);
    assert.ok(sent.supports_streaming);
    assert.deepEqual(downloads,['https://vxreddit.com/r/videos/comments/abc123/',render,relay,converter,render]);
    await reset();downloads.length=0;ready=false;
    const resolver=mediaResponse;
    mediaResponse=u=>u.href===relay?new Response(null,{status:307,headers:{Location:converter.replace('v.redd.it','example.org')}}):resolver(u);
    const fallback=await post('https://www.reddit.com/r/videos/comments/def456/another_video/',-474);
    assert.equal(fallback.link_preview_options.url,'https://vxreddit.com/r/videos/comments/def456/another_video/');
    assert.deepEqual(downloads,['https://vxreddit.com/r/videos/comments/def456/',render,relay]);
  } finally {mediaResponse=undefined;}
});
