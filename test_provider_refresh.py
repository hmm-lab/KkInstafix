"""Provider catalogue consistency and semantic health checks."""
import importlib.util
from pathlib import Path
from urllib.parse import urlparse
import providers

spec=importlib.util.spec_from_file_location('provider_checker',Path(__file__).parent/'tools/check_providers.py')
checker=importlib.util.module_from_spec(spec)
spec.loader.exec_module(checker)

def test_provider_catalogue_has_current_supported_domains():
    p=providers.PROVIDERS
    assert p['instagram']['default']=='embeds'
    assert p['tiktok']['options']['ez']=='tiktokez.com'
    assert p['twitter']['options']['ez']=='xeezz.com'
    assert p['facebook']['options']['bed']=='facebed.seria.moe'
    assert p['threads']['options']['fix']=='fixthreads.seria.moe'
    assert p['pinterest']['options']['ez']=='pinterestez.com'
    assert 'linkedin' not in p
    assert not {'ez', 'kkclip', 'kk', 'ee', 'revived', 'vx'} & p['instagram']['options'].keys()

def test_error_card_and_login_are_not_healthy_embeds():
    assert not checker.has_usable_embed('<meta property="og:title" content="Log in or sign up"><meta property="og:image" content="logo.png">')
    assert not checker.has_usable_embed('<meta property="og:title" content="Oops, something went wrong"><meta property="og:image" content="error.png">')
    assert not checker.has_usable_embed('<meta property="og:title" content="fix instagram embeds"><meta property="og:description" content="Post not found">')
    assert not checker.has_usable_embed('<meta property="og:title" content="embeds.now"><meta property="og:description" content="Sorry, this link couldn’t be loaded.">')
    assert not checker.has_usable_embed('<meta property="og:title" content="embeds.now"><meta property="og:description" content="This doesn&#39;t exist anymore, is private, or isn&#39;t available in every region.">')
    assert not checker.has_usable_embed('<meta property="og:title" content="Facebook post"><meta property="og:description" content="Open this public post on Facebook."><meta property="og:image" content="placeholder.png">')
    assert not checker.has_usable_embed('<meta property="og:title" content="Instagramfix"><meta property="og:description" content="Sorry, this post couldn&#39;t be loaded.">')
    assert not checker.has_usable_embed('<meta property="og:title" content="Couldn’t load this Facebook post"><meta property="og:image" content="placeholder.png">')
    assert not checker.has_usable_embed('<html>og: error string only</html>')

def test_text_only_posts_and_direct_media_are_valid_embeds():
    assert checker.has_usable_embed('<meta property="og:title" content="jack"><meta property="og:description" content="just setting up my twttr">')
    assert checker.has_usable_embed('', 'video/mp4')


def test_video_checks_use_the_requested_public_reel_and_skip_thumbnail_only_cards():
    reel = "https://instagram.com/author/reels/DgKDChjK7IP/?img_index=2&igsh=secret"
    jobs = list(checker.build_check_urls("instagram", reel))
    assert any(job[3] == "https://fxinstagram.com/author/reels/DgKDChjK7IP/?img_index=2" for job in jobs)
    assert all(checker.expects_video(job[0], job[3]) for job in jobs)
    assert not checker.has_usable_embed('', 'image/jpeg', require_video=True)
    assert not checker.has_usable_embed(
        '<meta property="og:title" content="Reel"><meta property="og:image" content="thumb.jpg">',
        require_video=True,
    )
    assert checker.has_usable_embed(
        '<meta property="og:video:secure_url" content="https://cdn.example/clip.mp4">',
        require_video=True,
    )


def test_instagram_dlrf_share_token_removed_from_original_and_provider_links():
    from bot import clean_url, apply_provider
    for host in ("www.instagram.com", "eeinstagram.com"):
        raw = f"https://{host}/reel/example/?dlrf=secret&psln=secret&img_index=2"
        assert clean_url(raw) == f"https://{host}/reel/example/?img_index=2"
    assert apply_provider("https://instagram.com/reel/example/?dlrf=secret", "instagram", "embeds") == "https://ig.embeds.now/reel/example/"


def test_mbedfx_routes_preserve_functional_parameters_and_do_not_repeat_prefixes():
    from bot import apply_provider, clean_url

    instagram = "https://mbedfx.app/ig/reel/abc/?img_index=2#frame"
    facebook = "https://mbedfx.app/fb/watch/?v=123#frame"
    assert apply_provider("https://instagram.com/reel/abc/?img_index=2#frame", "instagram", "mbed") == instagram
    assert apply_provider("https://facebook.com/watch/?v=123#frame", "facebook", "mbed") == facebook
    assert clean_url(instagram.replace("#frame", "&new_token=secret#frame")) == instagram
    assert clean_url(facebook.replace("#frame", "&fbclid=secret#frame")) == facebook
    assert apply_provider(instagram, "instagram", "mbed") == instagram
    assert apply_provider(facebook, "facebook", "embeds") == "https://fb.embeds.now/watch/?v=123#frame"
    assert clean_url("https://mbedfx.app/reel/abc/?new_token=needed") == "https://mbedfx.app/reel/abc/?new_token=needed"


def test_facebook_checker_uses_all_four_providers_and_recognises_video_links():
    for path in ("/reel/123/", "/share/r/abc/", "/share/v/abc/", "/watch/?v=123", "/nasa/videos/123/"):
        jobs = list(checker.build_check_urls("facebook", "https://facebook.com" + path))
        assert {job[2] for job in jobs} == {"facebed.seria.moe", "facecot.com", "fb.embeds.now", "mbedfx.app"}
        assert all(checker.expects_video(job[0], job[3]) for job in jobs)
    assert not checker.expects_video("facebook", "https://mbedfx.app/fb/watch/")
    assert not checker.expects_video("facebook", "https://mbedfx.app/fb/photo/?fbid=123")


def test_instagram_dynamic_tokens_removed_but_functional_queries_kept():
    from bot import clean_url, apply_provider
    for host in ("www.instagram.com", "eeinstagram.com"):
        raw = f"https://{host}/reel/example/?xtok=secret&vrfl=secret&unknown_share_token=secret&img_index=2"
        assert clean_url(raw) == f"https://{host}/reel/example/?img_index=2"
        assert apply_provider(raw, "instagram", "embeds") == "https://ig.embeds.now/reel/example/?img_index=2"
    assert clean_url("https://example.com/reel/a?xtok=needed") == "https://example.com/reel/a?xtok=needed"


def test_gist_review_additions_keep_native_youtube_and_verified_bluesky_options():
    p = providers.PROVIDERS
    assert p["youtube"]["default"] == "native"
    assert p["youtube"]["options"]["koutube"] == "koutube.com"
    assert p["bluesky"]["options"]["boobsky"] == "boobsky.app"
    assert p["bluesky"]["options"]["vx"] == "vxbsky.app"
    assert p["instagram"]["default"] == "embeds"


def test_kyrela_instagram_candidates_and_username_paths():
    from bot import clean_url, apply_provider, INSTAGRAM_CONTENT_RE
    for key, host in [("to", "toinstagram.com"), ("embeds", "ig.embeds.now"), ("fx", "fxinstagram.com"), ("ins", "ins.so")]:
        assert providers.PROVIDERS["instagram"]["options"][key] == host
        raw = "https://instagram.com/author/reel/abc/?new_token=secret&img_index=2"
        assert clean_url(raw) == "https://instagram.com/author/reel/abc/?img_index=2"
        assert apply_provider(raw, "instagram", key) == f"https://{host}/author/reel/abc/?img_index=2"
        assert INSTAGRAM_CONTENT_RE.match("/author/reel/abc/")


def test_shared_tracking_rules_cover_supported_platforms_and_keep_functional_parameters():
    from bot import clean_url, apply_provider
    assert clean_url("https://youtube.com/watch?v=abc&t=30&list=PL1&gclid=secret&utm_new=secret&ab_channel=secret") == "https://youtube.com/watch?v=abc&t=30&list=PL1"
    assert apply_provider("https://twitter.com/a/status/1?gclid=secret&utm_new=secret", "twitter", "vx") == "https://vxtwitter.com/a/status/1"
    assert clean_url("https://example.com/a?keep=needed&utm_future=secret") == "https://example.com/a?keep=needed"


def test_provider_hosts_use_original_platform_specific_cleanup_rules():
    from bot import clean_url, apply_provider
    assert clean_url("https://pinterestez.com/pin/1?rs=secret&amp=secret&keep=needed") == "https://pinterestez.com/pin/1?keep=needed"
    assert apply_provider("https://pinterest.com/pin/1?rs=secret&amp=secret&keep=needed", "pinterest", "ez") == "https://pinterestez.com/pin/1?keep=needed"


def test_furtrack_verified_photo_paths_and_profiles():
    from bot import get_platform, apply_provider
    assert get_platform("www.furtrack.com", "/p/826598") == "furtrack"
    assert get_platform("furtrack.com", "/user/Aero") is None
    assert apply_provider("https://furtrack.com/p/826598?utm_source=secret", "furtrack", "fix") == "https://furtrack.owo.lgbt/p/826598"


def test_tiktok_click_opens_the_proxy_with_a_separate_preview():
    import asyncio
    from unittest.mock import AsyncMock, patch
    from bot import build_fixed_for_key, fix_url, clean_url

    raw = "https://www.tiktok.com/@u/video/123?_t=secret"
    browser = "https://tiktokez.com/@u/video/123"
    preview = "https://tnktok.com/@u/video/123"
    assert build_fixed_for_key(raw, "tiktok", "tnk") == (browser, preview)
    assert clean_url(raw) == "https://www.tiktok.com/@u/video/123"
    with patch("bot.is_platform_disabled", return_value=False), patch("bot.get_choice", return_value="tnk"):
        assert asyncio.run(fix_url(raw, 1, {"provider_fallback": 0})) == (browser, "tiktok", raw, preview)
        short = "https://vm.tiktok.com/code/?_t=secret"
        with patch("bot.expand_short_url", AsyncMock(return_value=short)):
            result = asyncio.run(fix_url(short, 1, {"provider_fallback": 0}))
        assert result[0] == result[3] == "https://vm.tiktokez.com/code/"


def test_december_backups_use_real_post_routes_and_keep_manual_choices():
    from bot import apply_provider

    for platform, key, host in [
        ("reddit", "embeds", "r.embeds.now"),
        ("twitter", "embeds", "x.embeds.now"),
        ("threads", "fz", "fzthreads.com"),
        ("threads", "embeds", "th.embeds.now"),
        ("spotify", "embeds", "sp.embeds.now"),
        ("tiktok", "embeds", "tt.embeds.now"),
        ("bluesky", "embeds", "bs.embeds.now"),
    ]:
        raw = checker.bot.SAMPLE_URLS[platform]
        assert apply_provider(raw + "?utm_source=secret", platform, key) == (
            "https://" + host + urlparse(raw).path
        )
    # Existing Telegram keyboards in the Python bot encode indices.
    assert list(providers.PROVIDERS["instagram"]["options"])[:3] == ["embeds", "uu", "to"]
    assert list(providers.PROVIDERS["reddit"]["options"])[:3] == ["vx", "rx", "rxy"]
    assert providers.PROVIDERS["reddit"]["noauth_embed"]["redlib"] == "vx"
    assert providers.PROVIDERS["tiktok"]["browser_provider"] == "ez"


def test_checker_rejects_embedez_error_cards_and_only_requires_video_on_known_reddit_sample():
    error = ('<meta property="og:title" content="Couldn&#x27;t load this post | EmbedEZ">'
             '<meta property="og:image" content="thumbnail.png">')
    assert not checker.has_usable_embed(error)
    for platform, _, _, url, _ in checker.build_check_urls("reddit"):
        assert checker.expects_video(platform, url)
    assert not checker.expects_video("reddit", "https://r.embeds.now/r/pics/comments/92dd8/")
