"""
Provider configurations and related functions for KkInstafix.
"""

from typing import Dict, Any, Optional, List

# Platform emojis for display
PLATFORM_EMOJI = {
    "youtube": "▶️",
    "instagram": "📷",
    "twitter": "🐦",
    "tiktok": "🎵",
    "reddit": "👽",
    "facebook": "📘",
    "threads": "🧵",
    "bluesky": "🔵",
    "pixiv": "🎨",
    "tumblr": "📝",
    "bilibili": "📺",
    "snapchat": "👻",
    "spotify": "🎧",
    "twitch": "🎮",
    "ifunny": "😂",
    "furaffinity": "🐾",
    "deviantart": "🖌",
    "dribbble": "🏀",
    "kick": "🟢",
    "weibo": "🔴",
    "xiaohongshu": "📕",
    "linkedin": "💼",
    "pinterest": "📌",
    "furtrack": "🐾",
}

# Provider configurations. See cloudflare/PROVIDER_REVIEW.md for refresh evidence.
PROVIDER_REVISION = "2026-12-29"
# Append new keys to keep old Python callback indices stable. The Worker
# tries worker_priority after the default, then the remaining options.
PROVIDERS = {'youtube': {'default': 'native', 'domains': ['youtube.com', 'youtu.be', 'koutu.be'],
                         'options': {'native': 'www.youtube.com', 'koutube': 'koutube.com'}},
 'instagram': {'default': 'embeds',
               'domains': ['instagram.com', 'kkclip.com', 'kkinstagram.com', 'instagram7.com',
                           'eeinstagram.com', 'vxinstagram.com', 'fkinstagram.com'],
               'worker_priority': ['fx', 'mbed', 'igfix', 'zz'],
               'options': {'embeds': 'ig.embeds.now',
                           'uu': 'uuinstagram.com',
                           'to': 'toinstagram.com',
                           'zz': 'zzinstagram.com',
                           'fx': 'fxinstagram.com',
                           'ins': 'ins.so',
                           'mbed': 'mbedfx.app',
                           'igfix': 'instagramfix.com'},
               'path_prefixes': {'mbed': '/ig'},
               'retired_options': {'vx': 'fxig.seria.moe'}},
 'twitter': {'default': 'vx',
             'domains': ['twitter.com', 'x.com'],
             'worker_priority': ['fx', 'embeds'],
             'options': {'vx': 'vxtwitter.com',
                         'fx': 'fxtwitter.com',
                         'fixvx': 'fixvx.com',
                         'fixupx': 'fixupx.com',
                         'ez': 'xeezz.com',
                         'twittpr': 'twittpr.com',
                         'xcancel': 'xcancel.com',
                         'embeds': 'x.embeds.now'},
             'noauth_embed': {'xcancel': 'vx'}},
 'tiktok': {'default': 'tnk',
            'domains': ['tiktok.com'],
            'browser_provider': 'ez',
            'browser_short_hosts': {'vm.tiktok.com': 'vm.tiktokez.com',
                                    'vt.tiktok.com': 'vt.tiktokez.com'},
            'worker_priority': ['kk', 'fix', 'embeds'],
            'options': {'tnk': 'tnktok.com',
                        'ez': 'tiktokez.com',
                        'kk': 'kktiktok.com',
                        'fix': 'fixtiktok.com',
                        'embeds': 'tt.embeds.now'}},
 'reddit': {'default': 'vx',
            'domains': ['reddit.com'],
            'worker_priority': ['embeds', 'ez'],
            'options': {'vx': 'vxreddit.com',
                        'rx': 'rxddit.com',
                        'rxy': 'rxyddit.com',
                        'ez': 'redditez.com',
                        'redlib': 'redlib.org',
                        'embeds': 'r.embeds.now'},
            'noauth_embed': {'redlib': 'vx'}},
 'facebook': {'default': 'bed',
              'domains': ['facebook.com', 'fb.com', 'fb.watch'],
              'options': {'bed': 'facebed.seria.moe',
                          'cot': 'facecot.com',
                          'embeds': 'fb.embeds.now',
                          'mbed': 'mbedfx.app'},
              'path_prefixes': {'mbed': '/fb'}},
 'threads': {'default': 'fix',
             'domains': ['threads.net', 'threads.com'],
             'worker_priority': ['fz', 'embeds'],
             'options': {'fix': 'fixthreads.seria.moe',
                         'vx': 'vxthreads.net',
                         'fz': 'fzthreads.com',
                         'embeds': 'th.embeds.now'}},
 'bluesky': {'default': 'bskx',
             'domains': ['bsky.app'],
             'worker_priority': ['bskye', 'embeds'],
             'options': {'bskx': 'bskx.app',
                         'bsyy': 'bsyy.app',
                         'bskye': 'bskye.app',
                         'xbsky': 'xbsky.app',
                         'fx': 'fxbsky.app',
                         'vx': 'vxbsky.app',
                         'boobsky': 'boobsky.app',
                         'embeds': 'bs.embeds.now'}},
 'piviv': {'default': 'ph',
           'domains': ['pixiv.net'],
           'options': {'ph': 'phixiv.net', 'pp': 'ppxiv.net'}},
 'tumblr': {'default': 'tp',
            'domains': ['tumblr.com'],
            'options': {'tp': 'tpmblr.com', 'txt': 'txtumblr.com'}},
 'bilibili': {'default': 'vx',
              'domains': ['bilibili.com', 'b23.tv'],
              'options': {'vx': 'vxbilibili.com',
                          'fx': 'fxbilibili.seria.moe',
                          'ez': 'bilibiliez.com'}},
 'snapchat': {'default': 'ez', 'domains': ['snapchat.com'], 'options': {'ez': 'snapchatez.com'}},
 'spotify': {'default': 'fx', 'domains': ['open.spotify.com'], 'options': {'fx': 'fxspotify.com', 'embeds': 'sp.embeds.now'}},
 'twitch': {'default': 'fx',
            'domains': ['twitch.tv', 'clips.twitch.tv'],
            'options': {'fx': 'fxtwitch.seria.moe'}},
 'ifunny': {'default': 'ez', 'domains': ['ifunny.co'], 'options': {'ez': 'ifunnyez.co'}},
 'furaffinity': {'default': 'xfa',
                 'domains': ['furaffinity.net'],
                 'options': {'xfa': 'xfuraffinity.net', 'fxr': 'fxraffinity.net'}},
 'deviantart': {'default': 'fix',
                'domains': ['deviantart.com'],
                'options': {'fix': 'fixdeviantart.com', 'fx': 'fxdeviantart.com'}},
 'dribbble': {'default': 'tv', 'domains': ['dribbble.com'], 'options': {'tv': 'dribbbletv.com'}},
 'kick': {'default': 'cl', 'domains': ['kick.com'], 'options': {'cl': 'clkick.com'}},
 'weibo': {'default': 'ez', 'domains': ['weibo.com', 'weibo.cn'], 'options': {'ez': 'weiboez.com'}},
 'xiaohongshu': {'default': 'xky',
                 'domains': ['xhslink.com'],
                 'options': {'xky': 'xhslink.xky.us'}},
 'furtrack': {'default': 'fix', 'domains': ['furtrack.com'], 'options': {'fix': 'furtrack.owo.lgbt'}},
 'pinterest': {'default': 'ez', 'domains': ['pinterest.com'], 'options': {'ez': 'pinterestez.com'}}}


def get_provider_domain(platform: str, provider_key: str) -> Optional[str]:
    """
    Get the domain for a specific platform and provider key.

    Args:
        platform: The platform name (e.g., 'twitter', 'tiktok')
        provider_key: The provider key (e.g., 'ez', 'vx')

    Returns:
        The provider domain string or None if not found
    """
    if platform in PROVIDERS and provider_key in PROVIDERS[platform]["options"]:
        return PROVIDERS[platform]["options"][provider_key]
    return None


def get_default_provider(platform: str) -> Optional[str]:
    """
    Get the default provider key for a platform.

    Args:
        platform: The platform name

    Returns:
        The default provider key or None if platform not found
    """
    if platform in PROVIDERS:
        return PROVIDERS[platform]["default"]
    return None


def is_valid_provider(platform: str, provider_key: str) -> bool:
    """
    Check if a provider key is valid for a given platform.

    Args:
        platform: The platform name
        provider_key: The provider key to check

    Returns:
        True if valid, False otherwise
    """
    return (
        platform in PROVIDERS
        and provider_key in PROVIDERS[platform]["options"]
    )


def get_provider_options(platform: str) -> Dict[str, str]:
    """
    Get all provider options for a platform.

    Args:
        platform: The platform name

    Returns:
        Dictionary mapping provider keys to domains
    """
    if platform in PROVIDERS:
        return PROVIDERS[platform]["options"].copy()
    return {}


def get_provider_domains(platform: str) -> Dict[str, str]:
    """
    Get all provider domains for a platform (alias for get_provider_options).

    Args:
        platform: The platform name

    Returns:
        Dictionary mapping provider keys to domains
    """
    return get_provider_options(platform)


def get_platforms() -> List[str]:
    """
    Get list of all supported platforms.

    Returns:
        List of platform names
    """
    return list(PROVIDERS.keys())


def get_platform_domains(platform: str) -> List[str]:
    """
    Get list of domains associated with a platform.

    Args:
        platform: The platform name

    Returns:
        List of domain strings
    """
    if platform in PROVIDERS:
        return PROVIDERS[platform]["domains"].copy()
    return []


def get_noauth_embed_map(platform: str) -> Dict[str, str]:
    """
    Get the noauth_embed mapping for a platform.

    Args:
        platform: The platform name

    Returns:
        Dictionary mapping provider keys to embed domains for no-auth previews
    """
    if platform in PROVIDERS:
        return PROVIDERS[platform].get("noauth_embed", {}).copy()
    return {}
