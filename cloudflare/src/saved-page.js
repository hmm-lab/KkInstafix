import {escapeHTML as h} from './links.js';
import {hex} from './security.js';

const styles=`
:root{color-scheme:dark;background:#0e1219;color:#f3f6fa;font:16px/1.5 system-ui,sans-serif}
body{margin:0 auto;max-width:46rem;padding:0 16px 32px}
header,figcaption,a{display:flex;align-items:center;gap:8px}
header,figcaption{justify-content:space-between;flex-wrap:wrap}
header{padding:18px 0;font-size:14px}
b{display:flex;align-items:center;gap:8px;letter-spacing:-.02em}
b:before{content:"";border:6px solid transparent;border-left:10px solid #65e6be;border-right:0}
time,figcaption,p{color:#adbacc}
time{font-size:12px}
figure{margin:0 0 24px}
h1+figure,p+figure{margin-top:24px}
video,img{display:block;object-fit:contain;width:100%;max-height:65vh;max-height:65svh;border-radius:14px;background:#07090c}
figcaption{margin-top:12px;font-size:14px}
a{box-sizing:border-box;min-height:44px;padding:9px 16px;border-radius:24px;background:#65e6be;color:#08201c;font-weight:650;text-decoration:none}
a:hover{background:#95f2d6}
a:focus-visible{outline:3px solid #fff;outline-offset:3px}
h1,p{margin:0;overflow-wrap:anywhere}
h1{font-size:clamp(20px,4vw,26px);line-height:1.25;letter-spacing:-.025em}
p{margin-top:8px}
`;

export function savedPage({head,headers,context,media,album,video,expires}) {
  const nonce=hex(crypto.getRandomValues(new Uint8Array(16)));
  const pageHeaders={...headers,'Content-Type':'text/html; charset=utf-8',
    'Content-Security-Policy':`default-src 'none'; style-src 'nonce-${nonce}'; media-src 'self'; img-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`};
  if(head)return new Response(null,{headers:pageHeaders});
  const title=h(context?.title||(video?'Saved video':'Saved image'));
  const description=h(context?.description??'');
  const date=new Date(Number(expires)*1000),utc=date.toUTCString();
  const meta=video?`<meta property="og:video" content="${h(media)}"><meta property="og:video:type" content="video/mp4">`:
    `<meta property="og:image" content="${h(media)}">`;
  const files=[media,...album];
  const figures=files.map((url,index)=>{
    const download=new URL(url);
    download.searchParams.set('download','1');
    const src=h(url),label=video?'Video':files.length===1?'Photo':`Photo ${index+1} of ${files.length}`;
    const player=video?`<video controls playsinline preload="metadata" src="${src}"></video>`:
      `<img src="${src}" alt="${label}"${index?' loading="lazy"':''}>`;
    return `<figure>${player}<figcaption>${label}
<a download href="${h(download.href)}" aria-label="Download ${label.toLowerCase()}">
<svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 2v11m-5-5 5 5 5-5M3 14v3h14v-3"/></svg>
Download</a></figcaption></figure>`;
  });
  return new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title><meta property="og:title" content="${title}">
${description?`<meta property="og:description" content="${description}">`:''}${meta}
<style nonce="${nonce}">${styles}</style></head>
<body><header><b>KkInstafix</b><time datetime="${date.toISOString()}">Expires ${utc.slice(5,11)}, ${utc.slice(17,22)} UTC</time></header>
<main>${figures[0]}<h1 dir="auto">${title}</h1>${description?`<p dir="auto">${description}</p>`:''}
${figures.slice(1).join('')}</main></body></html>`,{headers:pageHeaders});
}
