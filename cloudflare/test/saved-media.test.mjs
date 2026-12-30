import {after,before,test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {Miniflare} from 'miniflare';
import {InvocationBudget} from '../src/budget.js';
import {JsonCache} from '../src/cache.js';
import {preferSavedMedia,savedMediaCaption,serveSavedMedia} from '../src/saved-media.js';

const secret='webhook-test-secret',origin='https://bot.example';
const setupKey='saved-media-test-setup-key-with-entropy';
const digest=value=>createHash('sha256').update(value).digest('hex');
const video=Uint8Array.of(0,0,0,16,102,116,121,112,105,115,111,109,0,0,0,0);
const image=Uint8Array.of(255,216,255,224,0,16,255,217);
const methods=[],downloads=[];
const progressText='⏳ Preparing your preview…';
let mediaResponse,nativeError,nativeDelay=0,fileIdError=false,returnFileIds=false,sendGatewayError=false,deleteDenied=false;
let telegramResponse;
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
        const form=await request.formData();
        body=Object.fromEntries([...form].filter(([,value])=>typeof value==='string'));
        const describe=async attachment=>({name:attachment.name,size:attachment.size,type:attachment.type,
          prefix:[...new Uint8Array(await attachment.slice(0,16).arrayBuffer())],last:[...new Uint8Array(await attachment.slice(-1).arrayBuffer())]});
        if(method==='sendMediaGroup') {
          body.media=JSON.parse(body.media);
          body.uploads=await Promise.all(body.media.map(async item=>{
            const attachment=form.get(item.media.slice('attach://'.length));
            return {...await describe(attachment),digest:digest(new Uint8Array(await attachment.arrayBuffer()))};
          }));
        } else body.upload=await describe(form.get('video')??form.get('photo'));
      } else body=await request.json();
      const call={method,body};
      methods.push(call);
      const override=telegramResponse?.(method,body);
      if(override)return override;
      const messageId=200+100*id+methods.length;
      if(method==='sendVideo'&&nativeDelay)await new Promise(resolve=>setTimeout(resolve,nativeDelay));
      if(fileIdError&&body.video==='video-file-id')return Response.json({ok:false,error_code:400,description:'Invalid file id'});
      if(method==='sendMessage'&&sendGatewayError)return new Response(null,{status:502});
      if(method==='deleteMessage'&&deleteDenied)return Response.json({ok:false,error_code:403});
      if(['sendPhoto','sendVideo'].includes(method)&&nativeError) {
        if(nativeError===503)return new Response(null,{status:503});
        return Response.json({ok:false,error_code:nativeError,description:'Attachment rejected'});
      }
      const native=method==='sendPhoto'?{photo:[{file_id:'photo-file-id'}]}:method==='sendVideo'?{video:{file_id:'video-file-id'}}:{};
      const result=method==='getMe'?{id:33,is_bot:true,username:'KkInstaFixBot'}:
        method==='getChat'?{id:body.chat_id,...(body.chat_id===-503?{message_auto_delete_time:86400}:{})}:
        method==='getChatMember'?{status:'administrator',can_delete_messages:true}:
        method==='sendMediaGroup'?body.media.map((_,index)=>({message_id:messageId+index,photo:[{file_id:'album-'+index}]})):
        ['sendMessage','sendPhoto','sendVideo'].includes(method)?{message_id:messageId,...(returnFileIds?native:{})}:true;
      call.result=result;
      return Response.json({ok:true,result});
    }
    downloads.push(url.href);
    return mediaResponse?.(url,request)??new Response(null,{status:503});
  },
});
let db,id=0;
const request=(path,method='GET',headers={},body)=>mf.dispatchFetch(origin+path,{method,headers,body:body&&JSON.stringify(body)});
async function post(text,chat=-456,extra={}) {
  methods.length=0;
  const result=await request('/webhook','POST',{'Content-Type':'application/json','X-Telegram-Bot-Api-Secret-Token':secret},
    {update_id:++id,message:{message_id:id,chat:{id:chat,type:'supergroup'},from:{id:45,first_name:'Alex'},text,...extra}});
  assert.equal(result.status,200);
  return methods.find(entry=>(entry.method==='sendMessage'&&entry.body.text!==progressText)||
    (!nativeError&&['sendPhoto','sendVideo','sendMediaGroup'].includes(entry.method)))?.body;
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
  const page=await html.text();
  assert.match(page,/property="og:video".*<video controls/s);
  assert.match(page,/name="viewport" content="width=device-width/);
  assert.match(page,/preload="metadata"/);
  assert.ok(page.includes('download href="'+saved.href+'/file?download=1"'));
  assert.ok(page.includes('preload="metadata" src="'+saved.href+'/file"'));
  assert.ok(page.includes('datetime="'+new Date(expires*1000).toISOString()+'">Expires '));
  const nonce=page.match(/<style nonce="([0-9a-f]{32})">/)[1];
  const policy=html.headers.get('Content-Security-Policy');
  assert.ok(policy.includes("style-src 'nonce-"+nonce+"'"));
  assert.ok(policy.includes("default-src 'none'"));
  assert.doesNotMatch(page,/<script\b/i);
  assert.equal(html.headers.get('Referrer-Policy'),'no-referrer');
  const head=await request(saved.pathname,'HEAD');
  assert.equal(head.status,200);
  assert.equal(await head.text(),'');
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
  assert.match(contextual.caption,/Here is the video/);
  assert.equal(contextual.video,saved.href+'/file');
  const long=await post('x'.repeat(1100)+' '+url,-4640);
  assert.match(long.text,/too long for a Telegram media caption/);
  assert.equal(long.link_preview_options.url,saved.href);
  const row=await db.prepare('SELECT bot_msg_id FROM post_controls WHERE chat_id=?').bind(-4640).first();
  await post('/repair',-4640,{reply_to_message:{message_id:row.bot_msg_id}});
  assert.equal(downloads.length,0);
  assert.equal(methods.find(({method})=>method==='editMessageText').body.link_preview_options.url,saved.href);
});

test('download resumes and seeks return the requested bytes or the actual file size',async()=>{
  await resetBurst();
  mediaResponse=reelResponse;
  let path;
  try {path=new URL((await post('https://instagram.com/reel/ResumeVideo/',-681)).video).pathname;}
  finally {mediaResponse=undefined;}
  const download=path+'?download=1';
  const head=await request(download,'HEAD');
  assert.match(head.headers.get('content-disposition'),/^attachment; filename="KkInstafix-[a-f0-9]+\.mp4"$/);
  const etag=head.headers.get('etag');
  assert.match(etag,/^"[^"]+"$/);
  const original=await request(path);
  assert.equal(original.headers.get('content-disposition'),null);
  assert.equal(original.headers.get('etag'),etag);
  assert.deepEqual(new Uint8Array(await original.arrayBuffer()),video);
  for(const [range,start,end] of [['Bytes=0-1',0,1],['bytes=9-',9,15],['bytes=12-99',12,15],['bytes=-4',12,15],['bytes=-99',0,15],
    ['bytes=1-999999999999999999999',1,15],['bytes=-999999999999999999999',0,15]]) {
    const part=await request(download,'GET',{Range:range,'If-Range':etag});
    assert.equal(part.status,206,range);
    assert.equal(part.headers.get('content-range'),'bytes '+start+'-'+end+'/16');
    assert.equal(part.headers.get('content-length'),String(end-start+1));
    assert.equal(part.headers.get('content-disposition'),head.headers.get('content-disposition'));
    assert.deepEqual(new Uint8Array(await part.arrayBuffer()),video.slice(start,end+1));
  }
  for(const range of ['bytes=16-','bytes=99-100','bytes=10-4','bytes=-0','bytes=1-3,6-7','bytes=999999999999999999999-']) {
    const bad=await request(path,'GET',{Range:range});
    assert.equal(bad.status,416,range);
    assert.equal(bad.headers.get('content-range'),'bytes */16');
    assert.equal(bad.headers.get('cache-control'),'no-store');
    assert.equal(await bad.text(),'');
  }
  for(const range of ['bytes=9-','bytes=20-','bytes=5-2']) {
    const restart=await request(download,'GET',{Range:range,'If-Range':'"older-file"'});
    assert.equal(restart.status,200);
    assert.equal(restart.headers.get('content-range'),null);
    assert.deepEqual(new Uint8Array(await restart.arrayBuffer()),video);
  }
  const metadata=await request(download,'HEAD',{Range:'bytes=90-'});
  assert.equal(metadata.status,200);
  assert.equal(metadata.headers.get('content-length'),'16');
  assert.equal(await metadata.text(),'');
  const page=await request(path.slice(0,-5),'GET',{Range:'bytes=9-2'});
  assert.equal(page.status,200);
  assert.equal(page.headers.get('etag'),null);
  assert.match(page.headers.get('content-type'),/^text\/html/);
});

test('a refreshed copy uses its own bytes and validator without a metadata read per seek',async()=>{
  const expires=String(Math.floor(Date.now()/1000)+1200);
  const link={platform:'instagram',url:'https://instagram.com/reel/RefreshedFile/'};
  const store=await mf.getR2Bucket('MEDIA_BUCKET');
  let heads=0,gets=0;
  const bucket={
    head:key=>{heads++;return store.head(key);},
    get:(key,options)=>{gets++;return store.get(key,options);},
  };
  const media={bucket,secret:'fixture',origin};
  const env={MEDIA_BUCKET:bucket,CONFIG_KEY:media.secret,WEBHOOK_URL:origin+'/webhook'};
  const key='daily/'+digest('ig:/reel/RefreshedFile');
  const save=async(bytes,expiry)=>{
    await store.put(key,bytes,{customMetadata:{expires:expiry},httpMetadata:{contentType:'video/mp4'}});
    assert.ok(await preferSavedMedia(link,{media},{},null));
    return link.savedMedia.url+'/file';
  };
  const seek=(url,headers={})=>serveSavedMedia(new Request(url,{headers:{Range:'bytes=-3',...headers}}),env);
  const first=await save(video,expires);
  heads=0;
  const part=await seek(first);
  assert.equal(part.status,206);
  assert.deepEqual(new Uint8Array(await part.arrayBuffer()),video.slice(-3));
  const validator=part.headers.get('etag');
  assert.deepEqual([heads,gets],[0,1]);
  const replacement=Uint8Array.of(1,2,3,4,5);
  const fresh=await save(replacement,String(Number(expires)+1));
  const next=await seek(fresh);
  assert.equal(next.headers.get('content-range'),'bytes 2-4/5');
  assert.notEqual(next.headers.get('etag'),validator);
  assert.deepEqual(new Uint8Array(await next.arrayBuffer()),replacement.slice(-3));
  const full=await seek(fresh,{'If-Range':validator});
  assert.equal(full.status,200);
  assert.deepEqual(new Uint8Array(await full.arrayBuffer()),replacement);
  const old=await seek(first,{Range:'bytes=90-'});
  assert.equal(old.status,404);
  assert.equal(old.headers.get('content-range'),null);
  await store.delete(key);
  assert.equal((await seek(fresh)).status,404);
});

test('R2 range failures reveal size only for the same unexpired saved object',async()=>{
  const expires=String(Math.floor(Date.now()/1000)+1200);
  const object={size:16,customMetadata:{expires},httpMetadata:{contentType:'video/mp4'}};
  const link={platform:'instagram',url:'https://instagram.com/reel/RangeFailure/'};
  const bucket={head:async()=>object};
  const media={bucket,secret:'fixture',origin};
  assert.ok(await preferSavedMedia(link,{media},{},null));
  const env={MEDIA_BUCKET:bucket,CONFIG_KEY:media.secret,WEBHOOK_URL:origin+'/webhook'};
  const page=link.savedMedia.url;
  const get=()=>serveSavedMedia(new Request(page+'/file',{headers:{Range:'bytes=90-'}}),env);
  let heads=0;
  bucket.head=async()=>{heads++;return object;};
  bucket.get=async()=>{throw Error('get: The requested range cannot be satisfied (10039)');};
  const response=await get();
  assert.equal(response.status,416);
  assert.equal(response.headers.get('content-range'),'bytes */16');
  assert.equal(heads,1);
  bucket.get=async()=>{throw Error('Temporary storage error while reading range');};
  assert.equal((await get()).status,404);
  assert.equal(heads,1);
  bucket.get=async()=>{throw Error('range (10039)');};
  bucket.head=async()=>({...object,customMetadata:{expires:String(Number(expires)+1)}});
  const stale=await get();
  assert.equal(stale.status,404);
  assert.equal(stale.headers.get('content-range'),null);
  const unavailable=await serveSavedMedia(new Request(page),env);
  assert.equal(unavailable.status,404);
  assert.equal(unavailable.headers.get('cache-control'),'no-store');
  assert.equal(unavailable.headers.get('referrer-policy'),'no-referrer');
  const body=await unavailable.text();
  assert.match(body,/\/repair/);
  assert.doesNotMatch(body,/<script|https?:\/\/|\/saved\//i);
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
  assert.ok((await post('https://x.com/a/status/23456',-459)).photo);
  assert.equal(downloads.length,4);
  await reset();downloads.length=0;
  mediaResponse=()=>card('og:image','https://mbedfx.app/_media/thumbnail.jpg');
  const reel='https://instagram.com/reel/Thumbnail/';
  const thumbnail=await post(reel,-460);
  assert.equal(thumbnail.link_preview_options.url,'https://ig.embeds.now/reel/Thumbnail/');
  assert.match(thumbnail.text,/only returned a thumbnail/);
  assert.equal(thumbnail.reply_markup.inline_keyboard[0][0].text,'Retry video');
  assert.deepEqual(downloads.map(url=>new URL(url).hostname),['mbedfx.app','fxinstagram.com','ig.embeds.now']);
  await reset();downloads.length=0;
  mediaResponse=u=>u.pathname.startsWith('/ig/')?card('og:video','https://mbedfx.app/_media/redirect.mp4'):
    new Response(null,{status:302,headers:{Location:'https://unapproved.example/test.mp4'}});
  await post('https://instagram.com/reel/Redirect/',-461);
  assert.deepEqual(downloads.map(url=>new URL(url).hostname),['mbedfx.app','mbedfx.app','fxinstagram.com','ig.embeds.now']);
  await reset();downloads.length=0;
  mediaResponse=u=>u.pathname.startsWith('/ig/')?card('og:video','https://mbedfx.app/_media/oversized.mp4'):
    file(video,'video/mp4',40*1024*1024+1);
  const oversized=await post('https://instagram.com/reel/Oversized/',-463);
  assert.equal(oversized.link_preview_options.url,'https://ig.embeds.now/reel/Oversized/');
  assert.match(oversized.text,/size limit/);
  assert.equal(downloads.length,3);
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
    assert.ok(!methods.some(({method,body})=>method==='sendMessage'&&body.text!==progressText));
    const progress=methods.find(({body})=>body.text===progressText);
    if(progress)assert.ok(methods.some(call=>call.method==='deleteMessage'&&call.body.message_id===progress.result.message_id));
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
  await resetBurst();
  nativeDelay=2900;nativeError=503;mediaResponse=reelResponse;
  try {
    const sent=await post('https://instagram.com/reel/UnconfirmedCopy/',-469);
    assert.equal(sent,undefined);
    const notice=methods.find(entry=>entry.body.text===progressText);
    const edit=methods.find(entry=>entry.method==='editMessageText');
    assert.equal(edit.body.message_id,notice.result.message_id);
    assert.match(edit.body.text,/original link was kept/);
    const copy=edit.body.reply_markup.inline_keyboard[0][0];
    assert.equal(copy.text,'Open saved copy');
    assert.equal(copy.url+'/file',methods.find(entry=>entry.method==='sendVideo').body.video);
    assert.equal((await request(new URL(copy.url).pathname)).status,200);
    assert.deepEqual(methods.map(entry=>entry.method),['sendVideo','sendMessage','editMessageText']);
    const receipt=await db.prepare('SELECT state FROM deliveries WHERE update_id=?').bind(id).first();
    assert.equal(receipt.state,'media_unconfirmed');
    assert.ok(!methods.some(entry=>entry.method==='deleteMessage'));
  } finally {nativeDelay=0;nativeError=undefined;mediaResponse=undefined;await resetBurst();}
});

test('Reddit photos keep the title and description in Telegram and on the saved page',async()=>{
  await db.prepare("DELETE FROM recent_events WHERE kind='saved-media-write'").run();
  const raw='https://www.reddit.com/r/pics/comments/abcde/post_slug/?share_id=private';
  const cardUrl='https://vxreddit.com/r/pics/comments/abcde/';
  const imageUrl='https://i.redd.it/sample.jpeg';
  downloads.length=0;
  mediaResponse=u=>u.href===cardUrl?new Response('<meta property="og:title" content="The view &amp; the walk #Outdoors">'+
    '<meta property="og:description" content="At sunrise &#x1f305; &lt;b&gt;from the coast&lt;/b&gt; &#35;Sunrise #旅行">'+
    `<meta property="og:image" content="${imageUrl}">`,{headers:{'Content-Type':'text/html'}}):file(image,'image/jpeg');
  try {
    const sent=await post(raw,-470);
    assert.deepEqual(downloads,[cardUrl,imageUrl]);
    assert.match(sent.caption,/The view &amp; the walk\nAt sunrise 🌅 &lt;b&gt;from the coast&lt;\/b&gt;/);
    assert.match(sent.caption,/href="https:\/\/www\.reddit\.com\/r\/pics\/comments\/abcde\/post_slug\/"/);
    const saved=new URL(sent.photo.replace(/\/file$/,''));
    const page=await (await request(saved.pathname)).text();
    assert.match(page,/<meta property="og:description" content="At sunrise 🌅 &lt;b&gt;from the coast&lt;\/b&gt;">/);
    for(const text of [sent.caption,page])assert.doesNotMatch(text,/#(?:Outdoors|Sunrise|旅行)/u);
    downloads.length=0;mediaResponse=undefined;
    assert.equal((await post(raw,-471)).caption,sent.caption);
    const withNote=await post('My note #MyTag '+raw,-481);
    assert.match(withNote.caption,/My note #MyTag/);
    await post('https://reddit.com/r/pics/comments/abcde/post_slug/abcdef/',-472);
    assert.deepEqual(downloads,[]);
  } finally {mediaResponse=undefined;}
});

const ezSearch='search_'+'deca12'.repeat(4);
const ezSource='https://embedez.com/api/v2/redirect/'+ezSearch+'?path=content.media.0.source';
const ezPhoto=(source=ezSource,extra='')=>new Response(
  '<meta property="og:title" content="pics (@r/pics)">'+
  '<meta property="og:description" content="Posted in r/pics by u/name · Mountain view #travel">'+
  '<meta property="og:site_name" content="EmbedEZ • 1 - 1 of 1">'+
  '<meta name="twitter:card" content="summary_large_image">'+
  '<meta property="og:url" content="https://embedez.com/embed/'+ezSearch+'">'+
  '<meta property="og:image" content="'+source+'">'+extra,{headers:{'Content-Type':'text/html'}});

test('RedditEZ recovers a full photo, keeps the caption and reuses the saved file',async()=>{
  await resetBurst();
  downloads.length=0;
  const raw='https://www.reddit.com/r/pics/comments/ezphoto1/view/?share_id=tracking';
  const destination='https://i.redd.it/mountain.jpeg';
  mediaResponse=u=>{
    if(u.hostname==='embedez.com'&&u.pathname==='/download')return ezPhoto();
    if(u.href===ezSource)return new Response(null,{status:302,headers:{Location:destination}});
    if(u.href===destination)return file(image,'image/jpeg');
    return new Response(null,{status:503});
  };
  try {
    const sent=await post('Nice '+raw,-910);
    assert.deepEqual(downloads,['https://vxreddit.com/r/pics/comments/ezphoto1/',
      'https://embedez.com/download?q=https://reddit.com/r/pics/comments/ezphoto1/',ezSource,destination]);
    assert.equal(methods.filter(call=>call.method==='sendPhoto').length,1);
    assert.match(sent.caption,/Mountain view/);
    assert.match(sent.caption,/Nice/);
    assert.doesNotMatch(sent.caption,/thumbnail|tracking|Posted in|#travel|search_/);
    const saved=await request(new URL(sent.photo).pathname);
    assert.deepEqual(new Uint8Array(await saved.arrayBuffer()),image);
    downloads.length=0;
    assert.equal((await post('https://redd.it/ezphoto1',-911)).photo,sent.photo);
    assert.deepEqual(downloads,[]);
  } finally {mediaResponse=undefined;await resetBurst();}
});

test('RedditEZ never substitutes a photo for a video or the first item for a gallery',async()=>{
  const poster='https://i.redd.it/poster.jpg';
  const videoTag='<meta property="og:type" content="video.other">';
  const variants=['primary','backup','gallery','ambiguous','thumbnail','mismatch','parameters','disabled','player'];
  await db.prepare('INSERT INTO chat_settings(chat_id,provider_fallback) VALUES(-927,0)').run();
  try {
    for(const [i,kind] of variants.entries()){
      await resetBurst();
      downloads.length=0;
      mediaResponse=u=>{
        if(u.hostname==='vxreddit.com'&&kind==='player')return new Response(
          '<meta name="twitter:card" content="player"><meta name="twitter:player" content="https://example.org/clip">'+
          '<meta property="og:image" content="'+poster+'">',{headers:{'Content-Type':'text/html'}});
        if(u.hostname==='vxreddit.com')return kind==='primary'?new Response(videoTag+
          '<meta property="og:image" content="'+poster+'">',{headers:{'Content-Type':'text/html'}}):new Response(null,{status:503});
        if(u.hostname==='embedez.com'&&u.pathname==='/download'){
          if(kind==='ambiguous')return card('og:image',poster);
          if(kind==='gallery')return ezPhoto(ezSource,'<meta property="og:site_name" content="EmbedEZ • 1 - 1 of 3">');
          if(kind==='backup')return ezPhoto(ezSource,videoTag);
          if(kind==='thumbnail')return ezPhoto(ezSource.replace('.source','.thumbnail'));
          if(kind==='mismatch')return ezPhoto(ezSource.replace('deca12','abcdef'));
          if(kind==='parameters')return ezPhoto(ezSource+'&other=1');
          return ezPhoto();
        }
        return file(image,'image/jpeg');
      };
      const sent=await post('https://reddit.com/r/pics/comments/choice'+i+'/',-920-i);
      const known=['primary','backup','player'].includes(kind);
      assert.equal(downloads.length,kind==='disabled'?1:known?3:2,kind);
      if(known)assert.equal(new URL(downloads[2]).hostname,'r.embeds.now');
      assert.ok(!methods.some(m=>m.method==='sendPhoto'||m.method==='sendVideo'),kind);
      assert.equal(sent.text.includes('thumbnail'),known,kind);
      assert.equal(sent.reply_markup.inline_keyboard.flat().some(b=>b.text==='Retry video'),known,kind);
    }
  } finally {mediaResponse=undefined;await resetBurst();}
});

test('RedditEZ photo recovery rejects untrusted redirects, mismatched bytes and oversized media',async()=>{
  const jpeg='https://i.redd.it/example.jpg';
  const variants={host:jpeg.replace('it/','it.example/'),preview:jpeg.replace('i.redd','preview.redd'),
    http:jpeg.replace('https','http'),port:jpeg.replace('.it/','.it:444/'),credentials:jpeg.replace('//','//name@'),
    path:jpeg.replace('/example','/more/example'),query:jpeg+'?x=1',fragment:jpeg+'#x',
    recursive:jpeg,html:jpeg,video:jpeg,oversized:jpeg};
  try {
    for(const [i,[kind,destination]] of Object.entries(variants).entries()){
      await resetBurst();
      downloads.length=0;
      mediaResponse=u=>{
        if(u.href===ezSource)return new Response(null,{status:302,headers:{Location:destination}});
        if(u.hostname==='embedez.com')return ezPhoto();
        if(u.href===jpeg){
          if(kind==='recursive')return new Response(null,{status:302,headers:{Location:'https://i.redd.it/other.jpg'}});
          if(kind==='html')return file(new TextEncoder().encode('<html>error</html>'),'image/jpeg');
          if(kind==='video')return file(video,'video/mp4');
          return file(image,'image/jpeg',12*1024*1024+1);
        }
        return new Response(null,{status:503});
      };
      const id='blocked'+i;
      const sent=await post('https://reddit.com/r/pics/comments/'+id+'/',-940-i);
      assert.deepEqual(downloads.slice(2),destination===jpeg?[ezSource,jpeg]:[ezSource],kind);
      assert.equal((await (await mf.getR2Bucket('MEDIA_BUCKET')).head('daily/'+digest('reddit:'+id))),null,kind);
      assert.ok(!methods.some(m=>m.method==='sendPhoto'||m.method==='sendVideo'),kind);
      assert.doesNotMatch(sent.text,/thumbnail/);
      if(kind==='oversized')assert.match(sent.text,/size limit/);
    }
  } finally {mediaResponse=undefined;await resetBurst();}
});

test('RedditEZ finds late video metadata only after a bounded inline stylesheet',async()=>{
  const style='<style data-precedence="next" data-href="/_next/static/css/ez-global-ab0123456789.css">';
  const relay='https://proxy.embedez.com/render/video.mp4?'+new URLSearchParams({
    videoUrl:'https://v.redd.it/late/CMAF_720.mp4',audioUrl:'https://v.redd.it/late/CMAF_AUDIO_128.mp4',headers:'{}',
  });
  const tags='<meta property="og:video" content="'+relay+'">';
  const end='</style>';
  // Split the closing tag across two reads, as it may be on the network.
  const large=style.padEnd(12*16384-4,'x');
  const cases=[large+end+tags+'</head>',large+tags,style+'x'.repeat(265000)+end+tags,
    '<style>'+'x'.repeat(40000)+end+tags,large+end+'x'.repeat(33000)+tags,
    large+end+'</head><body>'+tags,style+tags+end+'</head>'];
  try {
    for(const [i,body] of cases.entries()){
      await resetBurst();
      downloads.length=0;
      mediaResponse=u=>{
        if(u.hostname==='embedez.com')return new Response(body,{headers:{'Content-Type':'text/html'}});
        if(u.href===relay)return file(video,'video/mp4');
        return new Response(null,{status:503});
      };
      const sent=await post('https://reddit.com/r/example/comments/late'+i+'/',-960-i);
      assert.equal(downloads.includes(relay),i===0);
      assert.equal(!!sent?.video,i===0);
      assert.equal(downloads.length,i===0?3:2);
    }
  } finally {mediaResponse=undefined;await resetBurst();}
});

test('RedditEZ photo recovery leaves twelve requests for delivery and cleanup',async()=>{
  const bucket={head:async()=>null,list:async()=>({objects:[],truncated:false})};
  const store={claimRecent:async()=>true,reserveMediaAttempt:async()=>0,releaseRecent:async()=>{}};
  for(const remaining of [13,14]){
    const budget=new InvocationBudget(),seen=[];
    budget.fetches=budget.limits.fetches-remaining-2;
    const net=budget.network(async url=>{
      seen.push(url);
      if(url===ezSource)return new Response(null,{status:302,headers:{Location:'https://i.redd.it/example.jpg'}});
      if(url.startsWith('https://embedez.com/download'))return ezPhoto();
      return new Response(null,{status:503});
    });
    const link={platform:'reddit',url:'https://reddit.com/r/pics/comments/reserve/'};
    await preferSavedMedia(link,{media:{bucket,secret,origin},budget},store,net,{save:true});
    assert.deepEqual(seen.slice(2),remaining===14?[ezSource,'https://i.redd.it/example.jpg']:[]);
    assert.ok(budget.limits.fetches-budget.fetches>=12);
  }
});

test('saved-media captions keep one short excerpt from noisy or repeated metadata',()=>{
  const text='The route follows the coast. '+('Look for the footpath near the dunes. '.repeat(7));
  const caption=savedMediaCaption({context:{title:'travel (@r/travel)',
    description:'Posted in r/travel by u/author · '+text+' | #Walk #Travel'}},'Shared by Alex',14);
  const [excerpt,footer]=caption.split('\n\n');
  assert.match(excerpt,/^The route follows the coast\./);
  assert.match(excerpt,/…$/);
  assert.ok(excerpt.length<=180);
  assert.doesNotMatch(excerpt,/@r\/travel|u\/author|#Walk|#Travel/);
  assert.equal(footer,'Shared by Alex');
  assert.equal(savedMediaCaption({context:{title:'Coastal walk #Scenery',description:'COASTAL WALK. With cliffs.'}},'Open link',9),
    'COASTAL WALK. With cliffs.\n\nOpen link');
  assert.equal(savedMediaCaption({context:{title:'C# lesson #Tutorial',description:''}},'Open link',9),'C# lesson\n\nOpen link');
  assert.equal(savedMediaCaption({context:{title:'#OnlyTags',description:''}},'Open link',9),'Open link');
  assert.equal(savedMediaCaption({context:{title:'🌅 A sunset',description:''}},'Original',1021),'Original');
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
    assert.deepEqual(downloads,['https://vxreddit.com/r/videos/comments/def456/',render,relay,
      'https://embedez.com/download?q=https://reddit.com/r/videos/comments/def456/',
      'https://r.embeds.now/r/videos/comments/def456/']);
  } finally {mediaResponse=undefined;}
});

test('Reddit uses the second renderer when the first one cannot deliver the video',async()=>{
  const mediaURL='https://proxy.embedez.com/render/video.mp4?'+new URLSearchParams({
    videoUrl:'https://v.redd.it/exampleclip/CMAF_720.mp4',
    audioUrl:'https://v.redd.it/exampleclip/CMAF_AUDIO_128.mp4',
    headers:'{}',
  });
  const wrongTrack=new URL(mediaURL);
  wrongTrack.searchParams.set('audioUrl','https://v.redd.it/otherclip/CMAF_AUDIO_128.mp4');
  const primary='https://vxreddit.com/redditvideo.mp4?'+new URLSearchParams({
    video_url:'https://v.redd.it/exampleclip/CMAF_720.m3u8',
    audio_url:'https://v.redd.it/exampleclip/CMAF_AUDIO_128.m3u8',
  });
  const reset=()=>db.prepare("DELETE FROM recent_events WHERE kind='saved-media-write'").run();
  for(const [id,chat,alternate] of [['redditmp4',-612,mediaURL],['wrongtrack',-613,wrongTrack.href]]) {
    await reset();
    downloads.length=0;
    mediaResponse=url=>{
      if(url.hostname==='vxreddit.com'&&url.pathname.startsWith('/r/'))return card('og:video',primary);
      if(url.hostname==='embedez.com')return card('og:video',alternate.replaceAll('&','&amp;'));
      if(url.href===mediaURL)return file(video,'video/mp4');
      return new Response(null,{status:404});
    };
    try {
      const sent=await post('https://www.reddit.com/r/videos/comments/'+id+'/a_video/',chat);
      if(alternate===mediaURL) {
        assert.ok(sent.supports_streaming);
        assert.match(sent.video,/\/saved\//);
        assert.equal(downloads.at(-1),mediaURL);
      } else {
        assert.match(sent.text,/didn’t supply a file/);
        assert.ok(sent.reply_markup.inline_keyboard.flat().some(button=>button.text==='Retry video'));
        assert.ok(!downloads.includes(alternate));
      }
    } finally {mediaResponse=undefined;}
  }
});

const redditClip=id=>'https://embeds.now/media/mx/reddit-'+id+'-0.mp4';
const redditPlayer=id=>new Response('<meta property="og:type" content="video.other">'+
  '<meta property="og:image" content="https://i.redd.it/'+id+'.jpg">',{headers:{'Content-Type':'text/html'}});
const redditEmbedsCard=(id,clip=redditClip(id),canonical='https://www.reddit.com/r/videos/comments/'+id+'/a_clip/')=>
  new Response('<meta property="og:title" content="A walk along the river">'+
    '<meta property="og:url" content="'+canonical+'"><meta property="og:type" content="video.other">'+
    '<meta property="og:video:type" content="video/mp4"><meta property="og:video" content="'+clip+'">'+
    '<meta property="og:video:secure_url" content="'+clip+'">',{headers:{'Content-Type':'text/html'}});

test('Reddit Embeds.now recovers a confirmed video, preserves attribution and shares the cached short link',async()=>{
  const source='https://www.reddit.com/r/videos/comments/backup1/';
  await resetBurst();
  downloads.length=0;
  mediaResponse=u=>{
    if(u.hostname==='vxreddit.com')return redditPlayer('backup1');
    if(u.hostname==='r.embeds.now')return redditEmbedsCard('backup1');
    if(u.href===redditClip('backup1'))return file(video,'video/mp4');
    return new Response(null,{status:502});
  };
  try {
    const sent=await post('Look '+source+'a_clip/?share_id=tracking',-8100);
    assert.deepEqual(downloads,['https://vxreddit.com/r/videos/comments/backup1/',
      'https://embedez.com/download?q=https://reddit.com/r/videos/comments/backup1/',
      'https://r.embeds.now/r/videos/comments/backup1/',redditClip('backup1')]);
    assert.equal(methods.filter(m=>m.method==='sendVideo').length,1);
    assert.equal(sent.supports_streaming,true);
    assert.match(sent.caption,/A walk along the river/);
    assert.match(sent.caption,/Look/);
    assert.match(sent.caption,/Alex/);
    assert.doesNotMatch(sent.caption,/tracking|embeds\.now/);
    const saved=await request(new URL(sent.video).pathname);
    assert.deepEqual(new Uint8Array(await saved.arrayBuffer()),video);
    downloads.length=0;
    assert.equal((await post('https://redd.it/backup1',-8101)).video,sent.video);
    assert.deepEqual(downloads,[]);
  } finally {mediaResponse=undefined;await resetBurst();}
});

test('Reddit Embeds.now retry gets a chance before a failed RedditEZ renderer',async()=>{
  const source='https://www.reddit.com/comments/retry99/';
  await resetBurst();
  let ready=false;
  mediaResponse=u=>{
    if(u.hostname==='vxreddit.com')return redditPlayer('retry99');
    if(u.hostname==='r.embeds.now')return redditEmbedsCard('retry99');
    if(ready&&u.href===redditClip('retry99'))return file(video,'video/mp4');
    return new Response(null,{status:502});
  };
  try {
    const sent=await post(source,-8102);
    assert.ok(sent.reply_markup.inline_keyboard.flat().some(b=>b.text==='Retry video'));
    const row=await db.prepare('SELECT bot_msg_id FROM post_controls WHERE chat_id=-8102').first();
    downloads.length=0;
    ready=true;
    await callback(-8102,row.bot_msg_id,'a:media');
    assert.deepEqual(downloads,['https://vxreddit.com/comments/retry99/','https://r.embeds.now/comments/retry99/',redditClip('retry99')]);
    const edit=methods.find(m=>m.method==='editMessageMedia');
    assert.equal(edit.body.message_id,row.bot_msg_id);
    assert.equal(edit.body.media.type,'video');
    assert.equal(methods.some(m=>m.method==='sendVideo'),false);
  } finally {mediaResponse=undefined;await resetBurst();}
});

test('Reddit Embeds.now rejects mismatched cards, altered MP4 addresses and unusable files',async()=>{
  const variants=['canonical','post','host','slot','query','fragment','credentials','redirect','poster','html','partial','oversize'];
  try {
    for(const [i,kind] of variants.entries()){
      await resetBurst();
      downloads.length=0;
      const id='failed'+i,clip=redditClip(id);
      const supplied={post:redditClip('wrong'),host:clip.replace('now/','now.example/'),slot:clip.replace('-0.','-1.'),
        query:clip+'?other=1',fragment:clip+'#1',credentials:clip.replace('//','//other@')}[kind]??clip;
      mediaResponse=u=>{
        if(u.hostname==='vxreddit.com')return redditPlayer(id);
        if(u.hostname==='r.embeds.now')return redditEmbedsCard(id,supplied,
          kind==='canonical'?'https://www.reddit.com/r/videos/comments/different/':undefined);
        if(u.href===clip) {
          if(kind==='redirect')return Response.redirect('https://example.org/clip.mp4',302);
          if(kind==='poster')return file(image,'image/jpeg');
          if(kind==='html')return file(new TextEncoder().encode('<html>error</html>'),'video/mp4');
          if(kind==='partial')return file(video.slice(0,12),'video/mp4');
          if(kind==='oversize')return file(video,'video/mp4',41*1024*1024);
          return file(video,'video/mp4');
        }
        return new Response(null,{status:503});
      };
      const sent=await post('https://reddit.com/r/videos/comments/'+id+'/',-8110-i);
      assert.deepEqual(downloads.slice(2),['https://r.embeds.now/r/videos/comments/'+id+'/',
        ...(kind!=='canonical'&&supplied===clip?[clip]:[])],kind);
      assert.ok(sent.reply_markup.inline_keyboard.flat().some(b=>b.text==='Retry video'),kind);
      assert.ok(!methods.some(m=>m.method==='sendPhoto'||m.method==='sendVideo'),kind);
      assert.equal(await (await mf.getR2Bucket('MEDIA_BUCKET')).head('daily/'+digest('reddit:'+id)),null,kind);
    }
  } finally {mediaResponse=undefined;await resetBurst();}
});

test('Reddit Embeds.now respects fallback, cooldown, evidence and remaining delivery requests',async()=>{
  const bucket={head:async()=>null,list:async()=>({objects:[],truncated:false})};
  const stamp=Math.floor(Date.now()/1000);
  for(const [mode,remaining,expected] of [
    ['new',14,['vx','ez']],['new',15,['vx','ez','embeds','file']],
    ['unknown',18,['vx','ez']],['disabled',18,['vx']],['cooldown',18,['vx','ez']],
    ['unavailable',18,['vx','ez']],['retry',16,['vx','ez','embeds','file']],['retry',17,['vx','embeds','file','ez']],
  ]) {
    const seen=[],budget=new InvocationBudget();
    budget.fetches=budget.limits.fetches-remaining-1;
    const net=budget.network(async url=>{
      const host=new URL(url).hostname;
      seen.push(({'vxreddit.com':'vx','embedez.com':'ez','r.embeds.now':'embeds','embeds.now':'file'})[host]);
      if(host==='vxreddit.com'&&mode!=='unknown')return redditPlayer('quota1');
      if(host==='r.embeds.now')return redditEmbedsCard('quota1');
      return new Response(null,{status:503});
    });
    let reads=0;
    const store={claimRecent:async()=>true,reserveMediaAttempt:async()=>0,releaseRecent:async()=>{},
      health:async()=>{
        reads++;
        if(mode==='unavailable')throw new Error('health unavailable');
        return {reddit:{embeds:{checked_at:stamp,cooldown_until:mode==='cooldown'?stamp+60:0}}};
      }};
    const link={platform:'reddit',url:'https://reddit.com/comments/quota1/',videoExpected:mode!=='new'&&mode!=='unknown'};
    await preferSavedMedia(link,{media:{bucket,secret,origin},budget},store,net,{save:true,fallback:mode!=='disabled'});
    assert.deepEqual(seen,expected,mode);
    assert.ok(budget.limits.fetches-budget.fetches>=12,mode);
    assert.equal(reads,mode==='disabled'||mode==='unknown'||remaining===14?0:1,mode);
  }
});

test('Reddit Embeds.now retry leaves half the remaining time for RedditEZ',async t=>{
  t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.now()});
  const bucket={head:async()=>null,list:async()=>({objects:[],truncated:false})};
  const store={claimRecent:async()=>true,reserveMediaAttempt:async()=>0,releaseRecent:async()=>{}};
  const seen=[];
  const net=async(url,{signal})=>{
    const host=new URL(url).hostname;
    if(host==='vxreddit.com')t.mock.timers.tick(8000);
    if(host==='r.embeds.now') {
      t.mock.timers.tick(6999);
      assert.equal(signal.aborted,false);
      t.mock.timers.tick(1);
    }
    seen.push([host,signal.aborted]);
    if(signal.aborted)throw signal.reason;
    return new Response(null,{status:503});
  };
  const link={platform:'reddit',url:'https://reddit.com/comments/timer1/',videoExpected:true};
  await preferSavedMedia(link,{media:{bucket,secret,origin}},store,net,{save:true,health:{}});
  assert.deepEqual(seen,[['vxreddit.com',false],['r.embeds.now',true],['embedez.com',false]]);
  assert.equal(link.mediaStatus,'timeout');
});

test('an incomplete Reddit video start uses the alternate before saving or sending',async()=>{
  const primary='https://vxreddit.com/redditvideo.mp4?'+new URLSearchParams({
    video_url:'https://v.redd.it/partial/CMAF_720.m3u8',audio_url:'https://v.redd.it/partial/CMAF_AUDIO_128.m3u8',
  });
  const alternate='https://proxy.embedez.com/render/video.mp4?'+new URLSearchParams({
    videoUrl:'https://v.redd.it/partial/CMAF_720.mp4',audioUrl:'https://v.redd.it/partial/CMAF_AUDIO_128.mp4',headers:'{}',
  });
  const bytes=new Uint8Array(48013);
  bytes.set(video);
  for(let i=video.length;i<bytes.length;i++)bytes[i]=i%251;
  await resetBurst();
  downloads.length=0;
  mediaResponse=url=>{
    if(url.hostname==='vxreddit.com')return card('og:video',primary);
    if(url.hostname==='renders.vxreddit.com')return file(video,'video/mp4',bytes.length);
    if(url.hostname==='embedez.com')return card('og:video',alternate);
    if(url.href===alternate)return file(bytes,'video/mp4');
  };
  try {
    const sent=await post('A clip https://reddit.com/r/videos/comments/partial/',-735);
    assert.equal(downloads.at(-1),alternate);
    assert.equal(downloads.length,4);
    assert.equal(methods.filter(call=>call.method==='sendVideo').length,1);
    assert.match(sent.caption,/A clip/);
    const copy=await request(new URL(sent.video).pathname);
    assert.deepEqual(new Uint8Array(await copy.arrayBuffer()),bytes);
    downloads.length=0;
    assert.equal((await post('https://www.reddit.com/comments/partial/',-736)).video,sent.video);
    assert.deepEqual(downloads,[]);
  } finally {mediaResponse=undefined;await resetBurst();}
});

test('a mislabeled video cannot be cached or delivered, including with fallback disabled',async()=>{
  await db.prepare('INSERT INTO chat_settings(chat_id,provider_fallback) VALUES(-737,0)').run();
  const errorPage=new TextEncoder().encode('<html><title>Temporarily unavailable</title></html>');
  try {
    for(const [id,chat,bad] of [['WrongMime',-737,errorPage],['WrongPoster',-738,image],['WrongSize',-739,Uint8Array.of(0,0,10,0,...video.slice(4))]]) {
      await resetBurst();
      downloads.length=0;
      mediaResponse=u=>{
        if(u.hostname==='ig.embeds.now')return card('og:video','https://embeds.now/media/ig/'+id+'/1.mp4');
        if(u.pathname.startsWith('/ig/'))return card('og:video','https://mbedfx.app/_media/video.mp4');
        return file(bad,'video/mp4');
      };
      const sent=await post('https://instagram.com/reel/'+id+'/',chat);
      assert.equal(downloads.length,chat===-737?2:5);
      assert.ok(!methods.some(call=>['sendPhoto','sendVideo'].includes(call.method)));
      assert.match(sent.text,/incomplete|unreadable/);
      assert.ok(sent.reply_markup.inline_keyboard.flat().some(button=>button.text==='Retry video'));
      const bucket=await mf.getR2Bucket('MEDIA_BUCKET');
      assert.equal(await bucket.head('daily/'+digest('ig:/reel/'+id)),null);
    }
  } finally {mediaResponse=undefined;await resetBurst();}
});

test('a failed video on a regular X post keeps Retry video and ignores later posters',async()=>{
  const url='https://x.com/alex/status/7301123';
  const clip='https://video.twimg.com/ext_tw_video/7301123/vid/clip.mp4';
  await resetBurst();
  mediaResponse=u=>u.href===clip?file(image,'video/mp4'):card('og:video',clip);
  try {
    const preview=await post(url,-740);
    assert.ok(preview.reply_markup.inline_keyboard.flat().some(b=>b.text==='Retry video'));
    const row=await db.prepare('SELECT bot_msg_id FROM post_controls WHERE chat_id=-740').first();
    downloads.length=0;
    mediaResponse=()=>card('og:image','https://pbs.twimg.com/media/poster.jpg');
    await callback(-740,row.bot_msg_id,'a:media');
    assert.equal(downloads.length,1);
    const edit=methods.find(call=>call.method==='editMessageText');
    assert.ok(edit.body.reply_markup.inline_keyboard.flat().some(b=>b.text==='Retry video'));
    assert.match(edit.body.text,/thumbnail/);
  } finally {mediaResponse=undefined;await resetBurst();}
});

test('a regular Instagram post retries a failed clip without saving a photo instead',async()=>{
  const url='https://instagram.com/p/RetryPost/';
  const clip='https://mbedfx.app/_media/clip.mp4';
  const poster='https://mbedfx.app/_media/ig%3Ap%3ARetryPost/0';
  await resetBurst();
  let retry=false;
  mediaResponse=u=>{
    if(u.pathname==='/_api/v1')return Response.json({post:{platform:'ig',canonical:url,
      media:retry?[{kind:'image',url:poster}]:[]}});
    if(u.href===clip)return file(retry?video:image,'video/mp4');
    if(u.href===poster)return file(image,'image/jpeg');
    return u.hostname==='mbedfx.app'?card('og:video',clip):card('og:image',poster);
  };
  try {
    const preview=await post(url,-741);
    assert.ok(preview.reply_markup.inline_keyboard.flat().some(b=>b.text==='Retry video'));
    const row=await db.prepare('SELECT bot_msg_id FROM post_controls WHERE chat_id=-741').first();
    retry=true;
    downloads.length=0;
    await callback(-741,row.bot_msg_id,'a:media');
    assert.ok(!downloads.includes(poster));
    assert.equal(methods.find(call=>call.method==='editMessageMedia')?.body.media.type,'video');
  } finally {mediaResponse=undefined;await resetBurst();}
});

test('an Instagram post can supply a single Reel directly even when its HTML card has only a poster',async()=>{
  const source='https://instagram.com/p/DirectReel/';
  const clip='https://mbedfx.app/_media/ig%3Ap%3ADirectReel/0';
  const poster='https://mbedfx.app/_media/poster.jpg';
  await resetBurst();
  downloads.length=0;
  mediaResponse=u=>{
    if(u.pathname==='/_api/v1')return Response.json({post:{platform:'ig',canonical:'https://www.instagram.com/reel/DirectReel/',
      text:'The view &amp; the sea #Travel',media:[{kind:'video',url:clip,poster}]}});
    if(u.href===clip)return file(video,'video/mp4');
    if(u.href===poster)return file(image,'image/jpeg');
    return card('og:image',poster);
  };
  try {
    const sent=await post('My note '+source+'?igsh=tracking',-742);
    assert.ok(sent.video);
    assert.match(sent.caption,/The view &amp; the sea/);
    assert.match(sent.caption,/My note/);
    assert.doesNotMatch(sent.caption,/Travel|tracking/);
    assert.deepEqual(downloads,['https://mbedfx.app/_api/v1?'+new URLSearchParams({url:source}),clip]);
    downloads.length=0;
    assert.equal((await post(source,-743)).video,sent.video);
    assert.deepEqual(downloads,[]);
  } finally {mediaResponse=undefined;}
});

test('a protected Reel returned for an Instagram post stops before a card or media request',async()=>{
  await resetBurst();
  downloads.length=0;
  mediaResponse=u=>u.pathname==='/_api/v1'?Response.json({post:{platform:'ig',
    canonical:'https://instagram.com/reel/PrivateReel/',sensitive:true,
    media:[{kind:'video',url:'https://mbedfx.app/_media/ig%3Ap%3APrivateReel/0'}]}}):reelResponse(u);
  try {
    const sent=await post('https://instagram.com/p/PrivateReel/',-744);
    assert.equal(downloads.length,1);
    assert.equal(sent.link_preview_options.is_disabled,true);
    assert.equal(sent.reply_markup,undefined);
  } finally {mediaResponse=undefined;}
});

test('unusable Instagram clip metadata keeps video retry without fetching a poster or a different file',async()=>{
  const poster='https://mbedfx.app/_media/poster.jpg';
  try {
    for(const [i,wrong] of ['OtherPost/0','Same1/1','Same2/0?other=1'].entries()) {
      const source='https://instagram.com/p/Same'+i+'/';
      const clip='https://mbedfx.app/_media/ig%3Ap%3A'+wrong;
      await resetBurst();
      downloads.length=0;
      mediaResponse=u=>u.pathname==='/_api/v1'?Response.json({post:{platform:'ig',canonical:source,
        media:[{kind:'video',url:clip}]}}):card('og:image',poster);
      const sent=await post(source,-745-i);
      assert.ok(!downloads.includes(clip)&&!downloads.includes(poster));
      assert.ok(sent.reply_markup.inline_keyboard.flat().some(b=>b.text==='Retry video'));
    }
  } finally {mediaResponse=undefined;}
});

test('an unreadable Instagram API video uses the configured fallback and ignores mismatched posts',async()=>{
  await db.prepare('INSERT INTO chat_settings(chat_id,provider_fallback) VALUES(-749,0)').run();
  try {
    for(const [code,chat] of [['Backup',-748],['NoBackup',-749],['Mismatch',-750]]) {
      await resetBurst();
      downloads.length=0;
      const clip='https://mbedfx.app/_media/ig%3Ap%3A'+code+'/0';
      const backup='https://embeds.now/media/ig/'+code+'/1.mp4';
      const canonical='https://www.instagram.com/reel/'+(code==='Mismatch'?'Unrelated':code)+'/';
      mediaResponse=u=>{
        if(u.pathname==='/_api/v1')return Response.json({post:{platform:'ig',canonical,media:[{kind:'video',url:clip}]}});
        if(u.href===clip)return file(image,'video/mp4');
        if(u.hostname==='ig.embeds.now')return card('og:video',backup);
        if(u.href===backup)return file(video,'video/mp4');
        return new Response(null,{status:404});
      };
      const sent=await post('https://instagram.com/p/'+code+'/',chat);
      assert.equal(downloads.includes(clip),code!=='Mismatch');
      if(code==='NoBackup') {
        assert.equal(downloads.length,2);
        assert.match(sent.text,/incomplete|unreadable/);
        assert.ok(sent.reply_markup.inline_keyboard.flat().some(b=>b.text==='Retry video'));
      } else {
        assert.equal(downloads.at(-1),backup);
        assert.ok(sent.video);
      }
    }
  } finally {mediaResponse=undefined;await resetBurst();}
});

test('Reddit video cards with only a poster use the second source or keep Retry video',async()=>{
  const poster='https://i.redd.it/poster.jpg';
  const clip='https://proxy.embedez.com/render/video.mp4?'+new URLSearchParams({
    videoUrl:'https://v.redd.it/sample/CMAF_720.mp4',audioUrl:'https://v.redd.it/sample/CMAF_AUDIO_128.mp4',headers:'{}',
  });
  for(const [index,[field,value]] of [['og:type','video.other'],['og:video:type','video/mp4']].entries()){
    await resetBurst();
    downloads.length=0;
    mediaResponse=u=>{
      if(u.hostname==='vxreddit.com')return new Response('<meta property="og:title" content="A clip">'+
        '<meta property="'+field+'" content="'+value+'"><meta property="og:image" content="'+poster+'">',{headers:{'Content-Type':'text/html'}});
      if(u.hostname==='embedez.com')return index===0?card('og:video',clip):card('og:image',poster);
      if(u.href===clip)return file(video,'video/mp4');
      return file(image,'image/jpeg');
    };
    try {
      const sent=await post('https://www.reddit.com/r/videos/comments/poster'+index+'/clip/',-690-index);
      assert.ok(!downloads.includes(poster));
      if(index===0) {
        assert.equal(downloads.at(-1),clip);
        assert.equal(sent.supports_streaming,true);
        downloads.length=0;
        const alias=await post('https://www.reddit.com/comments/poster0/',-693);
        assert.equal(alias.video,sent.video);
        assert.deepEqual(downloads,[]);
        mediaResponse=()=>new Response(null,{status:503});
        const short=await post('https://redd.it/poster0',-694);
        assert.equal(short.video,sent.video);
        assert.deepEqual(downloads,[]);
      } else {
        assert.match(sent.text,/thumbnail/);
        assert.ok(sent.reply_markup.inline_keyboard.flat().some(b=>b.text==='Retry video'));
        assert.deepEqual(downloads.map(u=>new URL(u).hostname),['vxreddit.com','embedez.com','r.embeds.now']);
      }
    } finally {mediaResponse=undefined;}
  }
});

test('a short Reddit post delivers video during a redirect outage, reuses it inline and keeps undo',async()=>{
  await resetBurst();
  downloads.length=0;
  const chat=-695,raw='https://redd.it/1ab2cde?share_id=secret';
  const relay='https://vxreddit.com/redditvideo.mp4?'+new URLSearchParams({
    video_url:'https://v.redd.it/sample/CMAF_720.m3u8',audio_url:'https://v.redd.it/sample/CMAF_AUDIO_128.m3u8',
  });
  const preview='https://vxreddit.com/comments/1ab2cde/';
  const render='https://renders.vxreddit.com/sample.mp4';
  mediaResponse=u=>u.href===preview?card('og:video',relay):u.href===render?file(video,'video/mp4'):new Response(null,{status:503});
  try {
    const sent=await post(raw,chat);
    assert.equal(sent?.supports_streaming,true);
    assert.ok(sent.caption.includes('https://www.reddit.com/comments/1ab2cde'));
    assert.doesNotMatch(sent.caption,/secret/);
    assert.deepEqual(downloads,[preview,render]);
    const botId=methods.find(m=>m.method==='sendVideo').result.message_id;
    downloads.length=0;
    const full=await post('https://www.reddit.com/r/example/comments/1ab2cde/post/',chat-1);
    assert.equal(full.video,sent.video);
    const inline=await webhook({update_id:++id,inline_query:{id:'reddit-id',from:{id:45},query:raw}});
    assert.equal(inline.status,200);
    const first=methods.find(m=>m.method==='answerInlineQuery').body.results[0].input_message_content;
    assert.equal(first.link_preview_options.url+'/file',sent.video);
    assert.equal(first.message_text,'https://www.reddit.com/comments/1ab2cde');
    assert.equal((await post('/undo',chat,{reply_to_message:{message_id:botId}})).text,raw);
    assert.deepEqual(downloads,[]);
  } finally {mediaResponse=undefined;await resetBurst();}
});

test('RedditEZ can return a packaged video, with no redirect outside the Reddit media host',async()=>{
  const searchId='search_'+'abc123'.repeat(4);
  const relay='https://embedez.com/api/v2/redirect/'+searchId+'?path=content.media.0.source';
  const packed='https://packaged-media.redd.it/fixture/pb/m2-res_1080p.mp4?m=DASHPlaylist.mpd';
  const reset=()=>db.prepare("DELETE FROM recent_events WHERE kind='saved-media-write'").run();
  for(const [id,chat,location] of [['packed',-614,packed],['outside',-615,packed.replace('packaged-media.redd.it','example.com')]]) {
    await reset();
    downloads.length=0;
    mediaResponse=url=>{
      if(url.hostname==='embedez.com'&&url.pathname==='/download')return new Response(
        `<meta property="og:url" content="https://embedez.com/embed/${searchId}"><meta property="og:video" content="${relay}">`,
        {headers:{'Content-Type':'text/html'}});
      if(url.href===relay)return new Response(null,{status:302,headers:{Location:location}});
      if(url.href===packed)return file(video,'video/mp4');
      return new Response(null,{status:404});
    };
    try {
      const sent=await post('https://www.reddit.com/r/videos/comments/'+id+'/',chat);
      if(location===packed)assert.ok(sent.supports_streaming);
      else {
        assert.ok(sent.reply_markup.inline_keyboard.flat().some(button=>button.text==='Retry video'));
        assert.ok(!downloads.includes(location));
      }
    } finally {mediaResponse=undefined;}
  }
});

test('bounded fallback delivers real video after a thumbnail on Instagram or Facebook',async()=>{
  for(const [platform,host,path,media,chat] of [
    ['instagram','ig.embeds.now','/reel/SecondSource/','/media/ig/SecondSource/1.mp4',-500],
    ['facebook','fb.embeds.now','/reel/1134423309335584/','/media/mx/facebook-reel~1134423309335584~-0.mp4',-501],
  ]) {
    await db.prepare("DELETE FROM recent_events WHERE kind='saved-media-write'").run();
    downloads.length=0;
    mediaResponse=url=>url.hostname==='embeds.now'?file(video,'video/mp4'):
      url.hostname===host?card('og:video','https://embeds.now'+media):
      card('og:image','https://example.test/thumbnail.jpg');
    const sent=await post('Worth a watch https://'+platform+'.com'+path,chat);
    assert.match(sent.caption,/Worth a watch/);
    assert.equal(sent.supports_streaming,true);
    assert.equal(downloads.length,platform==='instagram'?4:3);
    assert.equal(downloads.at(-1),'https://embeds.now'+media);
  }
  mediaResponse=undefined;
});

test('Instagram tries the direct backup first for Reels and posts identified as videos',async()=>{
  try {
    for(const [index,route] of ['reel','p'].entries()){
      await resetBurst();
      downloads.length=0;
      const code='LastClip'+index,source='https://instagram.com/'+route+'/'+code+'/';
      const clip='https://fxinstagram.com/video/'+code+'.mp4';
      mediaResponse=u=>{
        if(u.pathname==='/_api/v1')return Response.json({post:{
          platform:'ig',canonical:'https://www.instagram.com/reel/'+code+'/',media:[]}});
        if(u.hostname==='mbedfx.app')return card('og:image','https://mbedfx.app/_media/poster.jpg');
        if(u.hostname==='ig.embeds.now')return new Response(null,{status:403});
        if(u.href===clip)return file(video,'video/mp4');
        return card('og:video',clip);
      };
      const sent=await post('Watch this '+source+'?igsh=private',-820-index);
      assert.deepEqual(downloads.slice(-2),[source.replace('instagram.com','fxinstagram.com'),clip]);
      assert.equal(downloads.length,route==='reel'?3:4);
      assert.ok(!downloads.some(u=>new URL(u).hostname==='ig.embeds.now'));
      assert.ok(sent.supports_streaming);
      assert.match(sent.caption,/Example post/);
      assert.ok(sent.caption.includes(source)&&!sent.caption.includes('private'));
      assert.deepEqual(new Uint8Array(await (await request(new URL(sent.video).pathname)).arrayBuffer()),video);
      assert.equal(methods.filter(m=>m.method==='sendVideo').length,1);
      downloads.length=0;
      assert.equal((await post(source,-825-index)).video,sent.video);
      assert.deepEqual(downloads,[]);
    }
  } finally {mediaResponse=undefined;await resetBurst();}
});

test('Instagram recovery refuses mismatched clips, arbitrary hosts, redirects and poster bytes',async()=>{
  try {
    for(const [index,variant] of ['wrong','query','host','credentials','other-provider','redirect','poster','oversize'].entries()){
      await resetBurst();
      downloads.length=0;
      const code='RejectedClip'+index;
      const clip='https://fxinstagram.com/video/'+code+'.mp4';
      const supplied=({wrong:clip.replace(code,'Wrong'),query:clip+'?token=no',host:clip.replace('.com','.com.example'),
        credentials:clip.replace('https://','https://name@'),'other-provider':'https://mbedfx.app/_media/wrong.mp4'})[variant]??clip;
      mediaResponse=u=>{
        if(u.href===clip) {
          if(variant==='redirect')return new Response(null,{status:302,headers:{Location:'https://example.org/video.mp4'}});
          return variant==='poster'?file(image,'video/mp4'):file(video,'video/mp4',40*1024*1024+1);
        }
        if(u.hostname==='fxinstagram.com')return card('og:video',supplied);
        return new Response(null,{status:503});
      };
      const sent=await post('https://instagram.com/reel/'+code+'/',-830-index);
      assert.equal(downloads.length,supplied===clip?4:3,variant);
      assert.equal(new URL(downloads[1]).hostname,'fxinstagram.com');
      if(supplied===clip)assert.equal(downloads[2],clip);
      assert.equal(new URL(downloads.at(-1)).hostname,'ig.embeds.now');
      assert.ok(sent.reply_markup.inline_keyboard.flat().some(b=>b.text==='Retry video'));
      assert.ok(!methods.some(m=>m.method==='sendVideo'||m.method==='sendPhoto'));
      assert.equal(await (await mf.getR2Bucket('MEDIA_BUCKET')).head('daily/'+digest('ig:/reel/'+code)),null);
    }
  } finally {mediaResponse=undefined;await resetBurst();}
});

test('Instagram accepts one matched Embeds.now redirect after both direct sources fail',async()=>{
  try {
    for(const [i,host] of ['scontent-lhr11-1.cdninstagram.com','scontent.cdninstagram.com'].entries()){
      await resetBurst();
      downloads.length=0;
      const code='CdnVideo'+i;
      const path='https://embeds.now/media/ig/'+code+'/1.mp4';
      const location='https://'+host+'/o1/v/t'+(i?16:2)+'/f2/m86/clip_example-1.mp4?oh=signed&oe=123';
      mediaResponse=u=>{
        if(u.hostname==='ig.embeds.now')return card('og:video',path);
        if(u.href===path)return new Response(null,{status:302,headers:{location}});
        if(u.href===location)return file(video,'video/mp4');
        return new Response(null,{status:503});
      };
      const sent=await post('Look https://instagram.com/reel/'+code+'/',-850-i);
      assert.equal(sent.supports_streaming,true);
      assert.deepEqual(downloads.map(u=>new URL(u).hostname),['mbedfx.app','fxinstagram.com','ig.embeds.now','embeds.now',host]);
      assert.equal(downloads.at(-1),location);
      assert.equal(methods.filter(m=>m.method==='sendVideo').length,1);
      assert.ok(!JSON.stringify(methods).includes('signed'));
      assert.deepEqual(new Uint8Array(await (await request(new URL(sent.video).pathname)).arrayBuffer()),video);
      downloads.length=0;
      assert.equal((await post('https://instagram.com/reel/'+code+'/',-852-i)).video,sent.video);
      assert.deepEqual(downloads,[]);
    }
  } finally {mediaResponse=undefined;await resetBurst();}
});

test('Instagram rejects unmatched redirect sources, unapproved destinations and second hops',async()=>{
  const base='https://scontent-ord5-1.cdninstagram.com/o1/v/t2/f2/m82/clip.mp4?oh=token';
  const variants={http:base.replace('https','http'),host:base.replace('.com/','.com.example/'),
    port:base.replace('.com/','.com:8443/'),credentials:base.replace('https://','https://a@'),
    path:base.replace('/o1/','/other/'),image:base.replace('.mp4','.jpg'),fragment:base+'#part',
    index:base,query:base,primary:base,chain:base,poster:base};
  try {
    for(const [i,[kind,location]] of Object.entries(variants).entries()) {
      await resetBurst();
      downloads.length=0;
      const code='CdnRejected'+i;
      const path='https://embeds.now/media/ig/'+code+'/'+(kind==='index'?'2.mp4':'1.mp4')+(kind==='query'?'?other=1':'');
      mediaResponse=u=>{
        if(u.hostname===(kind==='primary'?'mbedfx.app':'ig.embeds.now'))return card('og:video',path);
        if(u.href===path)return new Response(null,{status:302,headers:{location}});
        if(u.href===location)return kind==='chain'?new Response(null,{status:302,headers:{location:base+'2'}}):file(image,'video/mp4');
        return new Response(null,{status:503});
      };
      const sent=await post('https://instagram.com/reel/'+code+'/',-860-i);
      assert.ok(downloads.includes(path),kind);
      assert.deepEqual(downloads.filter(u=>new URL(u).hostname.includes('cdninstagram')),['chain','poster'].includes(kind)?[location]:[],kind);
      assert.ok(sent.reply_markup.inline_keyboard.flat().some(b=>b.text==='Retry video'),kind);
      assert.ok(!methods.some(m=>['sendVideo','sendPhoto'].includes(m.method)),kind);
    }
  } finally {mediaResponse=undefined;await resetBurst();}
});

test('Instagram keeps the direct fallback when only the second provider identifies a video',async()=>{
  await resetBurst();
  downloads.length=0;
  const clip='https://fxinstagram.com/video/LateEvidence.mp4';
  mediaResponse=u=>{
    if(u.hostname==='ig.embeds.now')return card('og:video','https://embeds.now/media/ig/LateEvidence/1.mp4');
    if(u.hostname==='fxinstagram.com')return u.href===clip?file(video,'video/mp4'):card('og:video',clip);
    return new Response(null,{status:503});
  };
  try {
    const sent=await post('https://instagram.com/p/LateEvidence/',-880);
    assert.equal(sent.supports_streaming,true);
    assert.deepEqual(downloads.slice(-4).map(u=>new URL(u).hostname),['ig.embeds.now','embeds.now','fxinstagram.com','fxinstagram.com']);
  } finally {mediaResponse=undefined;await resetBurst();}
});

test('Instagram recovery stays off for an unknown post, disabled fallback and a provider on cooldown',async()=>{
  const cache=(await mf.getCaches()).default;
  const key=(await new JsonCache(cache).key('health','all')).url;
  await cache.delete(key);
  const stamp=Math.floor(Date.now()/1000);
  await db.prepare("INSERT OR REPLACE INTO provider_health VALUES('instagram','fx',3,?,?,0,500,'confirmed_sample_failure')").bind(stamp+3600,stamp).run();
  await db.prepare('INSERT INTO chat_settings(chat_id,provider_fallback) VALUES(-841,0)').run();
  mediaResponse=()=>new Response(null,{status:403});
  try {
    for(const [route,chat,count] of [['p/NoVideo',-840,3],['reel/Off',-841,1],['reel/Cooldown',-842,2]]){
      await resetBurst();
      downloads.length=0;
      await post('https://instagram.com/'+route+'/',chat);
      assert.equal(downloads.length,count,route);
      assert.ok(!downloads.some(u=>new URL(u).hostname==='fxinstagram.com'));
    }
  } finally {
    mediaResponse=undefined;
    await db.prepare("DELETE FROM provider_health WHERE platform='instagram' AND provider='fx'").run();
    await cache.delete(key);
    await resetBurst();
  }
});

test('Instagram recovery reserves delivery requests and checks provider health on retry',async()=>{
  const stamp=Math.floor(Date.now()/1000);
  const bucket={head:async()=>null,list:async()=>({objects:[],truncated:false})};
  for(const [remaining,cooldown,attempt] of [[13,0,false],[14,3600,false],[14,-1,true],[18,3600,false],[18,-1,true]]) {
    const seen=[],budget=new InvocationBudget();
    budget.fetches=budget.limits.fetches-remaining-2;
    const net=budget.network(async url=>{
      seen.push(new URL(url).hostname);
      return new Response(null,{status:403});
    });
    let reads=0;
    const store={claimRecent:async()=>true,reserveMediaAttempt:async()=>0,releaseRecent:async()=>{},
      health:async()=>{reads++;return {instagram:{fx:{cooldown_until:stamp+cooldown,checked_at:stamp}}};}};
    const link={platform:'instagram',url:'https://instagram.com/reel/Guard/'};
    assert.equal(await preferSavedMedia(link,{media:{bucket,secret,origin},budget},store,net,{save:true}),false);
    assert.equal(link.mediaStatus,'source');
    assert.equal(reads,remaining<14?0:1);
    const backups=['ig.embeds.now',...(attempt?['fxinstagram.com']:[])];
    assert.deepEqual(seen,['mbedfx.app',...(remaining===18?backups.reverse():backups)]);
  }
});

test('a stalled direct backup leaves time for the last source within the shared deadline',async t=>{
  t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.now()});
  const bucket={head:async()=>null,list:async()=>({objects:[],truncated:false})};
  const store={claimRecent:async()=>true,reserveMediaAttempt:async()=>0,releaseRecent:async()=>{}};
  for(const [firstMs,backupMs] of [[100,10000],[13000,6500]]) {
    const seen=[];
    const net=async(url,{signal})=>{
      const host=new URL(url).hostname;
      if(host==='mbedfx.app')t.mock.timers.tick(firstMs);
      if(host==='fxinstagram.com') {
        t.mock.timers.tick(backupMs-1);
        seen.push(['before cutoff',signal.aborted]);
        t.mock.timers.tick(1);
      }
      seen.push([host,signal.aborted]);
      if(signal.aborted)throw signal.reason;
      return new Response(null,{status:503});
    };
    const link={platform:'instagram',url:'https://instagram.com/reel/Stalled/'};
    await preferSavedMedia(link,{media:{bucket,secret,origin}},store,net,{save:true,health:{}});
    assert.deepEqual(seen,[['mbedfx.app',false],['before cutoff',false],['fxinstagram.com',true],['ig.embeds.now',false]]);
    assert.equal(link.mediaStatus,'timeout');
  }
});

test('the Instagram CDN hop cannot consume the Telegram delivery reserve',async()=>{
  const bucket={head:async()=>null,list:async()=>({objects:[],truncated:false})};
  const store={claimRecent:async()=>true,reserveMediaAttempt:async()=>0,releaseRecent:async()=>{}};
  for(const remaining of [12,13]){
    const budget=new InvocationBudget(),seen=[];
    budget.fetches=budget.limits.fetches-remaining-3;
    const net=budget.network(async url=>{
      const host=new URL(url).hostname;
      seen.push(host);
      if(host==='ig.embeds.now')return card('og:video','https://embeds.now/media/ig/Reserve/1.mp4');
      if(host==='embeds.now')return new Response(null,{status:302,headers:{Location:'https://scontent.cdninstagram.com/o1/v/t2/f2/m82/file.mp4'}});
      return new Response(null,{status:503});
    });
    const link={platform:'instagram',url:'https://instagram.com/reel/Reserve/'};
    await preferSavedMedia(link,{media:{bucket,secret,origin},budget},store,net,{save:true,health:{}});
    assert.equal(budget.limits.fetches-budget.fetches,12);
    assert.deepEqual(seen,['mbedfx.app','ig.embeds.now','embeds.now',...(remaining===13?['scontent.cdninstagram.com']:[])]);
  }
});

test('diagnose and video retry explain the real failed acquisition',async()=>{
  await db.prepare("DELETE FROM recent_events WHERE kind='saved-media-write'").run();
  const url='https://instagram.com/reel/ExplainFailure/';
  mediaResponse=()=>card('og:image','https://mbedfx.app/_media/t.jpg');
  const fallback=await post(url,-502);
  assert.match(fallback.text,/thumbnail/);
  const stored=await db.prepare('SELECT bot_msg_id FROM post_controls WHERE chat_id=-502').first();
  const diagnosis=await post('/diagnose',-502,{reply_to_message:{message_id:stored.bot_msg_id}});
  assert.match(diagnosis.text,/Last media result.*thumbnail/);
  await db.prepare("DELETE FROM recent_events WHERE kind='saved-media-write'").run();
  mediaResponse=u=>u.pathname.startsWith('/ig/')?card('og:video','https://mbedfx.app/_media/video.mp4'):file(video,'video/mp4');
  const r=await request('/webhook','POST',{'X-Telegram-Bot-Api-Secret-Token':secret},
    {update_id:++id,callback_query:{id:'video-retry',data:'a:media',from:{id:45},
      message:{message_id:stored.bot_msg_id,chat:{id:-502,type:'supergroup'}}}});
  assert.equal(r.status,200);
  const updated=methods.findLast(call=>call.method==='editMessageMedia');
  assert.match(updated.body.media.media,/\/saved\//);
  assert.doesNotMatch(updated.body.media.caption,/thumbnail/);
  mediaResponse=undefined;
});

test('a TikTok short link becomes native media, with two usable proxy paths on fallback',async()=>{
  const canonical='https://www.tiktok.com/@mxmtoon/video/7354154112285527339';
  const cdn='https://v16m.tiktokcdn-us.com/abc/video/tos/sample/';
  await db.prepare("DELETE FROM recent_events WHERE kind='saved-media-write'").run();
  mediaResponse=u=>{
    if(u.hostname==='vm.tiktok.com')return new Response(null,{status:302,headers:{Location:canonical}});
    if(u.hostname==='tnktok.com')return new Response(null,{status:403});
    if(u.hostname==='kktiktok.com')return new Response(null,{status:302,headers:{Location:cdn}});
    return file(video,'video/mp4');
  };
  try {
    const sent=await post('https://vm.tiktok.com/ZNewTest/',-504);
    assert.match(sent.caption,/href="https:\/\/tiktokez.com\/@mxmtoon\/video\/7354154112285527339"/);
    assert.equal(sent.supports_streaming,true);
    nativeError=400;
    const fallback=await post(canonical,-505);
    assert.match(fallback.text,/rejected the media attachment/);
    assert.ok(fallback.reply_markup.inline_keyboard.flat().some(button=>button.url==='https://kktiktok.com/@mxmtoon/video/7354154112285527339'));
  } finally {nativeError=undefined;mediaResponse=undefined;}
});

test('a TikTok homepage redirect keeps the share code in the group, /clean and undo',async()=>{
  const raw='https://vm.tiktok.com/ZNew2Xa1j/?_t=private';
  const chat=-641;
  downloads.length=0;
  mediaResponse=()=>new Response(null,{status:302,headers:{Location:'https://www.tiktok.com/?_r=1'}});
  try {
    const sent=await post(raw,chat);
    assert.equal(sent.link_preview_options.url,'https://vm.tiktokez.com/ZNew2Xa1j/');
    assert.match(sent.text,/href="https:\/\/vm\.tiktokez\.com\/ZNew2Xa1j\/"/);
    assert.doesNotMatch(sent.text,/private/);
    const botId=methods.find(m=>m.method==='sendMessage').result.message_id;
    const clean=await post('/clean '+raw,chat);
    assert.match(clean.text,/https:\/\/vm\.tiktok\.com\/ZNew2Xa1j\//);
    assert.doesNotMatch(clean.text,/private/);
    assert.equal((await post('/undo',chat,{reply_to_message:{message_id:botId}})).text,raw);
    assert.deepEqual(downloads,[raw,raw]);
  } finally {mediaResponse=undefined;}
});

test('TikTok downloads follow the observed v19 clip path and reject unrelated redirects',async()=>{
  const valid='https://v19.tiktokcdn-us.com/abc/123/video/tos/useast5/clip/?token=temporary';
  for(const [index,location] of [valid,valid.replace('.com/','.com.example.org/'),
    valid.replace('/video/tos/','/unrelated/'),valid.replace('.com/','.com:8443/')].entries()){
    await resetBurst();
    downloads.length=0;
    mediaResponse=u=>{
      if(u.hostname==='tnktok.com')return new Response(null,{status:403});
      if(u.hostname==='kktiktok.com')return new Response(null,{status:302,headers:{Location:location}});
      return file(video,'video/mp4');
    };
    try {
      const result=await post('https://www.tiktok.com/@creator/video/300'+index,-642-index);
      if(location===valid){
        assert.ok(result.supports_streaming);
        assert.equal(downloads.at(-1),valid);
        assert.doesNotMatch(JSON.stringify(result),/token=temporary/);
      } else {
        assert.equal(downloads.length,2);
        assert.ok(result.reply_markup.inline_keyboard.flat().some(b=>b.text==='Retry video'));
      }
    } finally {mediaResponse=undefined;}
  }
});

test('indexed Instagram shares isolate the selected photo, video and full album in storage',async()=>{
  const source='https://instagram.com/p/Selected/';
  const base='https://mbedfx.app/_media/ig%3Ap%3ASelected/';
  const api='https://mbedfx.app/_api/v1?'+new URLSearchParams({url:source});
  const media=Array.from({length:5},(_,i)=>({kind:i===4?'video':'image',url:base+i}));
  const cdn='https://scontent-abc-2.cdninstagram.com/v/t51.123-15/selected.jpg?token=private';
  mediaResponse=u=>{
    if(u.href===api)return Response.json({post:{platform:'ig',canonical:source,media,text:'A day out'}});
    if(u.href===base+1)return Response.redirect(cdn,302);
    if(u.href===base+4)return file(video,'video/mp4');
    return file(image,'image/jpeg');
  };
  try {
    await resetBurst();
    const album=await post(source,-8010);
    assert.equal(album.media.length,4);
    downloads.length=0;
    const photo=await post('Look https://www.instagram.com/user/p/Selected/?igsh=hidden&img_index=2',-8011);
    assert.deepEqual(downloads,[api,base+1,cdn]);
    assert.ok(photo.photo);
    assert.ok(album.media.every(item=>item.media!==photo.photo));
    assert.match(photo.caption,/img_index=2/);
    assert.match(photo.caption,/A day out/);
    assert.doesNotMatch(JSON.stringify(photo),/private|hidden/);
    downloads.length=0;
    await resetBurst();
    const clip=await post(source+'?img_index=5',-8012);
    assert.deepEqual(downloads,[api,base+4]);
    assert.ok(clip.video&&clip.supports_streaming);
    assert.notEqual(clip.video,photo.photo);
    downloads.length=0;
    assert.equal((await post(source+'?img_index=2',-8013)).photo,photo.photo);
    assert.equal((await post(source+'?img_index=5',-8014)).video,clip.video);
    const reused=await post(source,-8015);
    assert.deepEqual(reused.media.map(item=>item.media),['album-0','album-1','album-2','album-3']);
    assert.deepEqual(downloads,[]);
  } finally {mediaResponse=undefined;await resetBurst();}
});

test('indexed Instagram shares never substitute an unverified slide, card or another provider',async()=>{
  const source='https://instagram.com/p/NoMatch/',url=source+'?img_index=2';
  const base='https://mbedfx.app/_media/ig%3Ap%3ANoMatch/';
  const first={kind:'image',url:base+0},second={kind:'image',url:base+1};
  const api='https://mbedfx.app/_api/v1?'+new URLSearchParams({url:source});
  try {
    for(const [i,change] of [
      {media:[first]}, {media:[first,first]}, {media:[first,{...second,still:true}]},
      {media:[first,{...second,url:base+'1?other=1'}]}, {media:[first,{...second,kind:'audio'}]},
      {canonical:'https://instagram.com/p/Another/'}, {canonical:'https://instagram.com/reel/NoMatch/'},
      {sensitive:true}, {media:null}, null,
    ].entries()) {
      await resetBurst();
      downloads.length=0;
      mediaResponse=u=>u.href===api?(change?Response.json({post:{platform:'ig',canonical:source,media:[first,second],...change}}):
        new Response(null,{status:503})):card('og:image',base+0);
      const sent=await post(url,-8020-i);
      assert.deepEqual(downloads,[api]);
      assert.match(sent.text,/img_index=2/);
      if(change?.sensitive)assert.equal(sent.link_preview_options.is_disabled,true);
      else assert.equal(new URL(sent.link_preview_options.url).search,'?img_index=2');
    }
    downloads.length=0;
    for(const [i,query] of ['0','-1','02','1.5','2&img_index=1','9007199254740993'].entries()) {
      assert.ok((await post(source+'?img_index='+query,-8040-i)).text);
    }
    assert.ok((await post('https://instagram.com/reel/NoMatch/?img_index=2',-8049)).text);
    assert.deepEqual(downloads,[]);
  } finally {mediaResponse=undefined;await resetBurst();}
});

test('indexed Instagram requests leave room for delivery even on a failed or invalid response',async()=>{
  const bucket={head:async()=>null,list:async()=>({objects:[],truncated:false})};
  const store={claimRecent:async()=>true,reserveMediaAttempt:async()=>0,releaseRecent:async()=>{}};
  const source='https://instagram.com/p/GuardSlide/',base='https://mbedfx.app/_media/ig%3Ap%3AGuardSlide/';
  const api='https://mbedfx.app/_api/v1?'+new URLSearchParams({url:source});
  for(const [remaining,invalid] of [[14,false],[15,false],[15,true]]) {
    const budget=new InvocationBudget(),seen=[];
    budget.fetches=budget.limits.fetches-remaining;
    const net=budget.network(async url=>{
      seen.push(url);
      if(invalid)throw new Error('provider unavailable');
      if(url===api)return Response.json({post:{platform:'ig',canonical:source,
        media:[0,1].map(i=>({kind:'image',url:base+i}))}});
      return Response.redirect('https://unrelated.example/v/t51.123-15/post.jpg',302);
    });
    const link={platform:'instagram',url:source+'?img_index=2'};
    assert.equal(await preferSavedMedia(link,{media:{bucket,secret,origin},budget},store,net,{save:true}),false);
    assert.deepEqual(seen,remaining<15?[]:invalid?[api]:[api,base+1]);
    assert.ok(budget.limits.fetches-budget.fetches>=12);
  }
});

test('indexed Instagram video retry keeps the position and rejects a poster',async()=>{
  const source='https://instagram.com/p/SlideRetry/',base='https://mbedfx.app/_media/ig%3Ap%3ASlideRetry/';
  const api='https://mbedfx.app/_api/v1?'+new URLSearchParams({url:source});
  let ready=false;
  mediaResponse=u=>{
    if(u.href===api)return Response.json({post:{platform:'ig',canonical:source,
      media:[{kind:'video',url:base+0},{kind:'image',url:base+1}]}});
    return ready?file(video,'video/mp4'):file(image,'image/jpeg');
  };
  try {
    await resetBurst();
    downloads.length=0;
    const sent=await post(source+'?img_index=1',-8050);
    assert.deepEqual(downloads,[api,base+0]);
    assert.ok(sent.reply_markup.inline_keyboard.flat().some(b=>b.text==='Retry video'));
    const row=await db.prepare('SELECT bot_msg_id FROM post_controls WHERE chat_id=-8050').first();
    ready=true;
    downloads.length=0;
    await callback(-8050,row.bot_msg_id,'a:media');
    assert.deepEqual(downloads,[api,base+0]);
    const updated=methods.find(call=>call.method==='editMessageMedia').body.media;
    assert.equal(updated.type,'video');
    assert.match(updated.caption,/img_index=1/);
  } finally {mediaResponse=undefined;await resetBurst();}
});

test('valid Instagram carousels and Reddit galleries send up to four photos with context',async()=>{
  const ig='https://instagram.com/p/Carousel/';
  const reddit='https://www.reddit.com/r/pics/comments/galleryid/a_gallery/';
  const imageUrls=Array.from({length:6},(_,i)=>'https://i.redd.it/gallery'+i+'.jpg');
  mediaResponse=u=>{
    if(u.pathname==='/_api/v1')return Response.json({post:{platform:'ig',canonical:ig,title:'My photos',text:'Gallery description',
      media:imageUrls.map((_,i)=>({kind:'image',url:'https://mbedfx.app/_media/ig%3Ap%3ACarousel/'+i}))}});
    if(u.hostname==='vxreddit.com')return new Response('<meta property="og:title" content="Reddit gallery">'+imageUrls.map(url=>
      '<meta property="og:image" content="'+url+'">').join(''),{headers:{'Content-Type':'text/html'}});
    return file(image,'image/jpeg');
  };
  try {
    for(const [url,chat,title] of [[ig,-506,'Gallery description'],[reddit,-507,'Reddit gallery']]) {
      await db.prepare("DELETE FROM recent_events WHERE kind='saved-media-write'").run();
      const album=await post('Photos from today '+url,chat);
      const replies=methods.find(call=>call.method==='sendMediaGroup').result;
      assert.equal(album.media.length,4);
      assert.match(album.media[0].caption,new RegExp(title));
      assert.match(album.media[0].caption,/Photos from today/);
      assert.equal(album.media[1].caption,undefined);
      for(const item of album.media)assert.equal((await request(new URL(item.media).pathname)).status,200);
      const page=await request(new URL(album.media[0].media).pathname.replace(/\/file$/,''));
      const gallery=await page.text();
      assert.equal(gallery.match(/<img /g).length,4);
      assert.equal(gallery.match(/loading="lazy"/g).length,3);
      const links=[...gallery.matchAll(/<a download href="([^"]+)"/g)].map(match=>match[1]);
      assert.deepEqual(links,album.media.map(m=>m.media+'?download=1'));
      const names=new Set();
      for(const link of links) {
        const url=new URL(link);
        const file=await request(url.pathname+url.search,'HEAD');
        const disposition=file.headers.get('content-disposition');
        assert.match(disposition,/^attachment; filename="KkInstafix-[a-f0-9]+\.jpg"$/);
        names.add(disposition);
      }
      assert.equal(names.size,links.length);
      const undo=await post('/undo',chat,{reply_to_message:{message_id:replies[2].message_id}});
      assert.match(undo.text,/Photos from today/);
      const repeated=await post(url,chat-10);
      assert.deepEqual(repeated.media.map(item=>item.media),['album-0','album-1','album-2','album-3']);
    }
  } finally {mediaResponse=undefined;}
});

const gallerySource=u=>{
  if(u.hostname==='vxreddit.com')return new Response('<meta property="og:title" content="By the sea">'+
    [0,1,2,3].map(i=>'<meta property="og:image" content="https://i.redd.it/coast'+i+'.jpg">').join(''),
    {headers:{'Content-Type':'text/html'}});
  const index=Number(u.pathname.match(/coast(\d)/)[1]);
  return file(Uint8Array.of(...image,index),index===1?'image/png':'image/jpeg');
};
const albumFetchError=()=>Response.json({ok:false,error_code:400,description:'Bad Request: failed to send message #2 with the error message "WEBPAGE_CURL_FAILED"'},{status:400});

test('a rejected album URL recovers the ordered photos from storage and reuses the confirmed IDs',async()=>{
  const url='https://reddit.com/r/photos/comments/albumretry/';
  await resetBurst();
  downloads.length=0;
  mediaResponse=gallerySource;
  telegramResponse=(method,body)=>method==='sendMediaGroup'&&body.media[0].media.startsWith('https://')?albumFetchError():null;
  try {
    await post('My trip #Friends '+url,-751,{message_thread_id:42,reply_to_message:{message_id:17}});
    const groups=methods.filter(m=>m.method==='sendMediaGroup');
    assert.equal(groups.length,2);
    const [first,second]=groups.map(g=>g.body);
    assert.deepEqual(second.media,first.media.map((item,i)=>({...item,media:'attach://photo'+i})));
    assert.match(second.media[0].caption,/By the sea/);
    assert.match(second.media[0].caption,/My trip #Friends/);
    assert.equal(second.message_thread_id,'42');
    assert.deepEqual(JSON.parse(second.reply_parameters),first.reply_parameters);
    assert.equal(second.disable_notification,'true');
    assert.deepEqual(second.uploads.map(item=>item.name),['photo0.jpg','photo1.png','photo2.jpg','photo3.jpg']);
    assert.deepEqual(second.uploads.map(item=>item.prefix),[0,1,2,3].map(i=>[...image,i]));
    assert.ok(!methods.some(m=>m.method==='sendMessage'||m.method==='sendPhoto'));
    assert.ok(methods.some(m=>m.method==='deleteMessage'&&m.body.message_id===id));
    assert.equal(downloads.length,5);
    const diagnosis=await post('/diagnose',-751,{reply_to_message:{message_id:groups[1].result[0].message_id}});
    assert.match(diagnosis.text,/Last media result.*Telegram confirmed an album of 4 photos/);
    const undo=await post('/undo',-751,{reply_to_message:{message_id:groups[1].result[3].message_id}});
    assert.equal(undo.text,'My trip #Friends '+url);
    downloads.length=0;
    const repeat=await post(url,-752);
    assert.deepEqual(repeat.media.map(item=>item.media),['album-0','album-1','album-2','album-3']);
    assert.equal(downloads.length,0);
  } finally {telegramResponse=undefined;mediaResponse=undefined;}
});

test('an incomplete album upload receipt keeps the source and replay sends nothing',async()=>{
  await resetBurst();
  methods.length=0;
  mediaResponse=gallerySource;
  telegramResponse=(method,body)=>method==='sendMediaGroup'?
    (body.uploads?Response.json({ok:true,result:[{message_id:11}]}):albumFetchError()):null;
  const payload={update_id:++id,message:{message_id:id,chat:{id:-753,type:'supergroup'},from:{id:45},
    text:'https://reddit.com/r/photos/comments/albumuncertain/'}};
  try {
    assert.equal((await webhook(payload)).status,200);
    assert.equal((await (await webhook(payload)).json()).duplicate,true);
    assert.deepEqual(methods.map(m=>m.method),['sendMediaGroup','sendMediaGroup']);
    assert.equal(await db.prepare('SELECT 1 FROM message_originals WHERE chat_id=-753').first(),null);
  } finally {telegramResponse=undefined;mediaResponse=undefined;}
});

test('diagnose distinguishes a confirmed video, a photo and a saved link preview',async()=>{
  await resetBurst();
  const reel='https://instagram.com/reel/DeliveryReport/';
  const photo='https://x.com/artist/status/134987';
  mediaResponse=u=>u.hostname==='fxtwitter.com'?card('og:image','https://pbs.twimg.com/media/report.jpg'):
    u.hostname==='pbs.twimg.com'?file(image,'image/jpeg'):reelResponse(u);
  try {
    for(const [chat,text,expected] of [[-754,reel,/Telegram confirmed a video/],[-755,photo,/Telegram confirmed a photo/],
      [-756,reel+' https://youtu.be/AnotherClip',/saved copy was available for this preview/]]) {
      await post(text,chat);
      const row=await db.prepare('SELECT bot_msg_id FROM post_controls WHERE chat_id=?').bind(chat).first();
      const report=await post('/diagnose',chat,{reply_to_message:{message_id:row.bot_msg_id}});
      assert.match(report.text,expected);
      assert.doesNotMatch(report.text,/\/saved\//);
    }
  } finally {mediaResponse=undefined;}
});

test('a Telegram file ID avoids another copy and recovers if Telegram rejects the ID',async()=>{
  const url='https://instagram.com/reel/FileId/';
  await db.prepare("DELETE FROM recent_events WHERE kind='saved-media-write'").run();
  returnFileIds=true;
  mediaResponse=u=>u.pathname.startsWith('/ig/')?card('og:video','https://mbedfx.app/_media/file-id.mp4'):file(video,'video/mp4');
  try {
    const first=await post(url,-508);
    assert.match(first.video,/\/file$/);
    downloads.length=0;
    assert.equal((await post(url,-509)).video,'video-file-id');
    assert.deepEqual(downloads,[]);
    fileIdError=true;
    await post(url,-510);
    assert.deepEqual(methods.filter(call=>call.method==='sendVideo').map(call=>call.body.video),['video-file-id',first.video]);
    assert.deepEqual(downloads,[]);
  } finally {returnFileIds=false;fileIdError=false;mediaResponse=undefined;}
});

test('a failed Telegram URL fetch streams the same file once with the original topic, reply and caption',async()=>{
  await resetBurst();
  const url='https://instagram.com/reel/DirectUpload/';
  downloads.length=0;
  mediaResponse=reelResponse;
  returnFileIds=true;
  telegramResponse=(method,body)=>method==='sendVideo'&&body.video?.startsWith('https://')?
    Response.json({ok:false,error_code:400,description:'Bad Request: failed to get HTTP URL content'},{status:400}):null;
  try {
    await post('My note #Friends '+url,-650,{message_thread_id:42,reply_to_message:{message_id:37}});
    const attempts=methods.filter(m=>m.method==='sendVideo');
    assert.equal(attempts.length,2);
    const [first,second]=attempts.map(m=>m.body);
    assert.match(first.video,/\/file$/);
    assert.deepEqual(second.upload.prefix,[...video]);
    assert.equal(second.caption,first.caption);
    assert.match(second.caption,/My note #Friends/);
    assert.equal(second.message_thread_id,'42');
    assert.deepEqual(JSON.parse(second.reply_parameters),first.reply_parameters);
    assert.equal(second.disable_notification,'true');
    assert.equal(methods.some(m=>m.method==='sendMessage'),false);
    assert.equal((await post(url,-651)).video,'video-file-id');
    assert.equal(downloads.length,2);
  } finally {telegramResponse=undefined;mediaResponse=undefined;returnFileIds=false;}
});

test('single photos use URL, multipart and saved-link delivery at the Telegram size boundaries',async()=>{
  for(const [index,size] of [5_000_000,5_000_001,10_000_000,10_000_001].entries()) {
    await resetBurst();
    const bytes=new Uint8Array(size);
    bytes.set(image);
    mediaResponse=u=>u.hostname==='fxtwitter.com'?card('og:image','https://pbs.twimg.com/media/test.jpg'):file(bytes,'image/jpeg');
    try {
      const sent=await post('Sunset https://x.com/photographer/status/992'+index,-660-index);
      if(size===5_000_000)assert.match(sent.photo,/\/file$/);
      else if(size<=10_000_000){
        assert.equal(sent.upload.name,'photo.jpg');
        assert.equal(sent.upload.type,'image/jpeg');
        assert.equal(sent.upload.size,size);
        assert.equal(sent.supports_streaming,undefined);
        assert.match(sent.caption,/Sunset/);
      } else {
        assert.ok(!methods.some(m=>m.method==='sendPhoto'));
        assert.match(sent.text,/too large/);
        assert.equal(sent.reply_markup.inline_keyboard[0][0].text,'Open saved copy');
      }
    } finally {mediaResponse=undefined;}
  }
});

test('incomplete confirmations never trigger a second send, source deletion or replay',async()=>{
  for(const [index,response] of [
    ()=>new Response('gateway error',{status:400}),
    ()=>Response.json({ok:true,result:null}),
    ()=>Response.json({ok:true,result:{}}),
    ()=>Response.json({ok:false,error_code:400,description:'WEBPAGE_CURL_FAILED'},{status:502}),
  ].entries()) {
    await resetBurst();
    methods.length=0;
    mediaResponse=reelResponse;
    telegramResponse=method=>method==='sendVideo'?response():null;
    const chat=-670-index;
    const body={update_id:++id,message:{message_id:id,chat:{id:chat,type:'supergroup'},from:{id:45},
      text:'https://instagram.com/reel/Uncertain'+index+'/'}};
    try {
      assert.equal((await webhook(body)).status,200);
      assert.equal((await (await webhook(body)).json()).duplicate,true);
      assert.deepEqual(methods.map(m=>m.method),['sendVideo']);
      assert.equal(await db.prepare('SELECT 1 FROM message_originals WHERE chat_id=?').bind(chat).first(),null);
    } finally {telegramResponse=undefined;mediaResponse=undefined;}
  }
});

test('retry video uses the cached clip and can upload into the same preview after an explicit rejection',async()=>{
  await resetBurst();
  downloads.length=0;
  mediaResponse=reelResponse;
  const chat=-680;
  const fetchFailure=()=>Response.json({ok:false,error_code:400,description:'Bad Request: WEBPAGE_CURL_FAILED'});
  telegramResponse=(method,body)=>method==='sendVideo'?
    (body.upload?Response.json({ok:false,error_code:400,description:'Attachment rejected'}):fetchFailure()):
    method==='editMessageMedia'&&!body.upload?fetchFailure():null;
  try {
    await post('Watch https://instagram.com/reel/UploadRetry/',chat);
    const preview=methods.find(m=>m.method==='sendMessage');
    assert.ok(preview.body.reply_markup.inline_keyboard.flat().some(b=>b.text==='Retry video'));
    assert.equal(methods.filter(m=>m.method==='sendVideo').length,2);
    downloads.length=0;
    await callback(chat,preview.result.message_id,'a:media');
    const edits=methods.filter(m=>m.method==='editMessageMedia');
    assert.equal(edits.length,2);
    assert.equal(edits[1].body.message_id,String(preview.result.message_id));
    const media=JSON.parse(edits[1].body.media);
    assert.equal(media.media,'attach://video');
    assert.match(media.caption,/Watch/);
    assert.doesNotMatch(media.caption,/rejected/);
    assert.equal(downloads.length,0);
    assert.ok(!methods.some(m=>m.method.startsWith('send')));
  } finally {telegramResponse=undefined;mediaResponse=undefined;}
});

test('status includes cache usage and auto-delete controls the group recovery window',async()=>{
  await post('https://instagram.com/reel/StoredVideo/',-503);
  assert.equal((await db.prepare('SELECT days FROM chat_recovery_sync WHERE chat_id=-503').first()).days,1);
  const status=await post('/status',-503);
  assert.match(status.text,/Saved media.*\n\d+\/119 files · \d+ MB stored/s);
  assert.match(status.text,/Undo and preview controls: 24 hours/);
  const row=await db.prepare('SELECT bot_msg_id FROM message_originals WHERE chat_id=-503').first();
  await db.prepare('UPDATE message_originals SET ts=ts-86401 WHERE chat_id=-503').run();
  await db.prepare('UPDATE rewritten_messages SET ts=ts-86401 WHERE chat_id=-503').run();
  const expired=await post('/undo',-503,{reply_to_message:{message_id:row.bot_msg_id}});
  assert.match(expired.text,/last 24 hours/);
  const update=await post('/retention 7d',-503);
  assert.match(update.text,/7 days/);
  const out=await post('/undo',-503,{reply_to_message:{message_id:row.bot_msg_id}});
  assert.equal(out.text,'https://instagram.com/reel/StoredVideo/');
});

const webhook=body=>request('/webhook','POST',{'Content-Type':'application/json','X-Telegram-Bot-Api-Secret-Token':secret},body);
const resetBurst=()=>db.prepare("DELETE FROM recent_events WHERE kind='saved-media-write'").run();
const reelResponse=u=>u.pathname.startsWith('/ig/')?card('og:video','https://mbedfx.app/_media/fixture.mp4'):file(video,'video/mp4');
const callback=async(chat,message_id,data)=>{
  methods.length=0;
  const response=await webhook({update_id:++id,callback_query:{id:'test-'+id,from:{id:45},data,
    message:{message_id,chat:{id:chat,type:'supergroup'}}}});
  assert.equal(response.status,200);
};

test('new downloads allow a burst, recover one slot per minute and reuse Reel aliases',async()=>{
  await resetBurst();
  try {
    mediaResponse=()=>new Response(null,{status:503});
    await post('https://instagram.com/reel/BurstFailed/',-621);
    mediaResponse=reelResponse;
    const first=await post('https://www.instagram.com/reels/BurstSuccess/',-622);
    assert.ok(first.video);
    assert.ok((await post('https://instagram.com/reel/BurstThird/',-623)).video);
    downloads.length=0;
    const limited=await post('https://instagram.com/reel/BurstFourth/',-624);
    assert.match(limited.text,/busy/);
    assert.equal(downloads.length,0);
    const controls=await db.prepare('SELECT bot_msg_id FROM post_controls WHERE chat_id=-624').first();
    await callback(-624,controls.bot_msg_id,'a:media');
    assert.deepEqual(methods.map(m=>m.method),['answerCallbackQuery']);
    assert.match(methods[0].body.text,/available in \d+s/);
    assert.equal(downloads.length,0);
    assert.equal((await post('https://instagram.com/example/reel/BurstSuccess/',-625)).video,first.video);
    assert.equal(downloads.length,0);
    await db.prepare("UPDATE recent_events SET ts=ts-60 WHERE kind='saved-media-write'").run();
    await callback(-624,controls.bot_msg_id,'a:media');
    const upgraded=methods.find(m=>m.method==='editMessageMedia');
    assert.equal(upgraded.body.message_id,controls.bot_msg_id);
    assert.equal(upgraded.body.media.type,'video');
    assert.match(upgraded.body.media.caption,/Example post/);
    assert.deepEqual(methods.map(m=>m.method),['answerCallbackQuery','editMessageMedia']);
    assert.match(methods[0].body.text,/Preparing video/);
    assert.equal(methods.some(m=>m.method==='sendMessage'||m.method==='sendVideo'),false);
    assert.match((await post('https://instagram.com/reel/BurstFifth/',-626)).text,/busy/);
  } finally {mediaResponse=undefined;await resetBurst();}
});

test('expired or unknown media callbacks do not edit the admin menu',async()=>{
  await callback(-624,54214,'a:media');
  assert.deepEqual(methods.map(m=>m.method),['answerCallbackQuery']);
  assert.match(methods[0].body.text,/expired/);
});

test('a sensitive provider result suppresses media, its container preview and recovery actions',async()=>{
  await resetBurst();
  downloads.length=0;
  const url='https://instagram.com/p/SensitiveFixture/';
  mediaResponse=u=>u.pathname==='/_api/v1'?Response.json({post:{platform:'ig',canonical:url,spoiler:true,media:[]}}):reelResponse(u);
  try {
    const result=await post(url,-627);
    assert.equal(result.link_preview_options.is_disabled,true);
    assert.equal(result.reply_markup,undefined);
    assert.match(result.text,/marked this post as sensitive/);
    assert.equal(downloads.length,1);
    const row=await db.prepare('SELECT bot_msg_id FROM post_controls WHERE chat_id=-627').first();
    await callback(-627,row.bot_msg_id,'a:media');
    assert.deepEqual(methods.map(m=>m.method),['answerCallbackQuery']);
    assert.equal(downloads.length,1);
  } finally {mediaResponse=undefined;}
});

test('a replay after an ambiguous send preserves the original and never sends twice',async()=>{
  methods.length=0;
  const payload={update_id:++id,message:{message_id:815,chat:{id:-628,type:'supergroup'},from:{id:45},text:'https://youtu.be/OnePlayback?si=tracking'}};
  sendGatewayError=true;
  try {assert.equal((await webhook(payload)).status,200);}
  finally {sendGatewayError=false;}
  assert.equal((await (await webhook(payload)).json()).duplicate,true);
  assert.deepEqual(methods.map(m=>m.method),['sendMessage']);
});

test('editing a surviving source can update the native caption then remove obsolete media',async()=>{
  await resetBurst();
  mediaResponse=reelResponse;
  const chat=-629,source='https://instagram.com/reel/SourceEdit/';
  deleteDenied=true;
  try {assert.ok((await post(source,chat)).video);}
  finally {deleteDenied=false;mediaResponse=undefined;}
  const initial=id;
  const row=await db.prepare('SELECT bot_msg_id FROM post_controls WHERE chat_id=?').bind(chat).first();
  const edit=(text,edit_date)=>webhook({update_id:++id,edited_message:{message_id:initial,chat:{id:chat,type:'supergroup'},
    from:{id:45},text,edit_date}});
  methods.length=0;
  assert.equal((await edit('Updated note '+source,100)).status,200);
  assert.equal(methods[0].method,'editMessageCaption');
  assert.match(methods[0].body.caption,/Updated note/);
  methods.length=0;
  assert.equal((await edit('I removed the link',200)).status,200);
  assert.deepEqual(methods.map(m=>[m.method,m.body.message_id]),[['deleteMessage',row.bot_msg_id]]);
});

test('live provider playback for the release samples', {skip:process.env.KKINSTAFIX_LIVE_MEDIA!=='1'},async t=>{
  const folder=await mkdtemp(join(tmpdir(),'kkinstafix-playback-'));
  const bucket=await mf.getR2Bucket('MEDIA_BUCKET');
  const cases=[
    ['Instagram large Reel','https://instagram.com/reel/DgvA7Vbhc6P/','ig:/reel/DgvA7Vbhc6P','video',20_000_000],
    ['Instagram carousel','https://instagram.com/p/DKMv_h9o_Oj/','ig:/p/DKMv_h9o_Oj','album'],
    ['Instagram selected photo','https://instagram.com/p/DKMv_h9o_Oj/?img_index=2','ig:/p/DKMv_h9o_Oj?img_index=2','photo'],
    ['Instagram selected video','https://instagram.com/p/DKMv_h9o_Oj/?img_index=5','ig:/p/DKMv_h9o_Oj?img_index=5','video'],
    ['Facebook Reel','https://facebook.com/reel/1134423309335584/','fb:/reel/1134423309335584','video'],
    ['Reddit video and sound','https://reddit.com/r/PublicFreakout/comments/fcim8n/','reddit:fcim8n','audio'],
    ['TikTok short link','https://vm.tiktok.com/ZGdX34HQg/','tiktok:7708770474159033608','audio'],
  ];
  const trace=[];
  // Force the URL failure locally to compare the multipart upload against
  // real provider photos. Never send a sample to a Telegram chat.
  telegramResponse=(method,body)=>method==='sendMediaGroup'&&!body.uploads?albumFetchError():null;
  mediaResponse=async (url,request)=>{
    try {
      const response=await fetch(url,{method:request.method,headers:request.headers,redirect:'manual',signal:AbortSignal.timeout(25000)});
      trace.push(url.hostname+' '+response.status);
      return response;
    } catch(error) {
      trace.push(url.hostname+' '+error.name);
      throw error;
    }
  };
  try {
    for(const [i,[name,url,key,expected,minBytes]] of cases.entries())await t.test(name,async()=>{
      await db.prepare("DELETE FROM recent_events WHERE kind='saved-media-write'").run();
      trace.length=0;
      downloads.length=0;
      const chat=-600-i;
      const sent=await post('Playback check '+url,chat);
      assert.match(sent?.caption??sent?.media?.[0]?.caption??sent?.text??'',/Playback check/);
      const root=await bucket.get('daily/'+digest(key));
      assert.ok(root,'A candidate must reach R2 and Telegram delivery: '+(sent?.text??'')+' ['+trace.join(', ')+']');
      const objects=[root];
      if(expected==='album') {
        assert.ok(sent.media?.length>=2,'Delivery must use a Telegram album');
        for(const child of root.customMetadata.album.split(','))objects.push(await bucket.get(child));
        const groups=methods.filter(call=>call.method==='sendMediaGroup');
        assert.equal(groups.length,2);
        assert.equal(groups[1].body.uploads.length,objects.length);
        assert.equal(groups[1].result.length,objects.length);
      } else if(expected==='photo') {
        assert.ok(sent.photo,'Delivery must use a Telegram photo');
        assert.match(root.httpMetadata.contentType,/^image\//);
      } else {
        assert.ok(sent.supports_streaming,'Delivery must use a Telegram video');
        if(minBytes) {
          assert.ok(sent.upload,'Large fixture must use streamed multipart delivery');
          assert.ok(root.size>minBytes);
        }
      }
      const position=new URL(url).searchParams.get('img_index');
      if(position) {
        const files=downloads.filter(raw=>new URL(raw).pathname.startsWith('/_media/ig%3Ap%3ADKMv_h9o_Oj/'));
        assert.deepEqual(files,['https://mbedfx.app/_media/ig%3Ap%3ADKMv_h9o_Oj/'+(Number(position)-1)]);
        assert.ok(trace.length<=3);
      }
      for(const [index,object] of objects.entries()) {
        assert.ok(object?.size>0);
        const path=join(folder,'sample');
        const bytes=new Uint8Array(await object.arrayBuffer());
        if(expected==='album') {
          const uploaded=methods.find(call=>call.body.uploads).body.uploads[index];
          assert.equal(uploaded.digest,digest(bytes));
        }
        await writeFile(path,bytes);
        const probe=spawnSync('ffprobe',['-v','error','-show_entries','stream=codec_type,width,height',
          '-of','json',path],{encoding:'utf8'});
        assert.ifError(probe.error);
        assert.equal(probe.status,0,probe.stderr);
        const {streams}=JSON.parse(probe.stdout);
        assert.ok(streams.some(stream=>stream.codec_type==='video'&&stream.width>0&&stream.height>0));
        if(expected==='audio')assert.ok(streams.some(stream=>stream.codec_type==='audio'));
      }
    });
  } finally {
    mediaResponse=undefined;
    telegramResponse=undefined;
    await rm(folder,{recursive:true,force:true});
  }
});
