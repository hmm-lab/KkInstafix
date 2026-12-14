import {hex} from './security.js';

const TELEGRAM_URL_VIDEO_LIMIT=20_000_000;
const TELEGRAM_UPLOAD_TIMEOUT_MS=25000;

export function telegramFileIds(messages) {
  return (Array.isArray(messages)?messages:[messages]).map(message=>message?.video?.file_id??message?.photo?.at(-1)?.file_id);
}

function videoUpload(data,file,boundary) {
  const encoder=new TextEncoder();
  const fields=Object.entries(data).filter(([,value])=>value!==undefined).map(([name,value])=>
    `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${typeof value==='string'?value:JSON.stringify(value)}\r\n`);
  const start=encoder.encode(fields.join('')+`--${boundary}\r\nContent-Disposition: form-data; name="video"; filename="video.mp4"\r\nContent-Type: video/mp4\r\n\r\n`);
  const end=encoder.encode(`\r\n--${boundary}--\r\n`);
  const reader=file.body.getReader();
  const source=new ReadableStream({
    start(controller){controller.enqueue(start);},
    async pull(controller){
      try {
        const {done,value}=await reader.read();
        if(!done){controller.enqueue(value);return;}
        reader.releaseLock();controller.enqueue(end);controller.close();
      } catch(error) {reader.releaseLock();controller.error(error);}
    },
    cancel(reason){return reader.cancel(reason);},
  });
  const {readable,writable}=new FixedLengthStream(start.byteLength+file.size+end.byteLength);
  return {source,readable,writable};
}

export class TelegramError extends Error {
  constructor(code,description,retryAfter) {super(description);this.code=code;this.retryAfter=retryAfter;}
}
export class Telegram {
  constructor(token,net=(input,init)=>fetch(input,init)) {this.token=token;this.net=net;}
  async call(method,data={},timeout=10000) {
    return this.request(method,{headers:{'Content-Type':'application/json'},body:JSON.stringify(data),signal:AbortSignal.timeout(timeout)});
  }
  async request(method,{headers,body:payload,signal}) {
    let response;
    try {response=await this.net(`https://api.telegram.org/bot${this.token}/${method}`,{
      method:'POST',headers,body:payload,signal,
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
  async sendSavedMedia(chat,saved,caption,options,openFile,ids=null,editMessageId=null) {
    const video=saved.type==='video/mp4';
    const data={chat_id:chat,caption,parse_mode:'HTML',disable_notification:true,...options};
    const field=video?'video':'photo';
    const method=editMessageId?'editMessageMedia':video?'sendVideo':'sendPhoto';
    const input=media=>editMessageId?
      {chat_id:chat,message_id:editMessageId,media:{type:field,media,caption,parse_mode:'HTML',supports_streaming:video||undefined},
        reply_markup:{inline_keyboard:[]}}:
      {...data,[field]:media,supports_streaming:video||undefined};
    if(editMessageId&&saved.album)return {messages:null,reused:false};
    const send=async cached=>{
      if(saved.album) {
        const {caption,parse_mode,...albumData}=data;
        return this.call('sendMediaGroup',{...albumData,media:saved.album.map((url,index)=>({
          type:'photo',media:cached?.[index]??url+'/file',...(index===0?{caption,parse_mode}:{}),
        }))});
      }
      if(cached)return this.call(method,input(cached[0]));
      // Telegram's URL fetch limit for photos is 5 MB.
      if(!video&&saved.size>5_000_000)return null;
      if(video&&saved.size>TELEGRAM_URL_VIDEO_LIMIT) {
        const file=await openFile(saved.key).catch(()=>null);
        if(!file?.body)return null;
        if(file.size!==saved.size||file.httpMetadata?.contentType!=='video/mp4') {
          await file.body.cancel().catch(()=>{});return null;
        }
        const upload=editMessageId?input('attach://video'):{...data,supports_streaming:true};
        return this.uploadVideo(upload,file,method);
      }
      return this.call(method,input(saved.url+'/file'));
    };
    try {
      if(ids?.length===(saved.album?.length??1)&&ids.every(id=>typeof id==='string'&&id)) {
        try {return {messages:await send(ids),reused:true};}
        catch(error) {
          if(editMessageId&&/not modified/i.test(error.message))return {messages:true,reused:true};
          // Only a Telegram rejection permits another send. Transport failures
          // may already have delivered the attachment.
          if(!(error instanceof TelegramError)||error.code!==400)throw error;
        }
      }
      return {messages:await send(null),reused:false};
    } catch(error) {
      // A definitive rejection can fall back to a link preview. Ambiguous
      // transport failures must leave the original and avoid a second send.
      if(editMessageId&&/not modified/i.test(error.message))return {messages:true,reused:false};
      if(error instanceof TelegramError&&[400,403].includes(error.code))return {messages:null,reused:false};
      if(error instanceof TelegramError&&(error.code>=500||(error.code>=200&&error.code<300))) {
        throw new TelegramError(0,'Telegram media delivery was not confirmed');
      }
      throw error;
    }
  }
  async uploadVideo(data,file,method='sendVideo') {
    const boundary='kkinstafix-'+hex(crypto.getRandomValues(new Uint8Array(16)));
    const cancel=new AbortController();
    const signal=AbortSignal.any([AbortSignal.timeout(TELEGRAM_UPLOAD_TIMEOUT_MS),cancel.signal]);
    const {source,readable,writable}=videoUpload(data,file,boundary);
    try {
      const [sent]=await Promise.all([
        this.request(method,{headers:{'Content-Type':`multipart/form-data; boundary=${boundary}`},body:readable,signal}),
        source.pipeTo(writable,{signal}).catch(()=>{throw new TelegramError(0,'Telegram media upload was not confirmed');}),
      ]);
      return sent;
    } finally {cancel.abort();}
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
        if(error instanceof TelegramError&&(error.code>=500||(error.code>=200&&error.code<300))) {
          throw new TelegramError(0,'Telegram message delivery was not confirmed');
        }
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
