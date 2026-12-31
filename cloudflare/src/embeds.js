// Only called for already cleaned official links. Construct URLs from the
// post identifier, never from chat data, the full path, or a redirect target.
// Keep recipients and data shared in sync with the privacy notice.
export const EMBED_HOSTS=Object.freeze({
  instagram:'fxinstagram.com',reddit:'r.embeds.now',tiktok:'tt.embeds.now',twitter:'fxtwitter.com',facebook:'fb.embeds.now',instagramFallback:'mbedfx.app',
});

export function richPreview(link) {
  let url;
  try {url=new URL(link);}catch{return null;}
  if(url.protocol!=='https:'||url.port||url.username||url.password||url.hash)return null;
  const host=url.hostname.replace(/^www\./,'');
  const path=url.pathname;
  if(host==='instagram.com') {
    // Instagram's /share/reel/... contains a share code, not a post ID.
    if(/^\/(?:share|direct|accounts|stories)\//i.test(path))return null;
    const m=path.match(/^\/(?:[\w.]+\/)?(p|reels?|tv)\/([A-Za-z0-9_-]{5,32})\/?$/);
    if(!m||(url.search&&!/^\?img_index=[1-9]\d?$/.test(url.search)))return null;
    const kind=m[1]==='reels'?'reel':m[1];
    return {name:'FxInstagram',url:'https://'+EMBED_HOSTS.instagram+'/'+kind+'/'+m[2]+'/'+url.search};
  }
  if(['facebook.com','m.facebook.com','fb.com'].includes(host)) {
    // Watch and profile-video routes use the same verified, ID-only Watch
    // preview. Do not pass an author handle or unrelated query parameters.
    const reel=!url.search&&path.match(/^\/reel\/(\d{1,20})\/?$/);
    if(reel)return {name:'Embeds.now',url:'https://'+EMBED_HOSTS.facebook+'/reel/'+reel[1]+'/'};
    const watch=/^\/watch\/?$/.test(path)&&url.search.match(/^\?v=(\d{1,20})$/);
    const video=!url.search&&path.match(/^\/[\w.]+\/videos\/(\d{1,20})\/?$/);
    const id=watch?.[1]??video?.[1];
    return id?{name:'Embeds.now',url:'https://'+EMBED_HOSTS.facebook+'/watch/?v='+id}:null;
  }
  if(url.search)return null;
  if(['reddit.com','old.reddit.com','new.reddit.com','redd.it'].includes(host)) {
    const m=host==='redd.it'?path.match(/^\/([a-z0-9]{5,8})\/?$/i):
      path.match(/^\/(?:(?:r\/\w+\/)?comments|gallery)\/([a-z0-9]{5,8})(?:\/[\w%-]+)?\/?$/i);
    return m?{name:'Embeds.now',url:'https://'+EMBED_HOSTS.reddit+'/comments/'+m[1].toLowerCase()+'/'}:null;
  }
  if(host==='tiktok.com') {
    const m=path.match(/^\/@[\w.-]+\/video\/(\d{15,20})\/?$/);
    return m?{name:'Embeds.now',url:'https://'+EMBED_HOSTS.tiktok+'/v/'+m[1]+'.html'}:null;
  }
  if(['x.com','twitter.com','mobile.twitter.com'].includes(host)) {
    const m=path.match(/^\/(?:\w+|i\/web)\/status\/(\d{1,20})(\/(?:photo|video)\/[1-4])?\/?$/);
    return m?{name:'FxTwitter',url:'https://'+EMBED_HOSTS.twitter+'/i/status/'+m[1]+(m[2]??'')}:null;
  }
  return null;
}
