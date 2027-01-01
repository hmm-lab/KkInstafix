# KkInstafix on Cloudflare

## Version 3.4.7

The production entry point is `src/worker.js`. It accepts commands and visible post links in approved groups. It discards unrelated messages before database admission. For eligible posts the Worker checks the sender’s group preference, claims the update once and sends a reply with compact clickable labels for cleaned HTTPS links. Telegram is asked to display the first preview above the labels. Manual /clean keeps copyable raw URLs. For an eligible Instagram, Facebook or TikTok share link, the Worker reads one redirect header from the original site without following it. It never inspects media or checks post visibility. Retired `/saved/` URLs return HTTP 410 even if storage is accidentally attached.

An `/optout` records the sender ID and group ID in the existing preference tables and turns external previews off. `/optin` removes the opt-out. An explicit `/clean` uses the original site regardless of preferences. The bot honours existing group pauses and muted senders for automatic replies. A confirmed private `/deleteme` clears legacy records, opt-outs and preview choices, restoring the current default. No new post bodies, links, media or per-user usage statistics are stored.

## Sender credit

Automatic single-link replies use italic *Shared by @username* with the name linked to the cleaned official URL. Existing multi-link formats and Instagram credits are preserved. The fallback is a safe Telegram first name, then a neutral platform label. One extra indexed D1 query per eligible message checks existing attribution and sender settings. A hidden credit keeps the platform label. No names are stored or included in preview requests. No additional HTTP requests or schema changes are required. Restore the 3.4.5 Worker to revert the cross-platform credit and Facebook preview changes.

## Link-only replacement

The Worker sends the compact cleaned reply first. Every label is a Telegram text_link entity pointing to its original destination, never its preview service. Duplicate platform labels are numbered. Telegram can return separate italic spans for the credit prefix and name. The receipt must still match each exact destination, link offset and name. The staging and production receipt checks allow only a single trailing-slash difference in a returned preview URL (including before an unchanged query). The clickable official destination must still match exactly. Failed staging checks report comparison flags, bounded network status codes and cleanup results without exposing URLs, Telegram messages or sender details. It permits a single deletion attempt only for new automatic posts consisting entirely of supported plain URLs. It checks every token and requires the Telegram receipt to match the bot, chat, source message, sender and exact label text and all text_link offsets, lengths and cleaned official URLs. A missing, changed or edited source snapshot prevents deletion. Commands, media, captions, mixed text, extra unsupported links and past history stay untouched. When Telegram explicitly marks the accepted reply’s preview disabled or returns an unexpected preview URL, keep the source without another send. Missing preview options alone do not prove failure. A confirmed text reply can still be enough to remove the source when the app renders no card; for eligible Instagram Reels, Reddit posts, Facebook videos, TikTok videos and X posts the Worker first checks that the chosen provider advertises matching card metadata. Keep the original when resolution or metadata checks fail or are inconclusive, or Telegram rejects a rich or native preview.

The durable sending claim prevents duplicate replies and deletion retries. The delivery state records `link_removed`, `delete_denied` or `delete_unconfirmed` without saving post content. When an automatic reply preserves its source for a preview issue, the same state column records `preview_unresolved` (share lookup or card metadata failed), `preview_unconfirmed` (transient, incomplete or access-denied card check), `preview_restricted` (explicit provider restriction without a usable public card), `rich_rejected` (a rich preview needed a native fallback), `preview_rejected` (native preview rejected), `preview_disabled` (Telegram explicitly disabled an otherwise accepted preview) or `preview_mismatch` (Telegram returned a different URL). These are terminal states. No URL, Telegram response or user identity is stored with them. A timeout can leave the result unknown. The bot cannot restore a deleted source.

## External preview preferences

- External previews are on by default for supported automatic posts. `/embeds` explains the recipients and current choice. `/embeds off` saves an explicit `off` marker in `user_settings` under `external_previews_v1` for the sender and group. `/embeds on` records the time of re-enabling, so delayed posts before that time stay native. Existing positive timestamps and automatic reply opt-outs are honoured. Resuming after `/optout` retains native previews; `/embeds on` can re-enable them. Prior versions deleted the preference when a member disabled previews, so there is no way to distinguish those historical choices from users who never set a preference. Notify members of the new default and controls before sharing further posts. Rolling back to 3.3.0 treats an `off` marker as native and returns unspecified choices to native previews.
- Only the first cleaned link in an automatic reply can use the fixed routes in `src/embeds.js`. Each clickable label still targets the original destination. The Telegram preview URL carries an identifier plus an optional media position. It omits the author handle, post title and tracking codes. The Worker only makes the bounded card metadata requests described below; native sites are contacted by Telegram except for the one permitted share redirect HEAD. See [provider evidence](PROVIDER_REVIEW.md).
- For a simple canonical Instagram Reel (including a resolved Reel share), check FxInstagram's public HTML with a 4.5-second limit. If missing/unusable or an unrestricted still image, try mBedFX once with a 5-second limit, preferring a matching video over a still. An explicit restricted cover is accepted without another lookup; an explicit restriction without a cover stops external fallback. If neither provider has a usable card, try the native preview and keep the original.
- For the first eligible Reddit post, Facebook Reel or Watch video, TikTok video or X post, make one 4.5-second metadata request on the exact existing ID-only provider path. Require a matching official post, title and image/video tag (or a real text description for Reddit and X discussion posts). A wrong or missing confirmed card uses the native preview; an inconclusive timeout, 429/5xx, incomplete head or Worker access denial lets Telegram use its ordinary existing card route but preserves the original. Never retry a denied request or seek a different provider. Explicit access restrictions in a card are not bypassed. No checks for manual cleaning, opted-out users, disabled external previews, later links, unsupported routes or unverified share codes. Per check, inspect at most 32 KiB of HTML head, no media downloads, redirects, tracker values, identities or stored URLs. The existing per-invocation budget covers up to two extra metadata requests without paid services, schema changes or scheduled traffic.
- Accept Instagram `/share/<code>`, `/share/p/<code>` and `/share/reel/<code>` links. If the first link is one of these and external previews are enabled, make one budgeted HEAD request (5-second timeout) to the exact cleaned Instagram URL. Allow only a directly returned HTTPS Instagram post/reel URL. Never follow the redirect, send cookies or credentials, read response bodies or store URLs. Keep the official cleaned share link in the text and send only the resolved post ID to the existing FxInstagram preview route. Fall back to native and keep the source if resolution or preview submission fails. No header check for manual cleaning, opted-out users, protected messages or subsequent links.
- Facebook `/share/r/<code>`, `/share/v/<code>`, `/share/p/<code>` and `/share/<code>` are cleaned, including removal of `mibextid`. Direct numeric Reel links use `fb.embeds.now/reel/<ID>/`; Watch links and numeric profile-video routes use `fb.embeds.now/watch/?v=<ID>`. The first Facebook share may be resolved through one HEAD request to the exact cleaned `www.facebook.com` path. Accept only a directly returned supported Reel or Watch/video route on the official Facebook hosts; other destinations use native preview fallback and retain the original. Manual cleaning and disabled external previews do not resolve share codes. The clickable destination remains the cleaned official link. See the [provider evidence](PROVIDER_REVIEW.md).
- TikTok `vm.tiktok.com/<code>`, `vt.tiktok.com/<code>` and `www.tiktok.com/t/<code>` links are resolved only when first and external previews are enabled. Make one HEAD request to the exact cleaned official short URL (5 seconds). Only a direct HTTPS `@<handle>/video/<numeric ID>` redirect on the official TikTok host qualifies. Build `tt.embeds.now/v/<ID>.html` without the handle or tracking parameters. Reject expired, homepage, photo, login, chained and offsite redirects; native fallback retains the original. Manual cleaning and opted-out posts never resolve shares. Reddit opaque share URLs remain native after the official site blocked header checks.
- On a confirmed Telegram rich-preview rejection, retry once using the official URL and preserve the original. For a resolved Instagram, Facebook or TikTok share, use the direct official post path (and optional Instagram carousel position) for this native preview. Keep the compact label linked to the cleaned share URL. If the native preview is explicitly rejected, make one final send without a preview and retain the original; include a short unavailable notice if it fits. Never retry a timeout or a successful reply with no playable media. At most three send attempts, no extra provider checks or media fetches. Telegram does not confirm whether a card played. For age-restricted, private or login-only posts, open the official link in the native app. Roll back to 3.4.2 to restore the prior fallback. No schema changes are needed. The older build also treats these delivery states as complete.

## Operator link audit

To check a batch of reported public links without Telegram access or a deployed
Worker, run `node cloudflare/tools/audit-links.mjs` from the repository root
and provide one URL per line on stdin (maximum 32). Use Node's normal HTTPS
network configuration. It reuses the production parser, sanitizer, resolver
and metadata checks, emits cleaned destinations, selected cards, request
status and preservation decisions locally, and never sends or deletes a
Telegram message. Unchecked native routes are labelled `not_preflighted`.
The audit does not fetch any media or write to a database. Live delivery
records remain limited to aggregate-safe terminal states, not link history.

## Configuration

- Use the existing Worker, webhook and D1 database. Keep `CONFIG_KEY`, `WEBHOOK_SECRET` and the encrypted bot token. Keep the existing webhook URL and set `RELEASE_BUILD` to the full commit SHA.
- Set secret `ALLOWED_CHAT_IDS` to one or two comma-separated negative group IDs with no spaces. Missing, invalid or duplicate values disable group access. Keep the values out of Git, logs and public configuration. No command adds a group.
- Keep production and staging separate. For managed releases configure `ADMIN_HASH` and `RELEASE_CHAT_ID`, and use the approved staging test group for the staging release chat. Never set `RELEASE_DRILL` manually in production.
- Explain link-only replacement, default-on previews, `/embeds off` and `/optout` to members and register the Worker's `/privacy` URL with BotFather. Keep inline mode off. For removal, the bot needs administrator status in basic groups and the Delete Messages right in supergroups. Telegram already delivers messages to admins. Leave other administrative rights off where possible. The Worker independently checks the group allowlist.
- New activations subscribe only to messages. Existing webhooks may still receive older update types. The Worker discards those updates. Do not reset the bot token or drop pending updates to upgrade.
- Leave R2 unbound. Keep lifecycle expiry and private access on the legacy bucket until objects expire. Bucket names in deployment files are retained for environment separation checks.
- Run the existing hourly cron at `17 * * * *` UTC. It deletes expired records in batches of up to 250 per table. Delivery IDs and legacy posts and counts have a 24-hour target. Daily usage counters have a seven-day target. Cleanup can lag if the free budget is exhausted. No provider checks run.

## Release and verification

The managed release script compares the bot ID Telegram returns through the authenticated status endpoint with the activated bot in the target D1 database. It checks before upload, after activation and after rollback. A missing or mismatched identity stops verification. The check reads only the bot ID and never writes it to release artifacts. If it fails, check the Worker URL and D1 binding before retrying. Keep staging and production on separate bot tokens.

Automatic mode requires one or two configured groups. The public `approved_groups` count describes the allowlist. It can include a test group the live bot has left. The separate delivery check reports aggregate Telegram membership and permissions. A failed membership lookup also reduces that count. Verify the group before changing access.

Run `npm ci --prefix cloudflare`, `npm run build --prefix cloudflare`, `npm test --prefix cloudflare`, the Python tests, `python tools/check_release.py --base origin/main` and `python tools/release_cloudflare.py --dry-run`. Only deploy the tested `dist/worker.js`. The legacy fixture exists for offline regression tests and has no production switch.

The managed release script checks bot identity, the webhook, group permissions and both reply formats automatically. Production uses only read-only Telegram calls. The staging drill uses @KkInstafixTest_bot on the configured staging Worker, with a single approved group matching the release chat. It sends cleaned Instagram, Facebook and TikTok public post/share URLs, each followed by a quiet reply pointing back to the original. All three fixtures check actual usable public card metadata; the Facebook and TikTok fixtures additionally check official redirect headers. Reddit and X metadata and reply rendering are also checked in the same run without posting their content. It checks Telegram’s returned text, entities, preview options and reply target. Cleanup attempts only IDs confirmed as this bot’s own messages during that request. The one-time release-proof request has a 90-second client timeout; ordinary API requests retain their 30-second timeout. A timeout may leave a test message behind. Check the test group if cleanup fails.

Each run needs a fresh five-minute D1 ticket tied to the build. The endpoint accepts no destination or content parameters. A staging claim prevents duplicate sends during the 24-hour receipt retention period. The test uses up to fifteen Telegram calls, two bounded Instagram metadata GETs, four other metadata GETs and one Facebook and one TikTok HEAD request (23 total) on staging, creates no real delivery records and does not change anyone’s settings. The staging workflow still requires scheduled cleanup and a verified rollback. A non-Instagram Worker access denial records a conditional receipt only; it is not an unconditional managed release pass. A separate operator metadata audit is needed for those routes even if the Telegram receipts match. The checks cannot observe client playback or prove delivery of a human webhook. Use `--manual-telegram` for direct webhook verification when troubleshooting. Revert the Worker and release script together to 3.4.4 to restore manual checks. No schema change is needed.

Public `GET /health` must report the release SHA, `automatic-official-links`, the approved group count, six provider routes, external previews set to `default-on` and disabled saved media. Check `GET /privacy` and retired routes after promotion.

For a one-time Telegram delivery check, an operator with D1 access can insert a `release_checks` row with nonce `check-delivery:<full release SHA>`, the matching build and current Unix timestamp. The next hourly cleanup consumes a matching request less than one hour old. It checks the bot's own membership, privacy flag and webhook, without messaging any group. A `delivery:` receipt contains aggregate results only. Actual preview rendering still depends on Telegram and the original site.

For immediate verification, generate a random 32-byte value and encode it in lowercase hex. Insert `verify-delivery:<SHA-256 of the hex string>` as the nonce, with the current build and timestamp. Within five minutes, POST to `/admin/check-delivery` with that single-use value as a bearer token. Only the operator's D1 receipt shows the aggregate results, including the number of approved groups in which the bot reports the deletion right. No Telegram message is sent or removed by either check.

For optional visual diagnostics, test a link-only message and then a link with a caption in staging. Verify large preview above the compact clickable label, that tapping it opens the cleaned official URL, and that a multi-link reply includes every destination. Verify manual /clean still returns full URLs. Only the first should be replaced. Check `remove_original` is `confirmed-link-only` on `/health`. Record the current deployment and version before promotion. Roll back to 3.2.0 to stop new deletions while retaining preview preferences. Recheck health and privacy after rollback. Previously deleted messages cannot be recovered.

<details>
<summary>Historical 2.x runbook. Obsolete permissions, release drills and storage settings appear below.</summary>

## Activation

Open the private setup link supplied in the conversation, paste the **existing**
bot token from BotFather (or the old Railway `BOT_TOKEN` variable), and activate.
Do not create a new Telegram bot: existing group memberships belong to the old
bot identity. Activation verifies the token with `getMe`, encrypts it using
AES-GCM, then sets an authenticated webhook without discarding pending updates.
The one-time setup closes on success. The token never belongs in Git.

The setup link uses a separate key whose SHA-256 digest is stored in
`SETUP_HASH`. An initial Worker also needs `CONFIG_KEY` (the hex-encoded 32-byte
encryption key), `ADMIN_HASH` (the SHA-256 digest of the admin Bearer key),
`WEBHOOK_SECRET` and `RELEASE_CHAT_ID` as secret bindings. Set `WEBHOOK_URL` to
the target URL and bind the D1 database as `DB`. Use a distinct admin key on each
target and preserve `CONFIG_KEY` so the encrypted Telegram token remains
readable. Once activated, regular version uploads inherit the operational
secrets and omit the setup credential.

If Railway restarts, stop its old bot service so it cannot replace the webhook or
restart polling. Leaving a stopped Railway project alone is sufficient; no
Railway resources are deleted by this migration.

## Diagnostics

`POST /admin/status` requires the admin Bearer key. It reports the active build,
sanitized Telegram webhook status, and bot capabilities. Public liveness
reports version and build without querying D1. Setup and provider administration
return an explicit error when paused by the D1 allowance.

## Instagram provider refresh

Embeds.now is the default. Retry tries FxInstagram, mBedFX, Instagramfix,
Zzinstagram, Uuinstagram, Toinstagram and Ins.so in that order.
Saved VX, Eeinstagram and InstaFix Revived settings fall back to Embeds.now.
Pasting an old provider link produces a cleaned official Instagram destination.
Use Retry or `/repair` on an existing preview to switch providers. `/refresh`
switches stored posts with the retired VX provider to the current default.
See the [latest provider checks](PROVIDER_REVIEW.md#backup-providers--29-december-2026).

The `embeds` key also works on Reddit, X, TikTok, Bluesky, Spotify and Threads.
Threads additionally accepts `fz`. These choices affect preview cards. Direct
uploads still use the saved-media sources and limits below.

Instagram also offers mBedFX (`mbed`) and Instagramfix (`igfix`). Facebook offers
Facebed (`bed`), Facecot (`cot`), FB Embeds.now (`embeds`) and mBedFX (`mbed`).
Pasted mBedFX links use `/ig/` for Instagram and `/fb/` for Facebook. The bot
preserves Instagram's `img_index` and Facebook's video ID in the clickable link.
See the [public post checks](PROVIDER_REVIEW.md#instagram-and-facebook-provider-expansion).

## TikTok click-through links

TikTok links in reposts and inline shares open on `tiktokez.com`, which serves
public posts through EmbedEZ. Changing the Telegram preview provider keeps
the same clickable link. The bot tries to expand short links first. If
expansion fails it uses the equivalent TikTokEZ share route. When TikTok,
Instagram or Reddit redirects a share to a homepage, sign-in page or unrelated
site, the Worker keeps the original share path and skips caching the redirect.
It stops at a valid post URL, avoiding an extra page fetch on the same host.
Retry or `/refresh`
also updates the clickable link on an older repost when it edits that message.
`/clean` follows its tracking-only policy. See the
[browser checks](PROVIDER_REVIEW.md#tiktok-browser-click-through).

## Fixes in 2.4.1

Supported links marked as Telegram URL entities can be pasted without `https://`.
`/clean` and `/preview` ask you to split messages with more than eight distinct
links. Duplicate checks compare cleaned URLs and keep functional values such as
Instagram carousel positions and YouTube timestamps.

The sender attribution link follows the selected preview on multi-link posts.
If `/repair` cannot verify an alternative, try again after the 30-second cooldown
to continue through the provider list. Each attempt still checks up to three
providers.

## Features in 2.4.0

- Reply to a recent fixed post with `/repair` to try up to three configured preview backends. Each check reads at most 8 KiB of metadata and follows at most one HTTPS redirect, limited to its own host or a verified provider destination. A success edits the existing post using the durable operation journal. Instagram reels, Facebook video links and TikTok video links need video metadata or a direct video response. Known error cards count as failed checks. Inconclusive checks keep the current post. Checks run only on request, with a 30-second cooldown per user/chat and a maximum of six fetches per attempt. Direct media responses are checked from their headers and the body is cancelled. Telegram playback remains client-dependent.
- Inline mode offers the default preview for each link first, then alternative providers, up to 24 choices. Each selection retains the full message and all cleaned destinations. It does not probe providers while typing. Browser-only aliases are not duplicated as preview choices.
- `/music <track or album URL>` (or reply to one) builds a Songlink/Albumlink redirect. An extra universal music result is available inline; ordinary Spotify rewriting is unchanged. Supported input services: Spotify (including its share hosts), Apple Music, YouTube Music, Tidal, Deezer, SoundCloud, Pandora and Amazon Music. Artist pages and Spotify playlists are excluded. There is no Worker API lookup, API key, subscription or music download. Resolution and service availability depend on Songlink; not every catalogue item is supported.
- `/appearance attribution off|on` and `/appearance preview compact|large` affect only the sender’s future posts. `/appearance reset` removes their overrides. Set defaults in a private chat; group settings override those defaults in that group. Inline mode uses private defaults. Layout is stored with each post, so someone else’s retry preserves it. Telegram may ignore media-size hints for some content. No redundant Instagram button is added.
- `/status` and `/config` show remaining conservative bot request/read/write allowances, storage headroom and the next midnight UTC daily reset. Storage has no daily reset. These are bot ledger estimates, not account-wide Cloudflare usage or a billing cap. During a normal pause, authenticated status commands can use bounded inspection headroom (until 10,100 counted operations or the maintenance read/write thresholds); other updates stay paused. Status requests longer than 8 KiB do not use this exception. Administrative status remains available as before.
- FurTrack `/p/<photo-id>` posts use `furtrack.owo.lgbt` for previews and keep a cleaned official clickable URL. Profiles and other paths stay native. The proxy returned photo metadata for two public posts. Imgur’s candidate returned generic download pages in our samples, so it remains disabled. See [provider review](PROVIDER_REVIEW.md#provider-expansion-and-music-240) and [verification observations](provider-expansion-2.4.0.json).

These features reuse existing D1 tables and per-invocation guards. Repair adds no background polling, inline alternatives add no provider requests, and music sharing builds redirect links locally. The feature commands are specific to the Cloudflare runtime; the Python rollback runtime shares the provider catalogue and photo-path restriction.

### Saved media

With the `MEDIA_BUCKET` R2 binding, the bot prefers a saved version of a supported
public Instagram, Facebook, X, TikTok or Reddit image or MP4. The bot may save a new file when
reposting an eligible link or processing `/repair`. Inline searches and edits
can reuse an existing copy. A message with one link and fitting text can be
delivered as a native Telegram photo, playable video or photo album. Its caption
preserves surrounding text, formatting and the cleaned source link.
Saved attachments and preview pages show up to 180 characters of context from
the source post. Repeated descriptions, provider-added hashtags and RedditEZ
attribution are removed. The sender's own caption and tags are preserved.
The bot retains the original for `/undo`. If Telegram definitively rejects the
attachment, the bot uses the normal link preview and shows the reason.
Long captions and multi-link posts use the link preview and show
**Open saved copy** when available. Failures on supported videos can offer
**Retry video**, which can turn the same bot message into a playable video.
Posts with longer captions retain the preview with an **Open saved copy** link.
Reply with `/diagnose` to the post or the first photo in an album. The
report distinguishes confirmed videos, photos and album counts from link
previews using the existing delivery record. It cannot verify client playback.
If preparing or sending an eligible preview takes more than 2.5 seconds, the bot
posts a quiet progress reply in the same chat topic. The timer includes resolution
of common single Instagram, Reddit and TikTok short links. The bot removes the
reply after delivery. If Telegram leaves a media send unconfirmed, the bot
keeps the original and edits that same notice to offer **Open saved copy**
while the file is valid. No second attachment or extra notice is sent.
The existing delivery record distinguishes `media_timeout` from other
`media_unconfirmed` outcomes. Both end processing on webhook replay.
These labels use the same retention and contain no message content.

For Instagram `/p/` links, mBedFX can return a Reel with the same shortcode.
The Worker checks the post's sensitive-content flags before fetching media.
When the response identifies one video at the expected mBedFX address, the
Worker skips the HTML card and checks the MP4 directly. A Reel or single
video with no usable address still requires a video on the card or backup.
The original link and saved file keys stay unchanged.

When mBedFX cannot supply a Reel or a confirmed video, the Worker tries
FxInstagram first if it is off cooldown and at least 17 outbound requests
remain. That leaves two for FxInstagram, three for Embeds.now and twelve
for Telegram delivery and cleanup. FxInstagram must link directly to
`https://fxinstagram.com/video/<shortcode>.mp4` for the same post. Its card
and the start of the file get at most ten seconds and at most half the
remaining download time when Embeds.now is still available. Once the MP4
header is accepted, the transfer can use the rest of the shared deadline.

For an unidentified post or a smaller request budget, Embeds.now goes first
after mBedFX. If a provider identifies a video, FxInstagram remains an option
with at least 14 requests left and no active cooldown. Turning off provider
fallback disables both backups. Preview choices stay unchanged.

For the matching `https://embeds.now/media/ig/<shortcode>/1.mp4` only,
the Worker can follow one HTTP 302 redirect to a recognised HTTPS MP4 path
on Instagram's media servers. The Worker allows this extra request only
when at least twelve requests will remain afterwards. It rejects unrelated hosts, credentials, custom
ports, fragments and further redirects. The usual MP4 header, type and size
checks apply. The temporary CDN URL stays out of Telegram and saved metadata.

Instagram and Reddit photo albums include up to four images from the first
four entries, up to 12 MiB per album and 5 MB per photo in an album. The
saver skips spoiler links, unknown hosts and unapproved redirects. Reddit
comment links and text-only posts keep their normal previews.

For Instagram `/p/` links with one positive whole-number `img_index`,
the Worker asks mBedFX for the full list and fetches only the selected
photo or video. Position 1 selects the first item. The selection can be
beyond the first four items. Each position has its own cache key. If the
post, position or file cannot be verified, the indexed link stays available.
Cards and alternative providers cannot confirm the position and are skipped
for this download. At most three requests cover the list, the file and one
approved photo redirect, leaving twelve requests for delivery and cleanup.

Reddit downloads start with vxReddit. With provider fallback enabled,
new posts try RedditEZ next. If either card identifies a video and both
sources fail, the Worker can try Embeds.now. All attempts share 22 seconds.
The extra source needs two requests available above the twelve reserved
for Telegram and cleanup. The canonical Reddit post ID and direct MP4
address must match the shared post. Redirects and poster images are rejected.

On **Retry video**, the Worker can try Embeds.now immediately after vxReddit
when at least 17 requests remain. The card and video startup get at most
ten seconds and half the remaining time, leaving room for RedditEZ.
An active cooldown, an oversized file or insufficient request budget skips
the extra source. Photos and text posts keep the original provider order.

RedditEZ sometimes places its global stylesheet before the card.
The Worker skips this recognised block within a 256 KiB total read limit.
The metadata window remains 32 KiB. Other providers and scheduled checks
keep their existing read limits.

RedditEZ can recover a single JPEG if its card identifies one original photo
and neither provider has identified a video. The redirect must match the
card ID, select the source file and lead directly to a JPEG on `i.redd.it`.
The Worker checks the file size, content type and JPEG signature before
saving it. This adds up to two requests after the backup card, with twelve
left for Telegram and cleanup. Gallery covers, video posters and unrelated
redirects stay ineligible. No new provider or scheduled task is required.

The Worker maps simple `redd.it/<id>` links directly to `www.reddit.com/comments/<id>`
without a redirect request. This covers five to eight lowercase letters or
digits with at least one digit, an optional trailing slash and optional
tracking parameters. Other paths, fragments and functional queries keep
the existing redirect checks. The short link and full subreddit post
reuse one saved file. If the provider declares a video but supplies only a
poster, the bot keeps looking for the video. A failed attempt offers **Retry
video**. Regular photo posts and galleries keep their image delivery.
The cache accepts
images up to 12 MiB and MP4s up to 40 MiB, with a bounded download deadline.
Videos above 20 MB and single photos over 5 MB through 10 MB stream from R2
as multipart uploads. Larger photos use a link preview. The 5 MB per-photo
limit for albums stays in place. Single attachments below the
[Telegram URL limits](https://core.telegram.org/bots/api#sending-files)
try a URL first. Telegram can take longer than the ordinary 10-second API
timeout to fetch the file. A cached ID, URL delivery and any multipart upload
now share a single 25-second window. If Telegram explicitly rejects the URL
download, the Worker can use the remaining time to upload from R2 once.
This costs one extra R2 read for a single file or up to four for an
album, plus one Telegram request. The provider is not contacted again.
For an album the Worker checks the original file list, order, expiry,
image types and size limits before streaming the photos in one
[`sendMediaGroup`](https://core.telegram.org/bots/api#sendmediagroup)
request. Missing or changed album entries prevent the upload. An uncertain
response or a partial list of message IDs keeps the original without another send.
The private Standard bucket expires new objects under `daily/` after one day.
Saved URLs for earlier objects retain their original expiration. The bot
allows a burst of three acquisition attempts across all chats, replenishes one
attempt per minute, and serializes new saves to preserve the limit of 119 files
and about 5 GB of stored media. A single
acquisition has 26 seconds to try up to three sources for Instagram videos
or two for Facebook and TikTok videos. When a backup is enabled, the first source gets up to
14 seconds (9 for Reddit) to supply headers and the first 16 KiB of video,
or the whole file if smaller. The Worker checks the first MP4 box type and
size before opening an R2 write. It streams those bytes and the remainder
in order. This catches error pages and stalled starts without an additional
probe or storage request. The check cannot verify every frame or audio track.
Later transfer failures still use the original shared deadline and manual retry.
When a provider identifies a video in a regular post, **Retry video** keeps
looking for a clip even if a later response only contains a poster.
`/status` reports a five-minute cached R2 usage snapshot. Signed URLs
expire with the file and can be used by anyone who has the link until then.
The saved page fits phone screens, shows the expiry time in UTC and offers
a download for each file. It reuses the same signed URLs, loads later album
images lazily and runs without scripts, external fonts or third-party assets.
Files downloaded to a device remain there after the link expires.

The player and Telegram use the inline `/file` URL. Download buttons add
`?download=1` to suggest a separate filename and the correct extension for
each attachment. Both routes verify the same signature and expiry. A single
byte range can resume a download or seek within a video in one R2 read.
The file ETag comes from R2. A mismatched `If-Range` restarts the download
with the full file. An out-of-bounds range can require a metadata lookup
before returning 416 with the file size. A stale validator combined with an
out-of-bounds range can cost up to three reads. Missing and expired copies
return 404 without a size. These routes make no D1 or provider calls.

To roll back the Reddit video backup, restore Worker 2.5.11 (build
`f3746dc`) and verify the build and saved-media binding at `/health`.
The storage format and database schema are unchanged.

To roll back Instagram slide selection, restore Worker 2.5.10 (build
`6864769`) and verify the build and saved-media binding at `/health`.
Existing signed links remain usable. No database changes are needed.

To roll back Reddit photo recovery and the extended stylesheet handling,
restore Worker 2.5.9 (build `9f5a54b`) and check the build and saved-media
binding at `/health`. The previous build reads the same saved files and
requires no database changes.

To roll back the Instagram backup order and redirect support, restore
Worker 2.5.8 (build `688b663`) and verify the build and saved-media binding
at `/health`. Existing saved copies remain usable and no database changes
are needed.

To roll back the confirmation change, restore Worker 2.5.6 (build `e6baa5f`)
and verify its build and saved-media binding at `/health`. No migration is
required. That version treats both new delivery labels as finished updates.
Existing saved links remain valid until expiry.

Telegram file IDs from confirmed uploads are reused until the corresponding
saved file expires. A definitive rejection of a cached ID permits a fresh
upload. A rejected video can be retried on the same message while the saved
copy is available. Timeouts, malformed responses and partial or duplicate
album receipts leave the original Telegram message in place without resending.

Recovery records follow the detected one-day Telegram auto-delete timer,
with seven days used for other chats. Admins can choose `/retention auto`,
`/retention 24h` or `/retention 7d`. The bot reads the timer on eligible
activity at most once per 12 hours after a successful check, and updates it
when Telegram sends a timer-change event. Hourly cleanup removes expired
recovery rows in bounded batches. The retention preference is included in
exports and applies independently of the 24-hour media lifetime.

Set `media_bucket` in the deployment config to bind the dedicated bucket.
Configure the one-day deletion rule on the `daily/` prefix before enabling the binding and use
a separate bucket for staging. A version without the R2 binding can run the bot
with the normal preview providers. Apply `0007-media-recovery.sql` through
the normal D1 migration procedure before promoting the release.

### Playback release checks

Run `npm run build --prefix cloudflare` and
`npm run test:media:live --prefix cloudflare` with `ffprobe` installed.
This opt-in check uses real public provider responses, the built Worker and
temporary local D1/R2 stores. It checks the approximately 22 MB Instagram Reel,
an Instagram album, a Facebook Reel, Reddit audio and a TikTok short link
with audio. When a sample share expires, verify a fresh public short link and
its matching video ID before updating the fixture. Keep expired-link handling
covered by the offline tests.
In the designated Telegram staging chat, send the same fixtures, play the videos
including Reddit audio, and check the album and proxy link before promoting.

## Free-tier safeguards in 2.3.1

Cloudflare's documented Free allowances (checked 15 November 2026) include 100,000
Worker requests/day, 10 ms CPU per invocation, 50 external subrequests/invocation,
50 D1 statements/invocation, 5 million D1 rows read/day, 100,000 D1 rows written/day,
500 MB per D1 database and 5 GB total D1 storage. These are account/plan limits,
not a separate entitlement per bot. Workers Logs currently include 200,000 events
per day on Free. Re-check pricing/limits before future deployment changes.

- [Workers limits](https://developers.cloudflare.com/workers/platform/limits/)
- [D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/)
- [D1 limits](https://developers.cloudflare.com/d1/platform/limits/)
- [Workers Logs pricing](https://developers.cloudflare.com/workers/platform/pricing/#workers-logs)

The bot adds lower **application safety allowances**, not an account-wide billing
cap: 10,000 protected operations/day, 2 million measured rows read/day, 25,000
measured rows written/day, and a 200 MiB observed database-size threshold. At a
threshold, new POST processing is acknowledged with a paused result without
reposting/deleting originals. Skipped updates are not queued for later delivery;
users must resend after the allowance resets at midnight UTC. Protected status
remains available to inspect the reason. Maintenance has separate headroom up to
3 million reads and 50,000 writes, allowing cleanup while normal work is paused.

A D1-backed UTC ledger records returned row metadata, including index costs and
conservative accounting overhead. It is a soft guard checked before each
invocation; an in-flight operation can cross its threshold slightly. Requests to
public/unauthenticated endpoints, external administrative queries, other Workers,
and other databases are outside that ledger. Account-wide usage must still be
checked through Cloudflare analytics. Incoming traffic still counts toward the
platform request allowance even when processing is paused. The bot cannot promise
that a busy or attacked account never reaches a platform quota.

Every invocation separately meters at most 45 D1 statement slots (batch members
count individually), leaving accounting headroom below 50, at most 24 outgoing
fetch calls and 16 optional Cache API operations. Four short-link expansions run
concurrently, leaving room below the six-connection ceiling. Backup restores
validate the file and estimate the required row writes before applying a single
transaction. Webhook and admin POST requests authenticate before reaching D1.

Cloudflare enforces the Free plan’s built-in 10 ms CPU limit. Custom CPU limits
are a Paid feature: the deployment API rejected that setting and explicitly
confirmed this account is on Free. Release metadata therefore omits custom limits
and rejects attempts to configure them or a legacy usage model. Cloudflare enforces runtime
CPU limits, with its documented burst flexibility; local tests cannot prove all
production invocations consume less than 10 ms. Duplicate HTML rendering was
removed. Probe heads are limited to 8 KiB; truncated heads without useful metadata
are inconclusive, never evidence of a broken provider. Each hourly production
batch now checks two backends, reducing background work. Logs sample 10% of
invocations; trace sampling stays at zero to protect Telegram token URLs.

Retention cleanup deletes at most 250 expired rows per table per hourly run to
avoid write spikes. Recovery records use their original post timestamp for
indexed expiry. Large backlogs may need several cleanup runs. Storage accounting uses D1’s returned size metadata; unsupported page-count
PRAGMAs are not used. The observed storage size carries over at midnight, unlike
daily read/write allowances. Allocated database size may not shrink immediately
after deletes, so reaching the conservative storage threshold can require owner
maintenance before normal processing resumes. No media processing,
AI, Containers, KV, R2, paid storage or new paid subscription is enabled.

Before deployment apply `migrations/0005-free-budget.sql`, which adds the small
usage ledger. Clean installs include it. `/admin/status` returns `free_tier`
with the ledger snapshot and configured safety allowances. Aggregate Cloudflare
analytics—not the application ledger—are authoritative for account usage.

The connected account allowed analytics/resource reads but denied billing
subscription and spend-policy reads during this audit. Independently, Cloudflare’s
deployment API explicitly confirmed the Free plan with error 100328 when a custom
CPU cap was attempted. That failed upload did not change the live Worker or plan.
The setting was removed; the platform retains its own Free CPU limit. On Free,
hitting platform quotas stops service rather than automatically upgrading the
plan. No billing changes were made. `usage_model: standard` alone is not proof of
a Free account; the confirmation above is dated 15 November 2026.
Workers spending policies are not a zero-cost guarantee: their minimum is above
zero, they exclude subscription fees and enforcement can lag.

## Reliability, performance and UX in 2.3.0

The single Retry button now shows its active backend and position, for example
`↻ Retry · EE · 2/8`. Cycling remains continuous. Successful edits have a one-second
per-post cooldown to absorb rapid taps; pending work remains serialized. Muted
users cannot use retry, selection, test or menu callbacks. Notifications report
success only after Telegram and the state commit succeed, and rejected edits
receive a failure explanation. Historical retries also confirm edits first.

Reply to a fixed post with `/refresh` to request the same provider again, or the
current default if that provider has been retired. A stable
per-operation `_kk_refresh` value is added only to the fetched preview URL, never
to the clean clickable destination or undo data. This attempts another crawl;
Telegram or a provider may still reuse its own cache. Spoiler links cannot be
refreshed into a visible preview. There is no additional URL button.

Preview/source edits first save the complete intended state in `post_operations`.
On success a D1 batch commits controls, the original/undo snapshot, legacy
metadata and the operation receipt together. If storage fails after a Telegram
edit, webhook replay applies the same desired message instead of choosing another
provider. Ambiguous edit timeouts are safely replayed because edits are
idempotent; sends retain the existing no-blind-retry policy. Repeated callbacks
with a completed receipt do not edit again. Confirmed Telegram rejection marks
that operation failed and keeps the previous state. Source edits never send a
second replacement post. Pending reconciliation is attempted before another post
action. Completed receipts store only minimal provider information, and recovery
records expire with their post's seven-day retention window.

Settings now use four SQL queries in one batch instead of seven. Plain messages
and most commands skip provider-health reads. Retry reads health directly rather
than reloading all preferences. Provider health is cached regionally for thirty
seconds and invalidated locally by background checks; mute and user preferences
remain live D1 reads. Cache failures fall back to D1/network behaviour.

Successful known-short-link expansion is cached for five minutes using hashed
keys and an 8 KiB entry-size bound. Access blocks, timeouts and unchanged failures
are not cached. There is no arbitrary-site probing or global mutable request
cache. Cache API entries are regional and may be evicted sooner. Each URL still
has at most four redirect requests, with sixteen expansion requests shared across
one message to leave room for other Worker operations. Extremely long chains
can therefore remain partially expanded.

Formatting fallback first tries native entities with the existing valid keyboard
and preview settings. Only later fallbacks remove the keyboard; spoiler preview
suppression is retained throughout. Oversized source edits receive a short,
rate-limited explanation without quoting their URLs, and leave the original and
existing repost intact.

`/menu` shows six friendly platform choices per page with navigation. Provider
choices include the provider key and hostname so unfamiliar abbreviations are
clear. Old menu callbacks remain supported.

Plain-text spam deletion is off for new chats in both runtimes. The Worker
explicitly inserts that default when creating settings in an existing D1 schema.
Existing saved chat/user choices are preserved; admins can use `/textspam off` to
disable it in an existing chat, or `/textspam on` to opt in. Link, sticker and GIF
deduplication retain their previous behaviour.

Before uploading 2.3.0, apply `migrations/0004-edit-recovery.sql` after earlier
migrations. It adds recovery receipts and tap activity without modifying existing
chat data. Clean installs use the regenerated schema. Configuration exports
exclude message content, operation journals and cache entries.

## Continuous retries in 2.2.2

Retry preview starts another provider cycle after exhausting a round, including
posts already marked exhausted by earlier versions. Temporarily quarantined
backends remain skipped. Browser aliases are not selected as preview backends,
so cycling cannot change an official destination to XCancel or Redlib. Explicit
browser choices still keep their destination. If every backend is temporarily
quarantined, the bot explains that and the button remains usable later. No
migration is required.

## Reddit cleanup fix in 2.2.1

Reddit's `share_id` attribution parameter is removed, case-insensitively, from
Reddit and its configured preview-provider URLs. Comment paths, `context`, `sort`,
`depth` and fragments remain intact. Other sites' `share_id` values are preserved.
The rule applies to official clickable destinations, proxy previews, captions,
inline results and `/clean`. Retry also re-cleans stored post targets from older
versions, accepting their old URL fingerprint and retaining retry history even
when no unused provider remains. Original undo snapshots remain unchanged.
No database migration is required for this patch.

## Improvements in 2.2.0

New reposts remember each tried preview backend for seven days. Retry chooses an
unused, non-quarantined backend; aliases sharing a backend count as the same
attempt. Since 2.2.2, completing a round starts a new cycle on the next click.
Historical buttons without post-control records retain their legacy behaviour.
Explicit browser frontend choices keep their clickable destination during retries.

Multi-link reposts show numbered preview choices with the active choice marked.
Only the original sender or a chat admin can change that selection; anyone can
request a preview retry. Unchanged ordinary URLs can also be selected. Choosing a
preview retains the complete cleaned message and its formatting. Inline mode
shows one result per candidate, each retaining the full surrounding text and all
links. Spoiler links suppress all preview controls.

When Telegram sends an edit for a surviving original (including captions and
channel posts), the existing bot repost is edited, its undo snapshot is refreshed,
and no extra rewrite count, posting quota or duplicate reservation is added.
Deleted originals cannot be edited in Telegram. Unknown/historical originals use
the ordinary rewrite path. Older edit timestamps are ignored. Source mappings,
retry history and controls expire seven days after the initial repost and are not
included in settings exports. An oversized edit keeps the existing repost and
original; a rejected edit never creates a duplicate replacement.

Per-post leases serialize clicks and edits, and stale preview selectors are
rejected. `/status` checks bot membership, group-message visibility, send rights,
preview permissions and deletion rights, with Telegram/BotFather instructions.
Unavailable permissions are reported as unknown; permissions do not guarantee
that an external preview will render or play.

Before upgrading, apply the additive `migrations/0003-post-controls.sql` after
`0002-improvements.sql`, then upload the built Worker. Fresh installs use
`schema.sql`, which includes both migrations.

### Release checks and rollback

CI checks documentation and provider audit changes against the PR base or
previous push commit. It verifies generated configuration, rehearses the
migration contract locally, and runs the Worker and Python suites.

The manual **Release Cloudflare Worker** workflow must be present on the
default branch before GitHub accepts a dispatch. Pass the full SHA of the
previous reviewed release base. The workflow builds once and checks the bundle
digest after each download. Run with **promote** off for a staging rehearsal.
Running with **promote** on `main` repeats the staging checks in that run and
requires reviewer approval before production. Configure the production
environment to allow only the selected branch `main` and add required
reviewers. Require the `cloudflare`, `pytest (3.11)`, and `pytest (3.12)` status
checks on `main`. Keep production credentials in the production environment.

The independent staging Worker, D1 database and private Standard R2 bucket are
listed in [staging-deployment.json](staging-deployment.json). The bucket expires
objects after one day. The release command uses these resource IDs by default.
Use the optional GitHub environment variable `KKINSTAFIX_STAGING_CONFIG` only
when using a different staging target. Staging must have a separate Worker,
HTTPS origin, database and media bucket, and must use the production
compatibility date.

Activate the staging Worker with a dedicated Telegram bot. In GitHub
**Settings → Environments**, configure each environment's
`CLOUDFLARE_API_TOKEN` with scoped Worker and D1 permissions. Set
`KKINSTAFIX_ADMIN_KEY` to the Bearer key corresponding to that Worker's
`ADMIN_HASH`. The release command reports missing secret names without printing
credentials. For a baseline Worker that still authenticates with the setup key,
temporarily add `KKINSTAFIX_LEGACY_ADMIN_KEY` for preflight and rollback.
Provision the `RELEASE_CHAT_ID` secret with a chat the corresponding bot can
read and reply to. Use a disposable, admin-controlled Telegram group for the
staging release chat. Confirm that `ADMIN_HASH`, `CONFIG_KEY`,
`RELEASE_CHAT_ID`, and `WEBHOOK_SECRET` exist as secret bindings on the most
recently uploaded version in each environment. Keep sampled Worker traces
disabled. Use the release workflow as the sole deployment writer while a release
or rollback runs, including for secret changes in the Cloudflare dashboard.

The script checks the cron, inherited bindings, schema and migration plan
before uploading. It uploads an inactive version with strict binding
inheritance before making schema changes. It records migration names and
checksums in D1. Migration
`0006-restore-and-release-safety.sql` adds the chat index and two receipt tables,
with no data backfill. Upload and activation use distinct Cloudflare API calls.
The release script requests a one-time automatic Telegram check. On staging it
requires a successful bot reply and cleanup, then waits for the scheduled
cleanup receipt for the same build and drill. Only manual diagnostics ask
for a human `/releasecheck` and staging `/clean` message.

Staging rolls back to the previous version and verifies the returned rollback
deployment ID and version before publishing its evidence. A failed candidate
verification attempts rollback only while its deployment and version IDs
still match Cloudflare's active deployment. An interrupted job may require a
manual rollback. Additive D1 migrations remain applied. Rollback and staging
evidence artifacts are retained for seven days.

For a local dry run with no network requests:

```bash
npm run build --prefix cloudflare
python tools/release_cloudflare.py --dry-run
```

To check a live target's bindings, deployment, and migration plan without
deploying or migrating, use that environment's credentials.

```bash
python tools/release_cloudflare.py --target staging --preflight
python tools/release_cloudflare.py --target production --preflight
```

For manual code rollback, use the downloaded artifact and the matching target's
credentials.

```bash
python tools/release_cloudflare.py --target staging --rollback staging-rollback.json
python tools/release_cloudflare.py --rollback release-rollback.json
```

## Improvements in 2.1.0

Messages and captions retain Telegram formatting, including bold, italics,
spoilers, code, quotes and linked labels. If HTML is rejected, delivery retries
with native entities. Spoiler links disable previews and retry buttons to avoid
revealing the hidden destination; oversized spoiler posts keep their original
and receive an explanation. Confirmed replacements are saved before a text
original is deleted, so a storage failure preserves the original.

Inline mode retains surrounding text and all links, up to eight, with an explicit
explanation for queries exceeding the link or Telegram message limit.

`/diagnose <url>` or `/diagnose` as a reply reports cleaned destinations, preview
URLs, provider health, removed parameter names and likely skip reasons. It does
not consume rate-limit or deduplication reservations. All query values and URL
credentials are masked in its report. A fixed-post reply uses the stored original
and its author's preferences where available.

`/undo` as a reply restores the full original text with entities for new records,
or a supported single photo, video, animation, document, audio or voice attachment
using Telegram's file ID, with its original caption and entities. This creates a
bot-authored copy, not the original sender's message. Albums are not reconstructed.
Snapshots expire after seven days and are excluded from configuration exports.
Historical records without a snapshot explicitly fall back to the original URL.

### Upgrade an existing D1 database

Before deploying 2.1.0, apply `migrations/0002-improvements.sql` through D1's query
API or Wrangler. It is additive and safe to run again. Clean installs use the
regenerated `schema.sql`, which includes the migration. Preserve the existing
secret bindings and bot token when uploading the rebuilt Worker.

### Background provider monitoring

The existing hourly cron checks two rotating preview backends using fixed public
samples, never user-submitted links. The 64 eligible backends take 32 hourly
batches for a full pass without rechecks. Only repeated failures on two curated posts,
corroborated by another backend succeeding on both, count toward quarantine.
Three confirmed checks temporarily skip that backend for six hours; successful
content checks clear the failure history. HTTP 403/429, timeouts and profile-only
observations cannot quarantine a provider. Stale cached decisions expire.
Monitoring does not establish that every Telegram client can play a preview.
Native previews and browser frontends are not probed as proxy backends.

`POST /admin/check-providers`, authenticated with the same private Bearer key as
`/admin/status`, runs one bounded batch. The hourly lease prevents duplicate
checks. `/admin/status` includes aggregate cached health counts and timestamps.
Only fixed evidence labels, HTTP status and timestamps are stored for probes.

## Preserve old settings

The new D1 schema is compatible with the bot's SQLite tables. The live Railway
SQLite file was not available during this migration. No test database is imported.
Without an old export, chat preferences start at defaults; opt-outs issued after
activation are durable in D1.

For each chat, an admin can restore an existing `/export` JSON backup up to
64 KiB using `/import` in the same chat. A complete export replaces the saved
provider selections, platform overrides, mutes, opt-outs and user preferences
in one transaction. Partial JSON files merge their entries with current settings.
Each restore reserves its estimated D1 writes before it changes any settings.
A committed receipt lets Telegram retry confirmation without replaying the
restore. If the remaining daily allowance cannot cover the restore, try again
after midnight UTC. For a complete Railway `bot_data.sqlite3` backup:

```bash
python cloudflare/migrate-sqlite.py /path/to/real/bot_data.sqlite3 /tmp/kkinstafix-migration.sql
```

Review and apply the SQL to the existing D1 database via its authenticated query
API before activation. The exporter opens the source database read-only and only
copies the established chat/settings/statistics tables. It never copies runtime
credentials. Keep SQL containing user/chat data out of Git.

## Build and tests

```bash
python cloudflare/generate-config.py
npm ci --prefix cloudflare
npm run build --prefix cloudflare
npm test --prefix cloudflare
```

`generate-config.py` extracts provider/tracking data and the SQLite schema from
the Python source without executing the bot. Provider mappings follow the shared catalogue; the latest changes and probe
limitations are documented in [PROVIDER_REVIEW.md](PROVIDER_REVIEW.md). Platform probes no longer block delivery or mistake a 403 on a
post for a failed embed: the selected provider is posted immediately, with an
alternative-provider button. With `/fallback on`, cached background health can
temporarily skip a confirmed failing preview backend without changing the saved
provider choice. If all backends are quarantined, the original URL supplies the
preview. `/fallback off` keeps the selected backend. No provider health
requests block a user message.

Tests use Miniflare/workerd with a real local D1 database and a mocked Telegram
API. The installed workerd binary supports compatibility dates through
`2026-08-06`; tests pin that supported date. Staging uses the production compatibility date and exercises authenticated
Telegram delivery before production promotion.

Delivery confirms `sendMessage` before deleting text originals. Captions, edited
messages and channel posts keep their original content. Permission failures do
not trigger repeated sends. Network timeouts preserve originals and are not
blindly retried because Telegram may have accepted the first send. Definitive
rate limits return HTTP 503 with Retry-After so Telegram can retry the update.
D1 deduplicates update IDs and link reservations across Worker isolates.

Workers Logs record structured error codes, not tokens or message bodies. Trace
instrumentation is enabled with sampling at zero because Telegram puts the bot
token in its API URL path. No activation key is put in an HTTP URL query string;
the browser consumes it from a URL fragment and clears its history entry.

Free-tier limits still apply. The Worker bounds link expansion to eight URLs per
message and four redirects per URL, with a shared sixteen-request expansion budget. Cleanup
limits delivery history and undo records to seven days. If free quotas are
exceeded, service can stop until they reset; this setup does not upgrade a plan.


### Rewrite delivery fixes (v2.0.2)

Single-link messages retain their surrounding text, including when the provider
button changes the URL. Bare links keep the compact sender label. If adding the
sender or expanding domains would exceed Telegram's message limit, the bot keeps
the original and posts cleaned links in a reply. Instagram share parameters
`dlrf` and `psln` are stripped from original and provider URLs, including `/clean`.
Commands addressed to another bot are ignored; muted users cannot invoke commands.
Imports migrate known retired providers to current defaults and skip the removed
LinkedIn rewrite settings while restoring the remaining settings and opt-outs.


### Linked text and provider targeting (v2.0.3)

The Worker reads both visible URLs and Telegram `text_link` entities in messages
and captions. Replacements preserve clickable labels and other hyperlinks;
plain-text fallbacks include their destinations. Entity offsets remain in UTF-16
units so emoji and leading whitespace do not move the links.

New provider buttons identify their post using a short hash of the cleaned path,
query and fragment, independent of the provider hostname. Older buttons prefer
the recorded original post and decline ambiguous messages rather than editing an
unrelated URL. Oversized URL replies use compact clickable labels while keeping
the original. If Telegram rejects the URL, a short explanatory reply replaces the
previous silent return.


### Official Instagram destinations (v2.0.4)

Instagram message links, linked sender labels, captions, plain fallbacks and
inline results now point to cleaned HTTPS URLs on `instagram.com`. The selected
embed provider is used only in Telegram's `link_preview_options.url`. Provider
switching changes the preview while preserving the official clickable URL.
Existing Instagram provider URLs are converted on repost; older provider buttons
also convert their selected post to the official destination when used. `/clean`
continues to remove tracking without changing hosts, and `/testall` lists preview
URLs so the available providers remain distinguishable. Other platforms keep
their existing click-through behaviour.


### Changing Instagram share tokens (v2.0.5)

Recent share links introduced `xtok` and `vrfl`. Instagram content URLs under
`/p/`, `/reel/`, `/reels/`, `/tv/` and `/stories/` now keep only `img_index` in
the query, so unknown share-token names are removed without requiring another
release. This applies to original and provider hosts, clickable destinations,
proxy previews, `/clean`, inline results and provider switching. Profile URLs
remove the known share parameters without being routed to a post-preview
provider. Other websites retain their functional query parameters. Buttons from
before this sanitisation update can still identify and clean their post.


### Cleaner Instagram message layout (v2.0.6)

Single-post Instagram replacements request a large preview above the message.
Bare links use an italic `Shared by <sender>` attribution linked to the cleaned
official Instagram URL. Messages with surrounding text and captions retain that
content and place attribution underneath it. Sender mode `none` omits attribution.
The inline keyboard places `↗ Instagram` and `↻ Retry preview` on one row; retry
preserves preview placement and the official destination button. Provider titles
and video padding remain controlled by the provider metadata and source media.


### Remove duplicate Instagram action (v2.0.7)

The attribution already links to official Instagram, so the redundant Instagram
URL button is removed. `↻ Retry preview` is the only inline button. Existing
posts adopt this keyboard when their retry button is used; new posts use it
immediately. Preview placement and the linked attribution are unchanged.


### Shared presentation and sanitisation (v2.0.11)

All supported platforms now share the preview-first layout and bottom linked
`Shared by` attribution. The previous renderer had only applied this to Instagram.
Captions, surrounding text, multi-link posts, inline results and retry previews
follow the same placement rules. No duplicate open-site buttons are added.

Normal provider selections use cleaned official-site click-through URLs and
proxy-only previews; deliberately selected no-account browser frontends such as
XCancel and Redlib retain their purpose. Pasted proxy URLs are also recognised,
including Koutube's short hostname. Native YouTube links now receive the common
layout even when no URL rewrite is necessary. Retrying a recorded legacy compact
post upgrades its emoji header to the linked attribution.

Cleanup combines common tracking keys (including any `utm_` key), platform rules
and original-site-specific rules on both original and proxy URLs. YouTube share
analytics are removed while video IDs, playlists, indexes and playback positions
are retained, including during Shorts/short-link canonicalisation. Other required
fields, such as Facebook comment IDs and Xiaohongshu access tokens, remain intact.
X and its preview providers drop embedded-post attribution in `ref_src` and
`ref_url` on repost, `/clean`, inline sharing and Retry. Tracking removal
preserves the original encoding and order of retained query fields.
See `presentation-cleanup-audit-2026-11-15.json` for coverage of all 22 platforms
and 56 configured options. This audit checks bot behaviour, not fresh availability
or playback of every third-party preview service.


## Release documentation

Before each release, update the root [CHANGELOG.md](../CHANGELOG.md) with the
user-visible changes, fixes and relevant validation. Keep this README aligned
with the final deployed behaviour. For provider changes, also update
[PROVIDER_REVIEW.md](PROVIDER_REVIEW.md) and the corresponding audit evidence;
distinguish metadata checks from verified Telegram playback. Documentation-only
changes do not require a Worker version bump or deployment.

</details>
