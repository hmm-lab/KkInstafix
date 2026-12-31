import {releaseTest} from './release-test.js';
import {InvocationBudget,BudgetedDB,BudgetError} from './budget.js';
import {JsonCache} from './cache.js';
import {VERSION} from './version.js';
import {EMBED_HOSTS} from './embeds.js';
import {PROVIDERS,PROVIDER_REVISION} from './config.js';
import {urls} from './links.js';
import {Store} from './store.js';
import {TelegramClient,TelegramError} from './telegram.js';
import {readBounded,matchesSecret,hash,seal,unseal} from './security.js';
import {SETUP_HTML} from './setup.js';
import {approvedChats,parseCommand,handleCommand,privacyPage,telegramOnly,privacyNetwork} from './privacy.js';

const headers={'Cache-Control':'no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff',
  'Content-Security-Policy':"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'"};
const json=(body,status=200,extra={})=>Response.json(body,{status,headers:{...headers,...extra}});
const now=()=>Math.floor(Date.now()/1000);
const build=env=>env.RELEASE_BUILD??'local';
const releaseNonce=/^[a-f0-9]{32}$/;
const configured=env=>/^[a-f0-9]{64}$/i.test(env.CONFIG_KEY??'') &&
  /^[a-f0-9]{64}$/.test(env.ADMIN_HASH??'') && /^[A-Za-z0-9_-]{1,256}$/.test(env.WEBHOOK_SECRET??'') &&
  /^-?\d+$/.test(String(env.RELEASE_CHAT_ID??'')) && /^https:\/\//.test(env.WEBHOOK_URL??'');

// A release operator can queue a single read-only Telegram check. Store only
// aggregate capabilities, never raw Telegram responses or member identifiers.
async function checkDelivery(store,env,stamp,proof=null) {
  const revision=build(env);
  if(!/^[a-f0-9]{40}$/.test(revision))return false;
  // The immediate check requires an operator-created, single-use D1 receipt.
  // Its bearer cannot access /admin/status, invoke the webhook or send a post.
  const pending=await store.stmt('DELETE FROM release_checks WHERE nonce=? AND build=? AND ts>? RETURNING nonce',
    proof?'verify-delivery:'+proof:'check-delivery:'+revision,revision,stamp-(proof?300:3600)).first();
  if(!pending)return false;
  let result='unavailable';
  try {
    const config=await store.stmt('SELECT token_cipher FROM runtime_config WHERE id=1 AND activated=1').first();
    const tg=new TelegramClient(await unseal(config.token_cipher,env.CONFIG_KEY),env.REQUEST_FETCH);
    const [me,info]=await Promise.all([tg.call('getMe'),tg.call('getWebhookInfo')]);
    const webhook=info.url===env.WEBHOOK_URL&&(!info.allowed_updates?.length||info.allowed_updates.includes('message'));
    const members=await Promise.all(approvedChats(env).map(chat_id=>
      tg.call('getChatMember',{chat_id,user_id:me.id}).catch(()=>null)));
    const admins=members.filter(m=>m?.status==='administrator').length;
    const deletion=members.filter(m=>m?.status==='administrator'&&m.can_delete_messages===true).length;
    const active=members.filter(m=>['member','administrator'].includes(m?.status)||
      (m?.status==='restricted'&&m.is_member&&m.can_send_messages&&m.can_add_web_page_previews)).length;
    result='webhook='+Number(webhook)+':active='+active+':admins='+admins+':privacyOff='+Number(!!me.can_read_all_group_messages)+':delete='+deletion;
  } catch { /* Do not persist tokens, identifiers or API error descriptions. */ }
  await store.stmt('INSERT OR REPLACE INTO release_checks VALUES(?,?,?)','delivery:'+result,revision,stamp).run();
  return true;
}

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
async function activate(request,env,store,archive) {
  const existing=await store.stmt('SELECT activated FROM runtime_config WHERE id=1').first();
  if (existing?.activated) return json({error:'This bot is already activated. Setup is closed.'},409);
  let input;
  try {input=JSON.parse(new TextDecoder().decode(await readBounded(request.body,4096)));} catch {return json({error:'Invalid setup request.'},400);}
  if (!/^\d+:[A-Za-z0-9_-]{20,100}$/.test(input.token??'')) return json({error:'That does not look like a Telegram bot token.'},400);
  const tg=new TelegramClient(input.token,env.REQUEST_FETCH??fetch);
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
      allowed_updates:archive?['message','edited_message','channel_post','edited_channel_post','callback_query','inline_query']:['message'],max_connections:1});
    await store.stmt('UPDATE runtime_config SET activated=1 WHERE id=1').run();
    // Do not alter group membership or drop pending messages during migration.
    return json({ok:true,username:me.username});
  } catch {return json({error:'Token verified, but Telegram could not connect the webhook. Try activating again.'},502);}
}
// The production entry point supplies no legacy handlers. Only the offline
// regression suite imports the former delivery and provider integrations.
export function createWorker(archive) {
  const Telegram=archive?.Telegram??TelegramClient;
  const worker = {
    async fetch(request,env,inspectedUpdate,automatic) {
      const url=new URL(request.url),store=new Store(env.DB,new JsonCache(caches.default,undefined,undefined,env.INVOCATION_BUDGET));
      if(request.method==='POST'&&url.pathname==='/setup') {
        if(!configured(env))return json({error:'Worker bindings are incomplete.'},503);
        try{return await activate(request,env,store,archive);}catch{console.error(JSON.stringify({event:'setup_error'}));return json({error:'Setup could not complete. Try again.'},500);}
      }
      if(request.method==='POST'&&url.pathname==='/admin/check-providers') {
        if(!archive)return json({error:'Provider checks retired'},410);
        return json(await archive.runHealthChecks(store,{stamp:now(),net:env.REQUEST_FETCH??fetch,batchSize:2}));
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
      // Only commands need a second pass to check their addressed username.
      const command=archive?null:automatic??parseCommand(plain,env,config.username);
      if(!archive&&!command)return json({ok:true});
      const quiet=archive&&plain?.chat?.id&&plain.from?.id&&typeof plain.text==='string'&&!plain.entities?.length&&
        !plain.text.trimStart().startsWith('/')&&!plain.message_auto_delete_timer_changed&&!plain.sticker&&!plain.animation&&!urls(plain.text).length;
      const claim=automatic?await store.claimAutomatic(update.update_id,now(),plain.chat.id,plain.from.id):
        await store.claimUpdate(update.update_id,now(),quiet?plain:null);
      if(claim==='quiet')return json({ok:true});
      if(claim==='busy')return json({error:'Update is still processing'},503,{'Retry-After':'5'});
      if(claim==='duplicate')return json({ok:true,duplicate:true});
      const ctx={sent:false,botId:config.bot_id,updateId:update.update_id,operation_id:'update:'+update.update_id,budget:env.INVOCATION_BUDGET};
      if(archive&&env.MEDIA_BUCKET&&env.CONFIG_KEY&&env.WEBHOOK_URL)ctx.media={bucket:env.MEDIA_BUCKET,secret:env.CONFIG_KEY,origin:env.WEBHOOK_URL};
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
        if(!archive)await handleCommand(command,plain,store,tg,env,ctx);
        else if(update.inline_query)await archive.inline(update.inline_query,tg,store,ctx);
        else if(update.callback_query)await archive.callback(update.callback_query,store,tg,ctx);
        else {
          const msg=update.message??update.edited_message??update.channel_post??update.edited_channel_post;
          if(msg?.chat)await archive.rewrite(msg,update,store,tg,ctx);
        }
        await store.finishUpdate(update.update_id,ctx.deliveryState??'done',now());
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
      await store.cleanup(stamp,!archive);
      if(!archive)await checkDelivery(store,env,stamp);
      if(archive&&!(await archive.runHealthChecks(store,{stamp,net:env.REQUEST_FETCH??fetch,batchSize:2})).checked)return;
      if (releaseNonce.test(env.RELEASE_DRILL??'')) {
        await store.stmt('INSERT OR REPLACE INTO release_checks VALUES(?,?,?)','cron:'+env.RELEASE_DRILL,build(env),stamp).run();
      }
    },
  };

  return {
    async fetch(request,env) {
      const {pathname} = new URL(request.url);
      if(!archive&&pathname==='/privacy'&&['GET','HEAD'].includes(request.method))return privacyPage(request);
      if(pathname.startsWith('/saved/'))return archive?archive.serveSavedMedia(request,env):json({error:'Saved links retired'},410);
      if(request.method==='GET'&&pathname==='/setup')return new Response(SETUP_HTML,{headers:{...headers,'Content-Type':'text/html;charset=utf-8'}});
      if(request.method==='GET'&&['/','/health'].includes(pathname))return json({
        service:'KkInstafix',version:VERSION,build:build(env),hosting:'Cloudflare Workers + D1',
        ...(!archive?{mode:'automatic-official-links',approved_groups:approvedChats(env).length,saved_media:false,
          external_previews:'default-on',provider_options:Object.keys(EMBED_HOSTS).length,remove_original:'confirmed-link-only'}:
        {providers_updated:PROVIDER_REVISION,
        provider_options:Object.values(PROVIDERS).reduce((total,platform)=>total+Object.keys(platform.options).length,0),
        ...(env.MEDIA_BUCKET?{saved_media:true}:{})})});
      const protectedRequest = request.method === 'POST';
      let deliveryProof;
      if (protectedRequest) {
        if (pathname === '/webhook') {
          const token = request.headers.get('X-Telegram-Bot-Api-Secret-Token');
          if (!token || !env.WEBHOOK_SECRET || !await matchesSecret(token, await hash(env.WEBHOOK_SECRET))) {
            return json({error:'Forbidden'},403);
          }
        } else if(!archive&&['/admin/check-delivery','/admin/release-test'].includes(pathname)) {
          const nonce=/^Bearer ([a-f0-9]{64})$/.exec(request.headers.get('Authorization')??'')?.[1];
          if(!nonce)return json({error:'Forbidden'},403);
          deliveryProof=await hash(nonce);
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
      // Discard unrelated messages, edits, callbacks and unapproved groups before D1.
      let inspectedUpdate,automatic;
      if(!archive&&pathname==='/webhook'&&protectedRequest) {
        try {inspectedUpdate=JSON.parse(new TextDecoder().decode(await readBounded(request.body)));}
        catch {return json({error:'Invalid update'},400);}
        if(!Number.isSafeInteger(inspectedUpdate?.update_id))return json({error:'Missing update ID'},400);
        const parsed=parseCommand(inspectedUpdate.message,env);
        if(!parsed)return json({ok:true});
        if(parsed.name==='automatic')automatic=parsed;
      }
      const budget = new InvocationBudget();
      const db = new BudgetedDB(env.DB, budget);
      if (protectedRequest && !await budget.admit(env.DB)) {
        budget.paused = true;
        if(!archive&&pathname==='/webhook')return json({ok:true,paused:true});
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
        if(deliveryProof&&pathname==='/admin/release-test') {
          try {
            const result=await releaseTest(new Store(db),env,now(),deliveryProof,budget);
            return result?json(result,result.ok?200:502):json({error:'Forbidden'},403);
          } catch {return json({error:'Release check failed'},502);}
        }
        if(deliveryProof) {
          const ok=await checkDelivery(new Store(db),{...env,REQUEST_FETCH:budget.network(telegramOnly)},now(),deliveryProof);
          if(!ok)return json({error:'Forbidden'},403);
          return json({ok:true});
        }
        return await worker.fetch(request, {
          ...env, DB: db, INVOCATION_BUDGET: budget, REQUEST_FETCH: budget.network(archive?fetch:privacyNetwork),
        }, inspectedUpdate,automatic);
      }
      catch(error){if(error instanceof BudgetError)return json({error:'Free-tier request budget reached. Original messages are preserved.'},503,{'Retry-After':'60'});throw error;}
      finally {if(protectedRequest&&(!deliveryProof||budget.fetches))try{await budget.persist(env.DB);}catch{console.error(JSON.stringify({event:'usage_accounting_unavailable'}));}}
    },
    async scheduled(event,env) {
      const budget=new InvocationBudget();if(!await budget.admit(env.DB,true))return;
      const db=new BudgetedDB(env.DB,budget);
      try {
        // Cleanup bounds each table at 250 deletes, including tables with several indexes.
        if(!await db.reserveWrites(12000,budget.limits.maintenanceWrite))return;
        await worker.scheduled(event,{...env,DB:db,INVOCATION_BUDGET:budget,REQUEST_FETCH:budget.network(archive?fetch:telegramOnly)});
      } finally {await budget.persist(env.DB);}
    },
  };
}

export default createWorker();
