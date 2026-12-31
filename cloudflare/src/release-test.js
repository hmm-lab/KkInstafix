import {approvedChats,parseCommand,handleCommand,telegramOnly,matchesCompactReceipt} from './privacy.js';
import {TelegramClient} from './telegram.js';
import {unseal} from './security.js';

// Fixed input only. Never accept a chat, post, sender or message ID from HTTP.
const post='https://www.instagram.com/reel/Dgp27zQpqFh/';
const preview='https://fxinstagram.com/reel/Dgp27zQpqFh/';

async function render(env,chat,me,manual) {
  const msg={message_id:1,date:Math.floor(Date.now()/1000),chat:{id:chat,type:'supergroup'},
    from:{id:me.id,is_bot:false,username:me.username},text:(manual?'/clean ':'')+post+'?igsh=test'};
  // Run the deployed parser and reply builder without a real update, delivery
  // claim or permission to delete a source message. Never touch user settings.
  const store={finishUpdate:async()=>{},embedsEnabled:async()=>true,showAttribution:async()=>true};
  const command=parseCommand(msg,env,me.username);
  if(command?.name!==(manual?'clean':'automatic'))throw Error('parser');
  let reply;
  await handleCommand(command,msg,store,{send:async(target,text,options)=>{
    if(target!==chat||reply)throw Error('destination');
    reply={text,entities:options.entities,link_preview_options:options.link_preview_options};
  }},env,{});
  const card=reply?.link_preview_options;
  if(!card||card.is_disabled!==false||card.url!==(manual?post:preview)||
      (!manual&&(!card.show_above_text||!card.prefer_large_media)))throw Error('preview');
  if(manual?reply.text!==post:!creditMatches(reply,me))throw Error('label');
  return reply;
}

function creditMatches(reply,me) {
  const [style,link]=reply.entities??[];
  return reply.text==='Shared by @'+me.username&&reply.entities?.length===2&&
    style?.type==='italic'&&style.offset===0&&style.length===reply.text.length&&
    link?.type==='text_link'&&link.url===post&&link.offset===10&&link.length===me.username.length+1;
}

// Only IDs returned by this invocation's two successful sends are eligible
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
      parent.from?.id===me.id&&parent.text===post;
    report.credit=matchesCompactReceipt(reply,automatic);
    report.link=reply.entities?.some(e=>e.type==='text_link'&&e.url===post&&
      e.offset===10&&e.length===me.username.length+1)===true;
    report.italics=reply.entities?.filter(e=>e.type==='italic').length??0;
    report.card=!!card;
    // The requested URL was checked before sending. Telegram can omit it
    // in the receipt. An unexpected explicit destination still fails.
    report.echoed=!!card?.url;
    report.native=card?.url===post;
    report.preview=!!card&&(!card.url||card.url===preview);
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
  const clean=await render(env,chat,me,true);
  const automatic=await render(env,chat,me,false);
  if(drill!==undefined) {
    if(!/^[a-f0-9]{32}$/.test(drill)||chats.length!==1||String(chat)!==String(env.RELEASE_CHAT_ID)||
       env.WEBHOOK_URL!=='https://kkinstafix-staging.legend-mysterio.workers.dev/webhook'||
       me.username.toLowerCase()!=='kkinstafixtest_bot')throw Error('test group');
    // A second operator request cannot repeat a drill, even after a timeout.
    const claimed=await store.stmt('INSERT OR IGNORE INTO release_checks VALUES(?,?,?) RETURNING nonce',
      'testing:'+drill,build,stamp).first();
    if(!claimed)throw Error('already tested');
    const report={};
    try {await testMessages(tg,chat,me,clean,automatic,report);}
    catch(error) {
      if(Number.isInteger(error.code))report.telegramCode=error.code;
      return {ok:false,report};
    }
    await store.stmt('INSERT INTO release_checks VALUES(?,?,?)','tested:'+drill,build,Math.floor(Date.now()/1000)).run();
    return {ok:true,build,mode:'staging'};
  }
  return {ok:true,build,mode:'silent'};
}
