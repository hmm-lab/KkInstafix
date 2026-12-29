import {expectsVideo,probeURL} from './health.js';
import {PROVIDERS} from './config.js';
import {captureOriginal,entityHTML,hasProtectedLinks} from './formatting.js';
import {browserDestination,fixedFor,processText,senderLabel,trim,stripTracking} from './links.js';
import {formatRepost,messageSource,messageLinks,linkIdentity} from './messages.js';
import {eligibleAlternatives,quarantined} from './provider-policy.js';
import {hash} from './security.js';
import {alternateTikTok,mediaStatusText,preferSavedMedia,savedMediaCaption} from './saved-media.js';
import {telegramFileIds} from './telegram.js';

const stamp=()=>Math.floor(Date.now()/1000);
const backend=(p,k)=>PROVIDERS[p]?.noauth_embed?.[k]??k;
const identity=l=>l.platform+':'+linkIdentity(l.url,l.platform);
export async function makePost(msg,result,label,previous=null,appearance={}) {
  const revision=(await hash(JSON.stringify(captureOriginal(msg)))).slice(0,12);
  const links = (result.allLinks ?? result.links).filter(link => {
    try { return ['https:', 'http:'].includes(new URL(link.url).protocol); }
    catch { return false; }
  }).map(link => {
    const url = trim(link.url)[0];
    const saved = previous?.links?.find(old => old.platform === link.platform && old.url === url);
    const aliases = PROVIDERS[link.platform]?.noauth_embed ?? {};
    return {
      ...link, url,
      browserKey: Object.hasOwn(aliases, link.key) ? link.key : saved?.browserKey,
      repairAfter: saved?.previewKey === link.previewKey ? saved?.repairAfter : undefined,
      videoExpected: saved?.videoExpected,
      ...(saved?.mediaStatus==='protected'?{mediaStatus:'protected'}:{}),
    };
  });
  const tried={};
  for(const l of links)if(l.platform) {
    const key=identity(l),seen=previous?.tried?.[key]??[];
    tried[key]=[...new Set([...seen,l.previewKey??backend(l.platform,l.key)])];
  }
  const old=previous?.links?.[previous.preview_index??0];
  const selected=old?links.findIndex(l=>l.platform===old.platform&&l.url===old.url):-1;
  return {original:captureOriginal(msg),links,label,preview_size:appearance.preview_size??previous?.preview_size??'large',preview_index:selected>=0?selected:Math.max(0,links.findIndex(l=>l.original===result.links[0]?.original)),tried,revision,edit_date:msg.edit_date??0};
}
export async function postView(post,existingRender=null) {
  const original=post.original,text=original.text??original.caption??'',entities=original.entities??original.caption_entities??[];
  if(!post.links.length)return {html:entityHTML(text||'The original message is now empty.',entities),fallback:{text:text||'The original message is now empty.',entities},preview:{is_disabled:true},keyboard:{inline_keyboard:[]}};
  const selected=post.links[post.preview_index??0]??post.links[0];
  const saved=selected.savedMedia?.expires>stamp()?selected.savedMedia:null;
  const rendered=existingRender??formatRepost({text,entities,plainText:text,links:post.links,selected,label:post.label});
  const keyboard={inline_keyboard:[]};
  const disabled=rendered.protectedLinks||selected.mediaStatus==='protected';
  if(selected.mediaStatus==='protected') {
    const notice=mediaStatusText('protected');
    if(rendered.fallback?.text.length+notice.length+2<=4096) {
      rendered.html+='\n\n<i>'+notice+'</i>';
      rendered.plain+='\n\n'+notice;
      rendered.fallback={...rendered.fallback,text:rendered.fallback.text+'\n\n'+notice};
    }
  }
  if(!disabled) {
    if(saved)keyboard.inline_keyboard.push([{text:'Open saved copy',url:saved.url}]);
    const status=mediaStatusText(selected.mediaStatus);
    if(status&&rendered.fallback?.text.length+status.length+2<=4096) {
      rendered.html+='\n\n<i>'+status+'</i>';
      rendered.plain+='\n\n'+status;
      rendered.fallback={...rendered.fallback,text:rendered.fallback.text+'\n\n'+status};
    }
    const retrySaved=saved?.type==='video/mp4'&&selected.mediaStatus==='telegram';
    if(retrySaved||(!saved&&status&&(selected.videoExpected||expectsVideo(selected.platform,selected.url)))) {
      keyboard.inline_keyboard.push([{text:'Retry video',callback_data:'a:media'}]);
    }
    if(post.links.length>1) {
      for(let i=0;i<post.links.length;i+=2)keyboard.inline_keyboard.push(post.links.slice(i,i+2).map((link,j)=>({
        text:`${i+j===post.preview_index?'✓ ':''}${i+j+1} · ${link.platform??new URL(link.url).hostname}`,
        callback_data:`p:${i+j}:${post.revision}`,
      })));
    }
    const config=PROVIDERS[selected.platform];
    if(config&&Object.keys(config.options).length>1) {
      const keys=Object.keys(config.options),idx=keys.indexOf(selected.key);
      const backends=keys.filter(k=>!Object.hasOwn(config.noauth_embed??{},k));
      const active=selected.previewKey??backend(selected.platform,selected.key);
      const position=backends.indexOf(active);
      const label=position>=0?`${active==='native'?'Native':active.toUpperCase()} · ${position+1}/${backends.length}`:
        active==='original'?'Original':'Provider retired';
      keyboard.inline_keyboard.push([{text:`↻ Retry · ${saved?'Saved copy':label}`,callback_data:`e:${selected.platform}:${(idx+1)%keys.length}:${(await hash(linkIdentity(selected.url,selected.platform))).slice(0,12)}`}]);
    }
    const alternative=alternateTikTok(selected);
    if(alternative)keyboard.inline_keyboard.push([{text:'Open alternate TikTok',url:alternative}]);
  }
  return {...rendered,preview:disabled?{is_disabled:true}:{is_disabled:false,url:saved?.url??selected.preview??selected.url,prefer_large_media:post.preview_size!=='compact',prefer_small_media:post.preview_size==='compact',show_above_text:true},keyboard};
}
export async function editPost(tg,chat,id,view) {
  const base={chat_id:chat,message_id:id,link_preview_options:view.preview,reply_markup:view.keyboard};
  try {await tg.call('editMessageText',{...base,text:view.html,parse_mode:'HTML'});}
  catch(error) {
    if(/not modified/i.test(error.message))return;
    if(error.code!==400||!view.fallback)throw error;
    // Preserve entities (especially spoilers) if HTML fails. Never send a new post.
    try {await tg.call('editMessageText',{...base,...view.fallback});}
    catch(second){if(!/not modified/i.test(second.message))throw second;}
  }
}
// Reapply current cleanup policy to persisted links without changing undo data.
export function sanitisePost(post) {
  let changed=false;
  for(const link of post.links) {
    const oldKey=link.platform?link.platform+':'+linkIdentity(link.url,link.platform,false):null;
    const url=browserDestination(link.url,link.platform),preview=link.preview?stripTracking(link.preview,link.platform):link.preview;
    changed ||= url!==link.url||preview!==link.preview;
    link.url=url;link.preview=preview;
    if(oldKey&&oldKey!==identity(link)) {
      post.tried[identity(link)]=[...new Set([...(post.tried[identity(link)]??[]),...(post.tried[oldKey]??[])])];
      delete post.tried[oldKey];
    }
  }
  return changed;
}
async function answerAction(query,tg,text) {
  try {
    if(query.id)await tg.call('answerCallbackQuery',{callback_query_id:query.id,text});
    else await tg.send(query.message.chat.id,text,{reply_parameters:{message_id:query.command_id,allow_sending_without_reply:true},message_thread_id:query.message.message_thread_id});
  }catch{console.warn(JSON.stringify({event:'preview_notice_unavailable'}));}
}
export async function applyOperation(op,store,tg,ctx={}) {
  if(op.state==='done'){ctx.sent=true;return JSON.parse(op.desired_json);}
  const post=JSON.parse(op.desired_json);
  try {
    if(post.nativeAction==='remove') {
      for(const message_id of post.nativeIds) {
        try {await tg.call('deleteMessage',{chat_id:op.chat_id,message_id});}
        catch(error) {if(!/message to delete not found/i.test(error.message))throw error;}
      }
    } else if(post.nativeAction==='caption') {
      const {html,fallback}=await postView(post);
      const saved=post.links[post.preview_index]?.savedMedia;
      try {await tg.call('editMessageCaption',{chat_id:op.chat_id,message_id:op.bot_msg_id,
        caption:savedMediaCaption(saved,html,fallback.text.length),parse_mode:'HTML'});}
      catch(error) {if(!/not modified/i.test(error.message))throw error;}
    } else if(post.nativeAction==='upgrade'&&ctx.media) {
      const saved=post.links[post.preview_index].savedMedia;
      const {html,fallback}=await postView(post);
      const ids=await store.telegramMediaIds(saved.key,saved.expires).catch(()=>null);
      const result=await tg.sendSavedMedia(op.chat_id,saved,savedMediaCaption(saved,html,fallback.text.length),
        {},key=>ctx.media.bucket.get(key),ids,op.bot_msg_id);
      if(ids&&!result.reused)await store.forgetTelegramMedia(saved.key,saved.expires).catch(()=>{});
      delete post.nativeAction;
      if(result.messages) {
        post.nativeIds=[op.bot_msg_id];
        const [id]=telegramFileIds(result.messages);
        if(!result.reused&&typeof id==='string'&&id&&id.length<=512)
          await store.rememberTelegramMedia(saved.key,saved.expires,[id]).catch(()=>{});
      } else {
        post.links[post.preview_index].mediaStatus='telegram';
        await editPost(tg,op.chat_id,op.bot_msg_id,await postView(post));
      }
      op={...op,desired_json:JSON.stringify(post)};
    } else {
      await editPost(tg,op.chat_id,op.bot_msg_id,await postView(post));
    }
  }
  catch(error) {
    if([400,403].includes(error.code))await store.failOperation(op.operation_id);
    // Edits are idempotent: safely replay the frozen desired state after an ambiguous timeout.
    if(error.code===0)throw new Error('Preview edit outcome needs reconciliation');
    throw error;
  }
  await store.commitOperation(op);ctx.sent=true;
  return post;
}
export async function postCallback(query,store,tg,ctx={}) {
  if(!/^[epra]:/.test(query.data??''))return false;
  const msg=query.message,chat=msg?.chat?.id;
  if(!chat)return false;
  const row=await store.post(chat,msg.message_id);
  if(!row)return false;
  const answer=text=>answerAction(query,tg,text),opid=query.id?'callback:'+query.id:ctx.operation_id;
  if(!opid)throw new Error('Missing preview operation identity');
  const existing=await store.operation(opid);
  if(!existing&&!await store.tapAllowed(chat,msg.message_id)){await answer('Preview just updated. Wait a moment before trying again.');return true;}
  if(!await store.lockPost(chat,msg.message_id,stamp())){
    if(existing?.state==='pending')throw new Error('Preview recovery is busy');
    await answer('Another update is in progress. Try again shortly.');return true;
  }
  try {
    if(existing?.state==='failed'){await answer('Telegram could not update this preview. Try again or send the link again.');return true;}
    if(existing) {
      const recovered=await applyOperation(existing,store,tg,ctx);
      await answer(`Provider: ${recovered.links[recovered.preview_index]?.previewKey??'original'}`);return true;
    }
    const pending=await store.pendingOperation(chat,msg.message_id);
    if(pending){await applyOperation(pending,store,tg,ctx);await answer('Previous preview update recovered. Tap again to continue.');return true;}
    const fresh=await store.post(chat,msg.message_id);
    if(!fresh){await answer('These controls have expired. Send the link again.');return true;}
    const post=JSON.parse(fresh.state_json),[kind,arg,target]=query.data.split(':');
    let retiredPreview=false;
    const original=post.original,text=original.text??original.caption??'',entities=original.entities??original.caption_entities??[];
    if(post.nativeIds){await answer('This post was already delivered as Telegram media.');return true;}
    if(hasProtectedLinks(text,entities,messageLinks(text,entities))){
      await answer('This link is hidden by a spoiler; preview remains disabled.');return true;
    }
    if(post.links[post.preview_index]?.mediaStatus==='protected'){
      await answer(mediaStatusText('protected'));return true;
    }
    if(kind==='p') {
      if(target!==post.revision||!/^\d+$/.test(arg)||!post.links[Number(arg)]){await answer('This preview choice is outdated. Use the latest buttons.');return true;}
      if(query.from?.id!==fresh.user_id&&!await tg.admin(chat,query.from?.id,msg.chat.type)){await answer('Only the original sender or a chat admin can choose the preview.');return true;}
      if(post.preview_index===Number(arg)){await answer('This link is already selected.');return true;}
      post.preview_index=Number(arg);sanitisePost(post);
      await preferSavedMedia(post.links[post.preview_index],ctx,store,tg.net);
    } else if(kind==='a') {
      const link=post.links[post.preview_index??0];
      if(!link?.platform){await answer('This link has no alternative preview providers.');return true;}
      const repairStamp=stamp(),repairUser=String(query.from?.id??0);
      if(!await store.claimRecent('repair',chat,repairUser,30,repairStamp)){await answer('Wait 30 seconds before another repair in this chat.');return true;}
      sanitisePost(post);
      const preference=await store.stmt('SELECT provider_fallback FROM chat_settings WHERE chat_id=?',chat).first();
      let acknowledged=false;
      const onDownload=arg==='media'&&query.id?async()=>{
        await answer('Preparing video…');
        acknowledged=true;
      }:undefined;
      const resultNotice=text=>acknowledged?undefined:answer(text);
      if(await preferSavedMedia(link,ctx,store,tg.net,{save:true,fallback:preference?.provider_fallback!==0,onDownload})) {
        if(arg==='media'&&post.links.length===1&&link.savedMedia.type==='video/mp4') {
          const view=await postView(post);
          if(view.fallback?.text.length<=1024)post.nativeAction='upgrade';
        }
        const updated=await applyOperation(await store.prepareOperation(opid,chat,msg.message_id,post,'callback'),store,tg,ctx);
        const rejected=updated.links[updated.preview_index]?.mediaStatus==='telegram';
        await resultNotice(updated.nativeIds?'Video ready.':rejected?'Telegram rejected the video. Open the saved copy or try again.':
          'Saved copy ready. Use Open saved copy to play it.');return true;
      }
      if(link.mediaStatus==='protected') {
        await applyOperation(await store.prepareOperation(opid,chat,msg.message_id,post,'callback'),store,tg,ctx);
        await resultNotice(mediaStatusText('protected'));return true;
      }
      if(link.mediaStatus==='busy'&&arg==='media') {
        await store.releaseRecent('repair',chat,repairUser,repairStamp);
        const seconds=(link.mediaRetryAt??0)-stamp();
        await answer(seconds>0?`Another download is available in ${seconds}s.`:mediaStatusText('busy'));
        return true;
      }
      if(arg==='media') {
        await applyOperation(await store.prepareOperation(opid,chat,msg.message_id,post,'callback'),store,tg,ctx);
        await resultNotice(mediaStatusText(link.mediaStatus)??'A saved video is unavailable.');return true;
      }
      const platform = link.platform;
      const health = await store.health();
      const active = link.previewKey ?? backend(platform, link.key);
      const candidates = eligibleAlternatives(platform,active,health[platform],link.repairAfter??active);
      if (!candidates.length) {
        await answer('No alternative provider is available. Use /refresh to request the current preview again.');
        return true;
      }
      let selected, fixed;
      const requireVideo = link.videoExpected||expectsVideo(platform, link.url);
      // Three providers, with at most one verified redirect per provider.
      const attempted = candidates.slice(0, 3);
      for (const key of attempted) {
        const candidate = fixedFor(link.url, platform, key);
        if ((await probeURL(candidate.preview, tg.net, requireVideo)).kind === 'success') {
          selected = key;
          fixed = candidate;
          break;
        }
      }
      if (!fixed) {
        // Save only the cursor when the existing Telegram message stays unchanged.
        const saved = JSON.parse(fresh.state_json);
        saved.links[post.preview_index ?? 0].repairAfter = attempted.at(-1);
        await store.savePost(chat, fresh.bot_msg_id, fresh.source_msg_id, fresh.user_id, saved, fresh.ts);
        await answer(`Could not verify an alternative ${requireVideo?'video preview':'preview'}. The current post was kept. Try /repair again after the cooldown to continue checking.`);
        return true;
      }
      delete link.repairAfter;
      if(!link.browserKey)link.url=fixed.url;
      link.key=selected;link.previewKey=selected;link.preview=fixed.preview;
      post.tried[identity(link)]=[...new Set([...(post.tried[identity(link)]??[]),selected])];
    } else if(kind==='r') {
      sanitisePost(post);const link=post.links[post.preview_index];
      if(!link){await answer('No link is available to refresh.');return true;}
      const config=PROVIDERS[link.platform];
      if(Object.hasOwn(config?.retired_options??{},link.previewKey??backend(link.platform,link.key))){
        retiredPreview=true;
        const fixed=fixedFor(link.url,link.platform,config.default);
        if(!link.browserKey)link.url=fixed.url;
        link.key=config.default;link.previewKey=config.default;link.preview=fixed.preview;
        delete link.repairAfter;
        post.tried[identity(link)]=[...new Set([...(post.tried[identity(link)]??[]),config.default])];
      }
      const preview=new URL(link.preview??link.url);preview.searchParams.set('_kk_refresh',(await hash(opid)).slice(0,12));link.preview=preview.href;
      if(await preferSavedMedia(link,ctx,store,tg.net))link.savedMedia.url+='?_kk_refresh='+preview.searchParams.get('_kk_refresh');
    } else {
      const link=post.links[post.preview_index??0],p=arg,fingerprint=query.data.split(':')[3];
      if(!link?.platform||link.platform!==p||(fingerprint&&(await hash(linkIdentity(link.url,p))).slice(0,12)!==fingerprint&&(await hash(linkIdentity(link.url,p,false))).slice(0,12)!==fingerprint)) {
        await answer('This retry button is outdated. Use the latest buttons.');return true;
      }
      const cleaned=sanitisePost(post),health=await store.health();
      const active=link.previewKey??backend(p,link.key);
      const candidates=eligibleAlternatives(p,active,health[p],active==='original'?link.key:active);
      let tried=post.tried[identity(link)]??[];
      let selected=candidates.find(key=>!tried.includes(key));
      if(!selected){tried=[];selected=candidates[0];}
      if(!selected){
        if(cleaned)await applyOperation(await store.prepareOperation(opid,chat,msg.message_id,post,'callback'),store,tg,ctx);
        await answer((cleaned?'Tracking removed. ':'')+'Preview providers are temporarily unavailable. Try again later.');return true;
      }
      const fixed=fixedFor(link.url,p,selected);
      if(!link.browserKey)link.url=fixed.url;
      delete link.savedMedia;
      link.preview=fixed.preview;link.previewKey=backend(p,selected);link.key=selected;
      delete link.repairAfter;
      post.tried[identity(link)]=[...new Set([...tried,link.previewKey])];
    }
    const op=await store.prepareOperation(opid,chat,msg.message_id,post,'callback');
    await applyOperation(op,store,tg,ctx);
    const selected=post.links[post.preview_index];
    await answer(kind==='a'?'Preview repaired using verified metadata. Playback still depends on Telegram.':
      kind==='r'?(retiredPreview?`Preview refresh requested through ${selected.previewKey}. The previous provider was retired.`:
        'Preview refresh requested. Telegram may reuse its cached preview.'):
      kind==='p'?`Preview: link ${post.preview_index+1}`:`Provider: ${selected.previewKey}`);
    return true;
  } catch(error) {
    if([400,403].includes(error.code)){await answer('Telegram could not update this preview. Try again or send the link again.');return true;}
    throw error;
  } finally {await store.unlockPost(chat,msg.message_id);}
}
async function editLimitNotice(msg,store,tg,reason,ctx) {
  if(await store.claimRecent('editwarn',msg.chat.id,String(msg.from?.id??0),60,stamp())) {
    await tg.send(msg.chat.id,reason+' The existing preview was kept. Shorten the original message and edit it again.',
      {message_thread_id:msg.message_thread_id,link_preview_options:{is_disabled:true},reply_parameters:{message_id:msg.message_id,allow_sending_without_reply:true}});
    ctx.sent=true;
  }
}
export async function syncEdit(msg,row,store,tg,state,ctx) {
  if(row.user_id!==(msg.from?.id??0))return;
  if(!await store.lockPost(msg.chat.id,row.bot_msg_id,stamp()))throw new Error('Post edit is busy');
  try {
    const existing=await store.operation(ctx.operation_id);
    if(existing){if(existing.state!=='failed')await applyOperation(existing,store,tg,ctx);return;}
    const pending=await store.pendingOperation(msg.chat.id,row.bot_msg_id);
    if(pending)await applyOperation(pending,store,tg,{media:ctx.media});
    const fresh=await store.post(msg.chat.id,row.bot_msg_id);if(!fresh)return;
    const previous=JSON.parse(fresh.state_json);
    if((msg.edit_date??0)<(previous.edit_date??0))return;
    if(previous.nativeAction==='remove')return;
    const result=await processText(messageSource(msg).trim(),state.settings,state.choices,state.overrides,tg.net,false,state.health,store.cache);
    if(result.tooMany&&!previous.nativeIds)return editLimitNotice(msg,store,tg,'This edit contains more than eight links.',ctx);
    for(const link of result.allLinks??result.links) {
      const old=previous.links.find(l=>l.platform===link.platform&&l.url===trim(link.url)[0]);
      if(old&&link.platform&&old.previewKey!=='original'&&!quarantined(state.health[link.platform]?.[old.previewKey])){const fixed=fixedFor(link.url,link.platform,old.key);link.preview=fixed.preview;link.key=old.key;link.previewKey=old.previewKey;}
    }
    const post=await makePost(msg,result,state.settings.attribution===0?'':senderLabel(msg.from,state.settings.sender_mode),previous,state.settings);
    const original=post.original,text=original.text??original.caption??'',entities=original.entities??original.caption_entities??[];
    const protectedLinks=hasProtectedLinks(text,entities,messageLinks(text,entities));
    const link=post.links[post.preview_index];
    if(!protectedLinks&&link?.mediaStatus!=='protected')await preferSavedMedia(link,ctx,store,tg.net);
    const view=await postView(post);
    if(post.revision===previous.revision){previous.edit_date=Math.max(previous.edit_date??0,msg.edit_date??0);await store.savePost(msg.chat.id,row.bot_msg_id,msg.message_id,row.user_id,previous,fresh.ts);return;}
    if(previous.nativeIds) {
      const old=previous.links[previous.preview_index];
      post.nativeIds=previous.nativeIds;
      post.nativeAction=!view.preview.is_disabled&&post.links.length===1&&link?.url===old?.url&&
        view.fallback?.text.length<=1024?'caption':'remove';
      await applyOperation(await store.prepareOperation(ctx.operation_id,msg.chat.id,row.bot_msg_id,post,'source'),store,tg,ctx);
      return;
    }
    if((view.fallback?.text.length??0)>4096)return editLimitNotice(msg,store,tg,'This edit exceeds Telegram’s message limit.',ctx);
    await applyOperation(await store.prepareOperation(ctx.operation_id,msg.chat.id,row.bot_msg_id,post,'source'),store,tg,ctx);
  } finally {await store.unlockPost(msg.chat.id,row.bot_msg_id);}
}
