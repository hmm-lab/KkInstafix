import {approvedChats,parseCommand,handleCommand,telegramOnly,privacyNetwork,matchesCompactReceipt,matchesPreviewUrl} from './privacy.js';
import {TelegramClient} from './telegram.js';
import {unseal} from './security.js';

// Fixed input only. Never accept a chat, post, sender or message ID from HTTP.
const fixtures=[
  {name:'Instagram',post:'https://www.instagram.com/reel/Dhh7nWQIiGi/',tracking:'?igsh=test',
    previews:['https://fxinstagram.com/reel/Dhh7nWQIiGi/','https://mbedfx.app/ig/reel/Dhh7nWQIiGi/']},
  {name:'Facebook',post:'https://www.facebook.com/share/r/1EhbtyNJnP/',tracking:'?mibextid=test',
    previews:['https://fb.embeds.now/reel/2727954357720978/']},
  {name:'TikTok',post:'https://vm.tiktok.com/ZGdX34HQg/',tracking:'?_t=test',
    previews:['https://tt.embeds.now/v/7708770474159033608.html']},
  // Audit the remaining rich platforms without posting their content to Telegram.
  {name:'Reddit',post:'https://redd.it/fcim8n',tracking:'?share_id=test',
    previews:['https://r.embeds.now/comments/fcim8n/'],metadataOnly:true},
  {name:'X',post:'https://x.com/i/web/status/2122864712539132270',tracking:'?ref_src=test',
    previews:['https://fxtwitter.com/i/status/2122864712539132270'],metadataOnly:true},
];

async function render(env,chat,me,manual,fixture,report) {
  const official=fixture.post;
  const expectedPreviews=manual?[official]:fixture.previews;
  const msg={message_id:1,date:Math.floor(Date.now()/1000),chat:{id:chat,type:'supergroup'},
    from:{id:me.id,is_bot:false,username:me.username},text:(manual?'/clean ':'')+official+fixture.tracking};
  // Run the deployed parser and reply builder without a real update, delivery
  // claim or permission to delete a source message. Never touch user settings.
  const store={finishUpdate:async()=>{},embedsEnabled:async()=>true,showAttribution:async()=>true};
  const command=parseCommand(msg,env,me.username);
  if(command?.name!==(manual?'clean':'automatic'))throw Error('parser');
  let reply;const ctx={};
  await handleCommand(command,msg,store,{send:async(target,text,options)=>{
    if(target!==chat||reply)throw Error('destination');
    reply={text,entities:options.entities,link_preview_options:options.link_preview_options};
  }},env,ctx);
  if(ctx.previewCheck) {
    if(report&&ctx.previewAccessDenied)report.warning='worker_access_denied';
    else {if(report)report.diagnostic=ctx.previewCheck;throw Error('metadata');}
  }
  const card=reply?.link_preview_options;
  if(!card||card.is_disabled!==false||!expectedPreviews.includes(card.url)||
      (!manual&&(!card.show_above_text||!card.prefer_large_media))) {
    if(report)report.diagnostic=ctx.deliveryState??'unexpected_card';throw Error('preview');
  }
  if(manual?reply.text!==official:!creditMatches(reply,me,official))throw Error('label');
  return reply;
}

function creditMatches(reply,me,official) {
  const [style,link]=reply.entities??[];
  return reply.text==='Shared by @'+me.username&&reply.entities?.length===2&&
    style?.type==='italic'&&style.offset===0&&style.length===reply.text.length&&
    link?.type==='text_link'&&link.url===official&&link.offset===10&&link.length===me.username.length+1;
}

// Only IDs returned by this pair's successful sends are eligible
// for cleanup. Never retry a send or guess a message ID on a timeout.
async function testMessages(tg,chat,me,clean,automatic,report) {
  const owned=new Set();
  async function send({text,...options},replyTo) {
    if(replyTo)options.reply_parameters={message_id:replyTo,allow_sending_without_reply:false};
    report.step=replyTo?'send-credit':'send-clean';
    const msg=await tg.send(chat,text,options);
    report.step=replyTo?'credit-sender':'clean-sender';
    if(msg.chat?.id!==chat||!msg.from?.is_bot||msg.from.id!==me.id||owned.has(msg.message_id))
      throw Error('unconfirmed sender');
    owned.add(msg.message_id);
    report.step=replyTo?'credit-text':'clean-text';
    if(msg.text!==text)throw Error('unconfirmed text');
    report.step=replyTo?'credit-disabled':'clean-disabled';
    if(msg.link_preview_options?.is_disabled)throw Error('disabled');
    return msg;
  }
  try {
    const source=await send(clean);
    const reply=await send(automatic,source.message_id);
    const parent=reply.reply_to_message;
    const card=reply.link_preview_options;
    // Record only fixed comparison results. Never return chat, user or message data.
    report.step='reply';
    report.parent=parent?.message_id===source.message_id&&parent.chat?.id===chat&&
      parent.from?.id===me.id&&parent.text===clean.text;
    report.credit=matchesCompactReceipt(reply,automatic);
    const expectedLink=automatic.entities.find(e=>e.type==='text_link');
    report.link=reply.entities?.some(e=>e.type==='text_link'&&e.url===expectedLink.url&&
      e.offset===expectedLink.offset&&e.length===expectedLink.length)===true;
    report.italics=reply.entities?.filter(e=>e.type==='italic').length??0;
    report.card=!!card;
    // Telegram can remove the trailing slash from these fixed preview URLs.
    // The clickable official destination must always match exactly.
    const expectedPreview=automatic.link_preview_options.url;
    report.preview=matchesPreviewUrl(card?.url,expectedPreview);
    report.above=card?.show_above_text===true;
    if(!report.parent||!report.credit||!report.preview||!report.above)throw Error('unconfirmed reply');
    report.step='cleanup';
  } finally {
    let removed=true;
    for(const message_id of [...owned].reverse()) {
      if(await tg.call('deleteMessage',{chat_id:chat,message_id},4000).catch(()=>false)!==true)removed=false;
    }
    report.confirmed=owned.size;
    report.cleaned=removed;
    if(!removed)throw Error('cleanup');
  }
}

export async function releaseTest(store,env,stamp,proof,budget) {
  const build=env.RELEASE_BUILD,drill=env.RELEASE_DRILL;
  const chats=approvedChats(env);
  if(!/^[a-f0-9]{40,64}$/.test(build??'')||!chats.length)return null;
  const ticket=await store.stmt('DELETE FROM release_checks WHERE nonce=? AND build=? AND ts BETWEEN ? AND ? RETURNING nonce',
    'verify-release:'+proof,build,stamp-299,stamp).first();
  if(!ticket)return null;
  const config=await store.stmt('SELECT token_cipher,bot_id,username FROM runtime_config WHERE id=1 AND activated=1').first();
  if(!config)throw Error('inactive');
  const tg=new TelegramClient(await unseal(config.token_cipher,env.CONFIG_KEY),budget.network(telegramOnly));
  const [me,info]=await Promise.all([tg.call('getMe'),tg.call('getWebhookInfo')]);
  if(!me.is_bot||!me.username||me.id!==config.bot_id||me.username!==config.username||
     info.url!==env.WEBHOOK_URL||(info.allowed_updates?.length&&!info.allowed_updates.includes('message')))
    throw Error('identity');
  const members=await Promise.all(chats.map(chat_id=>tg.call('getChatMember',{chat_id,user_id:me.id}).catch(()=>null)));
  const index=members.findIndex(m=>m?.status==='administrator'&&m.can_delete_messages===true);
  if(index<0)throw Error('permissions');
  const chat=chats[index];
  if(drill!==undefined) {
    if(!/^[a-f0-9]{32}$/.test(drill)||chats.length!==1||String(chat)!==String(env.RELEASE_CHAT_ID)||
       env.WEBHOOK_URL!=='https://kkinstafix-staging.legend-mysterio.workers.dev/webhook'||
       me.username.toLowerCase()!=='kkinstafixtest_bot')throw Error('test group');
    // A second operator request cannot repeat a drill, even after a timeout.
    const claimed=await store.stmt('INSERT OR IGNORE INTO release_checks VALUES(?,?,?) RETURNING nonce',
      'testing:'+drill,build,stamp).first();
    if(!claimed)throw Error('already tested');
    const report={},warnings=[];
    try {
      const net=budget.network(privacyNetwork);
      const testEnv={...env,REQUEST_FETCH:async(url,init)=>{
        const entry={method:init.method};
        (report.network??=[]).push(entry);
        try {const response=await net(url,init);entry.status=response.status;return response;}
        catch(error){entry.status='unconfirmed';throw error;}
      }};
      for(const fixture of fixtures) {
        for(const key of Object.keys(report))delete report[key];
        report.platform=fixture.name;
        report.step='render';
        const clean=await render(testEnv,chat,me,true,fixture,report);
        const automatic=await render(testEnv,chat,me,false,fixture,report);
        if(!fixture.metadataOnly)await testMessages(tg,chat,me,clean,automatic,report);
        if(report.warning)warnings.push({platform:fixture.name,reason:report.warning});

      }
    }
    catch(error) {
      if(Number.isInteger(error.code))report.telegramCode=error.code;
      return {ok:false,report};
    }
    // A Worker-level access denial is not proof of missing content. Do not retry
    // or switch services. The recipient can request its normal Telegram preview.
    // The managed release gate still requires the separate clean receipt, not
    // a conditional receipt. Verify denied cards independently before promotion.
    await store.stmt('INSERT INTO release_checks VALUES(?,?,?)',(warnings.length?'tested_with_warnings:':'tested:')+drill,build,Math.floor(Date.now()/1000)).run();
    return {ok:!warnings.length,build,mode:'staging',...(warnings.length?{warnings,telegramReceipts:true}:{})};
  }
  // Production remains read-only, including all fixed metadata and redirect fixtures.
  const [ig,fb,tt,reddit,x]=fixtures;
  const silentEnv={...env,REQUEST_FETCH:async url=>{
    const posts=new Map([[ig.previews[0],ig.post],[fb.previews[0],'https://www.facebook.com/reel/2727954357720978/'],
      [tt.previews[0],'https://www.tiktok.com/@gudsed/video/7708770474159033608'],
      [reddit.previews[0],reddit.post],[x.previews[0],x.post]]);
    if(posts.has(url))return new Response('<html><head><meta property="og:url" content="'+posts.get(url)+'">'+
      '<meta property="og:title" content="Public post"><meta property="og:video" content="https://example.com/video.mp4"></head></html>',
      {headers:{'Content-Type':'text/html'}});
    if(url===fb.post)return new Response(null,{status:302,headers:{Location:'https://www.facebook.com/reel/2727954357720978/'}});
    if(url===tt.post)return new Response(null,{status:301,headers:{Location:'https://www.tiktok.com/@gudsed/video/7708770474159033608'}});
    throw Error('destination');
  }};
  for(const fixture of fixtures) {
    await render(silentEnv,chat,me,true,fixture);
    await render(silentEnv,chat,me,false,fixture);
  }
  return {ok:true,build,mode:'silent'};
}
