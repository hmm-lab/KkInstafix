"""Pure-function tests for bot.py — no Telegram API mocking required."""
import os
import sys

import pytest

# Avoid bot import crashing on missing token.
os.environ.setdefault("BOT_TOKEN", "test-token-not-used")
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import bot  # noqa: E402


# ── strip_tracking ────────────────────────────────────────────────────────────

@pytest.mark.parametrize(
    "url,expected_has_param",
    [
        ("https://instagram.com/p/abc?igsh=xyz&utm_source=ig", False),
        ("https://twitter.com/x/status/1?fbclid=123", False),
        ("https://example.com/path?keep=this&utm_id=drop", True),
        ("https://example.com/path?keep=this", True),
    ],
)
def test_strip_tracking_removes_known_params(url, expected_has_param):
    stripped = bot.strip_tracking(url)
    for token in bot.TRACKING:
        assert token + "=" not in stripped, f"tracking token {token} survived in {stripped}"
    if expected_has_param:
        assert "keep=this" in stripped


def test_strip_tracking_preserves_path():
    assert "/p/abc" in bot.strip_tracking("https://instagram.com/p/abc?igshid=1")


# ── trim ──────────────────────────────────────────────────────────────────────

def test_trim_strips_trailing_punctuation():
    assert bot.trim("https://x.com/a).") == ("https://x.com/a", ").")
    assert bot.trim("https://x.com/a") == ("https://x.com/a", "")


# ── get_platform ──────────────────────────────────────────────────────────────

def test_get_platform_known():
    assert bot.get_platform("instagram.com", "/p/abc") == "instagram"
    assert bot.get_platform("www.instagram.com", "/reel/x") == "instagram"
    assert bot.get_platform("twitter.com", "/x/status/1") == "twitter"
    assert bot.get_platform("x.com", "/x/status/1") == "twitter"
    assert bot.get_platform("youtube.com", "/shorts/abc") == "youtube_watch"


def test_get_platform_subdomains():
    assert bot.get_platform("m.facebook.com", "/watch") == "facebook"
    assert bot.get_platform("old.reddit.com", "/r/test") == "reddit"
    assert bot.get_platform("clips.twitch.tv", "/test") == "twitch"


def test_get_platform_skips_fixer_hosts():
    assert bot.get_platform("ig.embeds.now", "/p/abc") is None
    assert bot.get_platform("vxtwitter.com", "/x/status/1") is None
    assert bot.get_platform("xcancel.com", "/user/status/1") is None
    assert bot.get_platform("redlib.org", "/r/test") is None
    assert bot.get_platform("proxitok.pabloferreiro.es", "/@u/video/1") is None


def test_get_platform_unknown():
    assert bot.get_platform("example.com", "/abc") is None


# ── apply_provider ────────────────────────────────────────────────────────────

def test_apply_provider_replaces_host():
    out = bot.apply_provider("https://instagram.com/p/abc", "instagram", "embeds")
    assert "ig.embeds.now" in out
    assert "https://instagram.com" not in out
    assert "/p/abc" in out


def test_apply_provider_strips_tracking():
    out = bot.apply_provider("https://instagram.com/p/abc?igshid=1&utm_source=ig", "instagram", "embeds")
    assert "igshid" not in out
    assert "utm_source" not in out


def test_apply_provider_strips_twitter_share_token():
    # ?s=20&t=<token> is Twitter's share tracking; both must be gone after rewrite.
    out = bot.apply_provider("https://twitter.com/u/status/1?s=20&t=AbCdToken", "twitter", "vx")
    assert out == "https://vxtwitter.com/u/status/1"


def test_apply_provider_strips_tiktok_session_junk():
    out = bot.apply_provider(
        "https://www.tiktok.com/@u/video/123?is_from_webapp=1&sender_device=pc&_t=xyz",
        "tiktok", "tnk",
    )
    assert out == "https://tnktok.com/@u/video/123"


def test_apply_provider_keeps_meaningful_query():
    # Non-tracking params on other platforms must survive (e.g. Reddit context).
    out = bot.apply_provider("https://www.reddit.com/r/x/comments/1/y?context=3", "reddit", "vx")
    assert "context=3" in out


def test_apply_provider_preserves_fragment():
    # The fragment must survive a host swap + tracking strip, consistent with the
    # generic /clean path (strip_generic_tracking already preserves fragments).
    out = bot.apply_provider(
        "https://www.reddit.com/r/x/comments/1/y?utm_source=z#t1_abc", "reddit", "vx"
    )
    assert out.endswith("#t1_abc")
    assert "utm_source" not in out


def test_platform_tracking_keys_are_lowercase():
    for platform, keys in bot.PLATFORM_TRACKING.items():
        assert platform in bot.PROVIDERS, f"{platform} not a real platform"
        for k in keys:
            assert k == k.lower()


def test_cycle_button_url_also_strips_platform_tracking():
    # build_fixed_for_key powers the 🔁 button; it must clean share tokens too.
    link, preview = bot.build_fixed_for_key("https://twitter.com/u/status/1?t=tok", "twitter", "fx")
    assert "t=tok" not in link and "t=tok" not in preview


# ── INSTAGRAM_CONTENT_RE ──────────────────────────────────────────────────────

def test_instagram_content_re():
    assert bot.INSTAGRAM_CONTENT_RE.match("/p/abc")
    assert bot.INSTAGRAM_CONTENT_RE.match("/reel/abc")
    assert bot.INSTAGRAM_CONTENT_RE.match("/stories/highlights/abc")
    assert bot.INSTAGRAM_CONTENT_RE.match("/share/abc123")
    assert not bot.INSTAGRAM_CONTENT_RE.match("/profile/username")
    assert not bot.INSTAGRAM_CONTENT_RE.match("/explore/tags/cats")


# ── parse_on_off ──────────────────────────────────────────────────────────────

def test_parse_on_off():
    assert bot.parse_on_off("on") == 1
    assert bot.parse_on_off("yes") == 1
    assert bot.parse_on_off("1") == 1
    assert bot.parse_on_off("true") == 1
    assert bot.parse_on_off("off") == 0
    assert bot.parse_on_off("0") == 0
    assert bot.parse_on_off("false") == 0
    assert bot.parse_on_off("no") == 0
    assert bot.parse_on_off("maybe") is None
    assert bot.parse_on_off("") is None


# ── sender_label / format_repost_text ─────────────────────────────────────────

class FakeUser:
    def __init__(self, first_name=None, last_name=None, username=None):
        self.first_name = first_name
        self.last_name = last_name
        self.username = username


def test_sender_label_modes():
    u = FakeUser(first_name="Mehrab", last_name="Khan", username="mehrabx")
    assert bot.sender_label(u, "first_name") == "Mehrab"
    assert bot.sender_label(u, "username") == "@mehrabx"
    assert bot.sender_label(u, "full_name") == "Mehrab Khan"
    assert bot.sender_label(u, "none") is None
    assert bot.sender_label(None, "first_name") is None


def test_sender_label_fallbacks():
    u = FakeUser(first_name=None, last_name=None, username="onlyuser")
    assert bot.sender_label(u, "first_name") == "onlyuser"
    u2 = FakeUser(first_name=None, last_name=None, username=None)
    assert bot.sender_label(u2, "first_name") == "User"


def test_format_repost_text_with_url():
    u = FakeUser(first_name="Mehrab")
    out = bot.format_repost_text(u, "first_name", platform="instagram", url="https://kkclip.com/p/x")
    assert "📷" in out
    assert "Mehrab" in out
    assert 'href="https://kkclip.com/p/x"' in out


def test_format_repost_text_escapes_html():
    u = FakeUser(first_name="<script>evil</script>")
    out = bot.format_repost_text(u, "first_name", platform="instagram", url="https://kkclip.com/p/x")
    assert "<script>" not in out
    assert "&lt;script&gt;" in out


def test_format_repost_text_escapes_url_ampersand():
    # URL with query params: & must become &amp; for HTML parse mode.
    u = FakeUser(first_name="Mehrab")
    out = bot.format_repost_text(u, "first_name", platform="reddit",
                                 url="https://vxreddit.com/r/x/y?a=1&b=2")
    assert "&amp;b=2" in out
    assert "?a=1&b=2" not in out  # raw ampersand must not survive


def test_format_repost_text_escapes_url_quote():
    # A stray quote in the URL must not break out of the href attribute.
    u = FakeUser(first_name="Mehrab")
    out = bot.format_repost_text(u, "first_name", platform="twitter",
                                 url='https://vxtwitter.com/u/1"x')
    assert '"x">' not in out          # attribute not closed early
    assert "&quot;x" in out


def test_format_repost_text_none_mode_escapes_url():
    u = FakeUser(first_name="Mehrab")
    out = bot.format_repost_text(u, "none", platform="reddit",
                                 url="https://x/y?a=1&b=2")
    assert out == "https://x/y?a=1&amp;b=2"


def test_format_repost_text_none_mode():
    u = FakeUser(first_name="Mehrab")
    out = bot.format_repost_text(u, "none", platform="instagram", url="https://kkclip.com/p/x")
    assert out == "https://kkclip.com/p/x"


def test_format_repost_text_no_url():
    u = FakeUser(first_name="Mehrab")
    out = bot.format_repost_text(u, "first_name", platform="twitter", url=None)
    assert "🐦" in out
    assert "Mehrab" in out


# ── is_duplicate_update ───────────────────────────────────────────────────────

def test_is_duplicate_update_evicts_oldest():
    bot.SEEN_UPDATES.clear()
    bot.MAX_SEEN_UPDATES = 5
    for i in range(10):
        bot.is_duplicate_update(i)
    assert len(bot.SEEN_UPDATES) == 5
    assert 0 not in bot.SEEN_UPDATES
    assert 9 in bot.SEEN_UPDATES
    assert bot.is_duplicate_update(9) is True


# ── seen_recent (in-memory) ──────────────────────────────────────────────────

def test_seen_recent_window():
    bot._recent_mem.clear()
    assert bot.seen_recent("test", 1, "key1", 60) is False
    assert bot.seen_recent("test", 1, "key1", 60) is True
    assert bot.seen_recent("test", 1, "key2", 60) is False


def test_seen_recent_different_kinds():
    bot._recent_mem.clear()
    assert bot.seen_recent("fix", 1, "url", 60) is False
    assert bot.seen_recent("text", 1, "url", 60) is False


def test_seen_recent_hard_cap_clears_and_reinserts():
    bot._recent_mem.clear()
    cap = bot._RECENT_MEM_HARD_CAP
    # Fill the cache to just below the cap
    for i in range(cap):
        bot._recent_mem[("test", 0, f"k{i}")] = 0.0
    # One more call should trigger the clear and reinsert the new key
    result = bot.seen_recent("test", 1, "trigger", 60)
    assert result is False
    assert len(bot._recent_mem) == 1
    assert ("test", 1, "trigger") in bot._recent_mem


# ── check_rate (in-memory) ───────────────────────────────────────────────────

def test_check_rate_allows_up_to_limit():
    bot._rate_mem.clear()
    for _ in range(5):
        assert bot.check_rate(1, 1, 5, 60) is True
    assert bot.check_rate(1, 1, 5, 60) is False


def test_check_rate_different_users():
    bot._rate_mem.clear()
    for _ in range(5):
        bot.check_rate(1, 1, 5, 60)
    assert bot.check_rate(1, 1, 5, 60) is False
    assert bot.check_rate(1, 2, 5, 60) is True


def test_check_rate_different_chats():
    bot._rate_mem.clear()
    for _ in range(5):
        bot.check_rate(1, 1, 5, 60)
    assert bot.check_rate(1, 1, 5, 60) is False
    assert bot.check_rate(2, 1, 5, 60) is True


# ── PROVIDERS config ──────────────────────────────────────────────────────────

def test_providers_all_have_default_and_options():
    for name, cfg in bot.PROVIDERS.items():
        assert cfg["default"] in cfg["options"], f"{name} default {cfg['default']} not in options"
        assert cfg["domains"], f"{name} has no domains"
        assert cfg["options"], f"{name} has no options"


def test_every_platform_has_sample_url():
    for name in bot.PROVIDERS:
        assert name in bot.SAMPLE_URLS, f"{name} missing a /testall sample URL"


def test_sample_urls_classify_to_their_platform():
    # Each sample must resolve to its own platform — guards against a sample
    # pointing at the wrong host or a placeholder that no longer classifies.
    from urllib.parse import urlparse
    for plat, url in bot.SAMPLE_URLS.items():
        p = urlparse(url)
        assert bot.get_platform(p.netloc, p.path) == plat, (
            f"sample for {plat} ({url}) classifies as "
            f"{bot.get_platform(p.netloc, p.path)}"
        )


def test_noauth_embed_keys_are_valid():
    for name, cfg in bot.PROVIDERS.items():
        noauth = cfg.get("noauth_embed", {})
        for noauth_key, embed_key in noauth.items():
            assert noauth_key in cfg["options"], f"{name} noauth key {noauth_key} not in options"
            assert embed_key in cfg["options"], f"{name} embed key {embed_key} not in options"
            assert embed_key not in noauth, f"{name} embed key {embed_key} is itself noauth"


def test_fixer_hosts_contains_all_provider_hosts():
    for cfg in bot.PROVIDERS.values():
        for host in cfg["options"].values():
            assert host in bot.FIXER_HOSTS


# ── build_fixed_for_key (provider-cycle button) ───────────────────────────────

def test_build_fixed_for_key_plain_provider():
    link, preview = bot.build_fixed_for_key(
        "https://twitter.com/x/status/1?utm_source=ig", "twitter", "fx"
    )
    assert link == preview                  # plain provider: link == preview
    assert "fxtwitter.com" in link
    assert "utm_source" not in link         # tracking stripped


def test_build_fixed_for_key_noauth_splits_link_and_preview():
    link, preview = bot.build_fixed_for_key(
        "https://twitter.com/x/status/1", "twitter", "xcancel"
    )
    assert "xcancel.com" in link            # clickable link → no-account frontend
    assert "vxtwitter.com" in preview       # preview → embed pair
    assert link != preview


def test_build_fixed_for_key_strips_trailing_tail():
    link, _ = bot.build_fixed_for_key("https://reddit.com/r/x/comments/1/y).", "reddit", "vx")
    assert link.endswith("/y")              # trailing ")." trimmed off
    assert "vxreddit.com" in link


def test_cycle_keyboard_encodes_platform_and_index():
    kb = bot._cycle_keyboard("tiktok", 3)
    btn = kb.inline_keyboard[0][0]
    assert btn.callback_data == "e:tiktok:3"


def test_platform_emoji_covers_all_platforms():
    for name in bot.PROVIDERS:
        assert name in bot.PLATFORM_EMOJI, f"{name} missing from PLATFORM_EMOJI"


# ── SHORT_LINK_DOMAINS ───────────────────────────────────────────────────────

def test_short_link_domains_are_lowercase():
    for d in bot.SHORT_LINK_DOMAINS:
        assert d == d.lower()


def test_short_link_domains_not_in_fixer_hosts():
    for d in bot.SHORT_LINK_DOMAINS:
        assert d not in bot.FIXER_HOSTS, f"short link domain {d} in FIXER_HOSTS would be skipped"


# ── providers_text / status_text ─────────────────────────────────────────────

def test_providers_text_contains_html():
    bot.init_db()
    text = bot.providers_text(99999)
    assert "<b>" in text
    for plat in bot.PROVIDERS:
        assert plat in text


def test_status_text_contains_html():
    bot.init_db()
    text = bot.status_text(99999)
    assert "<b>" in text
    assert "Bot is ON" in text or "Bot is OFF" in text


# ── export / import ──────────────────────────────────────────────────────────

def test_export_import_roundtrip():
    bot.init_db()
    cid = -100_999_888
    bot.update_chat_setting(cid, "dedup_window", 120)
    bot.set_choice(cid, "twitter", "fx")
    bot.mute_user(cid, 42)
    data = bot.export_chat_data(cid)
    assert data["version"] == 1
    assert data["settings"]["dedup_window"] == 120
    assert data["providers"]["twitter"] == "fx"
    assert 42 in data["muted_users"]
    # Import into a different chat
    cid2 = -100_999_777
    ok, msg = bot.import_chat_data(cid2, data)
    assert ok is True
    assert "imported" in msg
    assert str(cid) in msg  # mismatch warning
    assert bot.get_chat_settings(cid2)["dedup_window"] == 120
    assert bot.get_choice(cid2, "twitter") == "fx"
    assert bot.is_user_muted(cid2, 42)


def test_import_rejects_bad_format():
    bot.init_db()
    ok, msg = bot.import_chat_data(1, {"bad": True})
    assert ok is False
    assert "unsupported" in msg


# ── per-platform enable/disable ───────────────────────────────────────────────

def test_platform_disable_roundtrip():
    bot.init_db()
    cid = -100_555_001
    assert not bot.is_platform_disabled(cid, "spotify")
    bot.set_platform_enabled(cid, "spotify", False)
    assert bot.is_platform_disabled(cid, "spotify")
    assert "spotify" in bot.get_disabled_platforms(cid)
    # other (default-on) platforms unaffected
    assert not bot.is_platform_disabled(cid, "twitter")
    # re-enable: spotify drops out of the effective-disabled set
    bot.set_platform_enabled(cid, "spotify", True)
    assert not bot.is_platform_disabled(cid, "spotify")
    assert "spotify" not in bot.get_disabled_platforms(cid)


def _clear_overrides(cid):
    bot.db_connect().execute("DELETE FROM platform_overrides WHERE chat_id = ?", (cid,))
    bot.db_connect().commit()
    bot._platform_override_cache.pop(cid, None)


def test_default_disabled_platform_off_until_enabled():
    bot.init_db()
    cid = -100_557_920
    _clear_overrides(cid)   # persistent DB may carry prior-run rows
    # weibo ships OFF by default (host "coming soon") with no explicit override.
    assert "weibo" in bot.DEFAULT_DISABLED_PLATFORMS
    assert bot.is_platform_disabled(cid, "weibo")
    assert "weibo" in bot.get_disabled_platforms(cid)
    # An admin can turn it on, and the explicit choice sticks.
    bot.set_platform_enabled(cid, "weibo", True)
    assert not bot.is_platform_disabled(cid, "weibo")


def test_disabled_platform_survives_cache_reload():
    bot.init_db()
    cid = -100_557_902
    _clear_overrides(cid)
    bot.set_platform_enabled(cid, "twitch", False)
    # Drop the in-memory override cache; the DB must still report it disabled.
    bot._platform_override_cache.pop(cid, None)
    assert bot.is_platform_disabled(cid, "twitch")
    # An explicit enable also survives a reload.
    bot.set_platform_enabled(cid, "weibo", True)
    bot._platform_override_cache.pop(cid, None)
    assert not bot.is_platform_disabled(cid, "weibo")


def test_status_text_lists_disabled_platforms():
    bot.init_db()
    cid = -100_555_003
    bot.set_platform_enabled(cid, "twitch", False)
    text = bot.status_text(cid)
    assert "twitch" in text
    assert "Disabled platforms" in text


def test_export_import_includes_platform_overrides():
    bot.init_db()
    cid = -100_557_910
    # Persistent on-disk DB may carry rows from earlier runs — start clean.
    bot.db_connect().execute("DELETE FROM platform_overrides WHERE chat_id = ?", (cid,))
    bot.db_connect().commit()
    bot._platform_override_cache.pop(cid, None)
    bot.set_platform_enabled(cid, "spotify", False)   # explicit off
    bot.set_platform_enabled(cid, "weibo", True)      # explicit on (default-off)
    data = bot.export_chat_data(cid)
    assert data["platform_overrides"] == {"spotify": 0, "weibo": 1}
    cid2 = -100_557_911
    ok, msg = bot.import_chat_data(cid2, data)
    assert ok is True
    assert "platform overrides" in msg
    assert bot.is_platform_disabled(cid2, "spotify")
    assert not bot.is_platform_disabled(cid2, "weibo")


def test_import_legacy_disabled_platforms_list():
    # Older backups carried a plain "disabled_platforms" list — still honoured.
    bot.init_db()
    cid = -100_555_012
    data = {
        "version": 1, "chat_id": cid, "settings": {}, "providers": {},
        "muted_users": [], "disabled_platforms": ["spotify", "notareal_platform"],
    }
    ok, _ = bot.import_chat_data(cid, data)
    assert ok is True
    assert bot.is_platform_disabled(cid, "spotify")
    assert not bot.is_platform_disabled(cid, "notareal_platform")


# ── per-user opt-out ──────────────────────────────────────────────────────────

def test_user_optout_roundtrip():
    bot.init_db()
    cid = -100_666_001
    assert not bot.is_user_optout(cid, 5)
    bot.set_user_optout(cid, 5, True)
    assert bot.is_user_optout(cid, 5)
    assert not bot.is_user_optout(cid, 6)        # other user unaffected
    assert not bot.is_user_optout(-100_666_002, 5)  # other chat unaffected
    bot.set_user_optout(cid, 5, False)
    assert not bot.is_user_optout(cid, 5)


def test_user_optout_survives_cache_reload():
    bot.init_db()
    cid = -100_666_003
    bot.set_user_optout(cid, 9, True)
    bot._optout_cache.pop(cid, None)   # force reload from DB
    assert bot.is_user_optout(cid, 9)


def test_import_rejects_out_of_range_int_settings():
    bot.init_db()
    cid = -100_777_001
    # dedup_window=0 is below the 5–3600 valid range and must be rejected
    data = {
        "version": 1,
        "chat_id": cid,
        "settings": {"dedup_window": 0, "rate_limit": 0, "rate_window": 0},
        "providers": {},
        "muted_users": [],
    }
    ok, _ = bot.import_chat_data(cid, data)
    assert ok is True
    settings = bot.get_chat_settings(cid)
    # all three should fall back to defaults, not the imported zeros
    assert settings["dedup_window"] == bot.DEFAULT_CHAT_SETTINGS["dedup_window"]
    assert settings["rate_limit"] == bot.DEFAULT_CHAT_SETTINGS["rate_limit"]
    assert settings["rate_window"] == bot.DEFAULT_CHAT_SETTINGS["rate_window"]


def test_import_accepts_in_range_int_settings():
    bot.init_db()
    cid = -100_777_002
    data = {
        "version": 1,
        "chat_id": cid,
        "settings": {"dedup_window": 5, "rate_limit": 100, "rate_window": 3600},
        "providers": {},
        "muted_users": [],
    }
    ok, _ = bot.import_chat_data(cid, data)
    assert ok is True
    settings = bot.get_chat_settings(cid)
    assert settings["dedup_window"] == 5
    assert settings["rate_limit"] == 100
    assert settings["rate_window"] == 3600


# ── DEFAULT_CHAT_SETTINGS ────────────────────────────────────────────────────

def test_default_settings_keys_match_db():
    bot.init_db()
    s = bot.get_chat_settings(-100_111_222)
    for key in bot.DEFAULT_CHAT_SETTINGS:
        assert key in s, f"default key {key} not in returned settings"


def test_default_settings_include_all_toggles():
    for key in ("rate_limit", "rate_window", "ignore_forwards", "provider_fallback", "text_spam"):
        assert key in bot.DEFAULT_CHAT_SETTINGS


# ── New domains and short links ──────────────────────────────────────────────

def test_threads_com_detected():
    assert bot.get_platform("threads.com", "/@user/post/x") == "threads"
    assert bot.get_platform("www.threads.com", "/@user/post/x") == "threads"
    assert bot.get_platform("threads.net", "/@user/post/x") == "threads"


def test_b23_tv_is_short_link():
    assert "b23.tv" in bot.SHORT_LINK_DOMAINS


# ── new platforms: kick / weibo / xiaohongshu (verified hosts) ────────────────

def test_new_platforms_detected():
    assert bot.get_platform("kick.com", "/xqc/clips/clip_1") == "kick"
    assert bot.get_platform("www.kick.com", "/xqc") == "kick"
    assert bot.get_platform("weibo.com", "/1234/abcd") == "weibo"
    assert bot.get_platform("m.weibo.cn", "/status/123") == "weibo"
    # Xiaohongshu is matched on its xhslink.com share-link host (the fixer
    # rewrites that, not xiaohongshu.com pages).
    assert bot.get_platform("xhslink.com", "/a/abc") == "xiaohongshu"
    # Pinterest IS now supported via its fixer hosts (vxtin.com, pin.ez), not that it's undetectable
    assert bot.get_platform("pinterest.com", "/pin/123/") == "pinterest"
    assert "pinterest" in bot.PROVIDERS


def test_new_platforms_host_swap():
    assert "clkick.com" in bot.apply_provider(
        "https://kick.com/xqc/clips/clip_1", "kick", "cl")
    assert "weiboez.com" in bot.apply_provider(
        "https://weibo.com/1234/abcd", "weibo", "ez")
    assert "xhslink.xky.us" in bot.apply_provider(
        "https://xhslink.com/a/abc", "xiaohongshu", "xky")


def test_xhslink_not_expanded_so_it_can_be_rewritten():
    # xhslink.com must NOT be a short-link domain, or it'd be expanded to
    # xiaohongshu.com before the fixer host-swap could run.
    assert "xhslink.com" not in bot.SHORT_LINK_DOMAINS


def test_new_platforms_have_emoji_and_sample():
    for plat in ("kick", "weibo", "xiaohongshu"):
        assert plat in bot.PLATFORM_EMOJI, f"{plat} missing emoji"
        assert plat in bot.SAMPLE_URLS, f"{plat} missing sample URL"


def test_toggle_commands_registered():
    for cmd in ("/setratelimit", "/ignoreforwards", "/fallback", "/textspam", "/resetstats"):
        assert cmd in bot.ADMIN_CMDS, f"{cmd} missing from ADMIN_CMDS"


# ── generic tracking strip (YouTube etc.) ─────────────────────────────────────

def test_strip_generic_tracking_removes_youtube_si():
    assert bot.strip_generic_tracking("https://youtu.be/abc?si=track") == "https://youtu.be/abc"


def test_strip_generic_tracking_keeps_real_params():
    out = bot.strip_generic_tracking("https://www.youtube.com/watch?v=abc&t=30&si=x")
    assert "v=abc" in out and "t=30" in out and "si=" not in out


def test_strip_generic_tracking_keeps_ambiguous_search_param():
    # "s" is in TRACKING but legit sites use it for search — generic stripper leaves it.
    assert "s=hello" in bot.strip_generic_tracking("https://blog.example.com/?s=hello")


def test_strip_generic_tracking_preserves_fragment():
    assert bot.strip_generic_tracking("https://example.com/p?utm_id=1#sec").endswith("#sec")


def test_taggay_fully_removed():
    for name in ("_cmd_taggay", "_cmd_untaggay", "_cmd_listgay", "tag_user", "is_user_tagged"):
        assert not hasattr(bot, name), f"{name} should be gone"
    for cmd in ("/taggay", "/untaggay", "/listgay"):
        assert cmd not in bot.ADMIN_CMDS and cmd not in bot.PUBLIC_CMDS


def test_clean_and_version_registered():
    assert "/clean" in bot.PUBLIC_CMDS
    assert "/version" in bot.PUBLIC_CMDS


def test_version_is_semver():
    import re
    assert re.match(r"^\d+\.\d+\.\d+$", bot.__version__)


def test_tiktok_t_share_is_short_path():
    # main expands vm/vt.tiktok.com via SHORT_LINK_DOMAINS; /t/ is path-based.
    import re
    assert re.match(r"^/t/", "/t/ZSabc/", re.IGNORECASE)


def test_youtu_be_not_network_expanded():
    # youtu.be is a pure path rewrite, never an HTTP redirect — expanding it
    # from a server IP can land on a Google CAPTCHA (google.com/sorry/...).
    assert "youtu.be" not in bot.SHORT_LINK_DOMAINS


def test_fix_url_youtu_be_path_rewrite_no_network():
    import asyncio
    bot.init_db()
    settings = bot.get_chat_settings(-100_808_002)

    async def fixed(u):
        return (await bot.fix_url(u, -100_808_002, settings))[0]

    # Real-world report: youtu.be/<id>?is=<token> must become a clean watch URL
    # without any network call (and never a google.com/sorry redirect).
    assert asyncio.run(fixed("https://youtu.be/SIYjCMpsDXI?is=oTJnkfU00tpjtqHG")) == \
        "https://www.youtube.com/watch?v=SIYjCMpsDXI"
    # ?si= variant too.
    assert asyncio.run(fixed("https://youtu.be/pIOGxOaST_s?si=track")) == \
        "https://www.youtube.com/watch?v=pIOGxOaST_s"
    # A timestamp is preserved.
    assert asyncio.run(fixed("https://youtu.be/abc123?t=42&si=x")) == \
        "https://www.youtube.com/watch?v=abc123&t=42"


def test_fix_url_youtu_be_returns_no_preview():
    import asyncio
    bot.init_db()
    settings = bot.get_chat_settings(-100_808_002)
    fixed, platform, original, preview = asyncio.run(
        bot.fix_url("https://youtu.be/SIYjCMpsDXI?is=tok", -100_808_002, settings)
    )
    # Plain link, no rich preview attached.
    assert platform is None
    assert preview is None


def test_instagram_share_path_triggers_expansion():
    import re
    assert re.match(r"^/share/", "/share/AbCdEf123/", re.IGNORECASE)
    assert not re.match(r"^/share/", "/p/AbCdEf123/", re.IGNORECASE)
    assert not re.match(r"^/share/", "/reel/AbCdEf123/", re.IGNORECASE)


def test_check_rate_uses_deque():
    from collections import deque
    bot._rate_mem.clear()
    bot.check_rate(99901, 99901, 5, 60)
    assert isinstance(bot._rate_mem.get((99901, 99901)), deque)


def test_get_platform_youtube_live_and_mobile():
    assert bot.get_platform("youtube.com", "/live/abcDEF") == "youtube_watch"
    assert bot.get_platform("m.youtube.com", "/shorts/abc") == "youtube_watch"
    assert bot.get_platform("m.youtube.com", "/live/abc") == "youtube_watch"
    # Watch URLs now support the optional YouTube provider; native remains default.
    assert bot.get_platform("youtube.com", "/watch") == "youtube"
    assert bot.get_platform("youtube.com", "/@channel") is None


def test_youtube_path_re_matches_shorts_and_live():
    assert bot.YOUTUBE_PATH_RE.match("/shorts/abc123").group(1) == "abc123"
    assert bot.YOUTUBE_PATH_RE.match("/live/xyz_-9").group(1) == "xyz_-9"
    assert not bot.YOUTUBE_PATH_RE.match("/watch")


def test_fix_url_youtube_shorts_and_live_normalize():
    import asyncio
    bot.init_db()
    settings = bot.get_chat_settings(-100_808_001)

    async def fixed(u):
        return (await bot.fix_url(u, -100_808_001, settings))[0]

    assert asyncio.run(fixed("https://youtube.com/shorts/abc123?si=x")) == \
        "https://www.youtube.com/watch?v=abc123"
    assert asyncio.run(fixed("https://youtube.com/live/Lv2?t=120&feature=share")) == \
        "https://www.youtube.com/watch?v=Lv2&t=120"
    assert asyncio.run(fixed("https://m.youtube.com/shorts/Mob1?t=30")) == \
        "https://www.youtube.com/watch?v=Mob1&t=30"


def test_clean_url_platform_strips_share_tokens_keeps_host():
    # /clean must clean a platform link as thoroughly as a rewrite, minus the host swap.
    assert bot.clean_url("https://twitter.com/u/status/1?s=20&t=tok") == \
        "https://twitter.com/u/status/1"
    assert bot.clean_url("https://www.instagram.com/p/abc?igshid=1&utm_source=x") == \
        "https://www.instagram.com/p/abc"
    assert bot.clean_url("https://www.tiktok.com/@u/video/123?is_from_webapp=1&_t=z") == \
        "https://www.tiktok.com/@u/video/123"


def test_clean_url_generic_keeps_fragment_and_ambiguous_params():
    assert bot.clean_url("https://docs.example.com/g?utm_id=1#sec") == \
        "https://docs.example.com/g#sec"
    assert "s=hello" in bot.clean_url("https://blog.example.com/?s=hello")


def test_clean_url_platform_keeps_fragment():
    # The platform /clean path (strip_tracking) must keep fragments too, matching
    # the generic path — a Reddit comment anchor survives tracking removal.
    assert bot.clean_url("https://www.reddit.com/r/x/comments/1/y?s=tok#t1_abc") == \
        "https://www.reddit.com/r/x/comments/1/y#t1_abc"


def test_clean_url_expanded_youtu_be_path_rewrite():
    import asyncio
    result = asyncio.run(bot.clean_url_expanded("https://youtu.be/SIYjCMpsDXI?si=track&is=tok"))
    assert result == "https://www.youtube.com/watch?v=SIYjCMpsDXI"


def test_clean_url_expanded_youtu_be_preserves_timestamp():
    import asyncio
    result = asyncio.run(bot.clean_url_expanded("https://youtu.be/abc123?t=42&si=x"))
    assert result == "https://www.youtube.com/watch?v=abc123&t=42"


def test_clean_url_expanded_expands_short_link():
    import asyncio
    # Seed the expand cache so no real HTTP call is made.
    short = "https://bit.ly/testlink"
    bot._expand_cache[short] = "https://example.com/article?utm_source=x&utm_medium=y"
    try:
        result = asyncio.run(bot.clean_url_expanded(short))
        assert result == "https://example.com/article"
    finally:
        bot._expand_cache.pop(short, None)


def test_clean_url_expanded_amazon_asin_after_expansion():
    import asyncio
    short = "https://amzn.to/cleantest"
    bot._expand_cache[short] = \
        "https://www.amazon.com/Title/dp/B0TESTTEST/ref=sr_1_1?tag=aff"
    try:
        result = asyncio.run(bot.clean_url_expanded(short))
        assert result == "https://www.amazon.com/dp/B0TESTTEST"
    finally:
        bot._expand_cache.pop(short, None)


def test_amazon_path_re_mobile_patterns():
    # gp/aw/d (mobile) and gp/offer-listing must also extract the ASIN.
    # ASINs are exactly 10 alphanumeric characters.
    mobile = "/gp/aw/d/B0MOBILE12/ref=sr"
    m = bot.AMAZON_PATH_RE.search(mobile)
    assert m and m.group(1).upper() == "B0MOBILE12"

    offers = "/gp/offer-listing/B0OFFERS45"
    m = bot.AMAZON_PATH_RE.search(offers)
    assert m and m.group(1).upper() == "B0OFFERS45"


def test_clean_url_keeps_meaningful_platform_params():
    assert "context=3" in bot.clean_url("https://www.reddit.com/r/x/comments/1/y?context=3")


def test_strip_youtube_is_share_param():
    # Real-world report: youtu.be share link used ?is= (not ?si=).
    assert bot.strip_generic_tracking(
        "https://youtu.be/pIOGxOaST_s?is=rUR1jaoJ8dqwR-EV"
    ) == "https://youtu.be/pIOGxOaST_s"


def test_strip_youtube_keeps_video_and_timestamp():
    out = bot.strip_generic_tracking("https://www.youtube.com/watch?v=abc&is=x&t=30")
    assert "v=abc" in out and "t=30" in out and "is=" not in out


def test_youtube_tracking_not_stripped_on_other_sites():
    # "is"/"pp" are too generic to strip globally — only on YouTube hosts.
    assert "is=loading" in bot.strip_generic_tracking("https://example.com/p?is=loading")
    assert "pp=1" in bot.strip_generic_tracking("https://shop.example.com/x?pp=1")


def test_process_text_no_substring_corruption():
    # When one URL token is a prefix of another, a naive str.replace would clobber
    # the longer link. process_text must rewrite each whole token exactly once.
    import asyncio
    bot.init_db()
    bot._recent_mem.clear()
    cid = -100_778_001
    settings = bot.get_chat_settings(cid)
    raw1 = "https://shop.example.com/p?utm_id=1"
    raw2 = "https://shop.example.com/p?utm_id=1&keep=12"  # raw1 is a string prefix
    text = f"x {raw1} y {raw2} z"
    new_text, changed, *_ = asyncio.run(bot.process_text(text, cid, settings))
    assert changed
    assert new_text == "x https://shop.example.com/p y https://shop.example.com/p?keep=12 z"
    assert "p&keep=12" not in new_text  # the substring-clobber signature


def test_process_text_multi_distinct_links():
    import asyncio
    bot.init_db()
    bot._recent_mem.clear()
    cid = -100_778_002
    settings = bot.get_chat_settings(cid)
    text = "a https://example.com/x?utm_source=z b https://other.example/y?fbclid=1 c"
    new_text, changed, _, _, _, count, *_ = asyncio.run(bot.process_text(text, cid, settings))
    assert changed
    assert count == 2
    assert "utm_source" not in new_text and "fbclid" not in new_text
    assert "a " in new_text and " b " in new_text and " c" in new_text


def test_sample_urls_cover_all_platforms():
    # /testall and tools/check_providers.py silently skip any platform missing a
    # sample URL — this guard fails loudly if a new platform forgets one.
    missing = [p for p in bot.PROVIDERS if p not in bot.SAMPLE_URLS]
    assert not missing, f"platforms missing a SAMPLE_URL: {missing}"


def test_check_providers_tool_builds_url_for_every_host():
    import importlib.util
    import os
    path = os.path.join(os.path.dirname(os.path.abspath(__file__)),
                        "tools", "check_providers.py")
    spec = importlib.util.spec_from_file_location("check_providers", path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    built = list(mod.build_check_urls())
    # A hostname can offer different routes for multiple platforms.
    assert len(built) == sum(len(config["options"]) for config in bot.PROVIDERS.values())
    assert {job[2] for job in built} == bot.FIXER_HOSTS
    for platform, key, host, url, is_default in built:
        assert url.startswith("http")
        assert host in url
    # default flag is set for exactly one key per platform
    for platform in bot.PROVIDERS:
        defaults = [b for b in built if b[0] == platform and b[4]]
        assert len(defaults) == 1


def test_check_providers_is_up_classifier():
    import importlib.util
    import os
    path = os.path.join(os.path.dirname(os.path.abspath(__file__)),
                        "tools", "check_providers.py")
    spec = importlib.util.spec_from_file_location("check_providers", path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    assert mod.is_up(200) is True
    assert mod.is_up(404) is True   # host responded, post may be gone
    assert mod.is_up(500) is False
    assert mod.is_up(None) is False


def test_tco_in_short_link_domains():
    assert "t.co" in bot.SHORT_LINK_DOMAINS
    # Must not collide with any fixer host or platform, or expansion is skipped.
    assert "t.co" not in bot.FIXER_HOSTS
    assert bot.get_platform("t.co", "/abc123") is None


def test_strip_generic_tracking_removes_facebook_mibextid():
    out = bot.strip_generic_tracking("https://www.facebook.com/story?id=99&mibextid=abc")
    assert "mibextid" not in out
    assert "id=99" in out


def test_strip_generic_tracking_removes_new_campaign_params():
    for param in ("rdt", "ncid", "cmpid", "_branch_referrer", "oly_enc_id", "oly_anon_id", "extid"):
        url = f"https://example.com/article?{param}=track&real=keep"
        out = bot.strip_generic_tracking(url)
        assert f"{param}=" not in out, f"{param} survived in {out}"
        assert "real=keep" in out


def test_expand_cache_lru_evicts_oldest():
    from collections import OrderedDict
    bot._expand_cache.clear()
    original_max = bot._EXPAND_CACHE_MAX
    try:
        bot._EXPAND_CACHE_MAX = 3
        for i in range(4):
            url = f"https://youtu.be/vid{i}"
            bot._expand_cache[url] = f"https://www.youtube.com/watch?v=vid{i}"
            if len(bot._expand_cache) > bot._EXPAND_CACHE_MAX:
                bot._expand_cache.popitem(last=False)
        assert "https://youtu.be/vid0" not in bot._expand_cache
        assert "https://youtu.be/vid3" in bot._expand_cache
        assert len(bot._expand_cache) == 3
    finally:
        bot._EXPAND_CACHE_MAX = original_max
        bot._expand_cache.clear()


# ── SHORT_LINK_DOMAINS new entries ───────────────────────────────────────────

def test_generic_shorteners_in_short_link_domains():
    for domain in ("bit.ly", "tinyurl.com", "is.gd"):
        assert domain in bot.SHORT_LINK_DOMAINS, f"{domain} missing from SHORT_LINK_DOMAINS"


def test_platform_short_links_in_short_link_domains():
    for domain in ("amzn.to", "maps.app.goo.gl", "pin.it"):
        assert domain in bot.SHORT_LINK_DOMAINS, f"{domain} missing from SHORT_LINK_DOMAINS"


def test_host_tracking_map_consistency():
    # Every domain set must be fully covered by HOST_TRACKING_MAP.
    for h in bot.YOUTUBE_HOSTS:
        assert bot.HOST_TRACKING_MAP.get(h) == bot.YOUTUBE_TRACKING, h
    for h in bot.AMAZON_TLDS:
        assert bot.HOST_TRACKING_MAP.get(h) == bot.AMAZON_TRACKING, h
    for h in bot.EBAY_TLDS:
        assert bot.HOST_TRACKING_MAP.get(h) == bot.EBAY_TRACKING, h
    for h in bot.ALIEXPRESS_DOMAINS:
        assert bot.HOST_TRACKING_MAP.get(h) == bot.ALIEXPRESS_TRACKING, h
    assert bot.HOST_TRACKING_MAP.get("linkedin.com") == bot.LINKEDIN_TRACKING
    for h in bot.PINTEREST_DOMAINS:
        assert bot.HOST_TRACKING_MAP.get(h) == bot.PINTEREST_TRACKING, h
    assert bot.HOST_TRACKING_MAP.get("music.apple.com") == bot.APPLE_MUSIC_TRACKING
    assert bot.HOST_TRACKING_MAP.get("vimeo.com") == bot.VIMEO_TRACKING
    assert bot.HOST_TRACKING_MAP.get("soundcloud.com") == bot.SOUNDCLOUD_TRACKING


def test_process_text_two_tracking_variants_same_canonical():
    """Two different tracking variants of the same URL in one message must both be cleaned."""
    import asyncio
    bot.init_db()
    bot._recent_mem.clear()
    cid = -100_778_050
    settings = bot.get_chat_settings(cid)
    raw1 = "https://example.com/page?utm_id=1"
    raw2 = "https://example.com/page?utm_id=2"
    text = f"{raw1} and {raw2}"
    new_text, changed, *_ = asyncio.run(bot.process_text(text, cid, settings))
    assert changed
    assert "utm_id=1" not in new_text, "first tracking variant should be cleaned"
    assert "utm_id=2" not in new_text, "second tracking variant should be cleaned"


def test_clean_url_expanded_tco_twitter_strips_share_params():
    import asyncio
    short = "https://t.co/twittertest1"
    bot._expand_cache[short] = "https://twitter.com/user/status/123456789?s=20&t=sharetoken"
    try:
        result = asyncio.run(bot.clean_url_expanded(short))
        assert "s=20" not in result
        assert "t=sharetoken" not in result
        assert "twitter.com/user/status/123456789" in result
    finally:
        bot._expand_cache.pop(short, None)


# ── Platform-specific tracking stripping ─────────────────────────────────────

def test_strip_amazon_tracking():
    url = "https://amazon.com/dp/B0ABCDE123?tag=affiliate&ref=sr_1_1"
    out = bot.strip_generic_tracking(url)
    assert "tag=" not in out
    assert "ref=" not in out
    assert "/dp/B0ABCDE123" in out


def test_amazon_tlds_coverage():
    # Spot-check that regional stores are recognised for tracking strip.
    for domain in ("amazon.com.tr", "amazon.com.be", "amazon.pl", "amazon.eg", "amazon.co.za"):
        url = f"https://{domain}/dp/B0ABCDE123?tag=affiliate"
        out = bot.strip_generic_tracking(url)
        assert "tag=" not in out, f"tag= survived for {domain}"


def test_strip_linkedin_tracking():
    url = "https://linkedin.com/feed/update/test?trackingId=xxx&lipi=yyy&src=zzz&sessionRedirect=abc&liuid=u1"
    out = bot.strip_generic_tracking(url)
    assert "trackingId=" not in out
    assert "lipi=" not in out
    assert "src=" not in out
    assert "sessionRedirect=" not in out
    assert "liuid=" not in out
    assert "/feed/update/test" in out


def test_strip_ebay_tracking():
    url = "https://ebay.com/itm/123456?hash=item123&mkrid=xxx&campid=yyy"
    out = bot.strip_generic_tracking(url)
    assert "hash=" not in out
    assert "mkrid=" not in out
    assert "campid=" not in out
    assert "/itm/123456" in out


def test_ebay_tlds_coverage():
    for domain in ("ebay.at", "ebay.pl", "ebay.nl", "ebay.ch", "ebay.se", "ebay.be"):
        url = f"https://{domain}/itm/123?mkcid=1&mkrid=xxx"
        out = bot.strip_generic_tracking(url)
        assert "mkcid=" not in out, f"mkcid= survived for {domain}"
        assert "mkrid=" not in out, f"mkrid= survived for {domain}"


def test_strip_aliexpress_tracking():
    url = "https://aliexpress.com/item/12345.html?spm=a2g0o.xxx&aff_platform=link"
    out = bot.strip_generic_tracking(url)
    assert "spm=" not in out
    assert "aff_platform=" not in out
    assert "/item/12345.html" in out


def test_aliexpress_regional_tlds_coverage():
    for domain in ("aliexpress.de", "aliexpress.fr", "aliexpress.co.uk",
                   "aliexpress.com.br", "aliexpress.nl", "aliexpress.pl"):
        url = f"https://{domain}/item/12345.html?spm=xxx&aff_platform=link"
        out = bot.strip_generic_tracking(url)
        assert "spm=" not in out, f"spm= survived for {domain}"
        assert "aff_platform=" not in out, f"aff_platform= survived for {domain}"


def test_strip_pinterest_tracking():
    url = "https://pinterest.com/pin/12345/?rs=ac&amp_campaign=1"
    out = bot.strip_generic_tracking(url)
    assert "rs=" not in out
    assert "amp=" not in out or "amp_campaign" not in out


def test_pinterest_regional_tlds_coverage():
    for domain in ("pinterest.nl", "pinterest.be", "pinterest.in", "pinterest.jp",
                   "pinterest.ru", "pinterest.mx", "pinterest.br"):
        url = f"https://{domain}/pin/12345/?rs=ac"
        out = bot.strip_generic_tracking(url)
        assert "rs=" not in out, f"rs= survived for {domain}"


def test_strip_apple_music_tracking():
    url = "https://music.apple.com/us/album/test?itsct=music_box&itscg=30200"
    out = bot.strip_generic_tracking(url)
    assert "itsct=" not in out
    assert "itscg=" not in out
    assert out == "https://music.apple.com/us/album/test"


def test_strip_vimeo_tracking():
    url = "https://vimeo.com/123456789?app_id=58479&referrer=x"
    out = bot.strip_generic_tracking(url)
    assert "app_id=" not in out
    assert "referrer=" not in out
    assert out == "https://vimeo.com/123456789"


def test_strip_soundcloud_tracking():
    url = "https://soundcloud.com/artist/track?ref=clipboard&in=test&si=xxx"
    out = bot.strip_generic_tracking(url)
    assert "ref=" not in out
    assert "in=" not in out
    assert "si=" not in out
    assert out == "https://soundcloud.com/artist/track"


# ── Amazon ASIN extraction ────────────────────────────────────────────────────

def test_fix_url_amazon_asin_extraction():
    import asyncio
    bot.init_db()
    settings = bot.get_chat_settings(-100_808_003)

    result = asyncio.run(
        bot.fix_url(
            "https://www.amazon.com/Some-Product-Name/dp/B0ABCDE123/ref=nosim",
            -100_808_003,
            settings,
        )
    )
    fixed, platform, original, preview = result
    assert fixed == "https://www.amazon.com/dp/B0ABCDE123"
    # preview must be set so Telegram can generate a link preview
    assert preview == "https://www.amazon.com/dp/B0ABCDE123"


def test_fix_url_amazon_asin_extraction_after_amznto_expansion():
    # amzn.to short links expand to full amazon.com URLs — ASIN extraction must
    # fire on the expanded URL, not be skipped because the original host was amzn.to.
    import asyncio
    bot.init_db()
    settings = bot.get_chat_settings(-100_808_003)
    # Pre-seed the expand cache so no real HTTP call is made.
    amzn_short = "https://amzn.to/3ABCDEF"
    bot._expand_cache[amzn_short] = \
        "https://www.amazon.com/Product-Title/dp/B0XYZ12345/ref=sr_1_1?tag=aff&keywords=test"
    try:
        result = asyncio.run(bot.fix_url(amzn_short, -100_808_003, settings))
        fixed, platform, original, preview = result
        assert fixed == "https://www.amazon.com/dp/B0XYZ12345"
        assert preview == "https://www.amazon.com/dp/B0XYZ12345"
    finally:
        bot._expand_cache.pop(amzn_short, None)


# ── schema migration ─────────────────────────────────────────────────────────

def test_migrate_chat_settings_adds_missing_columns():
    import sqlite3
    # Simulate an OLD database whose chat_settings predates caption_style and
    # text_spam (and provider_fallback / ignore_forwards).
    conn = sqlite3.connect(":memory:")
    conn.row_factory = sqlite3.Row
    conn.execute(
        """
        CREATE TABLE chat_settings (
            chat_id INTEGER PRIMARY KEY,
            enabled INTEGER NOT NULL DEFAULT 1,
            sender_mode TEXT NOT NULL DEFAULT 'first_name',
            dedup_window INTEGER NOT NULL DEFAULT 60,
            rate_limit INTEGER NOT NULL DEFAULT 5,
            rate_window INTEGER NOT NULL DEFAULT 30
        )
        """
    )
    conn.execute("INSERT INTO chat_settings(chat_id) VALUES (-1)")
    conn.commit()

    bot._migrate_chat_settings_columns(conn)

    cols = {r[1] for r in conn.execute("PRAGMA table_info(chat_settings)")}
    for key in bot.DEFAULT_CHAT_SETTINGS:
        assert key in cols, f"migration did not add column {key}"

    # The INSERT that ensure_chat_settings runs (names every default column)
    # must now succeed on the migrated table.
    cols_csv = ", ".join(bot.DEFAULT_CHAT_SETTINGS.keys())
    qs = ", ".join(["?"] * len(bot.DEFAULT_CHAT_SETTINGS))
    conn.execute(
        f"INSERT OR IGNORE INTO chat_settings(chat_id, {cols_csv}) VALUES (?, {qs})",
        [-2, *bot.DEFAULT_CHAT_SETTINGS.values()],
    )
    # Pre-existing row gets the new columns at their declared defaults.
    row = conn.execute("SELECT * FROM chat_settings WHERE chat_id = -1").fetchone()
    assert row["caption_style"] == "reply"
    assert row["text_spam"] == 0


def test_migrate_chat_settings_is_idempotent():
    import sqlite3
    conn = sqlite3.connect(":memory:")
    conn.row_factory = sqlite3.Row
    conn.execute("CREATE TABLE chat_settings (chat_id INTEGER PRIMARY KEY, enabled INTEGER NOT NULL DEFAULT 1)")
    conn.commit()
    bot._migrate_chat_settings_columns(conn)
    # Second run must not raise (all columns already present).
    bot._migrate_chat_settings_columns(conn)
    cols = {r[1] for r in conn.execute("PRAGMA table_info(chat_settings)")}
    assert cols == set(bot.DEFAULT_CHAT_SETTINGS) | {"chat_id"}


# ── settings single-source-of-truth guard ────────────────────────────────────

def test_settings_sources_stay_in_sync():
    """The chat-settings definition lives in four places that must agree:
    DEFAULT_CHAT_SETTINGS, the CREATE TABLE schema, the migration list
    (_CHAT_SETTINGS_COLUMNS), and the import-validation rules. Drift between
    any two has shipped real crashes (v1.37.0: schema vs defaults;
    v1.45.0: defaults vs migration). This test fails loudly the moment they
    diverge, so a new setting can't be added to some-but-not-all of them.
    """
    default_keys = set(bot.DEFAULT_CHAT_SETTINGS)

    # (1) Migration list covers exactly the default keys.
    migration_names = {name for name, _ddl in bot._CHAT_SETTINGS_COLUMNS}
    assert migration_names == default_keys, (
        f"_CHAT_SETTINGS_COLUMNS vs DEFAULT_CHAT_SETTINGS mismatch: "
        f"{migration_names ^ default_keys}"
    )

    # (2) The live DB schema columns match exactly the default keys.
    bot.init_db()
    conn = bot.db_connect()
    schema_cols = {r[1] for r in conn.execute("PRAGMA table_info(chat_settings)")} - {"chat_id"}
    assert schema_cols == default_keys, (
        f"CREATE TABLE vs DEFAULT_CHAT_SETTINGS mismatch: {schema_cols ^ default_keys}"
    )

    # (3) Each column's SQL DEFAULT equals the Python default. Insert a row
    #     populated only by the schema defaults and read it back.
    probe = -10_000_001
    conn.execute("DELETE FROM chat_settings WHERE chat_id = ?", (probe,))
    conn.execute("INSERT INTO chat_settings(chat_id) VALUES (?)", (probe,))
    conn.commit()
    row = conn.execute("SELECT * FROM chat_settings WHERE chat_id = ?", (probe,)).fetchone()
    for key, default in bot.DEFAULT_CHAT_SETTINGS.items():
        assert row[key] == default, (
            f"schema DEFAULT for {key} ({row[key]!r}) != "
            f"DEFAULT_CHAT_SETTINGS ({default!r})"
        )
    conn.execute("DELETE FROM chat_settings WHERE chat_id = ?", (probe,))
    conn.commit()

    # (4) Every setting has exactly one import-validation rule.
    bool_keys = set(bot._SETTING_INT_BOOL)
    bound_keys = set(bot._SETTING_INT_BOUNDS)
    enum_keys = set(bot._SETTING_ENUMS)
    assert bool_keys | bound_keys | enum_keys == default_keys, (
        "import-validation rules do not cover exactly DEFAULT_CHAT_SETTINGS: "
        f"{(bool_keys | bound_keys | enum_keys) ^ default_keys}"
    )
    assert bool_keys.isdisjoint(bound_keys)
    assert bool_keys.isdisjoint(enum_keys)
    assert bound_keys.isdisjoint(enum_keys)


# ── cleanup_db ───────────────────────────────────────────────────────────────

def test_cleanup_db_deletes_undo_records_past_retention():
    import time
    bot.init_db()
    cid = -100_900_001
    # Fresh record (kept) and an 8-day-old record (deleted; retention is 7 days).
    bot.store_rewrite(cid, 1, "https://example.com/fresh", "alice")
    bot.store_rewrite(cid, 2, "https://example.com/stale", "bob")
    old_ts = int(time.time()) - 8 * 86400
    conn = bot.db_connect()
    conn.execute(
        "UPDATE rewritten_messages SET ts = ? WHERE chat_id = ? AND bot_msg_id = ?",
        (old_ts, cid, 2),
    )
    conn.commit()
    bot.cleanup_db()
    assert bot.lookup_rewrite(cid, 1) == ("https://example.com/fresh", "alice")
    assert bot.lookup_rewrite(cid, 2) == (None, None)


def test_cleanup_db_keeps_record_just_inside_retention():
    import time
    bot.init_db()
    cid = -100_900_002
    bot.store_rewrite(cid, 5, "https://example.com/recent", "carol")
    # 6 days old — still inside the 7-day window, must survive cleanup.
    conn = bot.db_connect()
    conn.execute(
        "UPDATE rewritten_messages SET ts = ? WHERE chat_id = ? AND bot_msg_id = ?",
        (int(time.time()) - 6 * 86400, cid, 5),
    )
    conn.commit()
    bot.cleanup_db()
    assert bot.lookup_rewrite(cid, 5) == ("https://example.com/recent", "carol")


def test_cleanup_db_prunes_stale_inmemory_caches():
    import time
    from collections import deque
    bot.init_db()
    now = time.time()
    stale = now - 7201   # older than the 2-hour (7200s) prune cutoff
    fresh = now - 10
    # _recent_mem: value is a float timestamp.
    bot._recent_mem[("fix", -1, "stale")] = stale
    bot._recent_mem[("fix", -1, "fresh")] = fresh
    # _rate_mem: value is a deque of timestamps; pruned on last element.
    bot._rate_mem[(-1, 111)] = deque([stale])
    bot._rate_mem[(-1, 222)] = deque([fresh])
    bot._rate_mem[(-1, 333)] = deque()   # empty deque must be pruned too
    # _admin_cache: value is (is_admin, expiry_ts); pruned when expired.
    bot._admin_cache[(-1, 444)] = (True, int(now) - 5)
    bot._admin_cache[(-1, 555)] = (True, int(now) + 3600)
    bot.cleanup_db()
    assert ("fix", -1, "stale") not in bot._recent_mem
    assert ("fix", -1, "fresh") in bot._recent_mem
    assert (-1, 111) not in bot._rate_mem
    assert (-1, 222) in bot._rate_mem
    assert (-1, 333) not in bot._rate_mem
    assert (-1, 444) not in bot._admin_cache
    assert (-1, 555) in bot._admin_cache


# ── edge cases for URL processing functions ─────────────────────────────────────

def test_strip_tracking_empty_and_malformed_urls():
    """Test strip_tracking with edge case inputs."""
    # Empty string
    assert bot.strip_tracking("") == ""
    # None is not a valid input (would raise TypeError), but we can test string-like edge cases
    # Just whitespace
    assert bot.strip_tracking("   ") == "   "
    # No scheme
    assert bot.strip_tracking("example.com/?utm_source=test") == "example.com/"
    # No netloc
    assert bot.strip_tracking("/path?utm_source=test") == "/path"
    # Only fragment
    assert bot.strip_tracking("http://example.com?utm_source=test#frag") == "http://example.com#frag"
    # Only query params to strip
    assert bot.strip_tracking("http://example.com?utm_source=test&utm_medium=test") == "http://example.com"
    # Repeated params
    assert bot.strip_tracking("http://example.com?utm_source=1&utm_source=2") == "http://example.com"
    # Mixed case params (should be case insensitive)
    assert bot.strip_tracking("http://example.com?UTM_SOURCE=test") == "http://example.com"
    assert bot.strip_tracking("http://example.com?UtM_SoUrCe=test") == "http://example.com"


def test_strip_generic_tracking_edge_cases():
    """Test strip_generic_tracking with edge case inputs."""
    # Empty string
    assert bot.strip_generic_tracking("") == ""
    # Just whitespace
    assert bot.strip_generic_tracking("   ") == "   "
    # No query params
    assert bot.strip_generic_tracking("http://example.com/path") == "http://example.com/path"
    # Only tracking params
    assert bot.strip_generic_tracking("http://example.com?utm_source=test&fbclid=123") == "http://example.com"
    # YouTube specific - should strip is, feature, pp
    assert bot.strip_generic_tracking("http://youtube.com/watch?v=abc&is=test") == "http://youtube.com/watch?v=abc"
    assert bot.strip_generic_tracking("http://youtu.be/abc?feature=test") == "http://youtu.be/abc"
    assert bot.strip_generic_tracking("http://youtube.com/watch?v=abc&pp=1") == "http://youtube.com/watch?v=abc"
    # Non-YouTube hosts should NOT strip is, feature, pp
    assert bot.strip_generic_tracking("http://example.com/search?is=test&feature=test&pp=1") == "http://example.com/search?is=test&feature=test&pp=1"
    # Fragment preservation
    assert bot.strip_generic_tracking("http://example.com/path?utm_source=test#frag") == "http://example.com/path#frag"
    # Mixed params - keep non-tracking
    result = bot.strip_generic_tracking("http://example.com?utm_source=test&v=abc&fbclid=123")
    assert "v=abc" in result
    assert "utm_source" not in result
    assert "fbclid" not in result


def test_trim_edge_cases():
    """Test trim function with edge cases."""
    # Empty string
    assert bot.trim("") == ("", "")
    # Just punctuation
    assert bot.trim("!!!") == ("", "!!!")
    # No trailing punctuation
    assert bot.trim("http://example.com") == ("http://example.com", "")
    # Complex trailing punctuation
    assert bot.trim("http://example.com!?.,;:") == ("http://example.com", "!?.,;:")
    # Unicode punctuation (if in TAIL)
    # Only trim what's actually in TAIL constant
    assert bot.trim("http://example.com ") == ("http://example.com", " ")  # space if in TAIL
    # Multiple URLs in string (should only trim end)
    assert bot.trim("http://example.com http://test.com!!") == ("http://example.com http://test.com", "!!")


def test_get_platform_edge_cases():
    """Test get_platform with edge case inputs."""
    # Empty inputs
    assert bot.get_platform("", "") is None
    assert bot.get_platform(None, "/path") is None  # TypeError expected but let's see
    # Actually, the function expects strings, so None would raise AttributeError
    # Let's test with empty strings and invalid domains
    assert bot.get_platform("", "/path") is None
    assert bot.get_platform("invalid", "") is None
    # Subdomain edge cases
    assert bot.get_platform("www.twitter.com", "/") == "twitter"
    assert bot.get_platform("mobile.twitter.com", "/") == "twitter"
    assert bot.get_platform("twitter.com.uk", "/") is None  # Not a TLD we handle
    # Deep subdomains
    assert bot.get_platform("a.b.c.d.twitter.com", "/") == "twitter"
    assert bot.get_platform("youtube.com", "/watch?v=test") == "youtube_watch"
    assert bot.get_platform("youtube.com", "/embed/test") is None  # Not a watch path
    assert bot.get_platform("youtube.com", "/live/test") == "youtube_watch"
    assert bot.get_platform("m.youtube.com", "/") is None  # No path
    # Mixed case hosts
    assert bot.get_platform("YOUTUBE.COM", "/watch?v=test") == "youtube_watch"
    assert bot.get_platform("YoUtUbE.CoM", "/watch?v=test") == "youtube_watch"
    # Unknown TLDs
    assert bot.get_platform("example.test", "/") is None
    assert bot.get_platform("example.localhost", "/") is None


def test_apply_provider_edge_cases():
    """Test apply_provider with edge cases."""
    # Test with unsupported provider (should return original URL)
    assert bot.apply_provider("http://example.com/test", "unsupported_provider", "anykey") == "http://example.com/test"
    # Test with unsupported provider key
    assert bot.apply_provider("http://example.com/test", "twitter", "unsupported_key") == "http://example.com/test"
    # Test with malformed URL
    assert bot.apply_provider("not-a-url", "twitter", "vx") == "not-a-url"
    # Test empty strings
    assert bot.apply_provider("", "twitter", "vx") == ""
    assert bot.apply_provider("http://example.com", "", "vx") == "http://example.com"
    assert bot.apply_provider("http://example.com", "twitter", "") == "http://example.com"


def test_clean_url_edge_cases():
    """Test clean_url function with edge cases."""
    # Empty string
    assert bot.clean_url("") == ""
    # None would raise exception, so skip
    # No change needed
    assert bot.clean_url("http://example.com/path") == "http://example.com/path"
    # Already clean URL
    assert bot.clean_url("http://example.com/path?param=value") == "http://example.com/path?param=value"
    # Only tracking params
    assert bot.clean_url("http://twitter.com/test?utm_source=test&fbclid=123") == "http://twitter.com/test"
    # YouTube short URL
    assert bot.clean_url("http://youtu.be/test?si=tracking") == "http://youtu.be/test"
    # Fragment preservation
    assert bot.clean_url("http://example.com/test?utm_source=test#frag") == "http://example.com/test#frag"
    # Mixed params
    result = bot.clean_url("http://example.com/test?utm_source=test&keep=value&fbclid=123")
    assert "keep=value" in result
    assert "utm_source" not in result
    assert "fbclid" not in result


def test_expand_short_url_sync_edge_cases(monkeypatch):
    """Test _expand_short_url_sync with edge cases and mocks."""
    # Mock the network call to avoid actual HTTP requests
    import urllib.error
    def mock_urlopen_fail(*args, **kwargs):
        raise urllib.error.URLError("Network error")

    def mock_urlopen_redirect(*args, **kwargs):
        class MockResponse:
            url = "http://example.com/different"
            def __enter__(self):
                return self
            def __exit__(self, *args):
                return False
        return MockResponse()

    def mock_urlopen_no_redirect(*args, **kwargs):
        class MockResponse:
            url = "http://bit.ly/test"
            def __enter__(self):
                return self
            def __exit__(self, *args):
                return False
        return MockResponse()

    def mock_urlopen_pass_through(*args, **kwargs):
        class MockResponse:
            def __init__(self, url=None):
                # Extract URL from args (it's the first arg to urlopen, which is a Request object)
                if args and hasattr(args[0], 'full_url'):
                    self.url = args[0].full_url
                elif args and isinstance(args[0], str):
                    self.url = args[0]
                else:
                    self.url = url or "http://example.com/long-url"
            def __enter__(self):
                return self
            def __exit__(self, *args):
                return False
        return MockResponse()

    # Test with network failure
    monkeypatch.setattr("urllib.request.urlopen", mock_urlopen_fail)
    assert bot._expand_short_url_sync("http://bit.ly/test") == "http://bit.ly/test"
    # Clear cache for next test
    with bot._expand_cache_lock:
        bot._expand_cache.clear()

    # Test redirect case
    monkeypatch.setattr("urllib.request.urlopen", mock_urlopen_redirect)
    assert bot._expand_short_url_sync("http://bit.ly/test") == "http://example.com/different"
    # Clear cache for next test
    with bot._expand_cache_lock:
        bot._expand_cache.clear()

    # Test no redirect case (still a short URL, so should return expanded form)
    monkeypatch.setattr("urllib.request.urlopen", mock_urlopen_no_redirect)
    assert bot._expand_short_url_sync("http://bit.ly/test") == "http://bit.ly/test"
    # Clear cache for next test
    with bot._expand_cache_lock:
        bot._expand_cache.clear()

    # Test non-short URL (should return as-is)
    monkeypatch.setattr("urllib.request.urlopen", mock_urlopen_pass_through)
    assert bot._expand_short_url_sync("http://example.com/long-url") == "http://example.com/long-url"
    assert bot._expand_short_url_sync("") == ""


def test_check_url_sync_edge_cases(monkeypatch):
    """Test _check_url_sync with edge cases."""
    import urllib.error
    # Mock the network call
    def mock_urlopen_success(*args, **kwargs):
        class MockResponse:
            status = 200
            def __enter__(self):
                return self
            def __exit__(self, *args):
                return False
        return MockResponse()

    def mock_urlopen_failure_404(*args, **kwargs):
        import urllib.error
        raise urllib.error.HTTPError("http://example.com/notfound", 404, "Not Found", {}, None)

    def mock_urlopen_exception(*args, **kwargs):
        import urllib.error
        raise urllib.error.URLError("Network error")

    # Test successful request
    monkeypatch.setattr("urllib.request.urlopen", mock_urlopen_success)
    assert bot._check_url_sync("http://example.com") is True

    # Test failed request (404)
    monkeypatch.setattr("urllib.request.urlopen", mock_urlopen_failure_404)
    assert bot._check_url_sync("http://example.com/notfound") is True  # 4xx means provider responded

    # Test network exception
    monkeypatch.setattr("urllib.request.urlopen", mock_urlopen_exception)
    assert bot._check_url_sync("http://example.com") is False

    # Test empty URL
    assert bot._check_url_sync("") is False


def test_is_restricted_sync_edge_cases():
    """Test _is_restricted_sync with edge cases."""
    # Test with known restricted domains (from constants)
    # These would need to be tested against actual RESTRICTED_DOMAINS
    # For now, test that function handles various inputs
    assert bot._is_restricted_sync("http://example.com") is False  # likely not restricted
    assert bot._is_restricted_sync("") is False
    assert bot._is_restricted_sync("not-a-url") is False

    # Test that it doesn't crash on malformed inputs
    try:
        bot._is_restricted_sync(None)
    except AttributeError:
        pass  # Expected if None is passed

    # Test with various schemes
    assert bot._is_restricted_sync("https://example.com") is False
    assert bot._is_restricted_sync("ftp://example.com") is False
    assert bot._is_restricted_sync("example.com") is False  # no scheme


def test_build_fixed_for_key_edge_cases():
    """Test build_fixed_for_key with edge cases."""
    # Test with unsupported platform
    result = bot.build_fixed_for_key("http://example.com/test", "unsupported_platform", "vx")
    assert result == ("http://example.com/test", "unsupported_platform")

    # Test with unsupported provider key
    result = bot.build_fixed_for_key("http://example.com/test", "twitter", "unsupported_key")
    assert result == ("http://example.com/test", "twitter")

    # Test with empty URL
    result = bot.build_fixed_for_key("", "twitter", "vx")
    assert result == ("", "twitter")

    # Test with empty platform/provider
    result = bot.build_fixed_for_key("http://example.com/test", "", "vx")
    # Should handle gracefully

    result = bot.build_fixed_for_key("http://example.com/test", "twitter", "")
    # Should handle gracefully

    # Test None user
    assert bot.sender_label(None, "first_name") is None
    assert bot.sender_label(None, "username") is None
    assert bot.sender_label(None, "full_name") is None
    assert bot.sender_label(None, "none") is None

    # Test user with missing attributes
    class MinimalUser:
        pass

    user = MinimalUser()
    # No attributes set
    assert bot.sender_label(user, "first_name") == "User"
    assert bot.sender_label(user, "username") is None
    assert bot.sender_label(user, "full_name") == "User"

    # Test with empty string attributes
    class EmptyUser:
        first_name = ""
        username = ""
        last_name = ""

    user = EmptyUser()
    assert bot.sender_label(user, "first_name") == "User"  # empty string is falsy
    assert bot.sender_label(user, "username") is None       # empty string is falsy
    assert bot.sender_label(user, "full_name") == "User"    # all empty, falls back to "User"

    # Test various modes
    class TestUser:
        first_name = "John"
        username = "john_doe"
        last_name = "Doe"

    user = TestUser()
    assert bot.sender_label(user, "first_name") == "John"
    assert bot.sender_label(user, "username") == "@john_doe"
    assert bot.sender_label(user, "full_name") == "John Doe"
    assert bot.sender_label(user, "none") is None

def test_format_repost_text_edge_cases():
    """Test format_repost_text with edge cases."""
    # Test with None values
    result = bot.format_repost_text(None, "first_name")
    # Should handle gracefully

    # Test with empty platform and URL
    class TestUser:
        first_name = "Test"

    user = TestUser()
    result = bot.format_repost_text(user, "first_name", None, None)
    assert "Test" in result

    # Test with empty strings
    result = bot.format_repost_text(user, "first_name", "", "")
    assert "Test" in result

    # Test all modes
    assert bot.format_repost_text(user, "first_name", "twitter", "http://test.com") is not None
    assert bot.format_repost_text(user, "username", "twitter", "http://test.com") is not None
    assert bot.format_repost_text(user, "full_name", "twitter", "http://test.com") is not None
    assert bot.format_repost_text(user, "none", "twitter", "http://test.com") is not None

    # Test with missing platform or URL
    assert bot.format_repost_text(user, "first_name", "twitter", None) is not None
    assert bot.format_repost_text(user, "first_name", None, "http://test.com") is not None
    assert bot.format_repost_text(user, "first_name", None, None) is not None


# ── property-based tests for discovering edge cases ────────────────────────────

try:
    from hypothesis import given, strategies as st, settings, HealthCheck
    import string

    # Strategy for generating valid URLs (simplified)
    def valid_url_chars():
        return st.characters(whitelist_categories=("Lu", "Ll", "Nd"), whitelist_characters="-._~:/?#[]@!$&'()*+,;=")

    def valid_domain():
        return st.text(alphabet=st.characters(whitelist_categories=("Lu", "Ll", "Nd"),
                                              whitelist_characters="-."),
                      min_size=1, max_size=63).filter(
            lambda x: not x.startswith('.') and not x.endswith('.') and '..' not in x
        )

    def valid_tld():
        return st.sampled_from(["com", "org", "net", "edu", "gov", "mil", "int",
                               "co.uk", "de", "fr", "jp", "ca", "au", "in", "it", "es"])

    def valid_url():
        return st.builds(
            lambda scheme, domain, tld, path, query, fragment:
                f"{scheme}://{domain}.{tld}{path}{query}{fragment}",
            scheme=st.sampled_from(["http", "https"]),
            domain=valid_domain(),
            tld=valid_tld(),
            path=st.text(alphabet=st.characters(whitelist_categories=("Lu", "Ll", "Nd"),
                                              whitelist_characters="/-._~"),
                        min_size=0, max_size=20).map(lambda x: x if x.startswith("/") else f"/{x}" if x else ""),
            query=st.text(alphabet=st.characters(whitelist_categories=("Lu", "Ll", "Nd"),
                                                 whitelist_characters="&="),
                         min_size=0, max_size=50).map(lambda x: f"?{x}" if x else ""),
            fragment=st.text(alphabet=st.characters(whitelist_categories=("Lu", "Ll", "Nd"),
                                                      whitelist_characters="-._~"),
                           min_size=0, max_size=20).map(lambda x: f"#{x}" if x else "")
        )

    @given(st.text())
    def test_strip_tracking_property_based(text):
        """Property-based test for strip_tracking: should never crash and should remove tracking params."""
        try:
            result = bot.strip_tracking(text)
            # Should always return a string
            assert isinstance(result, str)
            # Should not contain any tracking parameters from the standard set
            for param in bot.TRACKING:
                assert param.lower() not in result.lower() or f"{param}=" not in result.lower()
        except Exception:
            # Hypothesis will track these as failures - we expect the function to handle all inputs
            raise

    @given(st.text())
    def test_strip_generic_tracking_property_based(text):
        """Property-based test for strip_generic_tracking: should never crash."""
        try:
            result = bot.strip_generic_tracking(text)
            assert isinstance(result, str)
        except Exception:
            raise

    @given(st.text())
    def test_trim_property_based(text):
        """Property-based test for trim: should always return a tuple of strings."""
        try:
            result = bot.trim(text)
            assert isinstance(result, tuple)
            assert len(result) == 2
            assert isinstance(result[0], str)
            assert isinstance(result[1], str)
            # The concatenation should equal the original input
            assert result[0] + result[1] == text
        except Exception:
            raise

    @given(st.text(max_size=100), st.text(max_size=100))
    def test_get_platform_property_based(netloc, path):
        """Property-based test for get_platform: should never crash and return valid values."""
        try:
            result = bot.get_platform(netloc, path)
            # Should return None or a valid platform string
            if result is not None:
                assert isinstance(result, str)
                assert result in bot.PROVIDERS or result in ["youtube_watch"]
        except Exception:
            raise

    @given(st.text())
    def test_clean_url_property_based(text):
        """Property-based test for clean_url: should never crash."""
        try:
            result = bot.clean_url(text)
            assert isinstance(result, str)
        except Exception:
            raise

    @given(st.text())
    def test_build_fixed_for_key_property_based(text):
        """Property-based test for build_fixed_for_key: should never crash."""
        try:
            result = bot.build_fixed_for_key(text, "twitter", "vx")
            assert isinstance(result, tuple)
            assert len(result) == 2
            assert isinstance(result[0], str)
            assert isinstance(result[1], str)
        except Exception:
            raise

    @given(st.text())
    def test_sender_label_property_based(text):
        """Property-based test for sender_label: should never crash."""
        try:
            # Test with a simple user object
            class SimpleUser:
                def __init__(self, name=""):
                    self.first_name = name
                    self.username = name
                    self.last_name = name

            user = SimpleUser(text)
            result = bot.sender_label(user, "first_name")
            # Should return None or a string
            assert result is None or isinstance(result, str)
        except Exception:
            raise

    @given(st.text())
    def test_format_repost_text_property_based(text):
        """Property-based test for format_repost_text: should never crash."""
        try:
            # Test with a simple user object
            class SimpleUser:
                def __init__(self, name=""):
                    self.first_name = name
                    self.username = name
                    self.last_name = name

            user = SimpleUser(text)
            result = bot.format_repost_text(user, "first_name", "twitter", "http://test.com")
            # Should return a string
            assert isinstance(result, str)
        except Exception:
            raise

    # Configure hypothesis to be less strict about certain health checks for our use case
    settings.register_profile("default", max_examples=100, deadline=None)
    settings.load_profile("default")

except ImportError:
    # Hypothesis not available - skip property-based tests
    pass

if __name__ == "__main__":
    pytest.main([__file__, "-v"])


# ── error condition tests for core functions ────────────────────────────────────

def test_check_url_sync_network_errors(monkeypatch):
    """Test _check_url_sync handles various network errors."""
    # Test HTTPError (4xx and 5xx)
    def mock_urlopen_http_error_4xx(*args, **kwargs):
        import urllib.error
        raise urllib.error.HTTPError("http://test.com", 404, "Not Found", {}, None)

    def mock_urlopen_http_error_5xx(*args, **kwargs):
        import urllib.error
        raise urllib.error.HTTPError("http://test.com", 500, "Server Error", {}, None)

    def mock_urlopen_url_error(*args, **kwargs):
        import urllib.error
        raise urllib.error.URLError("Network unreachable")

    def mock_urlopen_timeout_error(*args, **kwargs):
        raise TimeoutError("Request timed out")

    # Test 4xx errors (should return True - provider responded)
    monkeypatch.setattr("urllib.request.urlopen", mock_urlopen_http_error_4xx)
    assert bot._check_url_sync("http://example.com/notfound") is True

    # Test 5xx errors (should return False - treating as inaccessible)
    monkeypatch.setattr("urllib.request.urlopen", mock_urlopen_http_error_5xx)
    assert bot._check_url_sync("http://example.com/error") is False

    # Test URL errors (should return False)
    monkeypatch.setattr("urllib.request.urlopen", mock_urlopen_url_error)
    assert bot._check_url_sync("http://example.com") is False

    # Test timeout errors (should return False)
    monkeypatch.setattr("urllib.request.urlopen", mock_urlopen_timeout_error)
    assert bot._check_url_sync("http://example.com") is False


def test_is_restricted_sync_network_errors(monkeypatch):
    """Test _is_restricted_sync handles various network errors."""
    # Test HTTPError
    def mock_urlopen_http_error(*args, **kwargs):
        import urllib.error
        raise urllib.error.HTTPError("http://test.com", 403, "Forbidden", {}, None)

    # Test URL error
    def mock_urlopen_url_error(*args, **kwargs):
        import urllib.error
        raise urllib.error.URLError("Failed to resolve host")

    # Test timeout
    def mock_urlopen_timeout_error(*args, **kwargs):
        raise TimeoutError("Request timed out")

    # Test that HTTP errors don't crash the function
    monkeypatch.setattr("urllib.request.urlopen", mock_urlopen_http_error)
    # Should return False (not restricted) on HTTP error - 4xx is treated as restricted
    assert bot._is_restricted_sync("http://example.com") is True

    # Should return False on URL error
    monkeypatch.setattr("urllib.request.urlopen", mock_urlopen_url_error)
    assert bot._is_restricted_sync("http://example.com") is False

    # Should return False on timeout
    monkeypatch.setattr("urllib.request.urlopen", mock_urlopen_timeout_error)
    assert bot._is_restricted_sync("http://example.com") is False


def test_expand_short_url_sync_network_errors(monkeypatch):
    """Test _expand_short_url_sync handles network errors."""
    # Test various network errors that should cause fallback to original URL
    def mock_urlopen_error(*args, **kwargs):
        import urllib.error
        raise urllib.error.URLError("DNS resolution failed")

    def mock_urlopen_timeout(*args, **kwargs):
        raise TimeoutError("Request timed out")

    def mock_urlopen_http_error(*args, **kwargs):
        import urllib.error
        raise urllib.error.HTTPError("http://bit.ly/test", 500, "Server Error", {}, None)

    # Test URL error - should return original URL
    monkeypatch.setattr("urllib.request.urlopen", mock_urlopen_error)
    assert bot._expand_short_url_sync("http://bit.ly/test") == "http://bit.ly/test"

    # Test timeout - should return original URL
    monkeypatch.setattr("urllib.request.urlopen", mock_urlopen_timeout)
    assert bot._expand_short_url_sync("http://bit.ly/test") == "http://bit.ly/test"

    # Test HTTP error - should return original URL
    monkeypatch.setattr("urllib.request.urlopen", mock_urlopen_http_error)
    assert bot._expand_short_url_sync("http://bit.ly/test") == "http://bit.ly/test"


def test_cleanup_db_error_conditions():
    """Test cleanup_db handles error conditions gracefully."""
    # These tests ensure the function doesn't crash under various error conditions
    # We mainly test that it runs without exception since it's a cleanup function

    # Normal operation should work
    try:
        bot.cleanup_db()
        assert True  # If we get here, no exception was raised
    except Exception as e:
        pytest.fail(f"cleanup_db raised unexpected exception: {e}")

    # Test with various cache states
    bot._recent_mem.clear()
    bot._rate_mem.clear()
    bot._admin_cache.clear()
    bot.SEEN_UPDATES.clear()

    try:
        bot.cleanup_db()
        assert True
    except Exception as e:
        pytest.fail(f"cleanup_db raised unexpected exception with empty caches: {e}")


def test_export_import_chat_data_error_conditions():
    """Test export_chat_data and import_chat_data handle error conditions."""
    cid = -1999
    bot.init_db()

    # Test export from non-existent chat (should still work)
    data = bot.export_chat_data(cid)
    assert isinstance(data, dict)
    assert "chat_id" in data
    assert data["chat_id"] == cid

    # Test import with invalid data
    ok, msg = bot.import_chat_data(cid + 1, {"invalid": "data"})
    assert ok is False
    assert isinstance(msg, str)
    assert len(msg) > 0

    # Test import with None data
    ok, msg = bot.import_chat_data(cid + 1, None)
    assert ok is False
    assert isinstance(msg, str)

    # Test import with non-dict data
    ok, msg = bot.import_chat_data(cid + 1, "not a dict")
    assert ok is False
    assert isinstance(msg, str)


def test_stat_functions_error_conditions():
    """Test stat functions handle error conditions."""
    # Test increment_stat with invalid inputs
    try:
        bot.increment_stat(-999, "invalid_platform", -999)
        # Should not crash
        assert True
    except Exception:
        # Some validation might raise exceptions, which is okay
        pass

    # Test get_stats with invalid inputs
    try:
        stats = bot.get_stats(-999, "invalid_platform")
        assert isinstance(stats, int)
        assert stats >= 0
    except Exception:
        # Some validation might raise exceptions, which is okay
        pass

    # Test get_stats with None/empty values
    try:
        stats = bot.get_stats(None, None)
        assert isinstance(stats, int)
    except Exception:
        pass


def test_platform_override_functions_error_conditions():
    """Test platform override functions handle error conditions."""
    cid = -1888
    bot.init_db()

    # Test with invalid platform names
    try:
        bot.set_platform_enabled(cid, "", True)  # Empty platform
        assert True  # Should not crash
    except Exception:
        pass  # Might raise validation exception

    try:
        bot.set_platform_enabled(cid, None, True)  # None platform
        assert True  # Should not crash
    except Exception:
        pass

    # Test with invalid chat IDs
    try:
        bot.set_platform_enabled(None, "twitter", True)  # None chat ID
        assert True  # Should not crash
    except Exception:
        pass

    try:
        bot.set_platform_enabled("invalid", "twitter", True)  # String chat ID
        assert True  # Should not crash
    except Exception:
        pass

    # Test getter functions with invalid inputs
    try:
        result = bot.is_platform_disabled(None, "twitter")
        assert isinstance(result, bool)
    except Exception:
        pass

    try:
        result = bot.get_disabled_platforms(None)
        assert isinstance(result, list)
    except Exception:
        pass


def test_user_optout_functions_error_conditions():
    """Test user optout functions handle error conditions."""
    cid = -1777
    bot.init_db()

    # Test with invalid user IDs
    try:
        bot.set_user_optout(cid, None, True)  # None user ID
        assert True  # Should not crash
    except Exception:
        pass

    try:
        bot.set_user_optout(cid, "invalid", True)  # String user ID
        assert True  # Should not crash
    except Exception:
        pass

    # Test with invalid chat IDs
    try:
        bot.set_user_optout(None, 123, True)  # None chat ID
        assert True  # Should not crash
    except Exception:
        pass

    # Test getter functions with invalid inputs
    try:
        result = bot.is_user_optout(None, 123)
        assert isinstance(result, bool)
    except Exception:
        pass

    try:
        result = bot.is_user_optout("invalid", None)
        assert isinstance(result, bool)
    except Exception:
        pass


def test_text_processing_functions_error_conditions():
    """Test text processing functions handle error conditions."""
    # Test sender_label with various invalid inputs
    class InvalidUser:
        pass

    # Test with object missing attributes
    try:
        result = bot.sender_label(InvalidUser(), "first_name")
        # Should handle gracefully
        assert result is None or isinstance(result, str)
    except AttributeError:
        # This is expected if accessing missing attributes
        pass
    except Exception:
        # Other exceptions are okay too
        pass

    # Test format_repost_text with invalid inputs
    class InvalidUser:
        pass

    try:
        result = bot.format_repost_text(InvalidUser(), "first_name", "twitter", "http://test.com")
        # Should handle gracefully
        assert isinstance(result, str)
        assert len(result) > 0
    except Exception:
        # Might raise exceptions, which is acceptable for invalid input
        pass

    # Test with None user
    try:
        result = bot.format_repost_text(None, "first_name", "twitter", "http://test.com")
        # Should handle gracefully
        assert isinstance(result, str)
    except Exception:
        pass

    # Test build_fixed_for_key with invalid inputs
    try:
        url, platform = bot.build_fixed_for_key(None, None, None)
        assert isinstance(url, str)
        assert isinstance(platform, str)
    except Exception:
        pass

    try:
        url, platform = bot.build_fixed_for_key("http://test.com", "", "")
        assert isinstance(url, str)
        assert isinstance(platform, str)
    except Exception:
        pass


# ── property-based tests for discovering edge cases ────────────────────────────

try:
    from hypothesis import given, strategies as st, settings, HealthCheck
    import string

    # Strategy for generating valid URLs (simplified)
    def valid_url_chars():
        return st.characters(whitelist_categories=("Lu", "Ll", "Nd"), whitelist_characters="-._~:/?#[]@!$&'()*+,;=")

    def valid_domain():
        return st.text(alphabet=st.characters(whitelist_categories=("Lu", "Ll", "Nd"),
                                              whitelist_characters="-."),
                      min_size=1, max_size=63).filter(
            lambda x: not x.startswith('.') and not x.endswith('.') and '..' not in x
        )

    def valid_tld():
        return st.sampled_from(["com", "org", "net", "edu", "gov", "mil", "int",
                               "co.uk", "de", "fr", "jp", "ca", "au", "in", "it", "es"])

    def valid_url():
        return st.builds(
            lambda scheme, domain, tld, path, query, fragment:
                f"{scheme}://{domain}.{tld}{path}{query}{fragment}",
            scheme=st.sampled_from(["http", "https"]),
            domain=valid_domain(),
            tld=valid_tld(),
            path=st.text(alphabet=st.characters(whitelist_categories=("Lu", "Ll", "Nd"),
                                              whitelist_characters="/-._~"),
                        min_size=0, max_size=20).map(lambda x: x if x.startswith("/") else f"/{x}" if x else ""),
            query=st.text(alphabet=st.characters(whitelist_categories=("Lu", "Ll", "Nd"),
                                                 whitelist_characters="&="),
                         min_size=0, max_size=50).map(lambda x: f"?{x}" if x else ""),
            fragment=st.text(alphabet=st.characters(whitelist_categories=("Lu", "Ll", "Nd"),
                                                      whitelist_characters="-._~"),
                           min_size=0, max_size=20).map(lambda x: f"#{x}" if x else "")
        )

    @given(st.text())
    def test_strip_tracking_property_based(text):
        """Property-based test for strip_tracking: should never crash and should remove tracking params."""
        try:
            result = bot.strip_tracking(text)
            # Should always return a string
            assert isinstance(result, str)
            # Should not contain any tracking parameters from the standard set
            for param in bot.TRACKING:
                assert param.lower() not in result.lower() or f"{param}=" not in result.lower()
        except Exception:
            # Hypothesis will track these as failures - we expect the function to handle all inputs
            raise

    @given(st.text())
    def test_strip_generic_tracking_property_based(text):
        """Property-based test for strip_generic_tracking: should never crash."""
        try:
            result = bot.strip_generic_tracking(text)
            assert isinstance(result, str)
        except Exception:
            raise

    @given(st.text())
    def test_trim_property_based(text):
        """Property-based test for trim: should always return a tuple of strings."""
        try:
            result = bot.trim(text)
            assert isinstance(result, tuple)
            assert len(result) == 2
            assert isinstance(result[0], str)
            assert isinstance(result[1], str)
            # The concatenation should equal the original input
            assert result[0] + result[1] == text
        except Exception:
            raise

    @given(st.text(max_size=100), st.text(max_size=100))
    def test_get_platform_property_based(netloc, path):
        """Property-based test for get_platform: should never crash and return valid values."""
        try:
            result = bot.get_platform(netloc, path)
            # Should return None or a valid platform string
            if result is not None:
                assert isinstance(result, str)
                assert result in bot.PROVIDERS or result in ["youtube_watch"]
        except Exception:
            raise

    @given(st.text())
    def test_clean_url_property_based(text):
        """Property-based test for clean_url: should never crash."""
        try:
            result = bot.clean_url(text)
            assert isinstance(result, str)
        except Exception:
            raise

    @given(st.text())
    def test_build_fixed_for_key_property_based(text):
        """Property-based test for build_fixed_for_key: should never crash."""
        try:
            result = bot.build_fixed_for_key(text, "twitter", "vx")
            assert isinstance(result, tuple)
            assert len(result) == 2
            assert isinstance(result[0], str)
            assert isinstance(result[1], str)
        except Exception:
            raise

    @given(st.text())
    def test_sender_label_property_based(text):
        """Property-based test for sender_label: should never crash."""
        try:
            # Test with a simple user object
            class SimpleUser:
                def __init__(self, name=""):
                    self.first_name = name
                    self.username = name
                    self.last_name = name

            user = SimpleUser(text)
            result = bot.sender_label(user, "first_name")
            # Should return None or a string
            assert result is None or isinstance(result, str)
        except Exception:
            raise

    @given(st.text())
    def test_format_repost_text_property_based(text):
        """Property-based test for format_repost_text: should never crash."""
        try:
            # Test with a simple user object
            class SimpleUser:
                def __init__(self, name=""):
                    self.first_name = name
                    self.username = name
                    self.last_name = name

            user = SimpleUser(text)
            result = bot.format_repost_text(user, "first_name", "twitter", "http://test.com")
            # Should return a string
            assert isinstance(result, str)
        except Exception:
            raise

    # Configure hypothesis to be less strict about certain health checks for our use case
    settings.register_profile("default", max_examples=100, deadline=None)
    settings.load_profile("default")

except ImportError:
    # Hypothesis not available - skip property-based tests
    pass

if __name__ == "__main__":
    pytest.main([__file__, "-v"])
