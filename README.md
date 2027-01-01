# KkInstafix

![tests](https://github.com/hmm-lab/kkinstafix/actions/workflows/tests.yml/badge.svg)

KkInstafix **3.4.7** automatically cleans public post links in approved Telegram groups. Paste a supported link and the bot replies in the same conversation. Once Telegram confirms the replacement, the bot removes the original link-only message.

## How to use it

**Only new messages made entirely of supported links can be removed.** The bot keeps messages with other text, unsupported links, captions or media. It also keeps the original if Telegram explicitly reports a disabled preview, returns a different preview URL, or cannot confirm the exact replacement and unchanged source. Removal is permanent. There is no stored copy or undo command. Use `/clean` for a manual reply that leaves the original intact, or send `/optout` before sharing.

Paste up to eight public post links in a message or caption. The bot replies once with the cleaned links, omitting the surrounding conversation. Instagram, Facebook, Reddit, TikTok, X and YouTube are supported. It ignores other conversations, forwarded messages, hidden links, spoilers, code, edits and posts where previews are disabled.

Automatic single-link replies show *Shared by @username* below the preview, including Reddit and Facebook. Tap the Telegram sender’s name to open the cleaned official link. If the sender has no username, the bot uses their first name when available. If attribution is hidden or no suitable name is available, it shows “Open on” with the platform name. Multi-link replies keep the existing distinct labels and Instagram attribution. `/clean` still returns copyable URLs for manual use. The bot removes tracking parameters and keeps supported details such as timestamps and Instagram carousel positions. Telegram decides whether to render a preview of the first link. Some posts show only a link or a still image, particularly private, age-restricted or login-only content. Open the official link in the original app if a card is unavailable.

- Use public links you have permission to share. The bot does not check the visibility or ownership of a post.
- Send `/optout` in the group to stop automatic replies to your posts there and turn external previews off. Send `/optin` to resume with native previews. Your preference does not affect anyone else or change what you see from others.
- You can still send `/clean` followed by a public link or reply to your own plain link with `/clean`. This works even after opting out. If necessary, address the command to the bot with `/clean@YourBotName`.
- Full post links work best. When using third-party previews, the bot checks one Instagram, Facebook or TikTok share URL redirect header to identify the post. It never follows redirects or downloads media. Reddit short share codes remain native; direct Reddit post IDs need no lookup.
- Use `/privacy` for the [privacy notice](https://kkinstafix.legend-mysterio.workers.dev/privacy). For copyright or deletion requests, use `/report` for instructions and message a group admin privately.
- To clear your opt-outs, external preview choices and previous personal records, send `/deleteme` to the bot privately and confirm there. Automatic replies will resume with the current default (external previews for supported posts). Telegram history and copies held by others are separate.

## Richer previews by default

Telegram uses third-party previews by default for supported public links. Send `/embeds` to check your setting and read the disclosure. Send `/embeds off` in a group to keep native previews for your own posts, or `/embeds on` to re-enable them. Everyone in the group can see a preview. Use `/clean` for a single native reply at any time.

| First link in the reply | Default preview service |
| --- | --- |
| Instagram post or resolvable share link | FxInstagram |
| Instagram Reel | FxInstagram, then mBedFX if the first video card is unavailable |
| Reddit post or gallery with a post ID | Embeds.now |
| Facebook Reel, Watch video or share resolving directly to a supported video | Embeds.now |
| TikTok video with a post ID or resolvable short share | Embeds.now |
| X or Twitter post | FxTwitter |
| YouTube, unresolved share codes and other links | Original site |

Group admins should notify members of the default and how to disable it before sharing further posts. Telegram can request a card using a URL containing the public post ID and optional media position. Providers may log requests or cache content. The bot omits Telegram identities, surrounding text, author handles, titles and trackers from the preview URL. Share only public posts you are entitled to share. The bot cannot verify visibility or guarantee playback.

Before replying, the bot checks bounded public preview metadata for the first eligible Instagram Reel, Reddit post, Facebook video, TikTok video or X post. It confirms the card matches the post and reads up to 32 KiB per provider, with 4.5-second primary and 5-second Instagram fallback limits. FxInstagram stays first; mBedFX is tried if a usable video is unavailable and no explicit access restriction was reported. A verified unrestricted video is preferred over a still image. An age-restricted cover-only card may be shown, but playback requires the original app. The bot does not fetch media, follow provider redirects, log post URLs or bypass restrictions. If a checked card is missing or mismatched it uses the native preview and keeps the original; if a provider denies the Worker access on its primary route, Telegram can use that existing route once, but the original is retained. A transient Instagram outage with no verified fallback is distinguished from a confirmed missing card. Explicit provider restriction notices without a usable card display a short restriction message below the compact sender credit and retain the original. The Worker does not retry the denied request or seek another service.

If Instagram, Facebook or TikTok cannot resolve a share code, the bot keeps the original and asks Telegram to preview the official share link. If Telegram rejects any rich preview, the bot uses the official post for the native preview and keeps the original (including the resolved direct post for an eligible share code). The compact label still opens the cleaned link you shared. If Telegram explicitly rejects a native preview, the bot sends the official link without a card, explains that the preview is unavailable when space permits, and keeps the original. It does not retry uncertain or successful sends. The production Worker has no automatic reposts, media storage, downloads or media uploads. Inline rewriting and old action buttons have been retired. The Python bot and the 2.x test fixture are historical and must stay offline.

Routine release checks run automatically. The staging bot sends three pairs of quiet messages (Instagram, Facebook and TikTok) in its dedicated test group and removes its own test messages. Production checks send nothing. The same staging run checks Reddit and X card metadata without posting those links, and reports only fixed diagnostic codes when a provider check fails. A successful check confirms usable matching metadata from all five rich platforms, reply format, official destinations and preview positions. Video playback still depends on Telegram and the post. Managed releases check that the responding bot matches the activated bot in the target database. See the [deployment guide](cloudflare/README.md) and [release notes](CHANGELOG.md).

<details>
<summary>Archived 2.x behaviour and Python reference. Do not follow these instructions for 3.x.</summary>

## Features

- Rewrites supported links automatically — in messages, captions, and edited messages.
- Keeps Telegram link previews enabled with large media previews when possible.
- Preserves reply chains when reposting fixed links.
- Multi-link support: messages with more than one link get all links fixed.
- Supports captioned media posts with links.
- Short-link expansion: `vm.tiktok.com`, `redd.it`, `b23.tv`, etc. are followed to the real URL first (`youtu.be` and YouTube Shorts/Live are rewritten by path, no network).
- TikTok reposts and inline shares open in TikTokEZ for viewers whose networks block TikTok. If a TikTok share redirects to a login page or homepage, the Worker keeps the share code. Preview choices control the card displayed in Telegram.
- Strips tracking parameters even from links it doesn't rewrite (e.g. YouTube `?si=`, `utm_*`, `fbclid`), using a conservative list that leaves ambiguous keys like `s`/`ref` alone. Platform-specific tracking is also stripped for Amazon, eBay, AliExpress, LinkedIn, Pinterest, Apple Music, Vimeo, and SoundCloud.
- Strips known platform-specific tracking from clickable links and preview URLs, including X embed referrers (`ref_src` and `ref_url`) and TikTok share and session parameters. Keeps functional query values and fragments.
- Posts supported saved media directly in Telegram when a message has one link and its text fits the attachment caption. The Worker supports videos up to 40 MiB, single photos up to 10 MB and albums of up to four photos. New Cloudflare copies expire after 24 hours.
- Checks the start of an MP4 before saving it. If the source stalls at the start or returns an error page, the bot tries the available backup when enabled. **Retry video** also works on regular posts identified as clips.
- Recognises Reels shared as Instagram `/p/` links. A matching single video can be saved directly from the post data, skipping a second preview page.
- If Telegram reports that it could not fetch a file URL, the Worker can upload the saved file or photo album directly. **Retry video** can turn the fallback message into a playable video without reposting the link.
- **Open saved copy** shows a mobile player or photo gallery and the UTC expiry time. **Download** gives each file its own name. Browsers that support resuming can continue an interrupted download while the copy is available.
- Includes supported Reddit media from full post links and short `redd.it` shares. The Worker can open common post IDs even when the shortener times out. A video poster alone keeps the clip eligible for recovery. Saved previews add a short excerpt from the post. Sender-written captions and hashtags are preserved.
- Shows a temporary Telegram reply while a supported media preview takes longer than a few seconds.
- No-account providers (🌐): choose a privacy-friendly frontend for the clickable link while still getting a rich Telegram preview from the embed provider.
- The single Retry button shows the current provider and its position, keeps cycling, and coalesces rapid taps. Multi-link posts let the original sender or a chat admin select the preview.
- Deduplicates repeated links, stickers and GIFs. Plain-text spam deletion is opt-in for new chats; existing saved settings are preserved.
- Per-user rate limiting.
- Inline mode retains surrounding text and multiple links, with a result for each preview choice.
- Edits to surviving originals update their existing repost, preserving formatting and refreshing undo.
- `/status` checks Telegram permissions and explains how to fix missing access.
- Compact `/menu` pages with friendly platform/provider names for admins.
- Per-platform control: admins can disable rewriting for individual platforms (e.g. leave Spotify links alone) while keeping the rest on.
- Commands are intentionally hidden from the Telegram "/" autocomplete menu to keep the UI uncluttered — they still work when typed.
- Admin-only moderation and config commands.
- Persistent Cloudflare D1 storage in production; SQLite for the legacy Python runtime.
- Durable per-chat settings, deduplication, rate limits and user opt-outs.
- Conservative background provider checks and temporary fallback, with manual retry history for new posts.
- Welcome message when added to a new group.
- Telegram file IDs are reused for successfully delivered saved media during its 24-hour lifetime.
- Webhook secret token support for secure deployments.

## Default providers

The shared catalogue and current evidence are documented in [the provider review](cloudflare/PROVIDER_REVIEW.md).

- YouTube: `native`
- Instagram: `embeds` (Embeds.now)
- Twitter/X: `vx`
- TikTok: `tnk`
- Reddit: `vx`
- Facebook: `bed`
- Threads: `fix`
- Bluesky: `bskx`
- Pixiv: `ph`
- Tumblr: `tp`
- Bilibili: `vx`
- Snapchat: `ez`
- Spotify: `fx`
- Twitch: `fx`
- iFunny: `ez`
- FurAffinity: `xfa`
- DeviantArt: `fix`
- Dribbble: `tv`
- Kick: `cl`
- Weibo: `ez` (off by default until its host is live — `/platform weibo on`)
- Xiaohongshu: `xky`
- Pinterest: `ez`

## Commands

### Public

- `/start` — welcome message (DM-aware: different text in private chats vs groups).
- `/help` — full command reference.
- `/providers` — show current providers and options (active provider in bold).
- `/status` or `/config` — show current chat settings (human-readable).
- `/stats` — show per-chat rewrite counts and top senders.
- `/undo` — Cloudflare restores the original text and formatting or the original supported attachment and caption. The group’s recovery window is shown in `/status`.
- `/repair` — Cloudflare: reply to a fixed post to check up to three alternative providers. Instagram reels, Facebook videos and TikTok videos require video metadata or a direct video response. The cooldown is 30 seconds per user in each chat.
- `/music <url>` — Cloudflare: share a track or album through Songlink/Albumlink, also available as an inline choice; no music API calls.
- `/appearance` — Cloudflare: `/appearance attribution off|on`, `/appearance preview compact|large`, or `/appearance reset`. Private chat sets your defaults; group commands override only your posts there.
- `/refresh` — Cloudflare: reply to a fixed post to request another preview from its provider. A retired provider switches to the current default.
- `/diagnose` — Reply to the bot's post or the first photo of an album to check whether Telegram confirmed a video, photo or album. The report also explains link cleanup, provider choice and skipped posts. Query values are hidden.
- `/clean` — reply to a message (or pass a URL) to strip tracking from its links without rewriting them (host-aware: removes platform share tokens like Twitter `?t=` too).
- `/preview` — reply to a message (or pass a URL) to see what the link would become (rewritten link, platform/provider, and cleaned version) without reposting it publicly.
- `/optout` — stop the bot from rewriting/reposting your own links in this chat (no admin needed). `/optin` resumes.
- `/version` — show the running bot version.

### Inline

Type `@KkInstaFixBot <link>` in any chat to get a fixed link result without adding the bot to that chat. Works for rewritable platforms and also offers a tracking-cleaned result for YouTube and other links.

### Admin only

- `/menu` — interactive inline-button provider config.
- `/enable` — enable bot features in this chat.
- `/disable` — disable bot features in this chat.
- `/setprovider <platform> <provider>` — set provider for a platform.
- `/resetproviders` — reset all providers to defaults (shows what changed).
- `/platform` — list per-platform rewrite state; `/platform <name> on|off` enables or disables rewriting for one platform (disabled links are left fully untouched).
- `/muteuser` — mute a user by replying to them or by user ID.
- `/unmuteuser` — unmute a user by replying to them or by user ID.
- `/listmuted` — list all muted users with names.
- `/setsendermode first_name|username|full_name|none` — change repost name format.
- `/setdedup <seconds>` — change dedup window.
- `/setratelimit <count> <seconds>` — change rate limit window.
- `/retention auto|24h|7d` — choose how long undo and preview controls stay available. Automatic mode uses 24 hours in groups with one-day Telegram auto-delete.
- `/ignoreforwards on|off` — ignore forwarded posts or not.
- `/fallback on|off` — enable or disable provider fallback.
- `/textspam on|off` — enable or disable repeated text deletion.
- `/resetstats` — clear this chat's link-fix stats.
- `/testall <platform>` — test all providers for a platform (runs in parallel).
- `/testall <platform> <url>` — test all providers with a custom URL.
- `/export` — download a JSON backup of this chat's settings, providers and mutes.
- `/import` — send a JSON backup as a document with caption `/import` (or reply to one). On Cloudflare, a complete export restores the saved settings for the same chat. Partial files merge with current settings.

## Supported platforms and provider keys

The first entry is the default. The Worker cycles through these keys in order,
skipping browser-only choices (🌐) and providers on cooldown. The Python bot
keeps the original button order for compatibility. The key for Pixiv is `piviv`.

| Platform | Provider keys |
|---|---|
| youtube | `native`, `koutube` |
| instagram | `embeds`, `fx`, `mbed`, `igfix`, `zz`, `uu`, `to`, `ins` |
| twitter | `vx`, `fx`, `embeds`, `fixvx`, `fixupx`, `ez`, `twittpr`, `xcancel` 🌐 |
| tiktok | `tnk`, `kk`, `fix`, `embeds`, `ez` |
| reddit | `vx`, `embeds`, `ez`, `rx`, `rxy`, `redlib` 🌐 |
| facebook | `bed`, `cot`, `embeds`, `mbed` |
| threads | `fix`, `fz`, `embeds`, `vx` |
| bluesky | `bskx`, `bskye`, `embeds`, `bsyy`, `xbsky`, `fx`, `vx`, `boobsky` |
| piviv | `ph`, `pp` |
| tumblr | `tp`, `txt` |
| bilibili | `vx`, `fx`, `ez` |
| snapchat | `ez` |
| spotify | `fx`, `embeds` |
| twitch | `fx` |
| ifunny | `ez` |
| furaffinity | `xfa`, `fxr` |
| deviantart | `fix`, `fx` |
| dribbble | `tv` |
| kick | `cl` |
| weibo | `ez` |
| xiaohongshu | `xky` |
| furtrack | `fix` |
| pinterest | `ez` |

## Provider Reliability & Troubleshooting

### Instagram and Facebook alternatives

| Platform | Additional `/setprovider` keys | Preview providers |
| --- | --- | --- |
| Instagram | `mbed`, `igfix` | mBedFX, Instagramfix |
| Facebook | `cot`, `embeds`, `mbed` | Facecot, FB Embeds.now, mBedFX |

The Cloudflare bot keeps the cleaned Instagram or Facebook link clickable. Use Retry or `/repair` on an existing preview, or `/setprovider` to choose a provider for new posts. [December provider checks](cloudflare/PROVIDER_REVIEW.md#instagram-and-facebook-provider-expansion)

### When the controls appear

A direct Telegram video, photo or album arrives without provider buttons.
On ordinary link previews, **Retry** cycles through providers where alternatives
exist. **Retry video** offers another attempt after an eligible video failure.
The temporary **Preparing your preview…** notice appears after 2.5 seconds of
media work and is removed on success. If Telegram never confirms delivery,
the bot keeps your link and adds **Open saved copy** to that notice when a
saved file is still available. Reply to a delivered post with `/diagnose` to
check how the bot delivered it.

- For a missing preview, reply with `/repair` to check up to three alternatives.
- For a link that was skipped, check `/platform` and the group’s opt-outs.
- For a rate limit warning, wait before posting more links.

See [the latest public checks](cloudflare/PROVIDER_REVIEW.md#backup-providers--29-december-2026).

Notes on the most recently added platforms:

- **Kick** uses `clkick.com`, the community Kick→Discord/Telegram fixer (streams, clips, VODs).
- **Weibo** uses EmbedEZ's `weiboez.com`, which is currently listed as "Coming Soon", so Weibo ships **disabled by default**. Enable it per chat with `/platform weibo on` once the host is live (and confirm with `/testall weibo`).
- **Xiaohongshu (RED)** is matched on its `xhslink.com` share links and rewritten to the community Cloudflare Worker `xhslink.xky.us`. It fixes share links, not `xiaohongshu.com` pages directly, and depends on a volunteer-run instance — verify with `/testall xiaohongshu`.
- **Pinterest** uses `pinterestez.com` for previews. The bot expands `pin.it` links and removes tracking parameters.

If any host is down, switch it with `/setprovider` or turn the platform off with `/platform <name> off`.

🌐 marks a browser frontend. XCancel and Redlib change the link people open. The Worker keeps using the corresponding VX service for preview metadata when available.

## Short-link expansion

The bot automatically follows redirects for short/mobile share URLs before applying the provider swap:

- `vm.tiktok.com/...` and `vt.tiktok.com/...` → expanded to full `tiktok.com/@user/video/ID`
- `redd.it/<post-id>` → the Worker recognises simple post IDs locally and uses `www.reddit.com/comments/<post-id>`. Other short links still follow redirects.
- `reddit.com/r/<sub>/s/<id>` → Reddit share links, expanded to the full post URL
- `tiktok.com/t/<id>` → TikTok share links, expanded to the full video URL
- `b23.tv/...` → expanded to full `bilibili.com/video/...`
- `instagram.com/share/<id>` → expanded to the real post URL before provider rewriting
- `t.co/<id>` → Twitter's link wrapper, unwrapped to its target (then fixed or tracking-stripped)
- `amzn.to/...` → expanded to full Amazon product URL
- `maps.app.goo.gl/...` → expanded to Google Maps URL
- `pin.it/...` → expanded to Pinterest URL
- `bit.ly`, `tinyurl.com`, `t.ly`, `ow.ly`, `is.gd`, `rb.gy`, `buff.ly`, `goo.gl` → expanded to their destination before tracking is stripped

YouTube `youtu.be/<id>`, `/shorts/<id>` and `/live/<id>` URLs (the latter two on `youtube.com` and `m.youtube.com`) are normalized to a canonical `youtube.com/watch?v=<id>` link — a `t`/`start` timestamp is kept, share/tracking params (`?si=`, `?is=`, `?feature=`) are dropped. This is a path rewrite, **not** a redirect, so it works without network access — important because following a `youtu.be` redirect from a server IP can hit a Google CAPTCHA page instead of the video.

## Anti-spam behavior

- Same link can be blocked for a configurable dedup window.
- Same sticker or GIF can be deleted if repeated.
- Same plain text can be deleted if repeated and text spam protection is enabled.
- Muted users can have their messages auto-deleted.
- Repeated webhook / polling updates are ignored.

## Files

- `bot.py` — main bot code.
- `Procfile` — start command.
- `requirements.txt` — Python dependencies.
- `requirements-dev.txt` — dev dependencies (pytest).
- `test_bot.py` — pure-function tests (133 tests). Run with `pytest test_bot.py`.
- `test_handlers.py` — async handler tests with lightweight fakes (36 tests covering every update handler). Run the whole suite with `pytest`.
- `tools/check_providers.py` — provider health checker. Use `--platform instagram --url https://instagram.com/reel/DgKDChjK7IP/` to check a specific public reel across providers.
- `bot_data.sqlite3` — auto-created SQLite database.

## Pre-commit hooks

This repository includes a pre-commit configuration to help maintain code quality.
To install and use the pre-commit hooks:

1. Install pre-commit: `pip install pre-commit`
2. Install the hooks: `pre-commit install`
3. Now, on each commit, the hooks will run automatically.

You can also run the hooks manually on all files: `pre-commit run --all-files`

See `.pre-commit-config.yaml` for the configured hooks.

## Data persistence warning

`bot_data.sqlite3` stores per-chat settings, provider choices, mutes, undo records and stats. On Railway's default filesystem this is **ephemeral** — if the container is rebuilt, the file is lost and all chats fall back to defaults.

To protect against loss:
1. Attach a Railway persistent volume (e.g. mounted at `/data`) and set the `DATA_DIR` environment variable to its mount path — the database is then created inside the volume and survives redeploys, or
2. Use `/export` periodically and save the JSON backup, restoring with `/import` after a wipe.

For a fully managed alternative, port the storage layer to Postgres.

## Deploy on Cloudflare (free)

The Worker + D1 implementation, activation instructions, backup migration and
tests are documented in [cloudflare/README.md](cloudflare/README.md).

## Deploy on Railway (legacy alternative)

1. Push the repo to GitHub.
2. Create a new Railway project from the repo.
3. Add environment variables:
   - `BOT_TOKEN` — required.
   - `WEBHOOK_URL` — recommended. Set to your Railway public URL (e.g. `https://your-app.railway.app`). Enables webhook mode, which is more reliable than polling. Leave unset to use polling instead.
   - `WEBHOOK_SECRET` — optional. If set, the bot verifies that incoming webhook requests include this token, preventing fake updates from anyone who guesses the URL.
   - `DATA_DIR` — optional. Path of a persistent volume mount (e.g. `/data`) where the SQLite database is stored, so settings and stats survive redeploys.
   - `PORT` — set automatically by Railway; do not override.
4. Make sure the start command uses lowercase:
   - `python bot.py`
5. Deploy.

If you use a `Procfile`, the worker line should also use lowercase:

```procfile
worker: python bot.py
```

## Required bot permissions

In Telegram groups, give the bot these admin permissions if you want full functionality:

- Delete messages
- Read messages
- Post messages / send messages

Without delete permission, the bot can still reply in some cases, but spam cleanup and link replacement will be limited.

## Notes

- Twitter and X are treated as the same platform.
- Caption link fixing replies with corrected links instead of re-uploading media.
- Edited messages with links are detected and fixed automatically.
- Settings are stored per chat.
- The database is created automatically on startup.
- The `chat_settings` schema auto-migrates on startup: upgrading a bot whose persistent database predates a newer setting column adds the missing columns automatically (no manual SQL needed).
- All frequently-accessed data is cached in memory at startup — the bot does zero DB reads on the hot path.

## Troubleshooting

### Bot starts but does nothing

- Check that `BOT_TOKEN` is set correctly.
- Make sure the bot is added to the group.
- Make sure privacy mode is configured the way you want in BotFather.
- Make sure the bot has permission to delete messages if you expect it to replace messages.

### Conflict: terminated by other getUpdates request

Usually means another instance of the bot is still running somewhere else.

### Preview does not show every time

Telegram preview generation is controlled by Telegram itself, so some providers may still work better than others depending on the link. Use `/testall <platform> <url>` to compare providers.

### Checking which providers are up

Run the health checker from a machine with open outbound network:

```bash
python tools/check_providers.py            # all platforms
python tools/check_providers.py --platform twitter
python tools/check_providers.py --json
```

It prints an UP/DOWN table with embed (Open Graph) detection and exits with the number of down hosts. **Don't run it from a sandbox with an egress allowlist** — every host will return the same proxy error and the result is meaningless (the script warns when it detects this). Inside Telegram, `/testall <platform>` is the equivalent live check.

</details>
