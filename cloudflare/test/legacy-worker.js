// Offline regression fixture for v2.x. Never imported by the deployed entry point.
import {createWorker} from '../src/worker.js';
import {musicLink} from '../src/music.js';
import {quarantined} from '../src/provider-policy.js';
import {makePost,postView,syncEdit} from '../src/posts.js';
import {PROVIDERS} from '../src/config.js';
import {processText,fixedFor,duplicateDestination,urls,trim,senderLabel,escapeHTML as h} from '../src/links.js';
import {captureOriginal,hasProtectedLinks} from '../src/formatting.js';
import {runHealthChecks} from '../src/health.js';
import {messageLinks,messageSource,formatRepost} from '../src/messages.js';
import {DEFAULTS} from '../src/store.js';
import {Telegram,TelegramError,telegramFileIds,TELEGRAM_PHOTO_LIMIT} from '../src/telegram.js';
import {command,callback} from '../src/commands.js';
import {hash} from '../src/security.js';
import {canSaveMedia,preferSavedMedia,savedMediaCaption,serveSavedMedia} from '../src/saved-media.js';

const now=()=>Math.floor(Date.now()/1000);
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

export default createWorker({Telegram,inline,rewrite,callback,serveSavedMedia,runHealthChecks});
