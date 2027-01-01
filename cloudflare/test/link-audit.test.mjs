import {test} from 'node:test';
import assert from 'node:assert/strict';
import {auditLink} from '../tools/audit-links.mjs';

test('operator link audit reuses the real parser and resolver without exposing original tracking or sending Telegram messages',async()=>{
  const seen=[];
  const r=await auditLink('https://www.instagram.com/share/ShareTestA9?igsh=discard',async(url,init)=>{
    seen.push([url,init.method]);
    if(init.method==='HEAD')return new Response(null,{status:302,headers:{Location:'https://www.instagram.com/reel/Restricted9/?igsh=discard'}});
    if(url.startsWith('https://fxinstagram.com'))return new Response(null,{status:502});
    return new Response('<html><head><meta property="og:url" content="https://www.instagram.com/reel/Restricted9/">'+
      '<meta property="og:title" content="Public Reel"><meta property="og:description" content="Age-restricted on Instagram">'+
      '<meta property="og:image" content="https://example.com/cover.jpg"></head></html>',{headers:{'Content-Type':'text/html'}});
  });
  assert.equal(r.cleaned,'https://www.instagram.com/share/ShareTestA9');
  assert.equal(r.preview,'https://mbedfx.app/ig/reel/Restricted9/');
  assert.equal(r.result,'matching_metadata');
  assert.deepEqual(seen,[
    ['https://www.instagram.com/share/ShareTestA9','HEAD'],
    ['https://fxinstagram.com/reel/Restricted9/','GET'],
    ['https://mbedfx.app/ig/reel/Restricted9/','GET']]);
  assert.ok(!JSON.stringify(r).includes('discard'));
  assert.ok(seen.every(([url])=>!url.includes('telegram.org')));
});

test('operator audit rejects private and unsupported links before network and preserves unresolved originals',async()=>{
  for(const raw of ['https://instagram.com/reel/Example8/?token=private','https://example.com/a','https://t.me/+Private']) {
    assert.deepEqual(await auditLink(raw,()=>assert.fail('unexpected network call')),{result:'unsupported'});
  }
  const r=await auditLink('https://redd.it/fcim8n',async()=>new Response(null,{status:503}));
  assert.equal(r.result,'preview_unconfirmed');
  assert.equal(r.originalWouldBePreserved,true);
  assert.equal(r.requests.length,1);
});


test('six representative direct Instagram Reels retain their exact cleaned post and recover cover-only restrictions',async()=>{
  for(const [code,tracking,restricted] of [
    ['Dgp27zQpqFh','igsh',true],['Dhh7nWQIiGi','igsh',true],
    ['DgrnhZuxR28','fqnt',false],['DgvA7Vbhc6P','igsh',false],
    ['DgKDChjK7IP','igsh',false],['DeTdd8XTHcY','knvt',false]
  ]) {
    const official='https://www.instagram.com/reel/'+code+'/';
    const result=await auditLink(official+'?'+tracking+'=fixture',async url=>{
      if(restricted&&url.startsWith('https://fxinstagram.com'))return new Response(null,{status:502});
      return new Response('<html><head><meta property="og:url" content="'+official+'">'+
        '<meta property="og:title" content="Public Reel">'+(restricted?
          '<meta property="og:description" content="Age-restricted on Instagram"><meta property="og:image" content="https://example.com/cover.jpg">':
          '<meta property="og:video" content="https://example.com/video.mp4">')+'</head></html>',
        {headers:{'Content-Type':'text/html'}});
    });
    assert.equal(result.cleaned,official);
    assert.equal(result.result,'matching_metadata');
    assert.equal(result.preview,(restricted?'https://mbedfx.app/ig/':'https://fxinstagram.com/')+'reel/'+code+'/');
    assert.equal(result.requests.length,restricted?2:1);
  }
});


test('provider restriction cards without canonical media are not misreported as missing or retried',async()=>{
  const url='https://www.instagram.com/reel/DhoqC-vthZ5/';
  const r=await auditLink(url+'?knvt=fixture',async url=>url.includes('fxinstagram.com')?
    new Response(null,{status:502}):new Response('<html><head><meta property="og:title" content="🔞 This post is age-restricted">'+
      '<meta property="og:description" content="Can&#39;t preview age-restricted posts."></head></html>',{headers:{'Content-Type':'text/html'}}));
  assert.equal(r.cleaned,url);
  assert.equal(r.preview,url);
  assert.equal(r.result,'preview_restricted');
  assert.equal(r.originalWouldBePreserved,true);
  assert.equal(r.requests.length,2);
});
