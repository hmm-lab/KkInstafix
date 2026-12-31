// Operator-only, metadata-only diagnostic. No bot token, D1, Telegram sends,
// redirects, media URLs or persisted history. Accept one public URL per line.
import {createInterface} from 'node:readline';
import {pathToFileURL} from 'node:url';
import {handleCommand,officialLink,parseCommand,privacyNetwork} from '../src/privacy.js';
import {previewMetadataPath} from '../src/instagram-card.js';

export async function auditLink(raw,network=privacyNetwork) {
  const clean=officialLink(raw);
  if(!clean)return {result:'unsupported'};
  const calls=[],ctx={};let reply;
  const env={ALLOWED_CHAT_IDS:'-101',REQUEST_FETCH:async(url,init)=>{
    // The deployed resolver supplies exact validated destinations. Even
    // tests/injected clients cannot trigger more than the live request budget.
    if(calls.length>=3||!['GET','HEAD'].includes(init.method)||
      init.method==='GET'&&!previewMetadataPath(url))throw Error('audit bound');
    const event={method:init.method,host:new URL(url).hostname};
    const start=Date.now();calls.push(event);
    try {
      const response=await network(url,init);event.status=response.status;return response;
    } catch {event.status='unconfirmed';throw Error('network unavailable');}
    finally {event.headers_ms=Date.now()-start;}
  }};
  const msg={message_id:1,date:Math.floor(Date.now()/1000),chat:{id:-101,type:'supergroup'},
    from:{id:123,username:'audit'},text:raw};
  const command=parseCommand(msg,env);
  if(command?.name!=='automatic')return {result:'unsupported'};
  await handleCommand(command,msg,{finishUpdate:async()=>{},embedsEnabled:async()=>true,showAttribution:async()=>true},
    {send:async(_chat,text,options)=>{reply={text,options};}},env,ctx);
  return {cleaned:clean,preview:reply?.options?.link_preview_options?.url??null,
    result:ctx.previewCheck??ctx.deliveryState??(calls.some(c=>c.method==='GET')?'matching_metadata':'not_preflighted'),
    originalWouldBePreserved:!!ctx.deliveryState,requests:calls};
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href) {
  const input=createInterface({input:process.stdin,crlfDelay:Infinity});
  let count=0;
  for await (const line of input) {
    if(!line.trim())continue;
    if(++count>32){console.error('Audit limit: 32 public URLs per run');process.exitCode=2;break;}
    try {console.log(JSON.stringify(await auditLink(line.trim())));}
    catch {console.log(JSON.stringify({result:'audit_failed'}));}
  }
}
