import {pickHealthy} from './provider-policy.js';
import { PROVIDERS, TRACKING, PLATFORM_TRACKING, INSTAGRAM_CONTENT_QUERY, INSTAGRAM_CONTENT_PATH, GENERIC_TRACKING, YOUTUBE_HOSTS,
  YOUTUBE_TRACKING, AMAZON_TLDS, AMAZON_TRACKING, EBAY_TLDS, EBAY_TRACKING,
  ALIEXPRESS_DOMAINS, ALIEXPRESS_TRACKING, LINKEDIN_TRACKING, PINTEREST_DOMAINS,
  PINTEREST_TRACKING, APPLE_MUSIC_TRACKING, VIMEO_TRACKING, SOUNDCLOUD_TRACKING,
  SHORT_LINK_DOMAINS } from './config.js';

const instagramContentPath=new RegExp(INSTAGRAM_CONTENT_PATH,'i');
const fixerHosts = new Set(Object.values(PROVIDERS).flatMap(p => Object.values(p.options)));
const extraTracking = new Map();
for (const [hosts, keys] of [[YOUTUBE_HOSTS,YOUTUBE_TRACKING],[AMAZON_TLDS,AMAZON_TRACKING],
  [EBAY_TLDS,EBAY_TRACKING],[ALIEXPRESS_DOMAINS,ALIEXPRESS_TRACKING],
  [['linkedin.com'],LINKEDIN_TRACKING],[PINTEREST_DOMAINS,PINTEREST_TRACKING],
  [['music.apple.com'],APPLE_MUSIC_TRACKING],[['vimeo.com'],VIMEO_TRACKING],
  [['soundcloud.com'],SOUNDCLOUD_TRACKING]]) {
  for (const host of hosts) extraTracking.set(host, keys);
}
export function trim(raw) {
  const url = raw.replace(/[.,!?);:\]>} ]+$/g, '');
  return [url, raw.slice(url.length)];
}
export function urls(text) { return [...text.matchAll(/https?:\/\/[^\s<>]+/gi)].map(m => trim(m[0])[0]); }
const hostOf = url => url.hostname.toLowerCase().replace(/^www\./, '');
const retiredHost = (host, config) => Object.values(config?.retired_options ?? {}).includes(host);
const browserShortHost = (host, config) => Object.values(config?.browser_short_hosts ?? {}).includes(host);
export function providerKey(url, config) {
  const host = hostOf(url);
  return Object.keys(config?.options ?? {}).find(key => {
    const prefix = config.path_prefixes?.[key];
    return config.options[key] === host && (!prefix || url.pathname.startsWith(prefix + '/'));
  });
}
export function providerPostPath(url, config) {
  const prefixes = config?.path_prefixes;
  const prefix = prefixes?.[providerKey(url, config)];
  return prefix ? url.pathname.slice(prefix.length) : url.pathname;
}
export function platformFor(url) {
  const host = hostOf(url);
  if (fixerHosts.has(host)) return null;
  for (const [platform,p] of Object.entries(PROVIDERS)) {
    if (p.domains.some(d => host === d || host.endsWith('.'+d))) return platform;
  }
  return null;
}
export function stripTracking(raw, platform=null) {
  const url = new URL(raw);
  platform ??= Object.entries(PROVIDERS).find(([,p]) =>
    p.domains.some(d => hostOf(url)===d||hostOf(url).endsWith('.'+d)) ||
    providerKey(url,p) || retiredHost(hostOf(url),p) || browserShortHost(hostOf(url),p))?.[0];
  const host=hostOf(url),config=PROVIDERS[platform];
  const hostKeys=[...extraTracking].filter(([domain])=>host===domain||host.endsWith('.'+domain)||
    config?.domains.some(d=>d===domain||d.endsWith('.'+domain))).flatMap(([,keys])=>keys);
  const drop = new Set([...GENERIC_TRACKING,...hostKeys,
    ...(platform?[...TRACKING,...(PLATFORM_TRACKING[platform]??[])]:[])].map(k=>k.toLowerCase()));
  // Public Instagram content only needs its path and optional carousel index.
  // Share-token names change; do not depend on a complete tracking denylist.
  const instagramContent=platform==='instagram'&&instagramContentPath.test(providerPostPath(url,config));
  const fields = url.search.slice(1).split('&');
  // Decode only the name so functional values retain their encoding and order.
  const kept = fields.filter(field => {
    const key = new URLSearchParams('?' + field).keys().next().value?.toLowerCase() ?? '';
    return !drop.has(key) && !key.startsWith('utm_') && (!instagramContent || INSTAGRAM_CONTENT_QUERY.includes(key));
  });
  if (kept.length === fields.length) return raw;
  url.search = kept.join('&');
  return url.href;
}
export function applyProvider(raw, platform, key) {
  const p = PROVIDERS[platform];
  if (!p?.options[key]) return raw;
  const u = new URL(raw);
  u.pathname = (p.path_prefixes?.[key] ?? '') + providerPostPath(u,p);
  u.hostname = p.options[key]; u.port = ''; u.username = ''; u.password = '';
  return stripTracking(u.href, platform);
}
export function browserDestination(raw, platform) {
  const config = PROVIDERS[platform];
  if (!config?.browser_provider) return stripTracking(raw, platform);
  const url = new URL(raw), host = hostOf(url);
  url.hostname = browserShortHost(host, config) ? host :
    config.browser_short_hosts?.[host] ?? config.options[config.browser_provider];
  url.protocol = 'https:'; url.port = ''; url.username = ''; url.password = '';
  return stripTracking(url.href, platform);
}
export function fixedFor(raw, platform, key) {
  const previewKey=PROVIDERS[platform]?.noauth_embed?.[key]??key;
  if(platform==='youtube'&&PROVIDERS.youtube.options[key]) {
    const official=new URL(raw);
    if(!YOUTUBE_HOSTS.includes(hostOf(official)))official.hostname='www.youtube.com';
    official.protocol='https:';official.port='';official.username='';official.password='';
    const url=stripTracking(official.href,'youtube');
    return {url,preview:key==='native'?url:applyProvider(url,platform,key)};
  }
  if(platform==='instagram'&&PROVIDERS.instagram.options[key]) {
    const official=new URL(raw);
    official.pathname=providerPostPath(official,PROVIDERS.instagram);
    official.protocol='https:';official.hostname='instagram.com';official.port='';official.username='';official.password='';
    const url=stripTracking(official.href,'instagram');
    return {url,preview:applyProvider(url,platform,previewKey)};
  }
  const config=PROVIDERS[platform];
  if(!config?.options[key])return {url:raw,preview:raw};
  // Preserve deliberately selected no-account browser frontends.
  if(Object.hasOwn(config.noauth_embed??{},key))
    return {url:applyProvider(raw,platform,key),preview:applyProvider(raw,platform,previewKey)};
  const official=new URL(raw),host=hostOf(official);
  official.pathname=providerPostPath(official,config);
  if(!config.domains.some(d=>host===d||host.endsWith('.'+d)))official.hostname=config.domains[0];
  official.protocol='https:';official.port='';official.username='';official.password='';
  return {url:browserDestination(config.browser_provider?raw:official.href,platform),
    preview:applyProvider(official.href,platform,previewKey)};
}
// Recognize pasted embed-proxy links, while leaving deliberate browser
// frontends (e.g. XCancel/Redlib) alone.
export const rewritePlatform=u=>platformFor(u)??Object.entries(PROVIDERS).find(([,p])=>{
  const host=hostOf(u),key=providerKey(u,p);
  return retiredHost(host,p)||browserShortHost(host,p)||(key&&!Object.hasOwn(p.noauth_embed??{},key));
})?.[0]??null;
// Telegram can provide a URL entity whose visible text omits the scheme.
export function normalizeEntityUrl(raw) {
  if (/^[a-z0-9.-]+(?:[/?#]|$)/i.test(raw) && !/\s/.test(raw)) {
    let url;
    try { url = new URL('https://' + raw); } catch { return raw; }
    const host = hostOf(url);
    if (!url.username && !url.password && !url.port &&
        (rewritePlatform(url) || SHORT_LINK_DOMAINS.includes(host))) return 'https://' + raw;
  }
  return raw;
}

// The browser destination may be an explicitly chosen alternative frontend.
export function duplicateDestination(link) {
  const raw = trim(link.url)[0];
  const config = PROVIDERS[link.platform];
  const target = config?.noauth_embed?.[link.key] ? fixedFor(raw, link.platform, link.previewKey).url : raw;
  const url = new URL(target);
  if (config) {
    const host = hostOf(url);
    if(config.browser_provider)url.hostname = config.domains[0];
    else url.hostname = link.platform === 'twitter' && ['x.com', 'twitter.com'].includes(host) ? 'x.com' : host;
  }
  return url.href;
}

function canonical(raw) {
  const u = new URL(raw), h = hostOf(u);
  // A bare redd.it post code is the post ID. Avoid the shortener timeout
  // without guessing named routes, media hosts or opaque /r/.../s/ shares.
  if(u.hostname==='redd.it'&&!u.port&&!u.hash) {
    const id=u.pathname.match(/^\/([a-z0-9]{5,8})\/?$/)?.[1];
    if(id&&/\d/.test(id)&&(!u.search||!new URL(stripTracking(raw,'reddit')).search))
      return 'https://www.reddit.com/comments/'+id;
  }
  const match = ['youtu.be','koutu.be'].includes(h) ? /^\/([\w-]+)/.exec(u.pathname) :
    ['youtube.com','m.youtube.com','music.youtube.com'].includes(h) ? /^\/(?:shorts|live)\/([^/?#]+)/i.exec(u.pathname) : null;
  if (match) {
    const result = new URL('https://www.youtube.com/watch'); result.searchParams.set('v',match[1]);
    // Preserve functional playlist, index and playback parameters; the shared
    // cleaner removes analytics after canonicalization.
    for(const [key,value] of u.searchParams)if(key.toLowerCase()!=='v')result.searchParams.append(key,value);
    result.hash=u.hash;
    return result.href;
  }
  if (AMAZON_TLDS.includes(h)) {
    const asin = /\/(?:dp|gp\/product|gp\/aw\/d|gp\/offer-listing|exec\/obidos\/ASIN|o\/ASIN)\/([A-Z0-9]{10})/i.exec(u.pathname);
    if (asin) return `${u.origin}/dp/${asin[1].toUpperCase()}`;
  }
  return raw;
}
function socialShare(url) {
  const host=hostOf(url);
  if(host==='vm.tiktok.com'||host==='vt.tiktok.com'||(host==='tiktok.com'&&/^\/t\//i.test(url.pathname)))return 'tiktok';
  if(host==='instagram.com'&&/^\/share\//i.test(url.pathname))return 'instagram';
  if(host==='redd.it'||(host==='reddit.com'&&/^\/r\/[^/]+\/s\//i.test(url.pathname)))return 'reddit';
  return null;
}

function shareDestination(url,platform) {
  // Generic shorteners can point anywhere. A social share must stay on its
  // own service and must not lose its code to a home, consent or login page.
  return url.protocol==='https:'&&!url.username&&!url.password&&!url.port&&platformFor(url)===platform&&
    !/^\/+(?:(?:accounts\/)?(?:login|signup|consent|challenge|explore|foryou)(?:\/|$)|$)/i.test(url.pathname);
}

// Expand known share links only, following at most four redirects and never
// fetching arbitrary user-supplied hosts. Each hop has its own bounded deadline.
export async function expand(raw, net=fetch, cache=null) {
  const first = new URL(raw), h = hostOf(first);
  const social=socialShare(first);
  if (!social&&!SHORT_LINK_DOMAINS.includes(h))return raw;
  const cached=await cache?.get('expand',raw);
  if(typeof cached==='string'&&URL.canParse(cached)&&(!social||shareDestination(new URL(cached),social)))return cached;
  let current = raw;
  const finish=async value=>{if(value!==raw&&value.length<=8192)await cache?.put('expand',raw,value,300);return value;};
  for (let i=0;i<4;i++) {
    const u = new URL(current), host = hostOf(u);
    if (!(SHORT_LINK_DOMAINS.includes(host) || platformFor(u))) return current;
    try {
      const timeout=i===0&&social==='tiktok'?6000:2000;
      const r = await net(current,{redirect:'manual',headers:{'User-Agent':'KkInstafix/3.0 (+https://github.com/hmm-lab/KkInstafix)'},signal:AbortSignal.timeout(timeout)});
      await r.body?.cancel();
      if (r.status<300 || r.status>=400 || !r.headers.get('location')) {
        if(social)return raw;
        return r.ok?finish(current):current;
      }
      const next = new URL(r.headers.get('location'),current);
      if (!['https:','http:'].includes(next.protocol) || next.username || next.password) return raw;
      if(social) {
        if(next.href===current||next.href===raw)return raw;
        if(socialShare(next)===social&&next.protocol==='https:'&&!next.port){current=next.href;continue;}
        return shareDestination(next,social)?finish(next.href):raw;
      }
      current = next.href;
      if (hostOf(next) !== host && !SHORT_LINK_DOMAINS.includes(hostOf(next))) return finish(current);
    } catch { return social?raw:current; }
  }
  return social?raw:current;
}
export async function fixLink(raw, settings={}, choices={}, overrides={}, net=fetch, clean=false, health={},cache=null) {
  const [trimmed,tail] = trim(raw);
  let input;
  try {input = new URL(trimmed);} catch {return {url:raw};}
  if (!['https:','http:'].includes(input.protocol) || input.username || input.password) return {url:raw};
  const originalPlatform = rewritePlatform(input);
  if (!clean && originalPlatform && (overrides[originalPlatform]??(originalPlatform==='weibo'?0:1))===0) return {url:raw};
  const expanded = canonical(await expand(canonical(trimmed),net,cache));
  const expandedURL = new URL(expanded);
  const platform = rewritePlatform(expandedURL);
  if (clean) return {url:stripTracking(expanded,platform)+tail};
  if (!platform) return {url:stripTracking(expanded)+tail,preview:stripTracking(expanded),raw:trimmed};
  if ((overrides[platform]??(platform==='weibo'?0:1))===0) return {url:raw};
  const path = providerPostPath(expandedURL,PROVIDERS[platform]);
  if (platform==='instagram' && !instagramContentPath.test(path) && !/^\/(s|share)\//i.test(path)) return {url:stripTracking(expanded,platform)+tail,preview:stripTracking(expanded,platform),raw:trimmed};
  if(platform==='furtrack'&&!/^\/p\/\d+\/?$/.test(new URL(expanded).pathname))return {url:stripTracking(expanded,platform)+tail,preview:stripTracking(expanded,platform),raw:trimmed};
  const p = PROVIDERS[platform], preferred = p.options[choices[platform]]?choices[platform]:p.default;
  if (p.browser_short_hosts) {
    const url = new URL(expanded), host = hostOf(url);
    if (Object.hasOwn(p.browser_short_hosts,host)||browserShortHost(host,p)||/^\/t\//i.test(url.pathname)) {
      const destination = browserDestination(expanded,platform);
      return {url:destination+tail,preview:destination,raw:trimmed};
    }
  }
  const preferredPreview=p.noauth_embed?.[preferred]??preferred;
  const previewKey=settings.provider_fallback===0?preferredPreview:pickHealthy(platform,preferredPreview,health[platform]);
  const preserveBrowser=Object.hasOwn(p.noauth_embed??{},preferred);
  const selected=preserveBrowser||previewKey==='original'?preferred:previewKey;
  // Post immediately with the selected provider. HTTP 403/404 on a single post
  // is not proof of provider failure; the button lets users choose an alternative.
  const fixed = fixedFor(expanded,platform,selected);
  if(previewKey==='original'){
    if(p.browser_provider){
      const original = new URL(fixed.url);
      original.hostname = p.domains[0];
      fixed.preview = original.href;
    }else fixed.preview=fixedFor(expanded,platform,preferredPreview).url;
  }
  else if(preserveBrowser&&previewKey!==preferredPreview)fixed.preview=applyProvider(expanded,platform,previewKey);
  return {...fixed,url:fixed.url+tail,platform,key:selected,previewKey,raw:trimmed};
}
export async function processText(text, settings, choices, overrides, net=fetch, clean=false, health={},cache=null) {
  const tokens = [...new Set(text.match(/https?:\/\/[^\s<>]+/gi)??[])];
  // Bound external calls below Workers Free's subrequest limit.
  if (tokens.length>8) return {text,links:[],tooMany:true};
  let requests=0;
  const boundedNet=(...args)=>{if(requests++>=16)throw new Error('Short-link expansion budget reached');return net(...args);};
  const results=[];
  // Four active expansions leave room below the six-connection Free runtime ceiling.
  for(let i=0;i<tokens.length;i+=4)results.push(...await Promise.all(tokens.slice(i,i+4).map(async raw=>({original:raw,...await fixLink(raw,settings,choices,overrides,boundedNet,clean,health,cache)}))));
  const changed = results.filter(r=>r.original!==r.url || r.platform==='youtube' || (r.platform&&r.preview&&r.preview!==trim(r.url)[0]));
  const replacements = new Map(changed.map(r=>[r.original,r.url]));
  return {text:text.replace(/https?:\/\/[^\s<>]+/gi,m=>replacements.get(m)??m),links:changed,allLinks:results};
}
export const escapeHTML = text => String(text??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
export function senderLabel(user, mode) {
  if (!user || mode==='none') return '';
  if (mode==='username') return user.username?'@'+user.username:'';
  if (mode==='full_name') return [user.first_name,user.last_name].filter(Boolean).join(' ')||user.username||'User';
  return user.first_name||user.username||'User';
}
