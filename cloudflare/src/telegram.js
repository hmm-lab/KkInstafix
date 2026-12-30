import {hex} from './security.js';
import {openSavedAlbum} from './saved-media.js';

const TELEGRAM_URL_VIDEO_LIMIT=20_000_000;
const TELEGRAM_URL_PHOTO_LIMIT=5_000_000;
export const TELEGRAM_PHOTO_LIMIT=10_000_000;
const TELEGRAM_UPLOAD_TIMEOUT_MS=25000;
const uploadExtensions={'video/mp4':'mp4','image/jpeg':'jpg','image/png':'png','image/webp':'webp'};
const urlFetchFailure=/failed to get http url content|wrong type of (?:the )?web page content|webpage_(?:curl_failed|media_empty)|wrong file identifier\/http url specified/i;
const rejectedUrl=error=>error instanceof TelegramError&&error.code===400&&urlFetchFailure.test(error.message);
const confirmedMessage=message=>Number.isSafeInteger(message?.message_id)&&message.message_id>0;

export function telegramFileIds(messages) {
  return (Array.isArray(messages)?messages:[messages]).map(message=>message?.video?.file_id??message?.photo?.at(-1)?.file_id);
}

function mediaUpload(data,attachments,boundary) {
  const encoder=new TextEncoder();
  const fields=Object.entries(data).filter(([,value])=>value!==undefined).map(([name,value])=>
    `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${typeof value==='string'?value:JSON.stringify(value)}\r\n`);
  const parts=attachments.map(({field,file},index)=>{
    const type=file.httpMetadata.contentType;
    const prefix=index?'\r\n':fields.join('');
    const header=encoder.encode(`${prefix}--${boundary}\r\nContent-Disposition: form-data; name="${field}"; filename="${field}.${uploadExtensions[type]}"\r\nContent-Type: ${type}\r\n\r\n`);
    return {header,file};
  });
  const end=encoder.encode(`\r\n--${boundary}--\r\n`);
  const length=parts.reduce((total,part)=>total+part.header.byteLength+part.file.size,end.byteLength);
  let index=0,reader;
  const source=new ReadableStream({
    async pull(controller){
      if(reader) {
        try {
          const {done,value}=await reader.read();
          if(!done){controller.enqueue(value);return;}
        } catch(error) {reader.releaseLock();controller.error(error);return;}
        reader.releaseLock();reader=null;
      }
      if(index===parts.length){controller.enqueue(end);controller.close();return;}
      const part=parts[index++];
      reader=part.file.body.getReader();
      controller.enqueue(part.header);
    },
    cancel(reason){return reader?.cancel(reason);},
  });
  const {readable,writable}=new FixedLengthStream(length);
  return {source,readable,writable};
}

export class TelegramError extends Error {
  constructor(code,description,retryAfter) {super(description);this.code=code;this.retryAfter=retryAfter;}
}
function unconfirmedRequest(signal,message) {
  const error=new TelegramError(0,message);
  error.timedOut=signal.aborted&&signal.reason?.name==='TimeoutError';
  return error;
}
export class TelegramClient {
  constructor(token,net=(input,init)=>fetch(input,init)) {this.token=token;this.net=net;}
  async call(method,data={},timeout=10000) {
    return this.request(method,{headers:{'Content-Type':'application/json'},body:JSON.stringify(data),signal:AbortSignal.timeout(timeout)});
  }
  async request(method,{headers,body:payload,signal}) {
    let response;
    try {response=await this.net(`https://api.telegram.org/bot${this.token}/${method}`,{
      method:'POST',headers,body:payload,signal,
    });} catch {throw unconfirmedRequest(signal,'Telegram network request did not complete');}
    let body;
    try {body=await response.json();} catch {throw unconfirmedRequest(signal,'Invalid Telegram API response');}
    // A proxy error page or a mismatched status is not a confirmed rejection.
    if(body?.ok===false&&Number.isInteger(body.error_code)&&body.error_code>=400&&
        (response.ok||response.status===body.error_code)) {
      throw new TelegramError(body.error_code,body.description??'Telegram API error',body.parameters?.retry_after);
    }
    if(!response.ok||body?.ok!==true||body.result==null||
        (method==='sendMessage'&&!confirmedMessage(body.result))) {
      throw new TelegramError(0,'Invalid Telegram API response');
    }
    return body.result;
  }
  async send(chat,text,options={}) {return this.call('sendMessage',{chat_id:chat,text,disable_notification:true,...options});}
}

// Additional operations are used only by the offline v2 regression fixture.
export class Telegram extends TelegramClient {
  previewProgress(chat,thread,source) {
    let notice;
    const timer=setTimeout(()=>{
      notice=this.call('sendMessage',{chat_id:chat,text:'⏳ Preparing your preview…',disable_notification:true,
        message_thread_id:thread,reply_parameters:{message_id:source,allow_sending_without_reply:true}},3000).catch(()=>null);
    },2500);
    return async (delivered,unconfirmedCopy)=>{
      clearTimeout(timer);
      const message=await notice;
      if(!message?.message_id)return;
      const target={chat_id:chat,message_id:message.message_id};
      try {
        if(delivered)await this.call('deleteMessage',target,3000);
        else {
          // Only edit the existing notice. An unconfirmed attachment may still arrive.
          const copy=unconfirmedCopy?.expires*1000>Date.now()?unconfirmedCopy.url:null;
          await this.call('editMessageText',{...target,
            text:'Telegram didn’t confirm the preview. Your original link was kept.',
            reply_markup:copy?{inline_keyboard:[[{text:'Open saved copy',url:copy}]]}:undefined},3000);
        }
      } catch {
        // The optional notice must never interfere with the repost or its recovery.
      }
    };
  }
  async sendSavedMedia(chat,saved,caption,options,openFile,ids=null,editMessageId=null) {
    const video=saved.type==='video/mp4';
    const deadline=Date.now()+TELEGRAM_UPLOAD_TIMEOUT_MS;
    // Telegram may still be fetching the file at the ordinary API timeout.
    // Cached IDs, URL fetches and any explicit-rejection upload share one clock.
    const callMedia=(method,body)=>{
      const remaining=deadline-Date.now();
      return remaining>0?this.call(method,body,remaining):null;
    };
    const data={chat_id:chat,caption,parse_mode:'HTML',disable_notification:true,...options};
    const field=video?'video':'photo';
    const method=editMessageId?'editMessageMedia':video?'sendVideo':'sendPhoto';
    const input=media=>editMessageId?
      {chat_id:chat,message_id:editMessageId,media:{type:field,media,caption,parse_mode:'HTML',supports_streaming:video||undefined},
        reply_markup:{inline_keyboard:[]}}:
      {...data,[field]:media,supports_streaming:video||undefined};
    if(editMessageId&&saved.album)return {messages:null,reused:false};
    const deliver=async cached=>{
      if(saved.album) {
        const {caption,parse_mode,...albumData}=data;
        const media=saved.album.map((url,index)=>({
          type:'photo',media:cached?.[index]??url+'/file',...(index===0?{caption,parse_mode}:{}),
        }));
        try {return await callMedia('sendMediaGroup',{...albumData,media});}
        catch(error) {
          if(cached||!rejectedUrl(error))throw error;
        }
        const files=await openSavedAlbum(saved,openFile,deadline);
        if(!files)return null;
        const attachments=files.map((file,index)=>({file,field:'photo'+index}));
        const upload=media.map((item,i)=>({...item,media:'attach://'+attachments[i].field}));
        return this.uploadMedia({...albumData,media:upload},attachments,'sendMediaGroup',deadline-Date.now());
      }
      if(cached)return callMedia(method,input(cached[0]));
      if(!video&&saved.size>TELEGRAM_PHOTO_LIMIT)return null;
      if(saved.size<=(video?TELEGRAM_URL_VIDEO_LIMIT:TELEGRAM_URL_PHOTO_LIMIT)) {
        try {return await callMedia(method,input(saved.url+'/file'));}
        catch(error) {
          // A failed URL download can be recovered from R2 without asking the
          // provider again. Never repeat ambiguous sends or unrelated errors.
          if(!rejectedUrl(error))throw error;
        }
      }
      const file=await openFile(saved.key).catch(()=>null);
      if(!file?.body)return null;
      const remaining=deadline-Date.now();
      if(remaining<=0||file.size!==saved.size||file.httpMetadata?.contentType!==saved.type||
          !Object.hasOwn(uploadExtensions,saved.type)||file.customMetadata?.expires!==String(saved.expires)||
          saved.expires*1000<=Date.now()) {
        await file.body.cancel().catch(()=>{});return null;
      }
      const upload=editMessageId?input('attach://'+field):{...data,supports_streaming:video||undefined};
      return this.uploadMedia(upload,[{file,field}],method,remaining);
    };
    const send=async cached=>{
      const result=await deliver(cached);
      if(result===null||(editMessageId&&result===true))return result;
      const confirmed=saved.album?Array.isArray(result)&&result.length===saved.album.length&&
        result.every(confirmedMessage)&&new Set(result.map(m=>m.message_id)).size===result.length:
        confirmedMessage(result)&&(!editMessageId||result.message_id===editMessageId);
      if(!confirmed)throw new TelegramError(0,'Telegram media delivery was not confirmed');
      return result;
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
  async uploadMedia(data,attachments,method,timeout) {
    const boundary='kkinstafix-'+hex(crypto.getRandomValues(new Uint8Array(16)));
    const cancel=new AbortController();
    try {
      if(timeout<=0)return null;
      const signal=AbortSignal.any([AbortSignal.timeout(timeout),cancel.signal]);
      const {source,readable,writable}=mediaUpload(data,attachments,boundary);
      const [sent]=await Promise.all([
        this.request(method,{headers:{'Content-Type':`multipart/form-data; boundary=${boundary}`},body:readable,signal}),
        source.pipeTo(writable,{signal}).catch(()=>{throw unconfirmedRequest(signal,'Telegram media upload was not confirmed');}),
      ]);
      return sent;
    } finally {
      cancel.abort();
      // A rejected request may leave later photos unopened.
      await Promise.allSettled(attachments.filter(({file})=>!file.body.locked).map(({file})=>file.body.cancel()));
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
