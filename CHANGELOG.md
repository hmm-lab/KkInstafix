# Changelog


All notable changes to KkInstafix are documented here.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [3.4.7] - 2027-01-01

### Fixed

- Recognise the explicit age-restricted provider error card that lacks any matching media, preserve the original with compact sender attribution and a restriction notice, and distinguish transient Reel outages from missing or restricted cards.
- Avoid cutting off slow but valid Reel metadata: 4.5-second primary and 5-second fallback timeouts; prefer verified video over an unrestricted still, but stop external fallback on reported age/login restrictions.
- Verify matching metadata before replacing eligible first-link Reddit, Facebook, TikTok and X posts as well as Instagram Reels. Retain the source on definite missing or mismatched cards and inconclusive checks, including provider access denial. Preserve the existing Telegram route when only Worker access is denied; never download media or retry denied requests.
- Keep the original on any confirmed rich-preview rejection, even after a successful native fallback.
- Exercise every previously observed routing and restriction failure in regression tests. Stage checks all five rich platforms, with Reddit and X metadata-only, within the existing request budget, and reports fixed failure categories and response statuses.

## [3.4.6] - 2026-12-31

### Fixed

- Clean Facebook share links, including the reported `/share/r/1EhbtyNJnP/?mibextid=wwXIfr`. Resolve the first eligible share via one bounded official redirect-header request; only validated Reel IDs use the Embeds.now preview route. Keep the official cleaned destination and existing source-preservation safeguards.
- Recover the reported Instagram Reel `Dhh7nWQIiGi` from unavailable FxInstagram metadata using bounded mBedFX cover-card fallback. Respect age/login restrictions and preserve the source if neither service offers a usable card.
- Resolve eligible TikTok short shares through one cleaned official header request, and add numeric Facebook Watch/profile-video previews, including resolved video shares. Preserve the clickable official link and native fallback.
- Prevent original-message deletion if a confirmed Telegram reply reports a different preview URL; accept only the observed trailing-slash normalization.
- Display `Shared by @username` consistently for single-link automatic replies, including Reddit and Facebook. Honour existing sender-attribution choices and retain distinct multi-link labels.

### Changed

- Exercise Instagram Reel card metadata, Facebook and TikTok share resolution and both automatic caption formats during the quiet staging release check. Keep production checks silent and the free-tier allowances unchanged.

## [3.4.5] - 2026-12-31

### Fixed

- Accept Telegram splitting italic sender credits at the name while checking every clickable link exactly. Allow Telegram to remove the final slash from the test preview service URL.

### Changed

- Automate Telegram release checks. Verify the cleaned link, sender credit, preview options and cleanup in the test group. Keep production checks silent and retain manual diagnostics.

## [3.4.4] - 2026-12-31

### Changed

- Restore *Shared by @username* below automatic Instagram previews. The Telegram sender’s name opens the cleaned Instagram link. Respect saved attribution preferences and keep manual `/clean` replies unchanged.

## [3.4.3] - 2026-12-31

### Fixed

- Keep the original when Telegram accepts an automatic reply but explicitly disables its preview. Do not send a duplicate.
- After an explicit rich-preview rejection, use the resolved Instagram post for a native preview, retaining the cleaned share link under the compact label.
- Distinguish unresolved, rejected and disabled previews in the existing delivery state without storing message content.

- Check the Telegram bot identity against the selected database and reject invalid automatic group settings during managed releases. Existing bot replies and group access stay unchanged.

## [3.4.2] - 2026-12-30

### Fixed

- Restore the preview-above-text layout with compact clickable platform labels instead of visible full URLs. Verify all returned link entities before deleting a source. Keep manual /clean raw and copyable.
- If Telegram explicitly rejects the native preview, deliver a plain official link and retain the original; the existing rich-to-native fallback remains bounded.
- Explain that age-restricted and login-only posts may not have a preview. Do not retry accepted or ambiguous sends, bypass visibility restrictions, add providers or download media.

## [3.4.1] - 2026-12-30

### Fixed

- Recognise Instagram short share links and resolve the first eligible one using one bounded, header-only request to Instagram, without following redirects or downloading media.
- Construct FxInstagram preview URLs from the returned canonical post ID while retaining official cleaned share links. Keep the original when share resolution or rich preview submission fails.
- Retain native cleaning, sender preferences and free-tier budgets. Document the header-only check in the privacy notice.

## [3.4.0] - 2026-12-30

### Changed

- Enable supported third-party preview cards by default in approved groups while retaining official destination links and native fallback.
- Save individual, group-scoped `/embeds off` preferences, preserve automatic reply opt-outs, and explain the new default in the help and privacy notice. Manual `/clean` continues to use native previews.
- Existing link-only deletion safeguards and media-download restrictions remain unchanged.

## [3.3.0] - 2026-12-30

### Changed

- Remove new link-only originals in approved groups after Telegram confirms a complete automatic reply and an unchanged source. Keep originals with text, unsupported links, captions or attachments.
- Preserve manual `/clean` requests, opted-out messages and ambiguous deliveries. Never retry a deletion or repost after a failed delete.
- Include the bot's delete permission in aggregate delivery checks and document the new behaviour in help and the privacy notice.

## [3.2.0] - 2026-12-30

### Added

- Add optional external preview cards for Instagram, Reddit, TikTok videos and X. Each member can use `/embeds` to check their setting, `/embeds on` to agree and `/embeds off` to revoke in that group.
- Keep original links in replies. Build provider URLs from post IDs and media positions. Keep manual cleaning, YouTube and unsupported links on the original site.
- Clear external preview permission on `/optout` or confirmed private deletion. Explain third-party requests and retention in the privacy notice.

## [3.1.0] - 2026-12-30

### Changed

- Restore automatic replies for supported links in messages and captions in approved groups. Leave originals intact and ask Telegram for a native preview of the first link.
- Restore individual `/optout` and `/optin` preferences per group. Keep `/clean` available for explicit requests and explain the controls in the privacy notice.
- Ignore hidden, protected, forwarded and preview-suppressed posts. Keep external providers, media storage and downloads disabled.
- Add an optional one-time Telegram delivery check that reports aggregate capabilities without posting in a chat.

## [3.0.0] - 2026-12-30

### Changed

- Restrict link cleaning to explicit `/clean` requests in approved groups. Return official post links and allow Telegram to preview the first link.
- Add a privacy notice, private deletion of legacy records and instructions for contacting an admin privately. Shorten cleanup targets for legacy posts, statistics and duplicate records to 24 hours.
- Verify manual link delivery and hourly cleanup in the staging drill.

### Removed

- Retire automatic reposts, inline processing, provider probes, saved links and media downloads, storage and uploads from the deployed Worker.
- Remove bundled personal media and disable the commands that sent it.

## [2.5.12] - 2026-12-30

### Fixed

- Try Embeds.now when vxReddit and RedditEZ fail to deliver a confirmed video. Check the post ID and MP4 address before saving.
- Give Embeds.now an earlier turn on **Retry video** when there is room for both backups. Keep the 22-second download limit and the chat's provider fallback setting.

## [2.5.11] - 2026-12-30

### Fixed

- Send the selected photo or video from an Instagram carousel when the provider confirms the post and slide. Keep the indexed link when verification fails.
- Cache each selected slide separately from the album. Video retries keep the original position and reject thumbnail substitutions.

## [2.5.10] - 2026-12-29

### Fixed

- Recover a verified single JPEG from RedditEZ when vxReddit fails. Only show the thumbnail warning when a video was expected. A player card keeps the video retry available even when it supplies only a poster.
- Read RedditEZ media details that follow its large inline stylesheet within the existing download deadline and a bounded response size.

## [2.5.9] - 2026-12-29

### Fixed

- Try the direct FxInstagram download after mBedFX for confirmed videos when both backups fit the request budget. Limit the wait for the file to start so Embeds.now still has time to respond.
- Accept one verified Embeds.now redirect to Instagram's video servers for the same post. Keep the shared 26-second download deadline, chat preferences and existing storage limits.

## [2.5.8] - 2026-12-29

### Fixed

- Try FxInstagram for Reels and confirmed Instagram videos when mBedFX and Embeds.now cannot supply the clip. The extra attempt shares the existing 26-second deadline and respects chat settings, provider cooldowns and request limits.
- Require an exact shortcode match and a valid MP4 header before saving a clip from FxInstagram. Keep **Retry video** when a provider only returns a poster.

## [2.5.7] - 2026-12-29

### Fixed

- Allow Telegram up to 25 seconds total to confirm saved videos, photos, albums and media edits. All attempts share that deadline.
- Keep the original link when a media delivery is uncertain. Offer the unexpired saved copy on the existing progress reply without sending a duplicate.
- Record media timeouts separately from other unconfirmed sends in the existing delivery record.

## [2.5.6] - 2026-12-29

### Changed

- Add Embeds.now previews for Reddit, TikTok, X, Bluesky, Spotify and Threads, plus FzThreads. Keep existing defaults and Python button indices.
- Try FxInstagram first when retrying the default Instagram preview and Embeds.now first on Reddit. Prefer video-capable backups for TikTok and Bluesky.
- Check public posts for Reddit and Threads. Reject thumbnail-only results on the Reddit test clip and recognise EmbedEZ error cards in the Python checker.

## [2.5.5] - 2026-12-29

### Fixed

- Retry an Instagram or Reddit photo album as one upload when Telegram explicitly fails to fetch a photo URL. Preserve order, caption, topic and reply. Keep the original if Telegram leaves delivery uncertain.
- Show confirmed videos, photos and album counts separately from saved link previews in `/diagnose`.

## [2.5.4] - 2026-12-29

### Fixed

- Recognise a Reel shared through an Instagram `/p/` link. Use the matching video from mBedFX directly, honour sensitive-content flags and keep **Retry video** if only a poster is available.

## [2.5.3] - 2026-12-29

### Fixed

- Try the available backup if a video source stalls during startup or sends an error page as MP4. Both sources share the existing time and request budgets.
- Keep **Retry video** on regular posts identified as videos and skip poster images on later attempts.

## [2.5.2] - 2026-12-29

### Fixed

- Recognise common `redd.it` post IDs without waiting for a redirect. Short shares now use the same saved media as full posts during shortener outages. The original link is still available through `/undo`.

## [2.5.1] - 2026-12-29

### Added

- Show the expiry time and a download button for each file on a phone-friendly saved media page.

### Fixed

- Resume interrupted downloads and seek within saved videos. A changed file restarts from the beginning. Each downloaded photo or video has a distinct filename with the correct extension.
- Cover resumed transfers, replaced and missing files, invalid ranges, and album downloads in the Worker tests.
- Recognise Reddit post links without a subreddit and keep video posters out of photo delivery when a video source is missing.
- Stream single photos up to 10 MB and retry a rejected Telegram file URL once with the saved bytes. Keep the original on malformed responses or incomplete album confirmations.
- Keep **Retry video** available after Telegram rejects a saved video attachment.
- Preserve TikTok, Instagram and Reddit share links when a redirect loses the post. Accept verified TikTok v19 video redirects and skip EmbedEZ failure cards.
- Use the repository's isolated Cloudflare staging target by default. Report missing release credentials and production approval settings without exposing secret values.
- Download Reddit videos through RedditEZ when vxReddit cannot deliver the MP4. Keep known videos eligible for a retry when both sources fail.
- Trim saved-media descriptions, remove duplicate metadata and provider-added hashtags, and preserve the sender's own caption.

## [2.5.0] - 2026-12-13

### Added

- Deliver supported TikTok videos in Telegram with TikTokEZ and KKTikTok fallback links.
- Send up to four photos from supported Instagram and Reddit galleries, with the post description and original message text.
- Show saved-media storage in `/status`, delivery outcomes in `/diagnose`, and a video retry action after eligible failures.
- Match the recovery window to one-day Telegram auto-delete, with an admin override and backup support.
- Check public media samples through the built Worker and verify the video and audio streams with `ffprobe`.
- Save public Reddit photos and complete rendered videos. Include the available post title and description on saved previews and in native Telegram captions.
- Show a temporary progress reply while preparing or sending a slow media preview in Telegram.
- Prefer saved copies of supported public images and MP4s on Cloudflare, with an option to open the saved file and automatic seven-day expiry.
- Added mBedFX and Instagramfix for Instagram, plus Facecot, FB Embeds.now and mBedFX for Facebook.
- Check a specific public post across its platform’s providers with `tools/check_providers.py --platform … --url …`.

### Changed

- Try one verified alternate media source for Instagram, Facebook and TikTok within the existing acquisition deadline.
- Preserve surrounding text on single-link native attachments and reuse confirmed Telegram file IDs for up to one day.
- Send eligible saved photos and videos in Telegram for single-link messages. Expire new saved originals after one day.
- Open TikTok shares through TikTokEZ while keeping the Telegram preview provider configurable. Route short links through TikTokEZ when they cannot be expanded.
- Use Embeds.now as the default Instagram preview. Replace the unavailable VX mirror with FxInstagram (`fx`) and retire the Eeinstagram and InstaFix Revived options. Old domains remain usable as pasted links. Retry and refresh can recover previously shared posts.
- Skip Instagram provider error cards during `/repair` and scheduled checks even when the provider returns HTTP 200.

### Fixed

- Stream saved videos above Telegram's URL-fetch limit as native uploads. Accept MP4s up to 40 MiB, including the reported 22 MB Instagram Reel, within the existing storage budget.
- Accept MP4s up to 18 MiB for saved Telegram attachments, covering the reported 14.6 MB Instagram Reel. Keep the cache at about 5 GB by lowering the file-count limit.
- Remove X embed referrers from shared links and preview providers. Preserve the original encoding and order of other query fields during tracking removal, including when retrying a preview.
- Require video evidence when repairing Facebook video links and reject generic missing-post cards from the new providers.
- Require video evidence when repairing reels and TikTok videos. Recognise verified Zzinstagram, EmbedEZ and KKTikTok redirects within the existing probe budget, and reject more HTTP 200 error cards.
- Use a public X photo post that currently returns cards from both control backends.
- Check Cloudflare bindings and the D1 migration plan before uploading. Apply migrations only after the strict upload succeeds.
- Gate production on GitHub branch and environment protections and evidence that the exact tested bundle passed Telegram, backup, cron and rollback checks on staging.

### Documentation

- Backfilled the Cloudflare release history from 2.0.0 through 2.0.11.
- Added release guidance requiring the changelog, behaviour documentation and relevant provider audit notes to stay aligned.

## [2.4.1] - 2026-11-18

### Fixed

- Recognise supported pasted URLs in Telegram text and caption entities when the scheme is omitted.
- Explain the eight-link limit in `/clean` and `/preview` without echoing the original tracking URLs.
- Restore complete chat backups in one database transaction. Partial imports merge with existing settings. Limit restores by file size and available database writes.
- Link the sender's name to the currently selected post when preview selection changes.
- Continue the next `/repair` attempt from the last provider checked, with up to three providers per attempt.
- Deduplicate cleaned destinations while preserving functional parameters such as carousel and playback positions.
- Authenticate webhook and administrative POST requests before reading the D1 quota ledger.

- Record a restore receipt with the configuration change and reserve D1 writes atomically before a bulk restore. Add an index for chat-scoped user settings.
- Separate setup and admin credentials and keep public liveness checks independent of D1.
- Use the same provider eligibility checks for fallback, legacy Retry, and repair. Recheck quarantined providers sooner.
- Verify migrations, cron, the exact Worker build, and live Telegram delivery in staging and production. Rollback checks the deployment and version IDs returned by Cloudflare.

## [2.4.0] - 2026-11-15

### Added

- On-demand `/repair` checks up to three configured providers, respects spoilers and a per-user/chat cooldown, and safely edits the existing post using the recovery journal. Inconclusive results keep the post unchanged. The current backend is never misreported as an alternative; sole-provider posts suggest `/refresh`.
- Inline provider choices preserve surrounding text and all clean links, with at most 24 results and no inline health probes.
- Optional `/music` and inline Songlink/Albumlink sharing with locally generated redirects; ordinary Spotify previews retain their default provider.
- Sender-specific attribution and compact preview settings through `/appearance`, with private defaults, group overrides and layout retained across retries.
- In-Telegram remaining bot allowances and UTC reset time in `/status`, including bounded authenticated inspection during a normal pause.
- FurTrack photo previews after two public metadata checks; cleaned official destinations remain clickable. Imgur investigated and left disabled because samples returned generic download pages.

### Changed

- Reject missing FurTrack/error metadata during probes. Extend sanitisation fixtures and runtime regression coverage to the new behaviour.
- Keep existing Free plan, safety thresholds, hourly probe schedule and single Retry control. No paid service or schema migration required.

## [2.3.1] - 2026-11-15

### Added

- A D1-backed UTC usage ledger and conservative bot-specific daily safety thresholds, with paused processing before normal D1 allowances are exhausted and reserved maintenance headroom.
- Per-invocation guards for D1 statement slots, outgoing fetches and optional Cache API calls; protected diagnostics expose configured limits and ledger usage.
- Kept Cloudflare’s built-in 10 ms Free CPU limit, rejected paid-only custom CPU configuration and legacy usage models in release metadata, and sampled logs at 10% with zero trace sampling.

### Changed

- Removed duplicate HTML rendering and limited short-link expansion concurrency to four.
- Production health checks rotate two providers hourly and read at most 8 KiB per HTML probe. Truncated metadata is inconclusive, not a provider failure.
- Bounded expired-row deletion to 250 per table/run, indexed recovery expiry by original post timestamp, and limited imports to 32 SQL statements.
- Documented account-wide limits, pause/drop behaviour, billing-access limitations and the distinction between application guardrails and Cloudflare's plan/billing enforcement.

### Deployment

- Added additive migration `cloudflare/migrations/0005-free-budget.sql` before the Worker upload. No paid services or plan upgrades enabled.

### Validation

- Passed 311 Worker tests and 253 Python tests (564 total), including budget enforcement, daily pause/reset, bounded cleanup, expansion concurrency, probe truncation and release metadata.

## [2.3.0] - 2026-11-15

### Fixed

- Report preview success only after confirmed edits and saved state, explain rejected edits, and block muted users from all callbacks.
- Journal desired post edits and atomically commit control/undo metadata with an operation receipt. Redelivery safely reconciles partial failures and ambiguous edit timeouts without advancing providers twice or sending duplicate reposts.
- Preserve valid preview controls during formatting fallback, retaining spoiler suppression in every attempt.
- Explain oversized source edits without exposing their URLs or silently leaving a stale repost.

### Added

- One-second per-post tap coalescing, current provider/position on the existing Retry button, and `/refresh` for a same-provider preview refresh while keeping official destinations clean.
- Paginated six-platform menus with friendly names, provider keys and hostnames.
- Regional, expiring Cache API entries for provider health (30 seconds) and successful short-link expansion (5 minutes, 8 KiB per entry), with no cached mute/user preferences.

### Changed

- Reduced settings loading from seven SQL queries to four and removed unnecessary health/preference loads from plain messages and preview retries.
- Bounded message-wide short-link network expansion to sixteen requests while retaining a four-request per-URL limit.
- Made plain-text spam deletion opt-in for new chats in both runtimes, preserving existing saved choices.
- Kept completed recovery receipts minimal and expired recovery/activity records with their post.

### Deployment

- Added additive D1 migration `cloudflare/migrations/0004-edit-recovery.sql`, required before the Worker upload.

### Validation

- Passed 302 Worker tests and 251 Python tests (553 total), including injected post-edit storage failures, atomic undo recovery, repeated callbacks, ambiguous timeouts, mute protection, caching, rapid taps, refresh and menu pagination.

## [2.2.2] - 2026-11-15

### Changed

- Retry preview continues cycling after the last provider instead of stopping, including previously exhausted posts. Each completed round resets that post's retry history.
- Continue skipping temporarily quarantined backends, with a temporary-unavailability message only when none can be selected.
- Skip browser aliases during retry selection, retaining official click-through destinations and explicitly chosen browser frontends across cycle boundaries.

### Validation

- Passed 283 Worker tests and 251 Python tests (534 total), including multiple complete cycles, reopening exhausted Reddit posts with tracking cleanup, and recovery after quarantine.

## [2.2.1] - 2026-11-15

### Fixed

- Removed Reddit `share_id` from official click-through links and proxy previews, including uppercase/repeated keys, while retaining comment navigation and fragments.
- Applied the shared rule to `/clean`, inline output, captions and the legacy Python runtime without stripping other sites' `share_id` parameters.
- Re-cleaned persisted post targets when retrying, accepting old URL fingerprints and preserving tried-provider history and original undo data, even when alternatives are exhausted.

### Validation

- Passed 282 Worker tests and 251 Python tests (533 total), including the reported Reddit path across provider options, commands, inline output and pre-fix stored posts.

## [2.2.0] - 2026-11-15

### Added

- Durable per-post retry history, skipping already tried or quarantined preview backends and explaining exhaustion without cycling back.
- Sender/admin preview selection for multi-link reposts, including unchanged ordinary URLs; inline mode offers each preview choice while retaining the full message.
- Edit synchronisation for surviving text originals, captions and channel posts, refreshing the existing repost and undo snapshot without duplicate messages, rewrite counts or posting reservations.
- Permission-aware `/status` with specific guidance for group visibility, send rights, previews and deleting originals.
- Offline sanitisation fixtures for all 22 platforms, exercised across every configured provider option, including pasted proxy URLs, functional parameters and idempotent cleanup.
- Manual GitHub release workflow with tests, documentation/version checks, additive migrations, deployment verification, rollback artifacts and guarded restoration on failed verification. Unattended deployment requires configured GitHub environment secrets and the workflow on the default branch.

### Fixed

- Preserved YouTube timestamp fragments while normalising short links and Shorts.
- Kept explicit browser frontend destinations during repeated preview retries.
- Rejected stale preview selections and older source edits, serialized concurrent post controls, and retained spoiler suppression through edits.

### Deployment

- Added additive D1 migration `cloudflare/migrations/0003-post-controls.sql`; existing Worker secret bindings and free hosting remain unchanged.
- Centralised the Worker version in `cloudflare/src/version.js`.

### Validation

- Passed 277 Worker tests and 250 Python tests (527 total), including mocked release success, migration failures, rollback verification and concurrent-deployment protection. External provider availability is not established by offline tests.

## [2.1.0] - 2026-11-15

### Added

- Preserved Telegram text/caption formatting and native entity delivery fallbacks, with spoiler-safe preview suppression.
- Kept full surrounding text and multiple URLs in inline results, with explicit size/link-limit explanations.
- Added `/diagnose` for cleaned destinations, preview providers, removed parameter names, cached health and skip reasons, masking query values without consuming posting quotas.
- Added bounded hourly provider checks on fixed public samples, corroborated failure detection and temporary six-hour fallback after three confirmed failures. Access blocks, timeouts and profile-only probes cannot quarantine providers.
- Added full original-message snapshots for seven-day `/undo`, including original entities and supported single attachments/captions; historical entries retain explicit URL-only fallback.

### Fixed

- Saved the original snapshot before deleting a successfully replaced text message; storage failures preserve the original.
- Preserved saved provider preferences while automatic fallback and manual retries skip temporarily quarantined preview backends.

### Deployment

- Added idempotent D1 migration `cloudflare/migrations/0002-improvements.sql`, required before uploading the new Worker; clean-install schema includes it.

### Validation

- Passed 227 Worker tests with local D1 and mocked Telegram, plus 241 Python tests (468 total), including formatting, spoilers, inline messages, diagnostics, undo, failure safety and bounded health monitoring. External provider availability is not established by these tests.

## [2.0.11] - 2026-11-15

### Changed

- Applied one preview-first renderer and bottom linked “Shared by” attribution to all 22 supported platforms, including YouTube, captions and multi-link posts.
- Used cleaned official-site destinations for normal provider choices, with proxies supplying previews. Explicit XCancel and Redlib browser choices retain their purpose.
- Applied common campaign cleanup, including any `utm_` parameter, alongside platform and original-site rules on both official and proxy URLs.

### Fixed

- Recognised pasted proxy links across platforms, including Koutube short links.
- Preserved YouTube video IDs, playlists, indexes and playback positions during short-link and Shorts normalisation.
- Removed additional YouTube analytics fields while retaining functional Facebook comment IDs and Xiaohongshu access tokens.
- Upgraded recorded legacy compact headers when their preview retry button is used.

### Validation

- Passed 194 Worker tests and 241 Python tests, including shared rendering and cleanup checks for all 56 configured provider options. These checks do not establish live availability of every external service.

## [2.0.10] - 2026-11-15

### Added

- Added Instagram options `to` (`toinstagram.com`), `embeds` (`ig.embeds.now`), `revived` (`fkinstagram.com`) and `ins` (`ins.so`) after public-post checks.
- Recognised username-prefixed Instagram post/reel paths and old Instagram7 URLs, with consistent tracking cleanup.
- Recorded the Kyrela FIXERS.md review and probe evidence. Kept `ee` as the default and retained the single retry button.

## [2.0.9] - 2026-11-15

### Added

- Added optional Koutube previews for YouTube, retaining native previews by default and official click-through URLs.
- Added `boobsky.app` and restored `vxbsky.app` after fresh image/video metadata checks.
- Documented the Lexedia gist review, rejected candidates and Koutube's public cache listing.

## [2.0.8] - 2026-11-15

### Removed

- Removed Instagram `kkclip` and `kk` from provider menus and retry rotation following failed preview reports and checks.

### Fixed

- Fell back to `ee` for stale saved selections and migrated backups containing the retired options.
- Retained the old domains as input aliases so existing proxy URLs can still be converted.

## [2.0.7] - 2026-11-15

### Removed

- Removed the duplicate Instagram button because the linked attribution already opens the official post. Kept only “Retry preview”.

## [2.0.6] - 2026-11-15

### Changed

- Placed single-post Instagram previews above the message and moved sender attribution underneath.
- Preserved captions, surrounding text and the sender-mode setting.
- Initially placed Instagram and retry buttons together; the redundant Instagram button was removed in 2.0.7.

## [2.0.5] - 2026-11-15

### Fixed

- Removed changing Instagram share tokens such as `xtok` and `vrfl` by retaining only functional `img_index` queries on supported content paths.
- Applied the cleanup to clickable targets, previews, inline results, `/clean` and provider switching, including older buttons.

## [2.0.4] - 2026-11-15

### Changed

- Made Instagram click-through URLs open official Instagram, with the selected proxy used only for preview generation.
- Kept official destinations during provider switching, inline replies and plain-text fallbacks.
- Listed preview URLs in `/testall` so provider choices remain distinguishable.

## [2.0.3] - 2026-11-15

### Fixed

- Processed Telegram text-link entities in messages and captions while preserving clickable labels and other hyperlinks.
- Targeted retry actions to the intended post instead of the first unrelated URL in the message.
- Handled near-limit URLs with compact linked labels while retaining the original; returned an explanation if Telegram rejects the URL.

## [2.0.2] - 2026-11-15

### Fixed

- Preserved surrounding text in single-link rewrites and provider switching.
- Ignored commands addressed to another bot and prevented muted users from invoking commands.
- Kept originals when expanded messages require a companion reply to fit Telegram's limits.
- Restored older backups containing known retired providers without discarding unrelated settings or opt-outs.
- Removed Instagram `dlrf` share tokens from official and provider URLs.

## [2.0.1] - 2026-11-15

### Changed

- Refreshed the shared provider catalogue using maintainer sources and public-content metadata checks.
- Added Instagram `uu` and `zz`, corrected several provider hosts, and removed obsolete aliases and unverified LinkedIn rewriting.
- Applied Instagram `psln` cleanup and safe fallback from retired selections.
- Distinguished successful HTTP responses from evidence of usable embeds in provider checks.

## [2.0.0] - 2026-11-15

### Added

- Migrated the running bot from Railway to Cloudflare Workers and D1, retaining the Python implementation for rollback.
- Added private one-time activation, encrypted token storage, authenticated webhooks, readiness checks and protected diagnostics.
- Persisted chat settings, opt-outs, provider choices, moderation state, rewrite records and delivery tracking in D1, with scheduled cleanup.

### Fixed

- Sent confirmed replacements before deleting originals and retained media captions as replies.
- Added bounded delivery fallbacks, duplicate-update protection and rate-limit handling.
- Stopped speculative provider probes from prematurely failing normal link rewrites.

## [1.54.0] - 2026-09-19

### Changed
- **Updated provider configuration based on community feedback:**
  - Added `libredd.it` as a new Reddit provider option (privacy-friendly frontend)
  - Removed `fxig.seria.moe` from Instagram providers (unreliable hobbyist project)
  - Removed `fxfb.seria.moe` from Facebook providers (unreliable hobbyist project)
  - Updated documentation to reflect these changes

## [1.53.1] - 2026-09-19

### Changed
- **Updated non-working providers based on community submissions:**
  - Fixed TikTok `tfx` provider host: `tfxktok.com` → `tnfk.com`
  - Fixed TikTok `ez` provider host: `tiktokez.com` → `tktokz.com`
  - Fixed Twitter/X `ez` provider host: `twitterez.com` → `twttrsz.com`

## [1.53.0] - 2026-06-17

### Changed
- **`/testall` now uses real, live sample URLs.** The previous `SAMPLE_URLS`
  were placeholders (`status/1`, `/test`, `clip_01EXAMPLE`), so `/testall` and
  `tools/check_providers.py` were testing against content that doesn't exist —
  every provider could look "down" regardless of its actual health. Replaced all
  20 with real, stable URLs verified against each platform's source: permanent
  posts where they exist (the first-ever tweet, "Never Gonna Give You Up" on
  Spotify, a National Geographic Instagram post) and official accounts/channels
  otherwise (NASA on TikTok/Twitch, People's Daily on Weibo, the DeviantArt
  team account, the FurAffinity mascot, etc.) so a deleted sample can't cause a
  false negative. A few (pixiv, iFunny, Xiaohongshu) use live landing/share
  pages — pass a real content URL with `/testall <platform> <url>` for a richer
  embed test.

### Tests
- Added `test_every_platform_has_sample_url` and
  `test_sample_urls_classify_to_their_platform`, which assert each sample exists
  and resolves to its own platform — guarding against a future sample pointing
  at the wrong host or regressing to a placeholder. 169 tests total.

## [1.52.0] - 2026-06-17

### Fixed
- **Corrected the v1.51.0 platform hosts after verifying each against its source.**
  Three of the four guessed EmbedEZ hosts were wrong:
  - **Kick** now uses `clkick.com` (the real community fixer, covering streams,
    clips and VODs) instead of the non-existent `kickez.com`.
  - **Pinterest was removed** — no embed fixer exists for it anywhere (not
    EmbedEZ, not the community master list, not FixEmbed). `pin.it` links are
    still expanded and tracking-stripped, which is the best available.
  - **Xiaohongshu** now rewrites the `xhslink.com` share-link host to the
    community Cloudflare Worker `xhslink.xky.us` (the actual fixer), instead of
    the non-existent `xiaohongshuez.com`. `xhslink.com` was removed from the
    short-link expander so the host-swap can run.
  - **Weibo** keeps `weiboez.com` but EmbedEZ lists it as "Coming Soon", so it
    now ships **disabled by default** (see below) — no broken links until it's live.

### Added
- **Default-disabled platforms.** Platforms in the new `DEFAULT_DISABLED_PLATFORMS`
  set (currently just `weibo`) are off until an admin runs `/platform <name> on`.
  The per-platform store was generalised from a disabled-only list to a
  `platform_overrides` table recording explicit on/off choices, so an admin's
  decision persists across restarts and wins over the default. The old
  `disabled_platforms` table is migrated automatically; `/export` now carries a
  `platform_overrides` map (and still reads the legacy `disabled_platforms` list).

## [1.51.0] - 2026-06-17

### Added
- **Four new platforms: Kick, Pinterest, Weibo, and Xiaohongshu (RED).** Each is
  wired with its domain(s), an EmbedEZ-convention embed host, an emoji, and a
  sample URL for `/testall`. Xiaohongshu `xhslink.com` share links are added to
  the short-link expander so they resolve to the real post before rewriting
  (Pinterest `pin.it` was already expanded).
  - Kick: `kick.com` → `kickez.com`
  - Pinterest: `pinterest.com` → `pinterestez.com`
  - Weibo: `weibo.com` / `weibo.cn` → `weiboez.com`
  - Xiaohongshu: `xiaohongshu.com` (+ `xhslink.com` short links) → `xiaohongshuez.com`
  - **Verify the hosts before relying on them.** They follow the same
    `<platform>ez.com` convention as the existing `tiktokez` / `redditez`
    entries but could not be reached from the build environment. Run
    `/testall kick` (etc.) after deploy; if a host is down, switch it with
    `/setprovider` or turn the platform off with `/platform <name> off`.

## [1.50.0] - 2026-06-17

### Added
- **Per-user opt-out (`/optout` / `/optin`).** Any user can run `/optout` so the
  bot stops rewriting and reposting *their own* links in that chat, and `/optin`
  to resume — no admin rights needed. Opted-out users' links are left fully
  untouched across all three rewrite paths (messages, captions, edits) and don't
  consume their link rate budget; plain-text spam dedup and muting still apply.
  Stored per chat in a new `optout_users` table with an in-memory cache (same
  pattern as muted users). It is intentionally **not** part of `/export` /
  `/import`, since opt-out is a personal preference rather than chat config.

## [1.49.0] - 2026-06-17

### Added
- **Per-platform enable/disable (`/platform`).** Rewriting used to be all-or-nothing
  (`/enable` / `/disable`). Admins can now turn rewriting off for individual
  platforms while leaving the rest on:
  - `/platform` — list every platform with its on/off state.
  - `/platform <name> on|off` — toggle one platform (e.g. `/platform spotify off`).
  - A disabled platform's links are left completely untouched (no host swap, no
    tracking strip); `/clean` and `/preview` still work on them on demand.
  - State is stored in a new `disabled_platforms` table with an in-memory cache
    (same pattern as muted users), shown in `/status`, and included in
    `/export` / `/import` backups (unknown platform names are ignored on import).

## [1.48.0] - 2026-06-17

### Added
- **`/preview` command** — reply to a message with a link (or `/preview <url>`)
  and the bot shows what the link *would* become without reposting it publicly:
  the rewritten link, the platform and chosen provider, and the tracking-cleaned
  version. Handles up to three links per call, reuses `fix_url` /
  `clean_url_expanded` so it always reflects the chat's real behaviour, and posts
  with the link preview disabled so it stays a compact inspection tool. Useful
  for checking which provider a link will use before relying on it.

## [1.47.0] - 2026-06-17

### Changed
- **Settings validation is now defined once at module scope.** The
  import-validation rules that were local variables inside `import_chat_data`
  (`_INT_BOOL_SETTINGS`, `_INT_POS_BOUNDS`, `_SENDER_MODES`, `_CAPTION_STYLES`)
  are now module-level constants (`_SETTING_INT_BOOL`, `_SETTING_INT_BOUNDS`,
  `_SETTING_ENUMS`). `import_chat_data` consumes them via a single generic
  enum check instead of per-key `elif` branches. Behaviour is unchanged.

### Tests
- **Added a single-source-of-truth guard for chat settings.** The settings
  definition is duplicated across four places that must agree: the
  `CREATE TABLE chat_settings` schema, `DEFAULT_CHAT_SETTINGS`, the migration
  list `_CHAT_SETTINGS_COLUMNS`, and the import-validation rules. Drift between
  any two of these has shipped real bugs — v1.37.0 (`caption_style` in the
  schema but not the defaults dict) and v1.45.0 (a column in defaults/schema but
  missing from the migration path, crashing upgrades). `test_settings_sources_stay_in_sync`
  now asserts all four agree on column names, that each column's SQL `DEFAULT`
  equals its Python default, and that every setting has exactly one
  (non-overlapping) validation rule. A new setting added to some-but-not-all of
  the four sources now fails CI instead of shipping. 145 tests total.

## [1.46.0] - 2026-06-17

### Fixed
- **URL fragments were dropped when rewriting platform links** — `apply_provider`
  and `strip_tracking` both reassembled the URL with an empty fragment, while
  the generic `/clean` path (`strip_generic_tracking`) deliberately preserves
  it (per its docstring). That inconsistency meant a rewritten or platform-cleaned
  link silently lost its `#…` anchor (e.g. a Reddit comment anchor
  `#t1_abc`), even though the same anchor survived on non-platform links. Both
  `apply_provider` and `strip_tracking` now carry `parsed.fragment` through, so
  fragment handling is uniform across every rewrite path. Fixer hosts ignore
  unknown fragments, so this is safe for the host-swap case.

### Tests
- Added `test_apply_provider_preserves_fragment` and
  `test_clean_url_platform_keeps_fragment`. 144 tests total.

## [1.45.0] - 2026-06-17

### Fixed
- **Missing schema migration crashed upgrades on an existing database** —
  `init_db` only ran `CREATE TABLE IF NOT EXISTS`, which never alters a table
  that already exists. A database created by a version predating a settings
  column (e.g. `caption_style`, added in v1.37.0, or `text_spam`) kept the old
  table shape after upgrade. On the first chat interaction, `ensure_chat_settings`
  ran `INSERT OR IGNORE INTO chat_settings(chat_id, caption_style, text_spam, …)`
  naming every column, raising `sqlite3.OperationalError: table chat_settings
  has no column named caption_style`. This made the bot unusable on any
  persistent-volume deployment upgrading across schema versions.
  - Added `_migrate_chat_settings_columns`, called from `init_db` before the
    cache warm-up. It reads `PRAGMA table_info(chat_settings)` and issues
    `ALTER TABLE … ADD COLUMN` for any column in the canonical
    `_CHAT_SETTINGS_COLUMNS` list that is missing. Idempotent and runs every
    startup.
  - Made `get_chat_settings` defensive (belt-and-suspenders): it now merges the
    DB row over a `DEFAULT_CHAT_SETTINGS` base, so any still-missing key falls
    back to its default instead of yielding an incomplete dict that would
    `KeyError` on direct subscript in the handlers — the same pattern
    `export_chat_data` already uses.

### Tests
- Added two migration tests: one builds an old-schema `chat_settings` table
  (5 columns) and asserts every `DEFAULT_CHAT_SETTINGS` column is added with
  correct defaults and that the `ensure_chat_settings` INSERT then succeeds;
  the other asserts the migration is idempotent and produces exactly the
  expected column set. 142 tests total.

## [1.44.0] - 2026-06-17

### Fixed
- **Unreachable cache-clear in `cleanup_db`** — the hourly cleanup job had a
  `if len(_recent_mem) > 500_000: _recent_mem.clear()` safety net, but
  `seen_recent` already hard-caps `_recent_mem` at `_RECENT_MEM_HARD_CAP`
  (200,000) on every insert, so the dict can never reach 500,000 by the time
  the job runs. The branch was dead code that misled readers into thinking
  `cleanup_db` was responsible for bounding that cache. Removed it and left a
  comment clarifying that the size cap lives in `seen_recent` while the hourly
  job handles age-based pruning.

### Tests
- Added three tests for `cleanup_db` (previously untested): 7-day undo-record
  retention (deletes 8-day-old, keeps 6-day-old), and in-memory cache pruning
  for `_recent_mem`, `_rate_mem` (including empty deques), and `_admin_cache`.
  140 tests total.

## [1.43.0] - 2026-06-16

### Fixed
- **`_is_restricted_sync` false-positive restriction warnings** — the phrase
  `"restricted to"` was in `_RESTRICTION_PHRASES` and matched as a substring
  of the first 3 KB of the embed response. This phrase appears on many
  fully-accessible pages (privacy policies, feature descriptions, help text)
  and caused the bot to incorrectly edit its message with a "content isn't
  accessible" warning even when the embed worked fine. Removed the phrase;
  the remaining five entries are platform-specific enough (e.g. "this account
  is private", "people under 13 can't see this") to avoid false positives.

## [1.42.0] - 2026-06-16

### Fixed
- **`_check_url_sync` treated 5xx errors as healthy providers** — the health
  checker returned `True` for all `urllib.error.HTTPError`, including 503
  Service Unavailable and 500 Internal Server Error. A provider that is down
  but still responding would therefore be selected for provider fallback even
  though it cannot serve embeds. Changed to `return e.code < 500`: a 4xx
  response means the server is reachable and answered normally (content may
  just be restricted), while a 5xx response means the provider itself is
  broken and should be skipped.

## [1.41.0] - 2026-06-16

### Fixed
- **`handle_import_document` crashed on whitespace-only captions** —
  `msg.caption.split()[0]` raised `IndexError` when the caption contained
  only whitespace (e.g. a single space). The `not msg.caption` guard on the
  preceding line passes because `" "` is truthy. Fixed by splitting first and
  checking that the result is non-empty before indexing.
- **`handle_edit` ignored the `ignore_forwards` setting** — edited forwarded
  messages were always processed even when the chat had "ignore forwards"
  enabled, because `handle_edit` lacked the `is_forwarded` check that
  `handle_message` and `handle_caption` both have. Added the check
  immediately after the `enabled` guard, consistent with the other handlers.
- **Inline query returned duplicate results for tracking-variant URLs** —
  when a query contained multiple raw URLs that stripped to the same fixed
  value (e.g. `instagram.com/p/X?igsh=1` and `instagram.com/p/X?igsh=2`),
  both were added to `results` producing identical cards. Added a
  `seen_fixed` set to skip already-added fixed URLs.

## [1.40.0] - 2026-06-16

### Fixed
- **`handle_message` inflated stats on send failure** — `increment_stat` was
  called unconditionally after all send attempts, even when every attempt
  failed and `sent_msg` was `None`. `handle_caption` and `handle_edited` both
  guard the stat increment inside the successful-send path; `handle_message` was
  inconsistent. The increment is now inside an `if sent_msg:` guard, consistent
  with the other handlers.
- **Thread-unsafe short-URL expansion cache** — `_expand_short_url_sync` is
  called via `asyncio.get_event_loop().run_in_executor` (thread pool). The
  global `_expand_cache` `OrderedDict` was read and written without
  synchronisation, causing potential cache corruption and duplicate network
  requests under concurrent expansion calls for the same URL. Added a
  `threading.Lock` (`_expand_cache_lock`) that is held for the read-hit path
  (check + move_to_end) and for the write path (insert + eviction). The network
  request itself runs outside the lock so parallel expansions of *different*
  URLs are not serialised.

## [1.39.0] - 2026-06-16

### Fixed
- **`/import` accepted out-of-range integer settings** — `import_chat_data`
  validated `dedup_window`, `rate_limit`, and `rate_window` only as non-negative
  integers (`value < 0`), allowing values like `0` or `999999` that would break
  runtime behaviour. A `dedup_window` of `0` causes `seen_recent` to never fire
  (dedup disabled); a `rate_limit` of `0` blocks every message; a `rate_window`
  of `0` or extremely large value produces nonsensical rate-limit windows.
  Replaced the shared `_INT_POS_SETTINGS` set with a `_INT_POS_BOUNDS` dict
  mapping each key to `(min, max)` and added a `lo <= value <= hi` guard,
  matching the bounds enforced by the corresponding admin commands:
  `dedup_window` 5–3600, `rate_limit` 1–100, `rate_window` 5–3600.

## [1.38.0] - 2026-06-16

### Fixed
- **`/muteuser` and `/unmuteuser` crashed on double-dash input** —
  `target_user_id_from_command` used `.lstrip("-").isdigit()` to validate an ID
  argument, but then passed the original string to `int()`. Input like `--123`
  passed the digit check after stripping all leading dashes, but `int("--123")`
  raises `ValueError`. Replaced with `try: uid = int(parts[1])` and an explicit
  `uid > 0` guard (Telegram user IDs are always positive; negative IDs belong to
  channels/groups, not users).
- **`/listmuted` hid member-info fetch errors** — the `except Exception:` block
  was silent, making it impossible to distinguish "user left the chat" from an
  actual API or logic error. Now logs at DEBUG level and guards against a
  theoretically-None `member.user`.
- **`/setsendermode` rejected mixed-case input** — `First_Name` was rejected
  even though `first_name` worked, because the membership check was
  case-sensitive. Now normalizes the argument with `.lower()` before validating
  and storing, consistent with how `/setprovider` handles its arguments.

## [1.37.0] - 2026-06-16

### Fixed
- **`caption_style` missing from `DEFAULT_CHAT_SETTINGS`** — the DB schema
  defined `caption_style TEXT NOT NULL DEFAULT 'reply'` but the constant was
  absent from `DEFAULT_CHAT_SETTINGS`, causing a mismatch: new rows got the
  SQL default but the key was excluded from `/export` and `/import` validation.
  Added `"caption_style": "reply"` to `DEFAULT_CHAT_SETTINGS` so the dict is
  the single source of truth for all settings, and updated `import_chat_data`
  with a `_CAPTION_STYLES` allowlist to validate the field on import.

## [1.36.0] - 2026-06-16

### Fixed
- **`handle_caption` incremented stats before the send** — the `increment_stat`
  calls were placed BEFORE the `try` block that contains `msg.reply_text`, so a
  failed reply (exception caught by the handler) still incremented the chat's
  link-fix count. Moved inside the `try` block immediately after the successful
  `reply_text`, matching the pattern already used by `handle_edit` and
  `handle_message`.

### Tests
- **`test_handle_message_stores_rewrite_for_undo`** — verifies that after a
  `handle_message` rewrite, `lookup_rewrite` returns the original raw URL and
  the sender name.
- **`test_handle_caption_stores_rewrite_for_undo`** — verifies that caption-based
  rewrites also create a `store_rewrite` record so `/undo` works on them.

## [1.35.0] - 2026-06-16

### Fixed
- **Restriction warning missing in caption/edit/channel handlers** —
  `_warn_if_restricted` (the background task that edits the bot's message to
  warn when the fixed URL leads to private or age-restricted content) was only
  wired into `handle_message`. `handle_caption`, `handle_edit`, and
  `handle_channel_post` sent the fixed link but never checked for restriction
  pages. All three handlers now spawn `_warn_if_restricted` under the same
  `fixed_count == 1` guard used in `handle_message`, and the `fixed_count`
  element was previously discarded (`_`) in those callers — now properly
  captured.
- **Restriction warning kept the broken preview** — when `_warn_if_restricted`
  edited the bot's message to append the ⚠️ notice, it passed through the
  original `LinkPreviewOptions` (pointing at the now-known-inaccessible URL),
  causing Telegram to keep attempting a preview for content that can't be shown.
  The edit now passes `LinkPreviewOptions(is_disabled=True)` so the preview is
  suppressed alongside the warning text.

## [1.34.0] - 2026-06-16

### Fixed
- **`/undo` didn't work for caption-based link fixes** — `handle_caption` fixed
  links in photo/video captions and replied with the cleaned text, but never
  called `store_rewrite`, so the undo record was never created. Reply to any
  bot caption-fix message with `/undo` would silently return "no record found".
  Fixed by capturing `first_raw_url` from the `process_text` return value,
  saving the sent message reference, and calling `store_rewrite` after a
  successful reply — consistent with how `handle_message`, `handle_edit`, and
  `handle_channel_post` already work.

## [1.33.0] - 2026-06-16

### Fixed
- **`/undo` stored wrong original URL when dedup skipped the first link** —
  all three `store_rewrite` call sites (regular message, edited message, channel
  post) were using `URL_RE.search(text).group(0)` to find the "original" URL,
  which always returned the first URL token in the message text. When the first
  URL was recently seen and dedup-skipped while a later URL in the same message
  was actually fixed, `/undo` would show the wrong (dedup'd) URL. Fixed by
  tracking `first_raw_url` — the exact raw token from the message that produced
  the first fix — inside `process_text` and returning it as a new 8th element.
  All `store_rewrite` calls now use `first_raw_url` instead of a fresh regex
  search, so `/undo` always shows the URL that was genuinely replaced.

## [1.32.0] - 2026-06-16

### Fixed
- **`export_chat_data` KeyError on schema evolution** — the dict comprehension
  `{k: settings_row[k] for k in DEFAULT_CHAT_SETTINGS}` raised `KeyError` when
  a chat's DB row predated a newly-added setting column. Now falls back to the
  `DEFAULT_CHAT_SETTINGS` value for any key not yet present in the row, so
  `/export` works correctly across schema versions.
- **`/testall` now strips tracking params** — the `_test_one` helper was
  reconstructing provider URLs by substituting the host while keeping the full
  original query string (including tracking tokens). It now uses `apply_provider()`
  which calls `strip_tracking()`, matching the actual rewrite the bot applies to
  real messages.
- **`/export` now catches and reports errors** — `_cmd_export` had no try/except,
  so any exception from `export_chat_data` or `send_document` propagated silently
  and the user received no feedback. The handler now logs the exception and replies
  with a user-facing error message.

## [1.31.0] - 2026-06-16

### Fixed
- **Callback spinner never resolved on unknown menu action** — if a callback
  payload started with `m:` but didn't match any of the four handled patterns
  (`m:close`, `m:back`, `m:p:*`, `m:s:*`), the handler exited the `try` block
  without calling `cq.answer()`, leaving Telegram's loading spinner hung
  indefinitely. Added a catch-all `await cq.answer("Unknown action.")` at the
  end of the admin menu `try` block.
- **Import muted-user count was incorrect** — `/import` reported `len(muted)`
  (the total in the backup file) instead of the number actually written to the
  DB, silently discarding non-integer user IDs without counting them. Now counts
  only entries that pass the `isinstance(user_id, int)` guard.
- **Import settings accepted invalid types** — `/import` inserted chat settings
  from a backup without type validation; a corrupted or hand-edited JSON with
  e.g. `"dedup_window": "sixty"` would be written to the DB and later crash the
  bot with a `ValueError` on `int(chat_settings["dedup_window"])`. Settings are
  now validated before insertion: boolean flags must be 0 or 1, positive-integer
  fields must be non-negative ints, and `sender_mode` must be one of the four
  valid literals.

## [1.30.0] - 2026-06-16

### Fixed
- **`process_text` dedup bug** — when a message contained two different tracking
  variants of the same canonical URL (e.g. `?utm_id=1` and `?utm_id=2`), only
  the first was cleaned; the second was silently skipped because `seen_recent`
  records the canonical URL on its first call, causing the second call to fire the
  dedup guard. Fixed by recording the token→replacement mapping before the dedup
  check so both raw tokens are rewritten in the text. The dedup still prevents
  counting the same canonical URL twice across messages.
- **`/clean` now extracts Telegram `text_link` entities** — when a reply message
  contains a clickable hyperlink (e.g. Markdown `[label](url)` formatted by the
  sender), the URL lives in the entity metadata, not the visible text, so the regex
  missed it and the command replied "no links found". The handler now falls back to
  `parse_entities(types=["text_link", "url"])` when the regex returns nothing.

### Tests
- **`test_process_text_two_tracking_variants_same_canonical`** — verifies that two
  `utm_id=` variants in one message are both stripped from the output text.

## [1.29.0] - 2026-06-16

### Changed
- **Dead code removed from `youtube_watch` branch in `fix_url`** — `get_platform`
  already verifies `YOUTUBE_PATH_RE` matches before returning `"youtube_watch"`, so
  the inner `if m:` guard and its unreachable `return raw` fallback were dead.
  Removed the redundant check; added a clarifying comment.

### Tests
- **`test_host_tracking_map_consistency`** — verifies every domain set
  (`YOUTUBE_HOSTS`, `AMAZON_TLDS`, `EBAY_TLDS`, `ALIEXPRESS_DOMAINS`, `LINKEDIN`,
  `PINTEREST_DOMAINS`, `APPLE_MUSIC`, `VIMEO`, `SOUNDCLOUD`) is fully covered by
  `HOST_TRACKING_MAP` with the correct tracking set value.
- **`test_clean_url_expanded_tco_twitter_strips_share_params`** — verifies that
  `clean_url_expanded` on a `t.co` short link that resolves to a Twitter URL
  strips both the global `?s=` param and the Twitter-specific `?t=` share token.

## [1.28.0] - 2026-06-16

### Changed
- **`"si"` removed from `YOUTUBE_TRACKING`** — it is already stripped globally
  via `GENERIC_TRACKING`, so carrying it in the YouTube-specific set was
  redundant and misleading. `YOUTUBE_TRACKING` now only contains params that are
  genuinely YouTube-specific (`is`, `feature`, `pp`).
- **Short-link expansion timeout raised from 2 s to 5 s** — the previous 2-second
  ceiling caused silent fallback on loaded or geo-distant shortener endpoints;
  5 seconds is the practical upper bound for a HEAD redirect without hanging the
  executor thread.
- **Expansion failures now logged at DEBUG level** — previously silent `except
  Exception` swallowed the error context; now `logger.debug` records the URL and
  exception so failures are visible in verbose logs without polluting production
  output.

### Fixed
- Updated stale `YOUTUBE_TRACKING` comment which incorrectly said `"si"/"feature"
  are already global`; since v1.27.0 `feature` lives only in `YOUTUBE_TRACKING`,
  and `si` is the sole param that remains global.

## [1.27.0] - 2026-06-16

### Changed
- **`"feature"` removed from `GENERIC_TRACKING`** — `?feature=` was being
  stripped from every URL, which could break legitimate feature-flag or
  UI-variant parameters on non-YouTube sites. It is still stripped on YouTube
  hosts via `YOUTUBE_TRACKING` where it is a documented share/analytics param.
- **`strip_generic_tracking` refactored to use `HOST_TRACKING_MAP`** — the
  nine sequential `if host in <set>` blocks are replaced by a single
  `HOST_TRACKING_MAP.get(host)` lookup. The map is built once at import time
  from the existing domain-set constants, so behaviour is identical but the
  code is O(1) per call and trivially extensible.

### Fixed
- No behaviour change for any currently-tracked URL — all 130 tests pass.

## [1.26.0] - 2026-06-16

### Added
- **Pinterest regional domain coverage** — `PINTEREST_DOMAINS` expanded from
  12 to 24 entries, adding `.nl`, `.be`, `.in`, `.jp`, `.ru`, `.mx`, `.nz`,
  `.ie`, `.sg`, `.cz`, `.gr`, `.br`. Tracking strip now works on all
  major regional Pinterest sites.
- **LinkedIn tracking params** — `sessionRedirect`, `liuid`, and `midMgmt`
  added to `LINKEDIN_TRACKING`. These are seen on LinkedIn mobile share links.

### Changed
- **Welcome message and `/help` updated** — `WELCOME_TEXT` now mentions
  tracking strip for Amazon, eBay, AliExpress, and LinkedIn. The `/clean`
  help line notes that it expands short links before cleaning.

## [1.25.0] - 2026-06-16

### Added
- **AliExpress regional domain coverage** — `ALIEXPRESS_DOMAINS` expanded from
  3 entries to 15, covering `aliexpress.de`, `.fr`, `.es`, `.it`, `.co.uk`,
  `.com.br`, `.nl`, `.pl`, `.at`, `.ch`, `.se`, `.be`. Tracking strip previously
  silently skipped all regional stores.

### Changed
- **`/testall` error message names the platform** — if a platform has no sample
  URL, the reply now says "No sample URL for **instagram**" instead of the generic
  hint, making it clear whether it's a bot gap or a user error.
- **Inline "already clean" hint** — when a user types a link that has no tracking
  to remove and no provider to swap, the inline result now reads "All links already
  clean" instead of "No supported link found", which was misleading.

## [1.24.0] - 2026-06-16

### Added
- **eBay regional TLD coverage** — `EBAY_TLDS` now includes `ebay.at`, `ebay.pl`,
  `ebay.nl`, `ebay.ch`, `ebay.se`, and `ebay.be`. Tracking strip previously
  silently skipped these European stores.

### Changed
- **Inline mode shows destination domain** — the `🧹 Clean link` inline result
  title now reads `🧹 Clean link → youtube.com` (or whatever the destination
  domain is), so users can verify where a short link resolves before sending it.

## [1.23.0] - 2026-06-16

### Added
- **Amazon regional store coverage** — `AMAZON_TLDS` now includes
  `amazon.com.tr` (Turkey), `amazon.com.be` (Belgium), `amazon.pl` (Poland),
  `amazon.eg` (Egypt), and `amazon.co.za` (South Africa). Tracking strip and
  ASIN extraction previously silently skipped these stores.

## [1.22.0] - 2026-06-16

### Fixed
- **`/clean` now path-rewrites `youtu.be` links** — `clean_url_expanded` had
  the short-link expansion and Amazon ASIN logic but missed the `youtu.be`
  path rewrite, so `/clean https://youtu.be/abc?si=x` returned the raw
  `youtu.be` URL (tracking stripped) instead of the canonical
  `youtube.com/watch?v=abc`. The same path-rewrite logic used in `fix_url`
  is now applied first, before falling back to `clean_url`.
- **`SOUNDCLOUD_TRACKING` cleaned up** — `"si"` was redundant (already in
  `GENERIC_TRACKING`). `"ref"` is correctly kept platform-scoped because it
  is intentionally *not* in `GENERIC_TRACKING` (too ambiguous to strip from
  arbitrary sites).

### Added
- **Handler tests for `/clean` command** — two new tests in `test_handlers.py`
  exercise the `/clean` command end-to-end: youtu.be path rewriting and inline
  URL argument cleaning with platform share-token removal.

## [1.21.0] - 2026-06-16

### Fixed
- **`/clean` now expands short links before cleaning** — previously `/clean bit.ly/xyz`
  returned the short URL unchanged because `bit.ly` has no tracking params and the
  expansion step was never reached. A new `clean_url_expanded` async helper mirrors
  `fix_url`'s short-link expansion (and Amazon ASIN extraction) so `/clean` on any
  shortener produces the expanded, tracking-stripped destination URL.
- **Amazon ASIN regex covers mobile and offer-listing paths** — `gp/aw/d/<ASIN>`
  (Amazon mobile) and `gp/offer-listing/<ASIN>` were not matched by `AMAZON_PATH_RE`
  and fell through to generic tracking strip, leaving the product path with a long
  `/ref=...` suffix. Both patterns are now included and normalise to `/dp/<ASIN>`.

## [1.20.0] - 2026-06-16

### Fixed
- **Amazon ASIN extraction after `amzn.to` expansion** — `amzn.to` short links
  are expanded via HTTP redirect before processing, but the ASIN extraction
  block checked the *original* host (`amzn.to`), which is not in `AMAZON_TLDS`,
  so it silently skipped canonicalization on expanded links. The host is now
  re-evaluated after expansion and ASIN extraction fires correctly on the
  resulting `amazon.*` URL.
- **Amazon canonical URL carries a preview URL** — the ASIN extraction return
  had `None` as the preview value, so Telegram would not generate a link
  preview for cleaned Amazon links. Now returns the canonical `/dp/ASIN` URL
  as the preview, consistent with how other non-platform URL changes work.

## [1.19.0] - 2026-06-16

### Added
- **Generic URL shortener expansion** — `bit.ly`, `tinyurl.com`, `t.ly`, `ow.ly`,
  `is.gd`, `rb.gy`, `buff.ly`, and `goo.gl` are now followed to their destination
  before tracking is stripped or a provider rewrite is applied.
- **Platform short links** — `amzn.to` (Amazon), `maps.app.goo.gl` (Google Maps),
  and `pin.it` (Pinterest) are expanded before processing, alongside the existing
  `vm.tiktok.com`, `redd.it`, `b23.tv`, and `t.co`.
- **Platform-specific tracking removal** — `strip_generic_tracking` is now
  host-aware for Amazon (all country TLDs), eBay, AliExpress, LinkedIn, Pinterest,
  Apple Music (`music.apple.com`), Vimeo, and SoundCloud. Each platform has its
  own set of known tracking/affiliate parameters that are dropped when the URL
  host matches.
- **Amazon canonical URL extraction** — for any `amazon.*` TLD, the bot strips
  the URL down to its canonical `/dp/ASIN` form (e.g.
  `amazon.com/Some-Product/dp/B0ABCDE123/ref=nosim?tag=aff` →
  `amazon.com/dp/B0ABCDE123`), removing all referral, affiliate, and search
  tracking from both the path and query string.

## [1.18.0] - 2026-06-16

### Fixed
- **`youtu.be` no longer expanded over the network** — `youtu.be/<id>` was in
  the short-link set, so the bot followed it with an HTTP request before
  rewriting. From a server IP that redirect can land on a Google CAPTCHA page
  (`google.com/sorry/index?continue=...`), and that garbage URL was reposted
  instead of the video. `youtu.be` is now a pure, deterministic *path* rewrite
  to `youtube.com/watch?v=<id>` — no network call — dropping share/tracking
  params (`?is=`, `?si=`, `?feature=`) while keeping a `t`/`start` timestamp.
  The result is a plain link with no rich preview, matching the existing
  Shorts/Live normalization.

## [1.17.0] - 2026-06-16

### Fixed
- **`seen_recent` memory hard-cap restored** — a refactor in v1.3.0 moved
  in-memory dedup pruning to the hourly `cleanup_db` job, silently removing
  the self-contained size guard. If the job-queue was unavailable or slow,
  `_recent_mem` could grow without bound. A `_RECENT_MEM_HARD_CAP` constant
  (200 000 entries) is now checked on every write; when reached the cache is
  cleared wholesale and the triggering key is reinserted. The guard is O(1)
  per call and only fires far above normal operating size.

## [1.16.0] - 2026-06-15

### Added
- **Coverage for the remaining handlers** — tests for the caption, edited-message,
  and channel-post handlers (the edit handler's rate-limit guard was previously
  untested), plus the important "delete not permitted → reply in place" fallback
  in `handle_message`. 103 tests total; every update handler now has coverage.

## [1.15.0] - 2026-06-15

### Changed
- **Inline mode now also cleans non-platform links** — previously `@bot <link>`
  only returned a result for rewritable platforms and silently skipped anything
  else. It now offers a "🧹 Clean link (tracking removed)" result for YouTube and
  other links whose only change is tracking removal or short-link normalization,
  matching what the bot does in group chats. Added inline-query handler tests.

## [1.14.0] - 2026-06-15

### Added
- **Callback-handler test coverage** — `test_handlers.py` now also covers the 🔁
  cycle-provider button (the historically most fragile feature): editing to the
  next provider from a plain-URL message and from a `text_link` entity (label
  preserved), the unknown-platform alert path, the `test` callback, and the
  admin-only gate on `/menu` callbacks. 96 tests total.

## [1.13.0] - 2026-06-15

### Added
- **Handler test coverage** — a new `test_handlers.py` exercises the async update
  handlers with lightweight fakes (no real Telegram): the link-rewrite happy
  path, unsupported-link no-op, muted-user deletion, public/admin command
  routing (including the admin permission gate), repeated-text dedup, duplicate-
  update skipping, and rate-limit enforcement. The handlers previously had zero
  tests. CI now runs the full suite (`pytest -q`, 91 tests) instead of only the
  pure-function file.

## [1.12.0] - 2026-06-15

### Fixed
- **HTML escaping of URLs in reposts** — reposts and the 🔁 cycle button render
  with `parse_mode=HTML` but interpolated the link URL into `href="..."` without
  escaping. A URL with `&` (query params) produced raw ampersands that could
  break Telegram's entity parsing (failing the send and dropping formatting),
  and a `"` could close the attribute. URLs are now `_html.escape(...)`-d for
  both the href attribute and bare-URL text paths.

## [1.11.0] - 2026-06-15

### Added
- **Continuous integration** — a GitHub Actions workflow (`.github/workflows/tests.yml`)
  runs the full `pytest` suite on Python 3.11 and 3.12 for every push and pull
  request, plus a no-network smoke test of the provider checker's URL builder.
  The test suite previously only ran locally; now regressions are caught on push.

### Changed
- `.gitignore` now also excludes `.pytest_cache/`.

## [1.10.0] - 2026-06-15

### Changed
- **`/clean` now cleans as thoroughly as a rewrite** — previously it only applied
  the conservative *generic* strip, so `/clean` on a Twitter link left `?s=20&t=`
  and on a TikTok link left session junk. A new host-aware `clean_url` helper
  removes a known platform's share tokens (the global list plus that platform's
  `PLATFORM_TRACKING`) while keeping the original host, and still falls back to
  the YouTube-aware, fragment-preserving generic strip for everything else.

## [1.9.0] - 2026-06-15

### Fixed
- **Tracking-token leak on rewritten Twitter/X and TikTok links** — rewriting a
  tweet kept Twitter's `?t=<token>` share token (only `s` was stripped), and
  rewritten TikTok links kept `is_from_webapp`, `sender_device`, `_t` and other
  session junk. These keys are unambiguous tracking on their platform but
  meaningful elsewhere (`t` is a YouTube timestamp), so they're stripped via a
  new per-platform `PLATFORM_TRACKING` map applied during rewriting rather than
  the global list. The 🔁 provider-cycle button benefits too, since it shares the
  same `apply_provider` path. Non-tracking query params on other platforms (e.g.
  Reddit `?context=3`) are preserved.

## [1.8.0] - 2026-06-15

### Added
- **YouTube `/live/` and `m.youtube.com` normalization** — the Shorts converter
  now also handles `youtube.com/live/<id>` and the mobile `m.youtube.com` host,
  rewriting both to a canonical `youtube.com/watch?v=<id>` URL. A start-time
  param (`t` or `start`) is preserved when present, and share/tracking params
  like `si`/`feature` are dropped.

## [1.7.0] - 2026-06-15

### Added
- **YouTube-scoped share-param stripping** — YouTube share links sometimes carry
  `?is=<token>` (a variant of the usual `?si=`). `is` and `pp` are too generic to
  strip from arbitrary sites, so they are now removed only when the host is
  YouTube (`youtube.com`, `youtu.be`, `m.`/`music.youtube.com`). Essential params
  like `v` (video id) and `t` (timestamp) are preserved.

## [1.6.0] - 2026-06-15

### Fixed
- **Substring corruption when rewriting multiple links** — `process_text` built
  the output with `str.replace(raw, fixed)`, which replaces every occurrence
  *and substring*. When one URL token was a string prefix of another in the same
  message (e.g. `.../p?utm_id=1` inside `.../p?utm_id=1&keep=2`), fixing the
  shorter link corrupted the longer one (the example mangled to `.../p&keep=2`).
  Rewriting now happens in a single regex pass that matches whole URL tokens
  exactly, so links can no longer clobber each other.

## [1.5.0] - 2026-06-15

### Added
- **`tools/check_providers.py`** — a standalone provider health checker. It
  builds a fixed URL for every provider host (reusing the bot's own
  `SAMPLE_URLS` + `apply_provider`, so it never drifts from real behaviour),
  fetches each with Telegram's preview-crawler User-Agent, and prints an
  UP/DOWN table with embed (Open Graph) detection. Supports `--platform`,
  `--json`, and `--timeout`; exit code equals the number of DOWN hosts so it
  can gate CI. Detects and warns when every host returns the same proxy error
  (i.e. you're running behind an egress allowlist and the result is meaningless).
- **`SAMPLE_URLS` coverage guard test** — fails loudly if a platform is added
  without a sample URL, which would otherwise silently skip it in both
  `/testall` and the health checker.

## [1.4.0] - 2026-06-15

### Added
- **`t.co` Twitter short-link expansion** — `t.co/<id>` wrapper links (produced
  whenever a link is copied out of a tweet) are now unwrapped to their target
  before processing. If the target is a known platform it gets fixed; otherwise
  it's tracking-stripped like any other plain link.
- **Expanded generic tracking list** — now also strips Facebook/Meta mobile
  share identifiers (`mibextid`, `extid`), Reddit web tracking (`rdt`), and
  several vendor-documented campaign/analytics identifiers (`ncid`, `cmpid`,
  `_branch_referrer`, `oly_enc_id`, `oly_anon_id`). The list stays conservative —
  ambiguous keys like `s`/`ref`/`hl` are still left alone.

## [1.3.0] - 2026-06-15

### Added
- **`youtu.be` short-link expansion** — `youtu.be/VIDEO_ID` links now expand to
  `youtube.com/watch?v=VIDEO_ID` before tracking stripping, producing a clean,
  canonical URL instead of the short link.
- **Instagram `/share/` expansion** — `instagram.com/share/<id>` share links are
  now expanded to the real post URL before provider rewriting, so the fixer
  provider receives a valid `/p/<id>/` path instead of an untranslated `/share/`
  path.
- **`_expand_cache` LRU eviction** — the short-URL expansion cache now evicts the
  least-recently-used entry when it reaches 2 000 items, instead of silently
  stopping to cache new entries.

### Fixed
- **`fix_url` silent expansion drop** — when a short link expanded to a URL that
  had no additional tracking params to strip (e.g. `youtu.be/abc` with no `?si=`),
  the expansion was discarded and the original short URL was returned unchanged.
  Fixed by comparing the cleaned result against the pre-expansion URL.

### Changed
- **`handle_edit` rate limiting** — edited messages with links are now subject to
  the same per-user rate limit as regular messages, closing an exploit where
  repeatedly editing a message could bypass rate limiting.
- **`seen_recent` hot-path cleanup removed** — the O(n) dedup-cache scan that
  triggered inline on the 100 001st entry is moved to the hourly `cleanup_db`
  job, with a 500 000-entry safety cap that clears the cache entirely if the
  periodic job can't keep up.
- **`check_rate` O(1) eviction** — rate-limit timestamp windows now use
  `collections.deque` with `popleft()` instead of `list.pop(0)`, reducing
  eviction cost from O(n) to O(1).

## [1.2.0] - 2026-06-15

This release merges the two development lines together: the feature-rich `main`
codebase and the session branch, then layers the session's requested
adjustments on top.

### Added
- **`/clean`** — reply to a message (or pass `/clean <url>`) to strip tracking
  parameters from its links *without* rewriting them to a fixer provider.
- **`/version`** — report the running bot version. `__version__` now lives in
  `bot.py` as the single source of truth.
- **Generic tracking stripping on non-rewritten links** (e.g. YouTube `?si=`,
  `utm_*`, `fbclid`, and other click identifiers), using a conservative list
  that leaves ambiguous keys like `s`/`ref`/`hl` alone so it never breaks
  search or routing on arbitrary sites.
- **TikTok `/t/<id>` share-link expansion**, alongside the existing
  `vm.tiktok.com`, `vt.tiktok.com`, `redd.it`, `b23.tv`, and Reddit
  `/r/<sub>/s/<id>` expansion.
- This changelog and versioning scheme.

### Changed
- The `/` command autocomplete menu is now **hidden** on startup: instead of
  registering commands via `set_my_commands`, the bot clears them across all
  scopes (default, all-private-chats, all-group-chats, all-chat-admins) so
  users aren't overwhelmed with options. Commands still work when typed.

### Removed
- `/taggay`, `/untaggay`, and `/listgay` commands and the associated
  `tagged_users` storage, cache, and `(gay)` repost suffix.

## [1.1.0] - 2026-06-14

The feature-rich baseline this release builds on.

### Added
- Per-message **🔁 Embed not working?** button to cycle providers, with
  callback routing.
- Restricted/private content detection — warns in the bot message when content
  is inaccessible.
- `/stats`, `/undo`, `/export`, `/import`, interactive `/menu`, and inline mode
  (`@bot <link>`).
- No-account frontend providers (xcancel, redlib, ProxiTok) with separate
  embed-preview pairs.
- Short/mobile share-link expansion and additional providers (Dribbble, etc.).
- `/help` and `/listmuted` commands; file-ID caching; webhook secret support.

## [1.0.0] - 2026-06-11

### Added
- Initial release: automatic rewriting of social media links for better
  Telegram previews across Instagram, Twitter/X, TikTok, Reddit, Facebook,
  Threads, Bluesky, and more.
- Per-chat provider selection, admin moderation/config commands, dedup and
  rate-limit anti-spam, SQLite persistence, and provider fallback.

[1.2.0]: https://github.com/hmm-lab/kkinstafix/releases/tag/v1.2.0
[1.1.0]: https://github.com/hmm-lab/kkinstafix/releases/tag/v1.1.0
[1.0.0]: https://github.com/hmm-lab/kkinstafix/releases/tag/v1.0.0
