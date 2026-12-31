import {PROVIDERS} from './config.js';
// Existing timestamp values retain their meaning; an explicit off overrides the new default.
const EMBED_CONSENT='external_previews_v1';
export const DEFAULTS = Object.freeze({enabled:1,sender_mode:'first_name',dedup_window:60,
  rate_limit:5,rate_window:30,ignore_forwards:1,provider_fallback:1,caption_style:'reply',text_spam:0});
export const SETTING_BOUNDS = Object.freeze({dedup_window:[5,3600],rate_limit:[1,100],rate_window:[5,3600]});
export function validSetting(key,value) {
  if (['enabled','ignore_forwards','provider_fallback','text_spam'].includes(key)) return value===0 || value===1;
  if (SETTING_BOUNDS[key]) return Number.isInteger(value) && value>=SETTING_BOUNDS[key][0] && value<=SETTING_BOUNDS[key][1];
  if (key==='sender_mode') return ['first_name','username','full_name','none'].includes(value);
  return key==='caption_style' && value==='reply';
}
export const APPEARANCE=Object.freeze({attribution:1,preview_size:'large'});
export function validAppearance(key,value) {return key==='attribution'?[0,1].includes(value):key==='preview_size'&&['compact','large'].includes(value);}
const recoveryDays=`COALESCE((SELECT COALESCE(NULLIF(override_days,0),days)
  FROM chat_recovery_sync WHERE chat_id=target.chat_id),7)`;
export class Store {
  constructor(db,cache=null) { this.db=db;this.cache=cache; }
  stmt(sql,...params) { return this.db.prepare(sql).bind(...params); }
  async isMuted(chat,user) {return !!await this.stmt('SELECT user_id FROM blocked_users WHERE chat_id=? AND user_id=?',chat,user).first();}
  async settings(chat,user=0,{includeHealth=true}={}) {
    const [settings,users,mappings,flags]=await this.db.batch([
      this.stmt('SELECT * FROM chat_settings WHERE chat_id=?',chat),
      this.stmt('SELECT chat_id,key,value FROM user_settings WHERE user_id=? AND chat_id IN (0,?) ORDER BY CASE WHEN chat_id=0 THEN 0 ELSE 1 END',user,chat),
      this.stmt("SELECT platform,provider,NULL AS enabled,'provider' AS kind FROM provider_settings WHERE chat_id=? UNION ALL SELECT platform,NULL,enabled,'override' FROM platform_overrides WHERE chat_id=?",chat,chat),
      this.stmt(`SELECT EXISTS(SELECT 1 FROM optout_users WHERE chat_id=? AND user_id=?) AS optout,
        EXISTS(SELECT 1 FROM blocked_users WHERE chat_id=? AND user_id=?) AS muted,
        days AS recovery_days, override_days AS recovery_override, checked_until AS recovery_checked_until
        FROM (SELECT 1) LEFT JOIN chat_recovery_sync ON chat_id=?`,chat,user,chat,user,chat),
    ]);
    const result={...DEFAULTS,...settings.results[0],...APPEARANCE};
    for(const row of users.results) {const value=['sender_mode','caption_style','preview_size'].includes(row.key)?row.value:Number(row.value);if(validAppearance(row.key,value)||(row.chat_id===chat&&validSetting(row.key,value)))result[row.key]=value;}
    return {settings:result,choices:Object.fromEntries(mappings.results.filter(r=>r.kind==='provider'&&PROVIDERS[r.platform]?.options[r.provider]).map(r=>[r.platform,r.provider])),
      overrides:Object.fromEntries(mappings.results.filter(r=>r.kind==='override').map(r=>[r.platform,r.enabled])),
      optout:!!flags.results[0]?.optout,muted:!!flags.results[0]?.muted,
      recoveryDays:flags.results[0]?.recovery_override||flags.results[0]?.recovery_days||7,
      recoveryOverride:flags.results[0]?.recovery_override??0,
      recoveryCheckedUntil:flags.results[0]?.recovery_checked_until??0,health:includeHealth?await this.health():{}};
  }
  async appearance(user) {
    const rows=await this.stmt('SELECT key,value FROM user_settings WHERE user_id=? AND chat_id=0',user).all(),result={...APPEARANCE};
    for(const row of rows.results){const value=row.key==='attribution'?Number(row.value):row.value;if(validAppearance(row.key,value))result[row.key]=value;}
    return result;
  }
  async setAppearance(chat,user,key,value) {
    if(!validAppearance(key,value))throw new Error('Invalid appearance');
    await this.stmt('INSERT OR REPLACE INTO user_settings VALUES(?,?,?,?)',user,chat,key,String(value)).run();
  }
  async setSetting(chat,key,value) {
    if (!validSetting(key,value)) throw new Error('Invalid setting');
    // Identifiers come only from the validated closed set above.
    await this.stmt(`INSERT INTO chat_settings(chat_id,${key}${key==='text_spam'?'':',text_spam'}) VALUES(?,?${key==='text_spam'?'':',0'}) ON CONFLICT(chat_id) DO UPDATE SET ${key}=excluded.${key}`,chat,value).run();
  }
  async choose(chat,platform,provider) {await this.stmt('INSERT OR REPLACE INTO provider_settings VALUES(?,?,?)',chat,platform,provider).run();}
  async override(chat,platform,enabled) {await this.stmt('INSERT OR REPLACE INTO platform_overrides VALUES(?,?,?)',chat,platform,enabled).run();}
  revokeEmbeds(chat,user) {
    return this.stmt('DELETE FROM user_settings WHERE user_id=? AND chat_id=? AND key=?',user,chat,EMBED_CONSENT);
  }
  disableEmbeds(chat,user) {
    return this.stmt('INSERT OR REPLACE INTO user_settings VALUES(?,?,?,?)',user,chat,EMBED_CONSENT,'off');
  }
  async opt(chat,user,value,{nativeOnResume=false}={}) {
    if(value)await this.db.batch([this.stmt('INSERT OR IGNORE INTO optout_users VALUES(?,?)',chat,user),
      nativeOnResume?this.disableEmbeds(chat,user):this.revokeEmbeds(chat,user)]);
    else {
      const clear=this.stmt('DELETE FROM optout_users WHERE chat_id=? AND user_id=?',chat,user);
      // Older opt-outs had no saved preview preference. On resumption keep
      // native previews, as promised when the person originally opted out.
      if(nativeOnResume)await this.db.batch([
        this.stmt('INSERT OR REPLACE INTO user_settings SELECT ?,?,?,? WHERE EXISTS(SELECT 1 FROM optout_users WHERE chat_id=? AND user_id=?)',
          user,chat,EMBED_CONSENT,'off',chat,user),clear]);
      else await clear.run();
    }
  }
  async enableEmbeds(chat,user,stamp) {
    const row=await this.stmt('INSERT OR REPLACE INTO user_settings(user_id,chat_id,key,value) SELECT ?,?,?,? '+
      'WHERE NOT EXISTS(SELECT 1 FROM optout_users WHERE chat_id=? AND user_id=?) RETURNING key',
      user,chat,EMBED_CONSENT,String(stamp),chat,user).first();
    return !!row;
  }
  async showAttribution(chat,user) {
    // Keep legacy per-chat overrides ahead of private defaults. Never store names.
    const row=await this.stmt(`SELECT
      (SELECT value FROM user_settings WHERE user_id=? AND chat_id IN (0,?) AND key='attribution'
        ORDER BY CASE WHEN chat_id=0 THEN 1 ELSE 0 END LIMIT 1) AS credit,
      (SELECT sender_mode FROM chat_settings WHERE chat_id=?) AS mode,
      (SELECT value FROM user_settings WHERE user_id=? AND chat_id=? AND key='sender_mode') AS personal`,
      user,chat,chat,user,chat).first();
    return !!row&&(row.credit===null||row.credit==='1')&&row.mode!=='none'&&row.personal!=='none';
  }
  async embedsEnabled(chat,user,stamp) {
    const row=await this.stmt('SELECT (SELECT value FROM user_settings WHERE user_id=? AND chat_id=? AND key=?) AS value '+
      'WHERE NOT EXISTS(SELECT 1 FROM optout_users WHERE chat_id=? AND user_id=?)',
      user,chat,EMBED_CONSENT,chat,user).first();
    // An absent choice uses the default. Explicit off and malformed legacy
    // values stay native. Delayed posts before an explicit on stay native.
    return !!row&&Number.isSafeInteger(stamp)&&(row.value===null||(/^[1-9]\d{9}$/.test(row.value)&&stamp>=Number(row.value)));
  }
  async claimAutomatic(id,now,chat,user) {
    // Atomically mark ignored posts complete so a replay after /optin stays silent.
    const row=await this.stmt(`INSERT INTO deliveries VALUES(?,CASE WHEN
      EXISTS(SELECT 1 FROM optout_users WHERE chat_id=? AND user_id=?)
      OR EXISTS(SELECT 1 FROM blocked_users WHERE chat_id=? AND user_id=?)
      OR EXISTS(SELECT 1 FROM chat_settings WHERE chat_id=? AND enabled=0)
      THEN 'done' ELSE 'processing' END,?)
      ON CONFLICT(update_id) DO UPDATE SET ts=excluded.ts,state=excluded.state
      WHERE deliveries.state='processing' AND deliveries.ts<? RETURNING state`,
      id,chat,user,chat,user,chat,now,now-120).first();
    if(row)return row.state==='done'?'quiet':'claimed';
    return this.claimStatus(id);
  }
  async mute(chat,user,value) {await this.stmt(value?'INSERT OR IGNORE INTO blocked_users VALUES(?,?)':'DELETE FROM blocked_users WHERE chat_id=? AND user_id=?',chat,user).run();}
  async claimUpdate(id,now,plain=null) {
    if(plain) {
      const row=await this.stmt(`INSERT INTO deliveries(update_id,state,ts)
        VALUES(?,CASE WHEN
          NOT EXISTS(SELECT 1 FROM blocked_users WHERE chat_id=? AND user_id=?)
          AND NOT EXISTS(SELECT 1 FROM chat_settings WHERE chat_id=? AND text_spam!=0)
          AND NOT EXISTS(SELECT 1 FROM user_settings WHERE chat_id=? AND user_id=? AND key='text_spam')
          THEN 'done' ELSE 'processing' END,?)
        ON CONFLICT(update_id) DO UPDATE SET ts=excluded.ts
        WHERE deliveries.state='processing' AND deliveries.ts<? RETURNING state`,
        id,plain.chat.id,plain.from.id,plain.chat.id,plain.chat.id,plain.from.id,now,now-120).first();
      if(row)return row.state==='done'?'quiet':'claimed';
      return this.claimStatus(id);
    }
    const row=await this.stmt(`INSERT INTO deliveries VALUES(?,'processing',?) ON CONFLICT(update_id)
      DO UPDATE SET ts=excluded.ts WHERE deliveries.state='processing' AND deliveries.ts<? RETURNING update_id`,id,now,now-120).first();
    if (row) return 'claimed';
    return this.claimStatus(id);
  }
  async claimStatus(id) {
    const prior=await this.stmt('SELECT state FROM deliveries WHERE update_id=?',id).first();
    return prior?.state==='processing'?'busy':'duplicate';
  }
  async finishUpdate(id,state,now) {await this.stmt('UPDATE deliveries SET state=?,ts=? WHERE update_id=?',state,now,id).run();}
  recentStatement(kind,chat,key,window,now) {
    return this.stmt(`INSERT INTO recent_events VALUES(?,?,?,?) ON CONFLICT(kind,chat_id,event_key)
      DO UPDATE SET ts=excluded.ts WHERE recent_events.ts<=? RETURNING ts`,kind,chat,key,now,now-window);
  }
  async claimRecent(kind,chat,key,window,now) {
    return !!await this.recentStatement(kind,chat,key,window,now).first();
  }
  async claimLinks(chat,keys,window,now) {
    const results=await this.db.batch(keys.map(key=>this.recentStatement('fix',chat,key,window,now)));
    return results.map(result=>result.results.length>0);
  }
  async reserveMediaAttempt(now) {
    // Allow three attempts up front, then replenish one every 60 seconds.
    // ts is the next replenishment time after all currently reserved attempts.
    const row=await this.stmt(`INSERT INTO recent_events VALUES('saved-media-write',0,'global',?)
      ON CONFLICT(kind,chat_id,event_key) DO UPDATE SET ts=MAX(recent_events.ts,?)+60
      WHERE recent_events.ts<=? RETURNING ts`,now+60,now,now+120).first();
    if(row)return 0;
    const current=await this.stmt("SELECT ts FROM recent_events WHERE kind='saved-media-write' AND chat_id=0 AND event_key='global'").first();
    return Math.max(1,(current?.ts??now+121)-now-120);
  }
  async releaseRecent(kind,chat,key,ts) {await this.stmt('DELETE FROM recent_events WHERE kind=? AND chat_id=? AND event_key=? AND ts=?',kind,chat,key,ts).run();}
  async rate(chat,user,event,limit,window,now) {
    const row=await this.stmt(`INSERT INTO rate_events SELECT ?,?,?,? WHERE
      (SELECT COUNT(*) FROM rate_events WHERE chat_id=? AND user_id=? AND ts>?) < ?
      ON CONFLICT DO NOTHING RETURNING event_id`,chat,user,event,now,chat,user,now-window,limit).first();
    return !!row;
  }
  async record(chat,id,raw,sender,platforms,user,now,details=null) {
    const stmts=[this.stmt('INSERT OR REPLACE INTO rewritten_messages VALUES(?,?,?,?,?)',chat,id,raw,sender,now)];
    if(details) {
      const original=JSON.stringify(details.original);
      for(const message of [id,...(details.albumIds??[])])stmts.push(this.stmt(
        'INSERT OR REPLACE INTO message_originals VALUES(?,?,?,?,?,?)',chat,message,original,details.platform??null,details.provider??null,now));
    }
    if(details?.post)stmts.push(this.stmt('INSERT INTO post_controls(chat_id,bot_msg_id,source_msg_id,user_id,state_json,ts) VALUES(?,?,?,?,?,?)',chat,id,details.source_id,user,JSON.stringify(details.post),now));
    for (const p of platforms) stmts.push(this.stmt(`INSERT INTO chat_stats VALUES(?,?,?,1,?)
      ON CONFLICT(chat_id,platform,sender_id) DO UPDATE SET count=count+1,last_ts=excluded.last_ts`,chat,p,user,now));
    await this.db.batch(stmts);
  }
  async recoveryRecord(table,field,chat,id) {
    return this.stmt(`SELECT * FROM ${table} AS target WHERE chat_id=? AND ${field}=? AND ts>?-86400*${recoveryDays}`,
      chat,id,Math.floor(Date.now()/1000)).first();
  }
  async rewrite(chat,id) {return this.recoveryRecord('rewritten_messages','bot_msg_id',chat,id);}
  async original(chat,id) {return this.recoveryRecord('message_originals','bot_msg_id',chat,id);}
  async updateProvider(chat,id,provider) {await this.stmt('UPDATE message_originals SET provider=? WHERE chat_id=? AND bot_msg_id=?',provider,chat,id).run();}
  async post(chat,id) {return this.recoveryRecord('post_controls','bot_msg_id',chat,id);}
  async sourcePost(chat,id) {return this.recoveryRecord('post_controls','source_msg_id',chat,id);}
  async claimRecoveryCheck(chat,now) {
    return !!await this.stmt(`INSERT INTO chat_recovery_sync(chat_id,checked_until) VALUES(?,?)
      ON CONFLICT(chat_id) DO UPDATE SET checked_until=excluded.checked_until WHERE checked_until<=? RETURNING chat_id`,
      chat,now+3600,now).first();
  }
  async rememberRecovery(chat,seconds,now) {
    const days=seconds>0&&seconds<=86400?1:7;
    await this.stmt(`INSERT INTO chat_recovery_sync(chat_id,days,checked_until) VALUES(?,?,?) ON CONFLICT(chat_id) DO UPDATE
      SET days=excluded.days,checked_until=excluded.checked_until`,chat,days,now+43200).run();
  }
  recoveryPreference(chat,days) {
    return this.stmt(`INSERT INTO chat_recovery_sync(chat_id,override_days) VALUES(?,?)
      ON CONFLICT(chat_id) DO UPDATE SET override_days=excluded.override_days`,chat,days);
  }
  async telegramMediaIds(key,expires) {
    const row=await this.stmt('SELECT ids FROM telegram_media_ids WHERE media_key=? AND expires=?',key,expires).first();
    return row?JSON.parse(row.ids):null;
  }
  async rememberTelegramMedia(key,expires,ids) {
    await this.stmt('INSERT OR REPLACE INTO telegram_media_ids VALUES(?,?,?)',key,expires,JSON.stringify(ids)).run();
  }
  async forgetTelegramMedia(key,expires) {
    await this.stmt('DELETE FROM telegram_media_ids WHERE media_key=? AND expires=?',key,expires).run();
  }
  async savePost(chat,id,source,user,post,ts) {await this.stmt(`INSERT INTO post_controls(chat_id,bot_msg_id,source_msg_id,user_id,state_json,ts) VALUES(?,?,?,?,?,?) ON CONFLICT(chat_id,bot_msg_id) DO UPDATE SET state_json=excluded.state_json,ts=excluded.ts`,chat,id,source,user,JSON.stringify(post),ts).run();}
  async lockPost(chat,id,now) {return !!await this.stmt('UPDATE post_controls SET lock_until=? WHERE chat_id=? AND bot_msg_id=? AND lock_until<=? RETURNING bot_msg_id',now+60,chat,id,now).first();}
  async unlockPost(chat,id) {await this.stmt('UPDATE post_controls SET lock_until=0 WHERE chat_id=? AND bot_msg_id=?',chat,id).run();}
  async refreshOriginal(chat,id,post) {const first=post.links[post.preview_index??0];await this.db.batch([
    this.stmt('UPDATE message_originals SET original_json=?,platform=?,provider=? WHERE chat_id=? AND bot_msg_id=?',JSON.stringify(post.original),first?.platform??null,first?.previewKey??null,chat,id),
    this.stmt('UPDATE rewritten_messages SET original_url=?,sender_name=? WHERE chat_id=? AND bot_msg_id=?',first?.raw??first?.original??'',post.label,chat,id),
  ]);}
  async health() {const cached=await this.cache?.get('health','all');if(cached)return cached;const rows=(await this.stmt('SELECT * FROM provider_health').all()).results;const health=Object.fromEntries(Object.keys(PROVIDERS).map(p=>[p,Object.fromEntries(rows.filter(r=>r.platform===p).map(r=>[r.provider,r]))]));await this.cache?.put('health','all',health,30,65536);return health;}
  async recordLegacyAction(chat,id,provider) {await this.db.batch([
    this.stmt('UPDATE message_originals SET provider=? WHERE chat_id=? AND bot_msg_id=?',provider,chat,id),
    this.stmt('INSERT OR REPLACE INTO post_activity VALUES(?,?,?)',chat,id,Date.now()),
  ]);}
  async operation(id) {return this.stmt('SELECT * FROM post_operations WHERE operation_id=?',id).first();}
  async pendingOperation(chat,id) {return this.stmt("SELECT * FROM post_operations WHERE chat_id=? AND bot_msg_id=? AND state='pending' ORDER BY ts LIMIT 1",chat,id).first();}
  async prepareOperation(id,chat,msg,post,kind) {await this.stmt("INSERT OR IGNORE INTO post_operations SELECT ?,chat_id,bot_msg_id,?,?,'pending',ts FROM post_controls WHERE chat_id=? AND bot_msg_id=?",id,JSON.stringify(post),kind,chat,msg).run();return this.operation(id);}
  async failOperation(id) {await this.stmt("UPDATE post_operations SET state='failed' WHERE operation_id=?",id).run();}
  async tapAllowed(chat,id,now=Date.now()) {const r=await this.stmt('SELECT last_action_at FROM post_activity WHERE chat_id=? AND bot_msg_id=?',chat,id).first();return !r||now-r.last_action_at>=1000;}
  async commitOperation(op) {
    const post=JSON.parse(op.desired_json),first=post.links[post.preview_index??0];
    await this.db.batch([
      this.stmt('UPDATE post_controls SET state_json=? WHERE chat_id=? AND bot_msg_id=?',op.desired_json,op.chat_id,op.bot_msg_id),
      this.stmt('UPDATE message_originals SET original_json=?,platform=?,provider=? WHERE chat_id=? AND bot_msg_id=?',JSON.stringify(post.original),first?.platform??null,first?.previewKey??null,op.chat_id,op.bot_msg_id),
      this.stmt('UPDATE rewritten_messages SET original_url=?,sender_name=? WHERE chat_id=? AND bot_msg_id=?',first?.raw??first?.original??'',post.label,op.chat_id,op.bot_msg_id),
      this.stmt("UPDATE post_operations SET state='done',desired_json=? WHERE operation_id=?",JSON.stringify({links:[{previewKey:first?.previewKey??'original'}],preview_index:0}),op.operation_id),
      ...(op.kind==='callback'?[this.stmt('INSERT OR REPLACE INTO post_activity VALUES(?,?,?)',op.chat_id,op.bot_msg_id,Date.now())]:[]),
    ]);
  }
  async export(chat) {
    const names=['chat_settings','provider_settings','blocked_users','platform_overrides','optout_users','user_settings'];
    const data=await this.db.batch([...names.map(n=>this.stmt(`SELECT * FROM ${n} WHERE chat_id=?`,chat)),
      this.stmt('SELECT override_days FROM chat_recovery_sync WHERE chat_id=?',chat)]);
    const {chat_id: _chatId, ...settings} = data[0].results[0] ?? {};
    return {version:1,chat_id:chat,settings:{...DEFAULTS,...settings},
      providers:Object.fromEntries(data[1].results.map(r=>[r.platform,r.provider])),
      muted_users:data[2].results.map(r=>r.user_id),
      platform_overrides:Object.fromEntries(data[3].results.map(r=>[r.platform,r.enabled])),
      optout_users:data[4].results.map(r=>r.user_id),user_settings:data[5].results,
      recovery_retention:data[6].results[0]?.override_days??0};
  }
  async cleanup(now,privateMode=false) {
    // Each delete is bounded; indexed retention predicates avoid large hourly write bursts.
    const expired=(table,condition,...params)=>this.stmt(`DELETE FROM ${table} WHERE rowid IN (SELECT rowid FROM ${table} AS target WHERE ${condition} LIMIT 250)`,...params);
    const cutoff=now-(privateMode?1:7)*86400;
    const expiredRecovery=table=>privateMode?expired(table,'ts<?',cutoff):expired(table,`ts<? OR (ts<? AND ${recoveryDays}=1)`,now-7*86400,now-86400);
    await this.db.batch([
      expired('deliveries','ts<?',cutoff),
      ...(privateMode?[expired('chat_stats','last_ts<?',cutoff)]:[]),
      expired('recent_events','ts<?',now-3600),
      expired('rate_events','ts<?',now-3600),
      expiredRecovery('rewritten_messages'),
      expiredRecovery('message_originals'),
      expiredRecovery('post_controls'),
      expiredRecovery('post_operations'),
      expired('post_activity','last_action_at<? OR NOT EXISTS(SELECT 1 FROM post_controls p WHERE p.chat_id=post_activity.chat_id AND p.bot_msg_id=post_activity.bot_msg_id)',cutoff*1000),
      expired('backup_restore_receipts','ts<?',cutoff),
      expired('release_checks','ts<?',now-86400),
      expired('free_daily_usage','day<?',new Date((now-7*86400)*1000).toISOString().slice(0,10)),
      expired('telegram_media_ids','expires<=?',now),
      expired('chat_recovery_sync','override_days=0 AND checked_until<?',now-7*86400),
    ]);

  }
}
