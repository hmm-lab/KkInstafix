# Instagram share fallback in 3.4.3 — 31 December 2026

No changes to providers or request limits. Offline tests reproduce Telegram rejecting a rich preview after an Instagram share code resolved. The native fallback now uses the validated post path and optional carousel index on Instagram. The label retains the cleaned share link. A second test reproduces a reply explicitly marked preview-disabled and verifies the bot keeps the original without resending. These fixtures do not establish playback in Telegram. See the [Telegram link preview options](https://core.telegram.org/bots/api#linkpreviewoptions).

## Optional previews in 3.2.0 — 30 December 2026

The production Worker sends the cleaned original URL as text. For members who opt in, it supplies a separate preview URL to Telegram when the first link qualifies. It does not open that URL, probe providers on a schedule, resolve share codes or copy files. The `/clean` command always uses the original site.

Metadata checks used curated public examples and an identified KkInstafixBot user agent, without following redirects or requesting media. Playback in Telegram remains unverified.

| Platform | Selected hostname | Evidence and limits |
| --- | --- | --- |
| Instagram | fxinstagram.com | Reel C6bfaFzIqqR returned video metadata. DBPVOg2TonD returned an image. The DKMv_h9o_Oj carousel returned image metadata for position 2 and video metadata for position 5. The URL keeps the shortcode and optional position. |
| Reddit | r.embeds.now | The ID-only route for fcim8n returned video and image metadata and 92dd8 returned a text card. The equivalent ID-only vxReddit video route redirected on this check. |
| TikTok | tt.embeds.now | Both 7354154112285527339 and 7340835370520759595 returned video metadata on the handle-free /v/ route. TnkTok accepted the author path but returned 404 for that ID-only form. Opaque share codes stay native. |
| X | fxtwitter.com | The /i/status/ routes for 20 and 266031293945503744 returned image and text metadata. The first photo selection also returned an image. The tested vxTwitter responses had no usable card metadata. |

These results apply to the sampled posts. The Worker never tries a second service. The original link remains visible even if a preview fails. The older catalogue and 2.x evidence below describe historical behaviour.

## Provider retirement — 30 December 2026

Version 3.0.0 disables all third-party preview providers in production. The operator selected manual cleaning with Telegram previews for original destinations. No provider is selected, probed or used as a fallback. Previous preferences are dormant. An unsupported URL gets no preview request. A missing Telegram preview leaves the official link available.

The production tests check outgoing hosts and methods, cleaned links, both group permissions, discarded ordinary posts and the retired storage routes. Earlier provider measurements below apply only to archived versions.

# Provider refresh — 15 November 2026

The running Worker and legacy Python bot share the refreshed catalogue through
`generate-config.py`. Working Instagram (`ee`), X (`vx`), TikTok (`tnk`) and
Bluesky (`bskx`) defaults are unchanged.

## Catalogue changes

| Platform | Change | Evidence |
| --- | --- | --- |
| Instagram | Add `uu` and `zz`; remove obsolete `instagramez.com` option | Both additions returned preview metadata on a real reel. The removed domain redirected to an unrelated advertising host. ZZ is documented by its operator. |
| X/Twitter | Correct `ez` to `xeezz.com`; add `twittpr` | EmbedEZ coverage and FxEmbed domain documentation. Twittpr returned a real text-post card. |
| TikTok | Add `kk` and `fix`; correct `ez` to `tiktokez.com`; remove `vx`, `tik`, `tfx`, `proxitok` | KKTikTok returned direct video, FixTikTok and TikTokEZ returned media cards. The fxTikTok maintainer documents the old vx/tik aliases as unmaintained. Other removed entries were obsolete/unavailable aliases. |
| Facebook | Replace obsolete/ad-redirecting `ez` with current `facebed.seria.moe` mapping | Current Embed Fixer catalogue; profile-only test remains inconclusive for actual reels. |
| Threads | Correct `fix` to `fixthreads.seria.moe` | Current maintainer catalogue; keep documented vx alternative despite an inconclusive timeout. |
| Bilibili | Add `ez` at `bilibiliez.com` | Official coverage; real video produced media metadata. |
| Pinterest | Replace unverified `vxtin.com` and `pin.ez` with `pinterestez.com` | Official EmbedEZ coverage; profile/sample response does not prove every pin works. |
| Bluesky | Remove unsupported `vx` and `cbsky` aliases | First returned 404; second unavailable with no current maintainer-backed listing. Existing working alternatives retained. |
| Spotify | Remove `fixspotify.com` alias | Returned 404 for a known live track; working `fxspotify.com` retained. |
| Reddit | Remove stale `libredd` browser frontend; preserve Redlib with its separate vx preview | Frontend returned 404, and it lacked an embed pairing. No default change. |
| LinkedIn | Stop swapping to unverified hosts | Existing `vxtdin.com` / `lnkedin.ez` entries had no verified maintained implementation. Tracking cleanup continues on LinkedIn's original URLs. |

Instagram's `psln` share parameter is now removed alongside its existing tracking
parameters. It is platform-specific and does not affect YouTube timestamps.

## Interpretation and limitations

`provider-audit-2026-11-15.json` records bounded provider-level HTTP observations.
The original probe's `no-media` label is not a failure verdict: direct video/CDN
responses and text-only X posts can be valid without an HTML media tag. A 403,
profile-only 404, timeout, or access-controlled frontend does not by itself prove
a provider is permanently dead. In particular, XCancel/Redlib browser frontends
are retained with a separate vx embed provider. The checker now distinguishes
usable metadata/media from reachability and rejects login/error cards.

No messages were posted to Telegram during provider testing. Providers can still
fail on private, deleted, age-restricted or region-restricted content. Automatic
rewriting does not wait on provider probes. The per-message provider button
remains the fallback when a particular post fails to render.

## Primary sources

- https://embedez.com/coverage
- https://github.com/seriaati/embed-fixer/blob/main/embed_fixer/fixes.py
- https://docs.fxembed.com/deployment/configuration/
- https://github.com/Knoppiix/InstaEmbedRouter
- https://github.com/okdargy/fxTikTok
- https://github.com/FxEmbed/FxEmbed


## Follow-up: kkclip / kk retired (v2.0.8)

Removed `kkclip.com` (`kkclip`) and `kkinstagram.com` (`kk`) from Instagram's
selectable options after user reports of failed Telegram previews. Both returned
HTTP 200 without `og:image` or `og:video` metadata for the public sample post in a
follow-up check; HTTP success alone does not establish a working embed. The
remaining options are `vx`, `ee`, `uu`, and `zz`, with `ee` still the default.
Old domains remain recognised as input aliases only. Stale saved choices and
backups migrate to the current default, and retry buttons use the reduced list.


## Lexedia gist and comment review (v2.0.9)

Reviewed the [gist and linked comment](https://gist.github.com/Lexedia/bbbde4dbbf628b0bfe8476a96a977a8f?permalink_comment_id=6410035),
including all 11 comments, rather than trusting the table's old “Not broken” labels.
The linked comment specifically recommends [Koutube](https://github.com/iGerman00/koutube).
Probe evidence is in `provider-gist-audit-2026-11-15.json`; requests inspect public
post metadata, not actual playback on every Telegram client.

| Candidate | Decision | Evidence |
| --- | --- | --- |
| `koutube.com` / `koutu.be` | Add one `youtube:koutube` option | Both returned the real sample video's title, image and video metadata. The short hostname is the same service, not a second independent fallback. |
| `boobsky.app` | Add `bluesky:boobsky` | Real image and video posts returned the corresponding image/video metadata. |
| `vxbsky.app` | Restore `bluesky:vx` | Fresh image/video post probes succeeded; the earlier removal was based on older inconclusive evidence. |
| `bskyx.app` | Skip | Operator recommends `bskx.app`; the older hostname supports raw media only. |
| `ddinstagram.com` | Skip | Sample returned 503; newer gist comment reports InstaFix dead. |
| `instagramez.com` | Keep retired | Redirected to an unrelated advertising hostname with no embed metadata. |
| `tfxktok.com` | Skip | Sample returned 500. |
| `tiktxk.com` | Skip | Redirected to the original TikTok page; no direct video metadata. `tnktok.com` returned video metadata for the same post. |
| `vxtiktok.com` | Keep retired | Returned a “Notice” card without media; latest gist comment reports a legal takedown. |
| `fixthreads.net` | Skip | Returned 503; upstream repository is archived. Existing alternate Threads deployment also redirected to a login card for the sample, so Threads playback is not verified by this review. |
| `twitterez.com` | Skip | Redirected to the EmbedEZ homepage without post metadata; existing `xeezz.com` option is retained. |

Native YouTube remains the default; enable the optional preview with
`/setprovider youtube koutube`, and restore it with `/setprovider youtube native`.
Clickable YouTube URLs remain official while the selected provider supplies the
preview. Video IDs, playlists and timestamps survive cleanup. The Koutube
operator documents a public cache listing; leave native selected when that is
undesirable. Existing Instagram/TikTok/Bluesky defaults remain unchanged, and
`kkclip` / `kk` remain retired following the user's direct reports.


## Kyrela FIXERS.md review (v2.0.10)

Compared the [current provider list](https://github.com/Kyrela/FixTweetBot/blob/main/FIXERS.md)
with the active catalogue, then checked candidate routes against public posts.
Evidence is in `provider-kyrela-audit-2026-11-15.json`.

| Added Instagram key | Preview host | Observed evidence |
| --- | --- | --- |
| `to` | `toinstagram.com` | Reel and carousel-post routes returned the matching author's media metadata. |
| `embeds` | `ig.embeds.now` | Reel video metadata and carousel image metadata; use one hostname rather than duplicate aliases of Embeds.now. |
| `revived` | `fkinstagram.com` | Reel video and carousel image metadata. The current InstaFix Revived README lists this community deployment instead of the failed `instagram7.com` hostname. |
| `ins` | `ins.so` | Distinct media endpoints for two posts, 404 on a deliberately nonexistent post, and HTTP 200 `video/mp4` for the reel's media endpoint. |

`ee` remains the default. All four additions use official, cleaned Instagram
click-through URLs and the existing single Retry preview button. Old Instagram7
links are recognised as input aliases and converted to the official destination.
Username-prefixed post/reel URLs from the comparison table are now recognised,
and their query parameters use the same sanitisation rules as ordinary posts.

Other results:

- OGInstagram and its gallery hostname returned HTTP 200 HTML without preview
  metadata on both sample content types; not added on that evidence.
- `instagram7.com` returned 503; the maintainer now documents `fkinstagram.com`.
- `ig.mynameistito.com` worked on the reel sample but returned 404 for the
  carousel sample; omitted from the general-purpose rotation for now.
- `xnstagram.com` returned generic product metadata rather than the reel;
  `fxinstagram.com` returned 403, and `onebigram.com` returned 404. These are
  inconclusive for universal availability, so they are not labelled permanently dead.
- `instagramfix.com` duplicated the same Embeds.now service; no duplicate option.
- `mbedfx.app/ig/...` and `fixembed.app/ig/...` returned reel video metadata, but
  require platform path prefixes. They are documented candidates rather than
  incorrectly configured as simple hostname replacements in this update.
- `fzthreads.com` returned 404 on the sample, Facebook returned a login card,
  and the Spotify candidate returned 503; no verified replacements were established.
- The Bluesky viewer produced image metadata but no video metadata for the video
  sample. Existing Bluesky options already cover both tested media types.
- The additional YouTube host returned no metadata and Imgur redirected to an
  EmbedEZ landing page. Neither was added.

These checks establish usable metadata on the sampled public posts, not playback
in every Telegram client, every media size, or every account visibility setting.

## Runtime monitoring (2.1.0)

The catalogue is unchanged in this release. Hourly checks rotate four preview
backends using fixed public samples. Two curated samples must fail while a
control provider succeeds on both before a check counts as a confirmed failure.
Three confirmed checks cause a six-hour skip; successful checks recover the
backend. Profile observations, HTTP 403/429 and timeouts cannot quarantine.
This is conservative sampled evidence, not a live guarantee for every provider
or every post. Saved chat choices remain intact; `/fallback off` disables cached
health-based switching. See [runtime details](README.md#background-provider-monitoring).

## Sanitisation regression corpus (2.2.0)

`test/fixtures/sanitisation.json` supplies representative content-path fixtures
for every configured platform, plus short YouTube URLs/Shorts and changing
Instagram share-token names. These are offline fixtures, not live availability
claims. Tests run each fixture through every configured provider, compare
functional paths and queries, re-clean official URLs, and normalise pasted proxy
URLs. They retain YouTube playlist/index/timestamps and timestamp fragments,
Instagram carousel indexes, Facebook comment IDs, Bilibili part selection and
Xiaohongshu access tokens while removing tracking. No provider is added or removed
in 2.2.0. Per-post retry history also treats browser aliases sharing a preview
backend as one attempt.

## Reddit share attribution regression (2.2.1)

A reported Reddit post URL retained `share_id`. Added a Reddit-scoped rule to the
shared configuration, leaving functional comment-navigation parameters intact.
The fixture corpus now includes that post path and checks every Reddit option.
Runtime tests cover official links, inline output, `/clean`, and cleanup of
already stored targets on retry, including exhausted provider history. This is a
cleanup correction; provider selections and availability claims are unchanged.

## Retry UX and cached health (2.3.0)

No provider mappings changed. Retry displays the active backend and position,
continues cycling, and preserves explicit browser destinations. Cached background
health expires after thirty seconds; it remains sampled evidence rather than a
playback guarantee. `/refresh` changes only the selected preview request URL and
does not claim to force Telegram to regenerate its cache. User opt-outs/mutes and
other preferences are not cached. See the runtime README for recovery semantics.

## Free-tier probe bounds (2.3.1)

Production checks now rotate two backends per hourly batch rather than four.
Metadata prefix reads stop at 8 KiB; if that prefix is truncated and contains no
usable metadata, the result is uncertain rather than a failure. This preserves
conservative quarantine rules while reducing CPU/network work. No catalogue
mapping or default changed.

## Provider expansion and music (2.4.0)

The catalogue now has 23 platforms / 57 options. Added FurTrack `fix` →
`furtrack.owo.lgbt` for `/p/<numeric photo ID>` only. Two real posts returned HTTP
200 with distinct titles, photographer attribution and `og:image` URLs on
FurTrack’s own image host. This is metadata evidence, not proof of playback or
long-term availability. Invalid `/p/1` returned “Post not found”, which the checker
now rejects. Other FurTrack paths stay native. The hourly rotating health check
uses a single observation sample and does not quarantine this sole backend.

Candidate Imgur `imgurez.com` was not added: the single-image example and a gallery
redirected to `embedez.com/download`, with generic/missing metadata. This observation
does not prove the service is permanently broken; a valid working post is needed
before enabling it. Native Imgur links continue receiving generic tracking cleanup.

Songlink and Albumlink encoded redirect URLs were verified using Spotify track
`4PTG3Z6ehGkBFwjybzWkR8` and album `4C4LvbYS0pxXLW5sGD9EK5` respectively. The
returned titles matched the requested song/album. This implementation deliberately
uses redirects rather than the music API. No new automatic music rewrite default
is introduced. Input validation accepts supported service content paths only;
Spotify short share hosts are passed to Songlink for resolution, without Worker
fetches. See `provider-expansion-2.4.0.json` for exact public test URLs and limitations.

Primary references: [FurTrack photo](https://www.furtrack.com/p/826598),
[FurTrack proxy](https://furtrack.owo.lgbt/p/826598),
[EmbedEZ coverage](https://embedez.com/coverage),
[Songlink redirect documentation](https://github.com/kweiberth/songlink-docs),
and [Songlink/Odesli](https://odesli.co/). The comparison bot’s
[configuration](https://github.com/campfred/tg-previewsynth-bot) supplied candidate
hosts; provider responses, rather than its list alone, determined activation.


## Provider fallback and rechecks in 2.4.1

Automatic fallback, legacy retries and manual repairs share the same candidate
filter. Browser-only aliases cannot act as preview backends. Retry and repair
exclude the active backend, preserve deliberately selected browser destinations,
and keep the existing preview when no alternative qualifies. Automatic fallback
uses the original URL when every backend is quarantined. An explicit
`/fallback off` still keeps the selected backend.

New public content samples let X and TikTok meet the existing two-sample
corroboration requirement. One slot in a two-provider hourly batch can recheck a
quarantined provider after three hours. The other slot advances the usual
rotation. The added samples are covered by mocked probe tests. Availability
depends on what the providers return when the scheduled check runs.

## Instagram provider refresh — 26 November 2026

Checks used the Telegram crawler user agent on the reported reel
`DgKDChjK7IP`, the existing public reel and carousel samples, and a recent reel
and photo. Missing-post controls checked whether providers returned error cards.

| Provider | Result and decision |
| --- | --- |
| `ig.embeds.now` | Returned video metadata on all three reels and image metadata on the carousel and photo. Moved to the default. |
| `uuinstagram.com` and `toinstagram.com` | Returned video or image metadata for all five public samples. Placed first in Retry after the default. |
| `zzinstagram.com` | Returned video metadata for all three reels and redirected the carousel and photo to images. Retained. |
| `fxig.seria.moe` | Returned video metadata for the reported reel and the existing reel and carousel samples. The recent reel returned 404 and the photo request timed out. Replaces `vxinstagram.com`, which returned 404 on every sample. |
| `ins.so` | Returned media metadata for the reported reel, existing samples and photo. The recent reel returned 404. Retained as the last alternative. |
| `eeinstagram.com` | Returned an HTTP 200 “Post not found” card for all three reels and media for the carousel and photo. Retired from preview selection. |
| `fkinstagram.com` | Returned HTTP 503 on every sample. Retired from preview selection. |

The old provider domains are accepted as pasted links. Stored choices for
retired providers fall back to the new default. The checks verified response
metadata and direct image responses. Telegram playback depends on its crawler
and client. This update adds no per-message probes or D1 migrations.

## Provider refresh — 5 December 2026

Requests used the Telegram crawler user agent and public examples. Instagram
samples covered the reported reel `DgKDChjK7IP`, reel `C6bfaFzIqqR`, carousel
`DKMv_h9o_Oj` with `img_index=2`, photo `DBPVOg2TonD`, and missing
`AAAAAAAAAAA` as a control.

| Provider | Observation and decision |
| --- | --- |
| Instagram `embeds` | Returned video metadata for both reels and image metadata for the carousel and photo. Remains the default. |
| Instagram `vx` → `fx` | `fxig.seria.moe` returned HTTP 404 on all four public samples. `fxinstagram.com` returned video on both reels, images on the carousel and photo, and 404 on the missing control. |
| Instagram `zz` | Redirected the reported reel to `hhinstagram.com`, which supplied matching video metadata. The other samples returned usable metadata directly. |
| EmbedEZ for X, TikTok and Reddit | Sample links redirected to `embedez.com/download`. The final pages contained matching post metadata, including video for the sampled TikTok. The catalogue entries stay selectable. |
| TikTok `kk` | Both sampled video routes redirected to `v16m.tiktokcdn-us.com`. The mxmtoon sample resolved to HTTP 200 `video/mp4`. |
| X health controls | The previous second sample returned a missing-post card or timed out. `BarackObama/status/266031293945503744` returned matching text and photo metadata from both VX and FxTwitter. |

The replacement uses a different key so that health observations for the
retired VX host do not carry over. Saved choices and imports use Embeds.now.
The old host remains recognised on pasted links. The open-source FxInstagram
[maintainer documentation](https://github.com/mynameistito/fxinstagram/blob/main/README.md)
describes supported URL shapes.

Only the observed cross-host routes are accepted during Worker probes. Each
provider check still allows at most one redirect and reads at most 8 KiB of
metadata. The catalogue changes require no D1 migration or additional request
on normal link shares. These checks verify provider responses. Telegram playback
needs a staging chat check.

## TikTok browser click-through

Browser requests for `@mxmtoon/video/7354154112285527339` and
`@legendaryjay_/video/7340835370520759595` redirected from `tiktokez.com` to
the corresponding EmbedEZ pages. A ranged request for the mxmtoon clip
returned HTTP 206 `video/mp4` bytes from `proxy.embedez.com`. Browser
requests to `tnktok.com`, its direct subdomain and `fixtiktok.com`
redirected the same samples to `www.tiktok.com`.

`vm.tiktokez.com` and `vt.tiktokez.com` route unresolved short tokens to
EmbedEZ with the matching TikTok share URL. Canonical links use
`tiktokez.com`. The Telegram preview provider is selected independently.
These checks ran outside India. No network requests or database writes
were added to the repost path.

## Instagram and Facebook provider expansion

Public checks on 10 December 2026 used Telegram's crawler user agent.
Instagram samples included the reported reels `DgKDChjK7IP` and `DeTdd8XTHcY`,
plus a third reel, a photo and a carousel. Facebook samples included reels
`1134423309335584` and `1056346190744779`, short share `18WMhEx3aR`, Watch video
`1664876787784263` and public photos. Missing-post controls exercised error pages.

| Provider | Evidence |
| --- | --- |
| Instagram mBedFX (`mbed`) | Both reported reels returned playable MP4 bytes. The photo and carousel returned media. The sample carousel returned the same preview for its default view and `img_index=2`. |
| Instagramfix (`igfix`) | Both reported reels returned playable MP4 bytes, and the photo and carousel had image metadata. The provider is affiliated with Embeds.now. |
| Facecot (`cot`) | The sampled reel and short share returned playable MP4 bytes. Watch and photo links returned media metadata. A missing post returned a generic Facebook image with HTTP 200. |
| FB Embeds.now (`embeds`) | The sampled reel and short share returned playable MP4 bytes. Watch and photo links returned media metadata. |
| Facebook mBedFX (`mbed`) | The sampled reel and short share returned playable MP4 bytes on recheck. The sampled Watch video returned a thumbnail only. |

The shared mBedFX hostname uses `/ig/` and `/fb/` to identify the platform.
Video repair checks require video evidence on explicit Facebook video paths.
Facebook's scheduled observation now uses the first public reel above.
The previous defaults, Instagram `embeds` and Facebook `bed`, remain in place.
The scheduled batch size, per-repair fetch limits and D1 schema are unchanged.
Provider checks covered responses and ranged media requests. Rendering in the
Telegram release chat is still pending.

## Tracking cleanup across providers

The X link reported on 11 December 2026 carried `ref_src` and `ref_url` from an
embedded post. The cleanup rules now remove those referrers on X, Twitter and
all configured X preview hosts. The offline sanitisation fixtures exercise
every configured provider, including pasted proxy links and functional query
parameters. Provider availability is checked separately.

## Sources for saved previews

The saved-media path starts with mBedFX for Instagram, Facecot for Facebook,
and FxTwitter for X. Public samples returned media metadata on mBedFX's
`/_media/`, Facecot's `/media/` and X's `pbs.twimg.com/media/` routes. The
download policy also allows X's video CDN on its known clip paths. The bot
checks the response MIME type and declared length, streams the complete file to
R2, and skips generic error or thumbnail-only responses for known video URLs.

Reddit acquisition uses vxReddit post metadata. A public photo returned a JPEG
from `i.redd.it`. Two public Reddit test videos returned MP4s with audio and video
streams from `renders.vxreddit.com`. The tested conversion route used the same
Reddit-hosted input playlists across both redirects. The Worker follows only
that observed route for vxReddit.

RedditEZ can provide a second download source through EmbedEZ. The saver
accepts its MP4 renderer for matching Reddit-hosted video and audio tracks
with empty custom headers. It also accepts its observed redirect to a packaged
Reddit MP4. The fallback stays within the 22-second Reddit download deadline.
A public post that returned 404 from the vxReddit renderer yielded a 14.9 MB
MP4 with video and audio through EmbedEZ. If both sources fail for a known
video, the preview offers **Retry video**.

## Direct Reddit post URLs

The public `redd.it/fcim8n` share resolved to `www.reddit.com/comments/fcim8n`.
vxReddit returned video metadata for this path without a subreddit and for a
second public post. Both cards declared `og:type=video.other`. The local
playback check recovered the second post through the existing EmbedEZ fallback
after a 404 from the primary renderer. Its 14,899,312-byte MP4 had video and
audio. Offline tests also remove the stream URL to check that a declared
video cannot silently become a photo. No new renderer was added.

### Direct short post IDs — 29 December 2026

Two public `redd.it` shares, including `fcim8n`, returned 301 redirects to
`www.reddit.com/comments/<id>` with the same ID. One request exceeded the
Worker's two-second expansion timeout and produced no preview. vxReddit
served video metadata for both direct post paths. The Worker can now build
those paths locally, skipping one network request per uncached short link.
This applies only to simple post codes on the exact `redd.it` host. Media
subdomains, opaque subreddit shares and named routes retain their previous
handling. Provider choices and download deadlines are unchanged.
With no request to the shortener, the built Worker saved both MP4s in
local R2. `ffprobe` found video and audio in each. Telegram delivery was
simulated for these checks.

## TikTok playback and short shares — 28 December 2026

The previous public short link `ZNew2Xa1j` redirected to the TikTok homepage.
The bot used to cache that result and replace the post with the home URL.
The offline regression test now covers this response, including the cleaned
click target and undo. The replacement live fixture `ZGdX34HQg` redirected
to video `7708770474159033608`. The built Worker saved a 2,151,657-byte
MP4 with video and audio in the local playback test.

KKTikTok returned `v19.tiktokcdn-us.com` for videos `7340835370520759595`
and `7266997617014426922`. Both downloads had H.264 video and AAC audio
according to ffprobe. The saver accepts this exact host on the existing
HTTPS clip path. No wildcard CDN, extra provider or scheduled probe was
added. The EmbedEZ error card for the old sample included a generic image
and an encoded apostrophe in its failure title. It no longer counts as
successful metadata. These checks used simulated Telegram delivery.

## Saved-media playback — 13 December 2026

| Platform | Saved-media sources | Evidence |
| --- | --- | --- |
| Instagram | mBedFX, then Embeds.now | The reported Reel supplied the same shortcode in both providers' MP4 routes. The mBedFX JSON API returned ordered media for a public carousel. |
| Facebook | Facecot, then Embeds.now | Both providers supplied video metadata for Reel `1134423309335584`. Embeds.now returned a 9.1 MB MP4 for that exact ID. |
| TikTok | TNKTikTok, then KKTikTok | A public video returned MP4 through both services. The saver accepts only the observed TikTok CDN redirect hosts and paths. TikTokEZ remains the main click-through, with KKTikTok as the alternate. |
| Reddit | vxReddit | Its gallery template emits one Open Graph image tag per entry. The existing audio renderer accepts matching Reddit playlists, including the observed versioned HLS playlist names. |

Use the release playback check for actual media streams. Source responses can
change independently of the bot. The in-chat controls preserve the existing
provider choices and let users retry a playable copy.

Sources: [mBedFX API contract](https://github.com/shamu4life/mbedfx/blob/main/docs/API.md)
and [vxReddit gallery template](https://github.com/dylanpdx/vxReddit/blob/main/templates/image.html).

## Instagram post links to Reels — 29 December 2026

For three public Reels shared as `/p/<shortcode>/`, mBedFX returned the
matching `/reel/<shortcode>/` address and one video. The API and the HTML
card pointed to the same `/_media/ig%3Ap%3A<shortcode>/0` file. With the
API path enabled, all three downloads needed two requests each. Each file
contained 720 × 1280 video and audio, as verified with ffprobe.

The photo and carousel controls returned matching `/p/` addresses and
image entries. The carousel's HTML card advertised video despite the photo
list, so the Worker keeps using the ordered image entries for that case.
The direct video path requires a matching shortcode and a single video.
Tests use local Telegram responses and temporary storage. Provider order,
timeouts, the storage budget and scheduled checks are unchanged.

## Backup providers — 29 December 2026

The Worker keeps every default. Seven new preview options bring the catalogue
to 67 choices across 23 platforms. Six use the same [Embeds.now service](https://embeds.now/)
on different platforms. The second Threads alternative uses [FzThreads](https://github.com/AvianJay/fzthreads).

| Platform | Decision | Public sample evidence |
| --- | --- | --- |
| Instagram | Try FxInstagram, mBedFX and Instagramfix after Embeds.now. | Each returned video metadata for four Reels, video metadata for a Reel shared as a post and cards for a photo and carousel. Two FxInstagram clips had video and audio. UU and TO sent several requests back to Instagram. Ins.so timed out. |
| Reddit | Put `r.embeds.now` and RedditEZ ahead of RX and RXY. | The new host returned two video cards and two non-video cards. One MP4 had video and audio. The other returned HTTP 502 twice despite valid metadata. RX returned 502 and RXY returned 404 on both video posts. Keep vxReddit first. |
| TikTok | Prefer KK and Fix before `tt.embeds.now` and EZ. | All three returned direct video or video metadata on both samples. A download through the new host had audio and video. The clickable TikTokEZ link is unchanged. |
| X | Add `x.embeds.now` after VX and FX. | Both public posts returned matching text cards. XCancel still uses VX for previews. |
| Bluesky | Move Bskye ahead of Bsyy and add `bs.embeds.now`. | Both Bskye and the new service advertised video on the clip while Bsyy only provided a card. The new service returned a playable file with audio. |
| Threads | Add `fzthreads.com` and `th.embeds.now` before VX. | Both and the default recognized the public example on the Embeds.now site. VX returned 503. A second post was unavailable across services. |
| Spotify | Add `sp.embeds.now` after FX. | Both track cards matched the requested titles. |
| Facebook | Retain the current four options. | Facebed and Facecot supplied video metadata on two Reels and a Watch link. An additional candidate returned 502 on all three. |

The checker inspected public HTML or direct media with a Telegram crawler
user agent. A successful card does not guarantee the linked file is available.
Access blocks and timeouts alone did not trigger removal. The built Worker
also passed five playback samples and four previously reported links using
temporary storage and simulated Telegram responses.

The Worker uses `worker_priority` for preview ordering. New keys are appended
in the Python catalogue because its old Telegram buttons store numeric indices.
The native download sources, the three-candidate repair limit and the hourly
batch of two checks stay the same. The scheduled Reddit check requires video
on one known clip. It remains observation-only, so a bad result cannot disable
a provider for ordinary posts. Threads now checks a post instead of a profile.

## Instagram video recovery, 29 December 2026

An Embeds.now check from the Worker returned HTTP 403 while FxInstagram
returned video metadata. This observation alone does not establish a lasting
outage. Keep the preview order and the first two download sources unchanged.

With the two usual download sources unavailable in a local simulation,
the bundled Worker recovered two public Reels and three video posts from
FxInstagram. For the latter three the simulated mBedFX response identified
a Reel without supplying its media. Each FxInstagram card linked to
`https://fxinstagram.com/video/<shortcode>.mp4`. The five real files were
4.8 to 22.0 MB. ffprobe found 720 × 1280 video and an audio stream in each
saved copy. The separate photo and carousel controls offered no video.
Telegram responses and storage were simulated.

The Worker only tries this route for known videos, with fallback enabled,
when the provider is off cooldown and enough requests remain for delivery.
It uses at most two extra requests inside the original deadline. No new
scheduled probes, database tables or bucket permissions are required.

## Instagram backup timing and redirects, 29 December 2026

In a simulated outage, Worker 2.5.8 waited the full 26 seconds for a stalled
Embeds.now response and never tried the working FxInstagram source. For five
public clips, Embeds.now returned HTTP 302 at the matching relay address. Each destination provided a complete H.264 video
with AAC audio. The responses used the first media item and a single
`scontent` or `scontent-*` host under `cdninstagram.com`.

Worker 2.5.9 keeps mBedFX first. When both backups fit, the Worker prefers
FxInstagram because its direct path took two requests and the redirected
path took three. The new order affects downloads of known videos only.
With FxInstagram stalled, the Worker moved on after ten seconds and delivered
one video in the simulation. If the first source has taken longer, the
Worker reserves at least half of the remaining time for the last provider
while waiting for FxInstagram to start.

The built Worker recovered all five clips through each backup independently.
Each saved file had 720 × 1280 video and audio. These tests used real public
media, simulated failures of earlier sources, local storage and simulated
Telegram responses. No temporary CDN addresses were recorded here. The last
hop costs at most one additional request under the existing request cap.
The preview catalogue and scheduled checks are unchanged.

## RedditEZ single photos and late metadata, 29 December 2026

The previous fallback treated every RedditEZ image as a video thumbnail.
Two public single-photo cards pointed to the original media item via
`content.media.0.source`. Each redirect led to the same `i.redd.it` JPEG
as the vxReddit and Embeds.now cards. The two files measured 750 × 756 and
3024 × 4032 pixels. Both reached local storage and simulated Telegram photo
delivery with the primary provider unavailable.

A separate response placed the Open Graph title around byte 198,000.
The normal layout placed it around byte 4,300. Only the layout with the
recognised inline stylesheet receives a larger read allowance. The Worker
discards that stylesheet as it reads, caps total input at 256 KiB, and
keeps the same 32 KiB metadata window. It stops at the end of the head.

The fallback also delivered two public clips with audio through the renderer
and the packaged media route. Tests cover a split closing tag, excessive or
unclosed styles, unexpected redirect hosts, non-JPEG content, video evidence,
gallery covers, cache reuse, disabled fallback and the delivery request reserve.
Provider order, scheduled checks, expiry and storage caps stay unchanged.

## Instagram carousel selection, 30 December 2026

The public carousel sample `DKMv_h9o_Oj` returned 17 ordered items from
mBedFX. The first and second photos were distinct JPEGs at 1440 × 1800
and 1440 × 1796 pixels. The fifth item was a 720 × 898 H.264 video.
All three files served by the local Worker matched the corresponding
provider downloads byte for byte. Telegram delivery was simulated.

The Worker translates the shared one-based position to the zero-based
media path and checks both the shortcode and the slot in the returned list.
The photo requests followed one approved Instagram CDN redirect each.
The MP4 came directly from mBedFX. The normal album path, preview
catalogue and scheduled probes are unchanged.

## Reddit video recovery, 30 December 2026

Embeds.now returned matching video metadata for two public Reddit posts.
One direct MP4 returned HTTP 502. The other returned 13,822,168 bytes with
720 × 720 H.264 video and AAC audio. The short and subreddit links both
identified the same post and file. A single-photo post had no video tags.

With the vxReddit renderer and RedditEZ returning simulated 503 responses,
the local Worker fetched the second clip through Embeds.now. The signed
file matched the stored bytes. Telegram delivery was simulated. The mixed
results support keeping vxReddit first and using the direct MP4 only for
confirmed videos. The preview catalogue and scheduled checks are unchanged.

## 31 December 2026 — Facebook share Reel regression

The reported `/share/r/1EhbtyNJnP/` returned HTTP 302 pointing directly to
`/reel/2727954357720978/` with tracking parameters. Metadata-only HTML probes
with Telegram's crawler user agent returned HTTP 200 from both
`fb.embeds.now/reel/2727954357720978/` and
`facecot.com/reel/2727954357720978/`, with video, image and title metadata.
Both providers also returned video and image metadata for the earlier public
Reel `1134423309335584`. Facebed returned video but no image metadata on both.
Use the existing Embeds.now family for numeric Facebook Reels. No media bytes
were downloaded during this check; metadata is not proof of client playback.
The Worker sends at most one official header-only request for the first eligible
Facebook share, never follows the redirect, and makes no provider requests.
Other share destinations remain native; no storage or paid services are added.
Rollback: restore the verified 3.4.5 Worker.

### Instagram Reel metadata fallback (31 December 2026)

The reported Reel `Dhh7nWQIiGi` returned a timeout then HTTP 502 from
FxInstagram. mBedFX and ig.embeds.now returned matching canonical post
metadata with cover image only. mBedFX explicitly reported age-restriction
and the sign-in requirement; Instagramfix reported login restriction,
and zzinstagram returned an error. The earlier `Dgp27zQpqFh` sample likewise
returned HTTP 404 from FxInstagram and cover-only metadata from mBedFX.
The public control `DgrnhZuxR28` returned matching video metadata from
both FxInstagram and mBedFX; a missing-post control returned no usable card.
Metadata-only HTML requests used the Telegram crawler user agent; no
advertised media URLs were fetched. Keep FxInstagram as primary and try
mBedFX for a missing canonical Reel card only. Do not retry an explicit
access restriction without a cover. Both requests are limited to 2.5
seconds and a 32 KiB inspection window; do not follow redirects, store
metadata, download media or bypass sign-in. Native fallback retains the
original if neither card is usable. Metadata is not a guarantee of
Telegram playback or card rendering.

### TikTok short shares and Facebook Watch/video routes (31 December 2026)

- The previously verified TikTok short code `ZGdX34HQg` returned a direct
  HTTP 301 to the same numeric video ID `7708770474159033608` from all
  three official share forms (vm, vt and the main /t/ route). The expired
  control `ZNew2Xa1j` redirected to the homepage and is not promoted.
  `tt.embeds.now/v/7708770474159033608.html` and the earlier video control
  `7354154112285527339` both returned HTTP 200 with video, cover and
  matching canonical post metadata. One header-only check per eligible
  short link is sufficient.
- Facebook Watch `1664876787784263` returned HTTP 302 to the named
  profile-video route with the identical ID. `fb.embeds.now/watch/?v=1664876787784263`
  and Facecot's matching Watch path returned HTTP 200, video and image
  metadata. The bare `/videos/<ID>/` variation did not return usable
  metadata from Embeds.now. Use its ID-only Watch query for Watch and
  named video paths rather than forwarding the author handle.
- Reddit's public opaque share examples from r/space and r/videos
  returned HTTP 403 to the official header probe. This is inconclusive,
  so keep their native routing instead of adding unreliable lookups or
  sending opaque codes to a preview service.

Checks read only HTTP redirect headers or bounded HTML metadata; no
advertised video, image or audio URLs were fetched. No provider defaults
changed, no new storage was introduced and no client playback is claimed.
