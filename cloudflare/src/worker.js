import {InvocationBudget,BudgetedDB,BudgetError} from './budget.js';
import {JsonCache} from './cache.js';
import {musicLink} from './music.js';
import {quarantined} from './provider-policy.js';
import {VERSION} from './version.js';
import {makePost,postView,syncEdit} from './posts.js';
import {PROVIDERS,PROVIDER_REVISION} from './config.js';
import {processText,fixedFor,duplicateDestination,urls,trim,senderLabel,escapeHTML as h} from './links.js';
import {captureOriginal,hasProtectedLinks} from './formatting.js';
import {runHealthChecks} from './health.js';
import {messageLinks,messageSource,formatRepost} from './messages.js';
import {Store,DEFAULTS} from './store.js';
import {Telegram,TelegramError,telegramFileIds,TELEGRAM_PHOTO_LIMIT} from './telegram.js';
import {command,callback} from './commands.js';
import {readBounded,matchesSecret,hash,seal,unseal} from './security.js';
import {SETUP_HTML} from './setup.js';
import {canSaveMedia,preferSavedMedia,savedMediaCaption,serveSavedMedia} from './saved-media.js';

const headers={'Cache-Control':'no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff',
  'Content-Security-Policy':"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'"};
const json=(body,status=200,extra={})=>Response.json(body,{status,headers:{...headers,...extra}});
const now=()=>Math.floor(Date.now()/1000);
const build=env=>env.RELEASE_BUILD??'local';
const releaseNonce=/^[a-f0-9]{32}$/;
const configured=env=>/^[a-f0-9]{64}$/i.test(env.CONFIG_KEY??'') &&
  /^[a-f0-9]{64}$/.test(env.ADMIN_HASH??'') && /^[A-Za-z0-9_-]{1,256}$/.test(env.WEBHOOK_SECRET??'') &&
  /^-?\d+$/.test(String(env.RELEASE_CHAT_ID??'')) && /^https:\/\//.test(env.WEBHOOK_URL??'');
async function releaseCheck(msg,tg,store,env,ctx) {
  const [command,nonce,...extra]=(msg?.text??'').trim().split(/\s+/);
  if (command!=='/releasecheck' || !releaseNonce.test(nonce??'') || extra.length ||
      !msg?.from || msg.from.is_bot || String(msg.chat?.id)!==String(env.RELEASE_CHAT_ID)) return false;
  await tg.send(msg.chat.id,`KkInstafix release check ${nonce} · ${build(env)}`,{
    reply_parameters:{message_id:msg.message_id,allow_sending_without_reply:true}});
  ctx.sent=true;
  await store.stmt('INSERT OR IGNORE INTO release_checks VALUES(?,?,?)',nonce,build(env),now()).run();
  return true;
}
async function activate(request,env,store) {
  const existing=await store.stmt('SELECT activated FROM runtime_config WHERE id=1').first();
  if (existing?.activated) return json({error:'This bot is already activated. Setup is closed.'},409);
  let input;
  try {input=JSON.parse(new TextDecoder().decode(await readBounded(request.body,4096)));} catch {return json({error:'Invalid setup request.'},400);}
  if (!/^\d+:[A-Za-z0-9_-]{20,100}$/.test(input.token??'')) return json({error:'That does not look like a Telegram bot token.'},400);
  const tg=new Telegram(input.token,env.REQUEST_FETCH??fetch);
  let me;
  try {me=await tg.call('getMe');} catch {return json({error:'Telegram could not verify that token. Check it in @BotFather and try again.'},400);}
  if (!me.is_bot||!me.username) return json({error:'The token must belong to a Telegram bot.'},400);
  const cipher=await seal(input.token,env.CONFIG_KEY);
  // Reserve setup atomically. A failed connection keeps the encrypted token so
  // the private setup link can safely be retried; it never appears in logs.
  const reserved=await store.stmt(`INSERT INTO runtime_config VALUES(1,?,?,?,0)
    ON CONFLICT(id) DO UPDATE SET token_cipher=excluded.token_cipher,bot_id=excluded.bot_id,username=excluded.username
    WHERE runtime_config.activated=0 RETURNING id`,cipher,me.id,me.username).first();
  if(!reserved)return json({error:'Setup has already completed.'},409);
  try {
    await tg.call('setWebhook',{url:env.WEBHOOK_URL,secret_token:env.WEBHOOK_SECRET,drop_pending_updates:false,
      allowed_updates:['message','edited_message','channel_post','edited_channel_post','callback_query','inline_query'],max_connections:1});
    await store.stmt('UPDATE runtime_config SET activated=1 WHERE id=1').run();
    // Do not alter group membership or drop pending messages during migration.
    return json({ok:true,username:me.username});
  } catch {return json({error:'Token verified, but Telegram could not connect the webhook. Try activating again.'},502);}
}
async function inline(query,tg,store,ctx) {
  const source=query.query??'';
  if(!urls(source).length)return tg.call('answerInlineQuery',{inline_query_id:query.id,cache_time:1,is_personal:true,results:[{type:'article',id:'hint',title:'Paste a social link',input_message_content:{message_text:'Paste a link after the bot username.'}}]});
  const health=await store.health(),appearance=await store.appearance(query.from?.id??0);
  const result=await processText(source,DEFAULTS,{},{},tg.net,false,health,store.cache);
  if(result.tooMany)return tg.call('answerInlineQuery',{inline_query_id:query.id,cache_time:1,is_personal:true,results:[{type:'article',id:'limit',title:'Use up to 8 links per message',input_message_content:{message_text:'Use up to 8 links per inline message, then try again.',link_preview_options:{is_disabled:true}}}]});
  const first=result.links[0];
  const link=first?.url??urls(source)[0];
  // Inline mode keeps the entire query, not just its first URL.
  if(result.text.length>4096)return tg.call('answerInlineQuery',{inline_query_id:query.id,cache_time:1,is_personal:true,results:[{type:'article',id:'too-long',title:'Message is too long — shorten it first',input_message_content:{message_text:'This message exceeds Telegram’s limit. Shorten it and try again.',link_preview_options:{is_disabled:true}}}]});
  const previews=(result.allLinks??result.links).filter(candidate=>{try{return ['http:','https:'].includes(new URL(candidate.url).protocol);}catch{return false;}});
  if(!previews.length)previews.push({url:link,preview:link});
  await preferSavedMedia(previews[0],ctx,store,tg.net);
  // Defaults for every link come first; alternatives never discard the rest of the message.
  const alternatives=[];
  for(const candidate of previews){
    if(candidate.platform)for(const key of Object.keys(PROVIDERS[candidate.platform].options)){
      if(key===candidate.previewKey||Object.hasOwn(PROVIDERS[candidate.platform].noauth_embed??{},key)||quarantined(health[candidate.platform]?.[key]))continue;
      alternatives.push({...candidate,...fixedFor(trim(candidate.url)[0],candidate.platform,key),previewKey:key,savedMedia:undefined});
    }
    const music=musicLink(candidate.url);if(music)alternatives.push({...candidate,preview:music,previewKey:'music',music});
  }
  previews.push(...alternatives.slice(0,24-previews.length));
  return tg.call('answerInlineQuery',{inline_query_id:query.id,cache_time:10,is_personal:true,results:previews.map((candidate,index)=>({
    type:'article',id:index===0?'fixed':`fixed-${index}`,title:candidate.music?'Listen on your music service':`${candidate.platform??new URL(candidate.url).hostname} · ${candidate.savedMedia?'Saved copy':(candidate.previewKey??'original').toUpperCase()}`,description:candidate.url,
    input_message_content:{message_text:candidate.music?result.text.replace(/https?:\/\/[^\s<>]+/gi,token=>{const [url,tail]=trim(token);return url===trim(candidate.url)[0]?candidate.music+tail:token;}):result.text,link_preview_options:{is_disabled:false,url:(candidate.music?null:candidate.savedMedia?.url)??candidate.preview??candidate.url,show_above_text:true,prefer_large_media:appearance.preview_size!=='compact',prefer_small_media:appearance.preview_size==='compact'}},
  })).filter(article=>article.input_message_content.message_text.length<=4096)});
}
async function rewrite(msg,update,store,tg,ctx) {
  const chat=msg.chat.id,user=msg.from?.id??0,stamp=now(),text=messageSource(msg).trim();
  if(msg.from?.is_bot)return;
  const state=await store.settings(chat,user,{includeHealth:urls(text).length>0||/^\/(providers|preview|clean)(?:@|\s|$)/i.test(text)});
  if(state.muted) {await tg.remove(chat,msg.message_id);return;}
  if(msg.message_auto_delete_timer_changed&&Number.isSafeInteger(msg.message_auto_delete_timer_changed.message_auto_delete_time)) {
    await store.rememberRecovery(chat,msg.message_auto_delete_timer_changed.message_auto_delete_time,stamp);
    return;
  }
  if(text.startsWith('/')) {await command(msg,store,tg,state,ctx);return;}
  const settings=state.settings;
  if(!settings.enabled||state.optout||(settings.ignore_forwards&&msg.forward_origin))return;
  if(update.edited_message||update.edited_channel_post) {
    const previous=await store.sourcePost(chat,msg.message_id);
    if(previous){await syncEdit(msg,previous,store,tg,state,ctx);return;}
  }
  if(!urls(text).length) {
    if(settings.text_spam&&text.length>=4 && !await store.claimRecent('text',chat,text.toLowerCase(),settings.dedup_window,stamp)) await tg.remove(chat,msg.message_id);
    if(msg.sticker||msg.animation) {
      const id=msg.sticker?.file_unique_id??msg.animation?.file_unique_id;
      if(id&&!await store.claimRecent('media',chat,id,settings.dedup_window,stamp))await tg.remove(chat,msg.message_id);
    }
    return;
  }
  const reservations=[];
  let sent=false;
  let finishProgress,unconfirmedCopy;
  let rateClaimed=false;
  let preparing=false;
  const startProgress=()=>tg.previewProgress(chat,msg.message_thread_id,msg.message_id);
  try {
    const raw=msg.text??msg.caption??'';
    const entities=msg.text!==undefined?msg.entities:msg.caption_entities;
    const shortMedia=/^https?:\/\/(?:(?:vm|vt)\.tiktok\.com\/|(?:www\.)?tiktok\.com\/t\/|(?:www\.)?instagram\.com\/share\/|(?:www\.)?reddit\.com\/r\/[^/\s]+\/s\/)[^\s]+$/i;
    if(ctx.media&&shortMedia.test(text)&&!hasProtectedLinks(raw,entities,messageLinks(raw,entities)))finishProgress=startProgress();
    const result=await processText(text,settings,state.choices,state.overrides,tg.net,false,state.health,store.cache);
    if(result.tooMany||!result.links.length)return;
    rateClaimed=await store.rate(chat,user,update.update_id,settings.rate_limit,settings.rate_window,stamp);
    if(!rateClaimed) {
      if(await store.claimRecent('ratewarn',chat,String(user),settings.rate_window,stamp)) await tg.send(chat,'⏱ Slow down — link rate limit reached.');
      return;
    }
    const keys=await Promise.all(result.links.map(link=>hash(duplicateDestination(link))));
    const claimed=await store.claimLinks(chat,keys,settings.dedup_window,stamp);
    for(const [index,link] of result.links.entries()) {
      if(claimed[index])reservations.push({...link,eventKey:keys[index]});
    }
    if(!reservations.length)return;
    preparing=true;
    const first=result.links[0],label=settings.attribution===0?'':senderLabel(msg.from,settings.sender_mode);
    let {html,plain,fallback,protectedLinks}=formatRepost({text:msg.text??msg.caption??'',
      entities:msg.text!==undefined?msg.entities:msg.caption_entities,
      plainText:result.text,links:result.links,label});
    const post=await makePost(msg,result,label,null,settings);
    const selected=post.links[post.preview_index];
    if(!protectedLinks) {
      if(ctx.media&&canSaveMedia(selected))finishProgress??=startProgress();
      await preferSavedMedia(selected,ctx,store,tg.net,{save:true,fallback:settings.provider_fallback!==0,health:state.health});
    }
    // A companion reply preserves the full original when expansion exceeds
    // Telegram's limit. Very long URLs use short clickable labels instead.
    const companion=plain.length>4096;
    if(companion) {
      fallback=undefined;
      // A long spoiler must never be exposed in a plain companion reply.
      if(protectedLinks) {
        if(await store.claimRecent('formatwarn',chat,String(user),60,stamp)) {
          await tg.send(chat,'This formatted message is too long to replace safely. Your original message was kept.',
            {link_preview_options:{is_disabled:true},message_thread_id:msg.message_thread_id,
              reply_parameters:{message_id:msg.message_id,allow_sending_without_reply:true}});
          ctx.sent=true;
        }
        return;
      }
      plain=result.links.map(link=>link.url).join('\n');
      if(plain.length>4096) {
        html=result.links.map((link,i)=>`<a href="${h(trim(link.url)[0])}">Open fixed link ${i+1}</a>`).join('\n');
        plain='The rewritten link is too long for Telegram. Your original message was kept; try a shorter link.';
      } else html=h(plain);
    }
    const replyId=companion||msg.caption||update.edited_message||update.edited_channel_post?msg.message_id:msg.reply_to_message?.message_id;
    const delivery={message_thread_id:msg.message_thread_id,reply_parameters:replyId?{message_id:replyId,allow_sending_without_reply:true}:undefined};
    await store.finishUpdate(update.update_id,'sending',stamp);
    const saved=selected?.savedMedia;
    const standalone=typeof update.message?.text==='string'&&post.links.length===1&&!protectedLinks&&!companion;
    const captionLength=(fallback?.text??plain).length;
    let attachment;
    if(standalone&&saved) {
      if(!saved.album&&saved.type.startsWith('image/')&&saved.size>TELEGRAM_PHOTO_LIMIT) {
        selected.mediaStatus='photo_size';
      } else if(captionLength<=1024) {
        const ids=await store.telegramMediaIds(saved.key,saved.expires).catch(()=>null);
        try {
          attachment=await tg.sendSavedMedia(chat,saved,savedMediaCaption(saved,html,captionLength),delivery,
            key=>ctx.media.bucket.get(key),ids);
        } catch(error) {
          if(error instanceof TelegramError&&error.code===0) {
            unconfirmedCopy=saved;
            ctx.mediaFailure=error.timedOut?'media_timeout':'media_unconfirmed';
          }
          throw error;
        }
        if(ids&&!attachment.reused)await store.forgetTelegramMedia(saved.key,saved.expires).catch(()=>{});
        if(!attachment.messages)selected.mediaStatus='telegram';
      } else selected.mediaStatus='caption';
    }
    const native=attachment?.messages;
    if(native)post.nativeIds=Array.isArray(native)?native.map(item=>item.message_id):[native.message_id];
    let delivered=Array.isArray(native)?native[0]:native;
    if(!delivered) {
      const view=await postView(post,{html,plain,fallback,protectedLinks});
      const buttons=companion?view.keyboard.inline_keyboard.map(row=>row.filter(button=>button.url)).filter(row=>row.length):
        view.keyboard.inline_keyboard;
      const keyboard=buttons.length?{inline_keyboard:buttons}:undefined;
      delivered=await tg.deliver(chat,view.html,view.plain,{...delivery,link_preview_options:view.preview,
        reply_markup:keyboard,fallback_message:view.fallback});
    }
    sent=true;ctx.sent=true;
    // Persist recoverable content before deletion; storage errors keep originals.
    await store.record(chat,delivered.message_id,first.raw??first.original,label,
      reservations.map(r=>r.platform).filter(Boolean),user,stamp,
      {original:captureOriginal(msg),platform:first.platform,provider:first.previewKey??first.key,post:companion?null:post,
        source_id:msg.message_id,albumIds:Array.isArray(native)?native.slice(1).map(item=>item.message_id):[]});
    if(update.message?.text&&!companion) await tg.remove(chat,msg.message_id);
    if(native&&!attachment.reused) {
      const ids=telegramFileIds(native);
      if(ids.length===(saved.album?.length??1)&&ids.every(id=>typeof id==='string'&&id&&id.length<=512)) {
        await store.rememberTelegramMedia(saved.key,saved.expires,ids).catch(()=>{});
      }
    }
    if(ctx.media&&chat<0&&!state.recoveryOverride&&state.recoveryCheckedUntil<=stamp) {
      try {
        if(await store.claimRecoveryCheck(chat,stamp)) {
          const info=await tg.call('getChat',{chat_id:chat},2500);
          if(info?.id===chat)await store.rememberRecovery(chat,info.message_auto_delete_time??0,stamp);
        }
      } catch {/* Recovery stays available under the last known chat policy. */}
    }
  } finally {
    await finishProgress?.(sent||!preparing,unconfirmedCopy);
    if(!sent&&rateClaimed) {
      if(reservations.length)await store.db.batch(reservations.map(r=>store.stmt(
        "DELETE FROM recent_events WHERE kind='fix' AND chat_id=? AND event_key=? AND ts=?",chat,r.eventKey,stamp)));
      await store.stmt('DELETE FROM rate_events WHERE chat_id=? AND user_id=? AND event_id=?',chat,user,update.update_id).run();
    }
  }
}
const worker = {
  async fetch(request,env,inspectedUpdate) {
    const url=new URL(request.url),store=new Store(env.DB,new JsonCache(caches.default,undefined,undefined,env.INVOCATION_BUDGET));
    if(request.method==='POST'&&url.pathname==='/setup') {
      if(!configured(env))return json({error:'Worker bindings are incomplete.'},503);
      try{return await activate(request,env,store);}catch{console.error(JSON.stringify({event:'setup_error'}));return json({error:'Setup could not complete. Try again.'},500);}
    }
    if(request.method==='POST'&&url.pathname==='/admin/check-providers') {
      return json(await runHealthChecks(store,{stamp:now(),net:env.REQUEST_FETCH??fetch,batchSize:2}));
    }
    if(request.method==='POST'&&url.pathname==='/admin/status') {
      if(!configured(env))return json({error:'Worker bindings are incomplete.'},503);
      const nonce=url.searchParams.get('release_check');
      if(nonce!==null){
        if(!releaseNonce.test(nonce))return json({error:'Invalid release check.'},400);
        const receipt=await store.stmt('SELECT build FROM release_checks WHERE nonce=? AND ts>?',nonce,now()-3600).first();
        return json({build:build(env),confirmed:receipt?.build===build(env)});
      }
      const config=await store.stmt('SELECT * FROM runtime_config WHERE id=1').first();
      if(!config?.activated)return json({active:false});
      try {
        const tg=new Telegram(await unseal(config.token_cipher,env.CONFIG_KEY),env.REQUEST_FETCH??fetch);
        const [info,me]=await Promise.all([tg.call('getWebhookInfo'),tg.call('getMe')]);
        const health=await store.health();
        const healthRows=Object.values(health).flatMap(p=>Object.values(p));
        return json({active:true,version:VERSION,build:build(env),bindings_ready:true,free_tier:env.INVOCATION_BUDGET?.snapshot(),provider_health:{checked:healthRows.length,temporarily_skipped:healthRows.filter(r=>r.cooldown_until>now()).length,last_check:Math.max(0,...healthRows.map(r=>r.checked_at))},bot:{id:me.id,username:me.username,can_read_all_group_messages:me.can_read_all_group_messages,
          supports_inline_queries:me.supports_inline_queries},webhook:{
          url:(info.url??'').replace(/\d+:[A-Za-z0-9_-]+/g,'[redacted]'),pending_update_count:info.pending_update_count,
          last_error_date:info.last_error_date,last_error_message:info.last_error_message,
          max_connections:info.max_connections,allowed_updates:info.allowed_updates},expected_webhook:env.WEBHOOK_URL});
      } catch(error) {return json({error:'Telegram status unavailable',code:error.code??null},502);}
    }
    if(url.pathname!=='/webhook'||request.method!=='POST')return json({error:'Not found'},404);
    const config=await store.stmt('SELECT * FROM runtime_config WHERE id=1').first();
    if(!config?.activated)return json({error:'Bot not activated'},503);
    let update = inspectedUpdate;
    if (!update) {
      try { update = JSON.parse(new TextDecoder().decode(await readBounded(request.body))); }
      catch { return json({error:'Invalid update'},400); }
    }
    if(!Number.isSafeInteger(update?.update_id))return json({error:'Missing update ID'},400);
    const plain=update.message;
    const quiet=plain?.chat?.id&&plain.from?.id&&typeof plain.text==='string'&&!plain.entities?.length&&
      !plain.text.trimStart().startsWith('/')&&!plain.message_auto_delete_timer_changed&&!plain.sticker&&!plain.animation&&!urls(plain.text).length;
    const claim=await store.claimUpdate(update.update_id,now(),quiet?plain:null);
    if(claim==='quiet')return json({ok:true});
    if(claim==='busy')return json({error:'Update is still processing'},503,{'Retry-After':'5'});
    if(claim==='duplicate')return json({ok:true,duplicate:true});
    const ctx={sent:false,updateId:update.update_id,operation_id:'update:'+update.update_id,budget:env.INVOCATION_BUDGET};
    if(env.MEDIA_BUCKET&&env.CONFIG_KEY&&env.WEBHOOK_URL)ctx.media={bucket:env.MEDIA_BUCKET,secret:env.CONFIG_KEY,origin:env.WEBHOOK_URL};
    if (releaseNonce.test(env.RELEASE_DRILL??'') && String(update.message?.chat?.id)===String(env.RELEASE_CHAT_ID)) {
      ctx.releaseDrill={id:env.RELEASE_DRILL,build:build(env)};
    }
    try {
      const tg=new Telegram(await unseal(config.token_cipher,env.CONFIG_KEY),env.REQUEST_FETCH??fetch);
      tg.username=config.username;
      if(update.message&&await releaseCheck(update.message,tg,store,env,ctx)) {
        await store.finishUpdate(update.update_id,'done',now());
        return json({ok:true});
      }
      if(update.inline_query)await inline(update.inline_query,tg,store,ctx);
      else if(update.callback_query)await callback(update.callback_query,store,tg,ctx);
      else {
        const msg=update.message??update.edited_message??update.channel_post??update.edited_channel_post;
        if(msg?.chat)await rewrite(msg,update,store,tg,ctx);
      }
      await store.finishUpdate(update.update_id,'done',now());
      return json({ok:true});
    } catch(error) {
      const code=error instanceof TelegramError?error.code:null;
      console.error(JSON.stringify({event:'update_failed',update_id:update.update_id,telegram_code:code,delivered:ctx.sent}));
      if(ctx.sent||[0,400,403].includes(code)) {
        // A transport timeout has an ambiguous outcome: leave the original and
        // acknowledge to avoid duplicate sends. Users can retry with a new post.
        await store.finishUpdate(update.update_id,ctx.sent?'delivered':(ctx.mediaFailure??'rejected'),now());
        return json({ok:true});
      }
      await store.stmt('DELETE FROM deliveries WHERE update_id=?',update.update_id).run();
      return json({error:'Temporarily unavailable'},503,code===429?{'Retry-After':String(error.retryAfter??30)}:{});
    }
  },
  async scheduled(_event,env) {
    const store=new Store(env.DB,new JsonCache(caches.default,undefined,undefined,env.INVOCATION_BUDGET));
    const stamp=now();
    await store.cleanup(stamp);
    const {checked}=await runHealthChecks(store,{stamp,net:env.REQUEST_FETCH??fetch,batchSize:2});
    if (checked && releaseNonce.test(env.RELEASE_DRILL??'')) {
      await store.stmt('INSERT OR REPLACE INTO release_checks VALUES(?,?,?)','cron:'+env.RELEASE_DRILL,build(env),stamp).run();
    }
  },
};

export default {
  async fetch(request,env) {
    const {pathname} = new URL(request.url);
    if(pathname.startsWith('/saved/'))return serveSavedMedia(request,env);
    if(request.method==='GET'&&pathname==='/setup')return new Response(SETUP_HTML,{headers:{...headers,'Content-Type':'text/html;charset=utf-8'}});
    if(request.method==='GET'&&['/','/health'].includes(pathname))return json({
      service:'KkInstafix',version:VERSION,build:build(env),hosting:'Cloudflare Workers + D1',providers_updated:PROVIDER_REVISION,
      provider_options:Object.values(PROVIDERS).reduce((total,platform)=>total+Object.keys(platform.options).length,0),
      ...(env.MEDIA_BUCKET?{saved_media:true}:{})});
    const protectedRequest = request.method === 'POST';
    if (protectedRequest) {
      if (pathname === '/webhook') {
        const token = request.headers.get('X-Telegram-Bot-Api-Secret-Token');
        if (!token || !env.WEBHOOK_SECRET || !await matchesSecret(token, await hash(env.WEBHOOK_SECRET))) {
          return json({error:'Forbidden'},403);
        }
      } else if (['/setup', '/admin/status', '/admin/check-providers'].includes(pathname)) {
        const token = /^Bearer ([^\s]+)$/i.exec(request.headers.get('Authorization')??'')?.[1];
        const secret = pathname==='/setup'?env.SETUP_HASH:env.ADMIN_HASH;
        if (!token || !secret || !await matchesSecret(token, secret)) {
          return json({error: pathname === '/setup' ? 'Invalid private setup link.' : 'Forbidden'},403);
        }
      } else {
        return json({error:'Not found'},404);
      }
    }
    const budget = new InvocationBudget();
    const db = new BudgetedDB(env.DB, budget);
    let inspectedUpdate;
    if (protectedRequest && !await budget.admit(env.DB)) {
      budget.paused = true;
      const prior = budget.prior;
      const limits = budget.limits;
      if (pathname === '/webhook' && (prior.requests ?? 0) < limits.dailyRequests + 100 &&
          (prior.rows_read ?? 0) < limits.maintenanceRead && (prior.rows_written ?? 0) < limits.maintenanceWrite) {
        try {
          const update = JSON.parse(new TextDecoder().decode(await readBounded(request.body, 8192)));
          if (/^\/(status|config)(?:@[A-Za-z0-9_]+)?\s*$/i.test(update?.message?.text ?? '')) inspectedUpdate = update;
        } catch {}
      }
      if (!inspectedUpdate && pathname !== '/admin/status') {
        const reason='Bot free-tier safety allowance reached; originals are left unchanged until the next UTC day.';
        return pathname==='/webhook'?json({ok:true,paused:true,reason}):json({error:reason,paused:true},503);
      }
    }
    try {
      return await worker.fetch(request, {
        ...env, DB: db, INVOCATION_BUDGET: budget, REQUEST_FETCH: budget.network(fetch),
      }, inspectedUpdate);
    }
    catch(error){if(error instanceof BudgetError)return json({error:'Free-tier request budget reached. Original messages are preserved.'},503,{'Retry-After':'60'});throw error;}
    finally {if(protectedRequest)try{await budget.persist(env.DB);}catch{console.error(JSON.stringify({event:'usage_accounting_unavailable'}));}}
  },
  async scheduled(event,env) {
    const budget=new InvocationBudget();if(!await budget.admit(env.DB,true))return;
    const db=new BudgetedDB(env.DB,budget);
    try {
      // Cleanup bounds each table at 250 deletes, including tables with several indexes.
      if(!await db.reserveWrites(12000,budget.limits.maintenanceWrite))return;
      await worker.scheduled(event,{...env,DB:db,INVOCATION_BUDGET:budget,REQUEST_FETCH:budget.network(fetch)});
    } finally {await budget.persist(env.DB);}
  },
};
