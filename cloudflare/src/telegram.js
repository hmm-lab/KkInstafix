export class TelegramError extends Error {
  constructor(code,description,retryAfter) {super(description);this.code=code;this.retryAfter=retryAfter;}
}
export class Telegram {
  constructor(token,net=(input,init)=>fetch(input,init)) {this.token=token;this.net=net;}
  async call(method,data={},timeout=10000) {
    let response;
    try {response=await this.net(`https://api.telegram.org/bot${this.token}/${method}`,{
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data),signal:AbortSignal.timeout(timeout),
    });} catch {throw new TelegramError(0,'Telegram network request did not complete');}
    let body;
    try {body=await response.json();} catch {throw new TelegramError(response.status,'Invalid Telegram API response');}
    if (!body.ok) throw new TelegramError(body.error_code??response.status,body.description??'Telegram API error',body.parameters?.retry_after);
    return body.result;
  }
  async send(chat,text,options={}) {return this.call('sendMessage',{chat_id:chat,text,disable_notification:true,...options});}
  previewProgress(chat,thread,source) {
    let notice;
    const timer=setTimeout(()=>{
      notice=this.call('sendMessage',{chat_id:chat,text:'⏳ Preparing your preview…',disable_notification:true,
        message_thread_id:thread,reply_parameters:{message_id:source,allow_sending_without_reply:true}},3000).catch(()=>null);
    },2500);
    return async delivered=>{
      clearTimeout(timer);
      const message=await notice;
      if(!message?.message_id)return;
      const target={chat_id:chat,message_id:message.message_id};
      try {
        if(delivered)await this.call('deleteMessage',target,3000);
        else await this.call('editMessageText',{...target,text:'Telegram didn’t confirm the preview. Your original link was kept.'},3000);
      } catch {
        // The optional notice must never interfere with the repost or its recovery.
      }
    };
  }
  async sendSavedMedia(chat,saved,caption,options) {
    const video=saved.type==='video/mp4';
    // Telegram's URL fetch limit for photos is 5 MB.
    if(!video&&saved.size>5_000_000)return null;
    const file=saved.url+'/file';
    try {
      return await this.call(video?'sendVideo':'sendPhoto',{chat_id:chat,caption,parse_mode:'HTML',disable_notification:true,
        ...options,...(video?{video:file,supports_streaming:true}:{photo:file})});
    } catch(error) {
      // A definitive rejection can fall back to a link preview. Ambiguous
      // transport failures must leave the original and avoid a second send.
      if(error instanceof TelegramError&&[400,403].includes(error.code))return null;
      if(error instanceof TelegramError&&error.code>=500)throw new TelegramError(0,'Telegram media delivery was not confirmed');
      throw error;
    }
  }
  async deliver(chat,html,plain,options={}) {
    const {fallback_message,...deliveryOptions}=options;
    options=deliveryOptions;
    const fallback=fallback_message??{text:plain};
    const safePreview=options.link_preview_options?.is_disabled?{is_disabled:true}:undefined;
    const attempts=[{text:html,parse_mode:'HTML',...options},
      {...fallback,...options,parse_mode:undefined},
      {...fallback,...options,parse_mode:undefined,reply_markup:undefined},
      {...fallback,...options,parse_mode:undefined,reply_markup:undefined,link_preview_options:safePreview},
      {...fallback,...options,parse_mode:undefined,reply_markup:undefined,link_preview_options:safePreview,reply_parameters:undefined}];
    for (const attempt of attempts) {
      try {return await this.send(chat,attempt.text,attempt);}
      catch(error) {
        if (!(error instanceof TelegramError) || error.code!==400) throw error;
        console.warn(JSON.stringify({event:'telegram_bad_request',code:error.code}));
      }
    }
    throw new TelegramError(400,'Telegram rejected all rewritten message formats');
  }
  async remove(chat,id) {
    try {await this.call('deleteMessage',{chat_id:chat,message_id:id});return true;}
    catch(error) {console.warn(JSON.stringify({event:'delete_denied',code:error.code??0}));return false;}
  }
  async admin(chat,user,type) {
    if (type==='private') return true;
    if (!user) return false;
    try {const member=await this.call('getChatMember',{chat_id:chat,user_id:user});return ['creator','administrator'].includes(member.status);}
    catch {return false;}
  }
}
