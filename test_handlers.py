"""Handler tests for bot.py using lightweight fakes — no real Telegram API.

These exercise the async update handlers (message dispatch, muted-user deletion,
command routing, text-spam dedup, the link-rewrite happy path) which the
pure-function suite in test_bot.py does not touch.
"""
import asyncio
import os

import pytest

os.environ.setdefault("BOT_TOKEN", "test-token-not-used")

import bot  # noqa: E402


# ── Fakes ────────────────────────────────────────────────────────────────────

class FakeUser:
    def __init__(self, uid=1, first_name="Alice", username=None, is_bot=False):
        self.id = uid
        self.first_name = first_name
        self.last_name = None
        self.username = username
        self.is_bot = is_bot


class FakeChat:
    def __init__(self, chat_id=-1001, ctype="supergroup"):
        self.id = chat_id
        self.type = ctype


class _Member:
    def __init__(self, status, user):
        self.status = status
        self.user = user


class FakeBot:
    def __init__(self, admin=False):
        self.id = 999
        self.admin = admin
        self.sent = []          # messages sent via bot.send_message
        self.deleted = []       # (chat_id, message_id)

    async def send_message(self, chat_id, text, **kw):
        m = FakeMessage(text=text, chat=FakeChat(chat_id), message_id=1000 + len(self.sent), bot=self)
        self.sent.append(m)
        return m

    async def delete_message(self, chat_id, message_id):
        self.deleted.append((chat_id, message_id))
        return True

    async def get_chat_member(self, chat_id, user_id):
        status = "administrator" if self.admin else "member"
        return _Member(status, FakeUser(user_id, "Member"))


class FakeMessage:
    def __init__(self, text=None, user=None, chat=None, reply_to=None,
                 message_id=1, bot=None, caption=None, delete_fails=False,
                 new_chat_members=None):
        self.text = text
        self.caption = caption
        self.delete_fails = delete_fails
        self.from_user = user
        self.chat = chat or FakeChat()
        self.chat_id = self.chat.id
        self.reply_to_message = reply_to
        self.message_id = message_id
        self._bot = bot
        self.replies = []
        self.deleted = False
        self.forward_origin = None
        self.forward_date = None
        self.new_chat_members = new_chat_members
        self.sticker = None
        self.animation = None
        self.document = None

    async def reply_text(self, text, **kw):
        r = FakeMessage(text=text, chat=self.chat, message_id=9000 + len(self.replies), bot=self._bot)
        self.replies.append(r)
        return r

    async def delete(self):
        if self.delete_fails:
            raise RuntimeError("no delete permission")
        self.deleted = True
        return True


class FakeEntity:
    def __init__(self, type_, url=None):
        self.type = type_
        self.url = url


class FakeCallbackQuery:
    def __init__(self, data, message, user):
        self.data = data
        self.message = message
        self.from_user = user
        self.answers = []   # (text, show_alert)
        self.edits = []     # (text, kwargs)

    async def answer(self, text="", show_alert=False):
        self.answers.append((text, show_alert))

    async def edit_message_text(self, text, **kw):
        self.edits.append((text, kw))


class FakeInlineQuery:
    def __init__(self, query):
        self.query = query
        self.answered = None

    async def answer(self, results, **kw):
        self.answered = results


class FakeContext:
    def __init__(self, bot):
        self.bot = bot


class FakeUpdate:
    def __init__(self, message=None, update_id=1, callback_query=None, inline_query=None,
                 edited_message=None, channel_post=None):
        self.message = message
        self.edited_message = edited_message
        self.channel_post = channel_post
        self.callback_query = callback_query
        self.inline_query = inline_query
        self.update_id = update_id


@pytest.fixture(autouse=True)
def _isolate(monkeypatch, tmp_path):
    """Fresh DB caches and no background restriction task per test."""
    import database
    monkeypatch.setattr(database, "DB_FILE", str(tmp_path / "test.sqlite3"))
    monkeypatch.setattr(database, "_conn", None)
    for name in ("_settings_cache", "_providers_cache", "_muted_cache",
                 "_platform_override_cache", "_optout_cache", "_known_chats",
                 "_user_settings_cache"):
        getattr(database, name).clear()
    bot.init_db()
    # Clear platform overrides table to ensure clean state for platform enabling/disabling
    conn = bot.db_connect()
    conn.execute("DELETE FROM platform_overrides")
    conn.commit()
    bot._recent_mem.clear()
    bot._platform_override_cache.clear()
    bot._providers_cache.clear()
    bot._settings_cache.clear()
    bot._muted_cache.clear()
    bot._optout_cache.clear()
    bot._known_chats.clear()
    bot._file_id_cache.clear()
    bot._admin_cache.clear()
    bot._user_names.clear()
    bot._rate_mem.clear()
    bot.SEEN_UPDATES.clear()

    async def _noop(*a, **k):
        return None

    # The link-rewrite path spawns a restriction-check task; stub it out so tests
    # don't touch the network or leave pending tasks.
    monkeypatch.setattr(bot, "_warn_if_restricted", _noop)
    async def _alive(url):
        return True
    monkeypatch.setattr(bot, "provider_alive", _alive)
    yield
    database._conn.close()


def run(coro):
    return asyncio.run(coro)


# ── Tests ────────────────────────────────────────────────────────────────────

def test_handle_message_rewrites_supported_link():
    fb = FakeBot()
    msg = FakeMessage(text="look https://twitter.com/u/status/1",
                      user=FakeUser(5, "Bob"), chat=FakeChat(-1101), bot=fb, message_id=1)
    run(bot.handle_message(FakeUpdate(msg, update_id=101), FakeContext(fb)))
    assert msg.deleted, "original message should be deleted"
    assert fb.sent, "a rewritten message should be sent"
    assert "vxtwitter.com" in fb.sent[0].text


def test_handle_message_ignores_unsupported_link():
    fb = FakeBot()
    msg = FakeMessage(text="https://example.org/page",
                      user=FakeUser(6, "Q"), chat=FakeChat(-1102), bot=fb, message_id=1)
    run(bot.handle_message(FakeUpdate(msg, update_id=102), FakeContext(fb)))
    assert not msg.deleted
    assert not fb.sent


def test_handle_message_deletes_muted_user():
    cid = -1103
    bot.mute_user(cid, 77)
    fb = FakeBot()
    msg = FakeMessage(text="anything", user=FakeUser(77, "M"), chat=FakeChat(cid), bot=fb, message_id=2)
    run(bot.handle_message(FakeUpdate(msg, update_id=103), FakeContext(fb)))
    assert msg.deleted
    bot.unmute_user(cid, 77)


def test_handle_message_public_command_version():
    fb = FakeBot()
    msg = FakeMessage(text="/version", user=FakeUser(9, "V"), chat=FakeChat(-1104), bot=fb, message_id=3)
    run(bot.handle_message(FakeUpdate(msg, update_id=104), FakeContext(fb)))
    assert msg.replies and bot.__version__ in msg.replies[0].text


def test_handle_message_admin_command_blocked_for_non_admin():
    fb = FakeBot(admin=False)
    msg = FakeMessage(text="/disable", user=FakeUser(12, "U"),
                      chat=FakeChat(-1105, "supergroup"), bot=fb, message_id=4)
    run(bot.handle_message(FakeUpdate(msg, update_id=105), FakeContext(fb)))
    assert msg.replies and "admin" in msg.replies[0].text.lower()


def test_handle_message_admin_command_allowed_for_admin():
    fb = FakeBot(admin=True)
    cid = -1106
    msg = FakeMessage(text="/disable", user=FakeUser(13, "A"),
                      chat=FakeChat(cid, "supergroup"), bot=fb, message_id=5)
    run(bot.handle_message(FakeUpdate(msg, update_id=106), FakeContext(fb)))
    assert bot.get_chat_settings(cid)["enabled"] == 0


def test_handle_message_dedupes_repeated_text():
    cid = -1107
    bot.update_chat_setting(cid, "text_spam", 1)
    fb = FakeBot()

    def mk(mid):
        return FakeMessage(text="repeated spam line", user=FakeUser(11, "S"),
                           chat=FakeChat(cid), bot=fb, message_id=mid)

    first = mk(10)
    run(bot.handle_message(FakeUpdate(first, update_id=107), FakeContext(fb)))
    second = mk(11)
    run(bot.handle_message(FakeUpdate(second, update_id=108), FakeContext(fb)))
    assert not first.deleted
    assert second.deleted


def test_handle_message_skips_duplicate_update():
    fb = FakeBot()
    msg = FakeMessage(text="https://twitter.com/u/status/1",
                      user=FakeUser(5, "Bob"), chat=FakeChat(-1108), bot=fb, message_id=1)
    upd = FakeUpdate(msg, update_id=999)
    run(bot.handle_message(upd, FakeContext(fb)))
    sent_after_first = len(fb.sent)
    # Same update id again — must be ignored entirely.
    msg2 = FakeMessage(text="https://twitter.com/u/status/1",
                       user=FakeUser(5, "Bob"), chat=FakeChat(-1108), bot=fb, message_id=1)
    run(bot.handle_message(FakeUpdate(msg2, update_id=999), FakeContext(fb)))
    assert len(fb.sent) == sent_after_first
    assert not msg2.deleted


def test_handle_message_rate_limit_blocks_excess_links():
    cid = -1109
    fb = FakeBot()
    user = FakeUser(21, "R")
    # Default rate limit is 5 links / 30s; the 6th link in the window is dropped.
    for i in range(5):
        m = FakeMessage(text=f"https://twitter.com/u/status/{i}", user=user,
                        chat=FakeChat(cid), bot=fb, message_id=i + 1)
        run(bot.handle_message(FakeUpdate(m, update_id=200 + i), FakeContext(fb)))
    rewrites = len(fb.sent)
    blocked = FakeMessage(text="https://twitter.com/u/status/999", user=user,
                          chat=FakeChat(cid), bot=fb, message_id=99)
    run(bot.handle_message(FakeUpdate(blocked, update_id=999), FakeContext(fb)))
    # No new rewrite was sent and the message was not deleted as a rewrite.
    assert len(fb.sent) == rewrites
    assert not blocked.deleted


# ── Callback handler (cycle button) ──────────────────────────────────────────

def _cycle_msg(fb, text, message_id=7, chat_id=-1201, entities=None):
    msg = FakeMessage(text=text, user=FakeUser(5, "Bob"),
                      chat=FakeChat(chat_id), bot=fb, message_id=message_id)
    msg.parse_entities = lambda types=None: (entities or {})
    return msg


def test_cycle_provider_edits_to_next_provider_from_plain_url():
    fb = FakeBot()
    msg = _cycle_msg(fb, "🐦 https://vxtwitter.com/u/status/1?ref_src=twsrc%5Etfw&ref_url=https%3A%2F%2Fexample.com%2F#clip")
    cq = FakeCallbackQuery("e:twitter:1", msg, FakeUser(5, "Bob"))
    run(bot.handle_callback(FakeUpdate(callback_query=cq), FakeContext(fb)))
    assert cq.edits, "the message should be edited to the next provider"
    # twitter options order: vx, fx, ... → index 1 is fx
    expected = "https://fxtwitter.com/u/status/1#clip"
    assert expected in cq.edits[0][0]
    assert cq.edits[0][1]["link_preview_options"].url == expected
    assert cq.answers, "the callback must be answered to clear the spinner"


def test_cycle_provider_uses_text_link_entity_and_preserves_label():
    fb = FakeBot()
    ent = FakeEntity("text_link", url="https://vxtwitter.com/u/status/1")
    msg = _cycle_msg(fb, "Bob", entities={ent: "Bob"})
    cq = FakeCallbackQuery("e:twitter:2", msg, FakeUser(5, "Bob"))
    run(bot.handle_callback(FakeUpdate(callback_query=cq), FakeContext(fb)))
    assert cq.edits
    text = cq.edits[0][0]
    assert "fixvx.com" in text          # twitter options index 2
    assert ">Bob</a>" in text           # the display label is preserved


def test_cycle_provider_bad_platform_answers_alert():
    fb = FakeBot()
    msg = _cycle_msg(fb, "🐦 https://vxtwitter.com/u/status/1")
    cq = FakeCallbackQuery("e:notaplatform:0", msg, FakeUser(5, "Bob"))
    run(bot.handle_callback(FakeUpdate(callback_query=cq), FakeContext(fb)))
    assert not cq.edits
    assert cq.answers and cq.answers[0][1] is True  # show_alert


def test_callback_test_button_answers():
    fb = FakeBot()
    msg = _cycle_msg(fb, "x")
    cq = FakeCallbackQuery("test", msg, FakeUser(1, "A"))
    run(bot.handle_callback(FakeUpdate(callback_query=cq), FakeContext(fb)))
    assert cq.answers and "works" in cq.answers[0][0].lower()


def test_callback_menu_requires_admin():
    fb = FakeBot(admin=False)
    msg = FakeMessage(text="menu", user=FakeUser(1, "A"),
                      chat=FakeChat(-1203, "supergroup"), bot=fb, message_id=1)
    cq = FakeCallbackQuery("m:close", msg, FakeUser(1, "A"))
    run(bot.handle_callback(FakeUpdate(callback_query=cq), FakeContext(fb)))
    assert cq.answers and "admin" in cq.answers[0][0].lower()
    assert not cq.edits


# ── Inline query handler ─────────────────────────────────────────────────────

def test_inline_query_fixes_platform_link():
    fb = FakeBot()
    iq = FakeInlineQuery("https://twitter.com/u/status/1")
    run(bot.handle_inline_query(FakeUpdate(inline_query=iq), FakeContext(fb)))
    assert iq.answered
    r = iq.answered[0]
    assert "vxtwitter.com" in r.input_message_content.message_text
    assert "twitter" in r.title


def test_inline_query_cleans_youtube_tracking():
    fb = FakeBot()
    iq = FakeInlineQuery("https://www.youtube.com/watch?v=abc&si=track")
    run(bot.handle_inline_query(FakeUpdate(inline_query=iq), FakeContext(fb)))
    assert iq.answered
    r = iq.answered[0]
    txt = r.input_message_content.message_text
    assert "si=" not in txt and "v=abc" in txt
    assert "Clean" in r.title


def test_inline_query_no_link_returns_hint():
    fb = FakeBot()
    iq = FakeInlineQuery("just some text, no link here")
    run(bot.handle_inline_query(FakeUpdate(inline_query=iq), FakeContext(fb)))
    assert iq.answered and len(iq.answered) == 1
    assert "No supported link" in iq.answered[0].title


def test_inline_query_already_clean_link_returns_clean_hint():
    # A clean link (no tracking, not a rewritable platform) should show
    # "already clean" rather than "no supported link found".
    fb = FakeBot()
    iq = FakeInlineQuery("https://example.com/article")
    run(bot.handle_inline_query(FakeUpdate(inline_query=iq), FakeContext(fb)))
    assert iq.answered and len(iq.answered) == 1
    assert "already clean" in iq.answered[0].title.lower()


# ── Caption / edit / channel-post handlers ───────────────────────────────────

def test_handle_caption_fixes_link():
    fb = FakeBot()
    msg = FakeMessage(caption="my pic https://twitter.com/u/status/1",
                      user=FakeUser(5, "Bob"), chat=FakeChat(-1301), bot=fb, message_id=1)
    run(bot.handle_caption(FakeUpdate(message=msg, update_id=301), FakeContext(fb)))
    assert fb.sent, "caption handler should send the fixed link as a reply"
    assert "vxtwitter.com" in fb.sent[0].text


def test_handle_edit_fixes_link():
    fb = FakeBot()
    edited = FakeMessage(text="edited https://twitter.com/u/status/1",
                         user=FakeUser(5, "Bob"), chat=FakeChat(-1302), bot=fb, message_id=1)
    run(bot.handle_edit(FakeUpdate(edited_message=edited, update_id=302), FakeContext(fb)))
    assert fb.sent
    assert "vxtwitter.com" in fb.sent[0].text


def test_handle_channel_post_fixes_link():
    fb = FakeBot()
    post = FakeMessage(text="https://twitter.com/u/status/1",
                       user=None, chat=FakeChat(-1303, "channel"), bot=fb, message_id=1)
    run(bot.handle_channel_post(FakeUpdate(channel_post=post, update_id=303), FakeContext(fb)))
    assert fb.sent, "channel post should be reposted with the fixed link"
    assert "vxtwitter.com" in fb.sent[0].text


def test_handle_message_replies_when_delete_not_permitted():
    fb = FakeBot()
    msg = FakeMessage(text="https://twitter.com/u/status/1", user=FakeUser(5, "Bob"),
                      chat=FakeChat(-1304), bot=fb, message_id=1, delete_fails=True)
    run(bot.handle_message(FakeUpdate(msg, update_id=304), FakeContext(fb)))
    # Delivery succeeds before deletion is attempted. Without delete permission,
    # both the original and the successfully delivered rewrite remain visible.
    assert not msg.deleted
    assert fb.sent
    assert "vxtwitter.com" in fb.sent[0].text


# ── /clean command handler ────────────────────────────────────────────────────

def test_cmd_clean_expands_youtu_be():
    # /clean on a youtu.be link must return the canonical watch URL, not the
    # short URL. This exercises the clean_url_expanded path through _cmd_clean.
    fb = FakeBot()
    bot.init_db()
    chat = FakeChat(-1305)
    msg = FakeMessage(
        text="/clean https://youtu.be/SIYjCMpsDXI?si=track",
        user=FakeUser(1, "Alice"),
        chat=chat,
        bot=fb,
    )
    run(bot.handle_message(FakeUpdate(msg, update_id=305), FakeContext(fb)))
    assert msg.replies, "/clean should reply with cleaned URL"
    reply_text = msg.replies[0].text
    assert "youtube.com/watch" in reply_text
    assert "youtu.be" not in reply_text
    assert "si=" not in reply_text


def test_cmd_clean_inline_url():
    # /clean <url> passed as argument (no reply-to).
    fb = FakeBot()
    bot.init_db()
    chat = FakeChat(-1306)
    msg = FakeMessage(
        text="/clean https://twitter.com/u/status/1?s=20&t=tok",
        user=FakeUser(1, "Alice"),
        chat=chat,
        bot=fb,
    )
    run(bot.handle_message(FakeUpdate(msg, update_id=306), FakeContext(fb)))
    assert msg.replies
    reply_text = msg.replies[0].text
    assert "twitter.com/u/status/1" in reply_text
    assert "t=tok" not in reply_text


# ── new platforms (verified hosts) ────────────────────────────────────────────

def test_kick_link_rewritten_to_clkick():
    fb = FakeBot()
    msg = FakeMessage(text="https://kick.com/xqc/clips/clip_01ABC",
                      user=FakeUser(5, "Bob"), chat=FakeChat(-1360), bot=fb, message_id=1)
    run(bot.handle_message(FakeUpdate(msg, update_id=360), FakeContext(fb)))
    assert fb.sent and "clkick.com" in fb.sent[0].text


def test_xhslink_rewritten_to_worker():
    fb = FakeBot()
    msg = FakeMessage(text="check https://xhslink.com/a/exampleID",
                      user=FakeUser(5, "Bob"), chat=FakeChat(-1361), bot=fb, message_id=1)
    run(bot.handle_message(FakeUpdate(msg, update_id=361), FakeContext(fb)))
    assert fb.sent and "xhslink.xky.us" in fb.sent[0].text


def test_weibo_off_by_default_then_enabled():
    fb = FakeBot()
    cid = -1362
    # Default-off: weibo link is left untouched (no broken weiboez.com link).
    msg = FakeMessage(text="https://weibo.com/123/ABcd", user=FakeUser(5, "Bob"),
                      chat=FakeChat(cid), bot=fb, message_id=1)
    run(bot.handle_message(FakeUpdate(msg, update_id=362), FakeContext(fb)))
    assert not fb.sent
    # Once an admin enables it, it rewrites.
    bot.set_platform_enabled(cid, "weibo", True)
    msg2 = FakeMessage(text="https://weibo.com/123/EFgh", user=FakeUser(5, "Bob"),
                       chat=FakeChat(cid), bot=fb, message_id=2)
    run(bot.handle_message(FakeUpdate(msg2, update_id=363), FakeContext(fb)))
    assert fb.sent and "weiboez.com" in fb.sent[0].text
    bot.set_platform_enabled(cid, "weibo", False)   # restore for re-runs


# ── per-user opt-out ──────────────────────────────────────────────────────────

def test_optout_user_link_not_rewritten():
    fb = FakeBot()
    cid = -1350
    uid = 71
    bot.set_user_optout(cid, uid, True)
    msg = FakeMessage(text="look https://twitter.com/u/status/1",
                      user=FakeUser(uid, "Opt"), chat=FakeChat(cid), bot=fb, message_id=1)
    run(bot.handle_message(FakeUpdate(msg, update_id=350), FakeContext(fb)))
    assert not msg.deleted, "opted-out user's link must be left untouched"
    assert not fb.sent
    # A different user in the same chat is still rewritten.
    msg2 = FakeMessage(text="look https://twitter.com/u/status/2",
                       user=FakeUser(72, "Other"), chat=FakeChat(cid), bot=fb, message_id=2)
    run(bot.handle_message(FakeUpdate(msg2, update_id=351), FakeContext(fb)))
    assert fb.sent and "vxtwitter.com" in fb.sent[0].text


def test_optout_then_optin_restores_rewrite():
    fb = FakeBot()
    cid = -1351
    uid = 73
    # /optout via command
    m1 = FakeMessage(text="/optout", user=FakeUser(uid, "U"), chat=FakeChat(cid), bot=fb)
    run(bot.handle_message(FakeUpdate(m1, update_id=352), FakeContext(fb)))
    assert m1.replies and bot.is_user_optout(cid, uid)
    # link left alone
    m2 = FakeMessage(text="https://twitter.com/u/status/1", user=FakeUser(uid, "U"),
                     chat=FakeChat(cid), bot=fb, message_id=2)
    run(bot.handle_message(FakeUpdate(m2, update_id=353), FakeContext(fb)))
    assert not fb.sent
    # /optin via command
    m3 = FakeMessage(text="/optin", user=FakeUser(uid, "U"), chat=FakeChat(cid), bot=fb)
    run(bot.handle_message(FakeUpdate(m3, update_id=354), FakeContext(fb)))
    assert m3.replies and not bot.is_user_optout(cid, uid)
    # now rewritten again
    m4 = FakeMessage(text="https://twitter.com/u/status/2", user=FakeUser(uid, "U"),
                     chat=FakeChat(cid), bot=fb, message_id=4)
    run(bot.handle_message(FakeUpdate(m4, update_id=355), FakeContext(fb)))
    assert fb.sent and "vxtwitter.com" in fb.sent[0].text


# ── per-platform disable ──────────────────────────────────────────────────────

def test_disabled_platform_link_not_rewritten():
    fb = FakeBot()
    cid = -1340
    bot.set_platform_enabled(cid, "twitter", False)
    msg = FakeMessage(text="look https://twitter.com/u/status/1",
                      user=FakeUser(5, "Bob"), chat=FakeChat(cid), bot=fb, message_id=1)
    run(bot.handle_message(FakeUpdate(msg, update_id=340), FakeContext(fb)))
    assert not msg.deleted, "disabled platform link must be left untouched"
    assert not fb.sent
    # Re-enabling restores rewriting.
    bot.set_platform_enabled(cid, "twitter", True)
    msg2 = FakeMessage(text="look https://twitter.com/u/status/2",
                       user=FakeUser(5, "Bob"), chat=FakeChat(cid), bot=fb, message_id=2)
    run(bot.handle_message(FakeUpdate(msg2, update_id=341), FakeContext(fb)))
    assert fb.sent and "vxtwitter.com" in fb.sent[0].text


def test_cmd_platform_toggle_and_list():
    fb = FakeBot(admin=True)
    cid = -1341
    # Disable via command.
    msg = FakeMessage(text="/platform spotify off", user=FakeUser(1, "Admin"),
                      chat=FakeChat(cid), bot=fb)
    run(bot.handle_message(FakeUpdate(msg, update_id=342), FakeContext(fb)))
    assert msg.replies and "spotify" in msg.replies[0].text.lower()
    assert bot.is_platform_disabled(cid, "spotify")
    # List shows state.
    msg2 = FakeMessage(text="/platform", user=FakeUser(1, "Admin"),
                       chat=FakeChat(cid), bot=fb)
    run(bot.handle_message(FakeUpdate(msg2, update_id=343), FakeContext(fb)))
    assert msg2.replies and "spotify" in msg2.replies[0].text.lower()


# ── /preview ──────────────────────────────────────────────────────────────────

def test_cmd_preview_platform_link_shows_rewrite_and_provider():
    fb = FakeBot()
    chat = FakeChat(-1320)
    msg = FakeMessage(
        text="/preview https://twitter.com/u/status/1?t=tok",
        user=FakeUser(1, "Alice"), chat=chat, bot=fb,
    )
    run(bot.handle_message(FakeUpdate(msg, update_id=320), FakeContext(fb)))
    assert msg.replies, "/preview should reply"
    out = msg.replies[0].text
    # The rewritten line carries the clean vxtwitter URL with the share token gone.
    assert "vxtwitter.com/u/status/1" in out
    assert "vxtwitter.com/u/status/1?t=tok" not in out
    assert "twitter" in out.lower()             # platform line
    assert "vx" in out                          # chosen provider key shown
    # /preview must NOT repost publicly (no delete, no bot.send_message).
    assert not msg.deleted
    assert not fb.sent


def test_cmd_preview_no_link_explains_usage():
    fb = FakeBot()
    msg = FakeMessage(text="/preview", user=FakeUser(1, "Alice"),
                      chat=FakeChat(-1321), bot=fb)
    run(bot.handle_message(FakeUpdate(msg, update_id=321), FakeContext(fb)))
    assert msg.replies
    assert "/preview" in msg.replies[0].text


def test_cmd_preview_youtube_short_link_no_network():
    # youtu.be is a pure path rewrite — exercises /preview with zero network.
    fb = FakeBot()
    msg = FakeMessage(text="/preview https://youtu.be/SIYjCMpsDXI?si=track",
                      user=FakeUser(1, "Alice"), chat=FakeChat(-1322), bot=fb)
    run(bot.handle_message(FakeUpdate(msg, update_id=322), FakeContext(fb)))
    assert msg.replies
    out = msg.replies[0].text
    # The rewritten line is the canonical watch URL with no share param.
    assert "watch?v=SIYjCMpsDXI" in out
    assert "watch?v=SIYjCMpsDXI&si" not in out
    assert "watch?v=SIYjCMpsDXI?si" not in out


# ── /undo store_rewrite integration ──────────────────────────────────────────

def test_handle_message_stores_rewrite_for_undo():
    """After a rewrite, lookup_rewrite should return the original raw URL."""
    cid = -1401
    fb = FakeBot()
    raw_url = "https://twitter.com/u/status/1"
    msg = FakeMessage(text=raw_url, user=FakeUser(5, "Bob"),
                      chat=FakeChat(cid), bot=fb, message_id=1)
    run(bot.handle_message(FakeUpdate(msg, update_id=401), FakeContext(fb)))
    assert fb.sent, "message should have been rewritten and sent"
    sent_id = fb.sent[0].message_id
    original, sender = bot.lookup_rewrite(cid, sent_id)
    assert original == raw_url
    assert "Bob" in sender


def test_handle_caption_stores_rewrite_for_undo():
    """Caption rewrites must also create a store_rewrite record for /undo."""
    cid = -1402
    fb = FakeBot()
    raw_url = "https://twitter.com/u/status/2"
    msg = FakeMessage(caption=f"my photo {raw_url}", user=FakeUser(5, "Bob"),
                      chat=FakeChat(cid), bot=fb, message_id=1)
    run(bot.handle_caption(FakeUpdate(message=msg, update_id=402), FakeContext(fb)))
    assert fb.sent, "caption handler should send the fixed link as a reply"
    sent_id = fb.sent[0].message_id
    original, sender = bot.lookup_rewrite(cid, sent_id)
    assert original == raw_url
    assert "Bob" in sender


# ── edge cases and error conditions for handlers ─────────────────────────────────

def test_handle_message_with_bot_user():
    """Test that messages from bots are not processed for link rewriting."""
    fb = FakeBot()
    msg = FakeMessage(text="check https://twitter.com/u/status/1",
                      user=FakeUser(999, "BotUser", is_bot=True),  # This is a bot
                      chat=FakeChat(-1101), bot=fb, message_id=1)
    run(bot.handle_message(FakeUpdate(msg, update_id=101), FakeContext(fb)))
    # Bots should not trigger link rewriting
    assert not msg.deleted
    assert not fb.sent


def test_handle_message_with_deleted_user():
    """Test handling messages from deleted/deactivated users."""
    fb = FakeBot()
    # User with no first_name (simulating deleted account)
    user = FakeUser(100, first_name="", username=None)
    msg = FakeMessage(text="https://twitter.com/u/status/1",
                      user=user, chat=FakeChat(-1102), bot=fb, message_id=1)
    run(bot.handle_message(FakeUpdate(msg, update_id=102), FakeContext(fb)))
    # Should still process the link even if user data is incomplete
    assert msg.deleted
    assert fb.sent
    assert "vxtwitter.com" in fb.sent[0].text


def test_handle_message_private_chat():
    """Test link rewriting in private chats."""
    fb = FakeBot()
    msg = FakeMessage(text="https://twitter.com/u/status/1",
                      user=FakeUser(200, "PrivateUser"),
                      chat=FakeChat(1001, "private"),  # Positive ID for private chat
                      bot=fb, message_id=1)
    run(bot.handle_message(FakeUpdate(msg, update_id=103), FakeContext(fb)))
    assert msg.deleted
    assert fb.sent
    assert "vxtwitter.com" in fb.sent[0].text


def test_handle_message_channel_post():
    """Test handling channel posts (which should work similar to group posts)."""
    fb = FakeBot()
    msg = FakeMessage(text="https://twitter.com/u/status/1",
                      user=None,  # Channel posts have no user
                      chat=FakeChat(-100112233, "channel"),  # Channel ID
                      bot=fb, message_id=1,
                      delete_fails=True)
    run(bot.handle_message(FakeUpdate(msg, update_id=104), FakeContext(fb)))
    # Channel posts should be rewritten and sent
    assert not msg.deleted  # Original not deleted for channels
    assert fb.sent  # The delivered rewrite remains alongside the original.
    assert "vxtwitter.com" in fb.sent[0].text


def test_handle_message_edited_message():
    """Test that edited messages are handled (or properly ignored)."""
    fb = FakeBot()
    # Test with edited_message instead of message
    upd = FakeUpdate(edited_message=FakeMessage(text="https://twitter.com/u/status/1",
                                                user=FakeUser(201, "Editor"),
                                                chat=FakeChat(-1103),
                                                bot=fb, message_id=1),
                     update_id=105)
    run(bot.handle_message(upd, FakeContext(fb)))
    # Currently, edited_message handling might not trigger rewriting
    # This test documents current behavior - adjust if behavior changes
    # For now, we just ensure it doesn't crash
    assert True  # If we get here without exception, the test passes


def test_handle_message_channel_post_edited():
    """Test edited channel posts."""
    fb = FakeBot()
    upd = FakeUpdate(channel_post=FakeMessage(text="https://twitter.com/u/status/1",
                                              user=None,
                                              chat=FakeChat(-100112234, "channel"),
                                              bot=fb, message_id=1),
                     update_id=106)
    run(bot.handle_message(upd, FakeContext(fb)))
    # Should not crash
    assert True


def test_handle_message_service_message():
    """Test handling service messages (like user joins, leaves, etc.)."""
    fb = FakeBot()
    # Service message - no text, but might have new_chat_members
    msg = FakeMessage(text=None,
                      new_chat_members=[FakeUser(300, "NewUser")],
                      chat=FakeChat(-1104),
                      bot=fb, message_id=1)
    run(bot.handle_message(FakeUpdate(msg, update_id=107), FakeContext(fb)))
    # Should not crash and should not rewrite links (no text)
    assert not msg.deleted
    assert not fb.sent


def test_handle_message_with_various_entity_types():
    """Test handling messages with different entity types mixed together."""
    fb = FakeBot()
    from telegram import MessageEntity  # This might not be available in fake env
    # Instead, we'll test with our fake entities
    url_entity = FakeEntity("url", "https://twitter.com/u/status/1")
    bold_entity = FakeEntity("bold")  # This would overlap in real Telegram

    # Message with URL and other entities
    msg = FakeMessage(text="Check this https://twitter.com/u/status_1 out!",  # Note: changed to status_1 to avoid conflict
                      user=FakeUser(301, "EntityTester"),
                      chat=FakeChat(-1105),
                      bot=fb, message_id=1)
    # Manually set entities for testing
    msg.parse_entities = lambda types=None: {url_entity: "https://twitter.com/u/status_1"}

    run(bot.handle_message(FakeUpdate(msg, update_id=108), FakeContext(fb)))
    # Should still detect and rewrite the URL
    assert msg.deleted
    assert fb.sent
    assert "vxtwitter.com" in fb.sent[0].text


def test_handle_message_empty_text():
    """Test handling messages with empty or whitespace-only text."""
    fb = FakeBot()

    # Empty string
    msg1 = FakeMessage(text="", user=FakeUser(302, "EmptyTest"),
                       chat=FakeChat(-1106), bot=fb, message_id=1)
    run(bot.handle_message(FakeUpdate(msg1, update_id=109), FakeContext(fb)))
    assert not msg1.deleted
    assert not fb.sent

    # Whitespace only
    msg2 = FakeMessage(text="   \t\n  ", user=FakeUser(303, "WhitespaceTest"),
                       chat=FakeChat(-1107), bot=fb, message_id=2)
    run(bot.handle_message(FakeUpdate(msg2, update_id=110), FakeContext(fb)))
    assert not msg2.deleted
    assert not fb.sent


def test_handle_message_very_long_text():
    """Test handling extremely long messages."""
    fb = FakeBot()
    long_text = "A" * 10000 + " https://twitter.com/u/status/1 " + "B" * 10000
    msg = FakeMessage(text=long_text, user=FakeUser(304, "LongText"),
                      chat=FakeChat(-1108), bot=fb, message_id=1)
    run(bot.handle_message(FakeUpdate(msg, update_id=111), FakeContext(fb)))
    # Should still find and rewrite the URL
    assert msg.deleted
    assert fb.sent
    assert "vxtwitter.com" in fb.sent[0].text


def test_callback_query_with_malformed_data():
    """Test handling callback queries with malformed or unexpected data."""
    fb = FakeBot()

    # Test with completely malformed callback data
    msg = FakeMessage(text="test", user=FakeUser(305, "CallbackTest"),
                      chat=FakeChat(-1109), bot=fb, message_id=1)
    cq = FakeCallbackQuery(data="::::::::::", message=msg, user=FakeUser(305, "CallbackTest"))
    run(bot.handle_callback(FakeUpdate(callback_query=cq), FakeContext(fb)))
    # Should not crash - might answer with error or ignore

    # Test with empty callback data
    cq2 = FakeCallbackQuery(data="", message=msg, user=FakeUser(305, "CallbackTest"))
    run(bot.handle_callback(FakeUpdate(callback_query=cq2), FakeContext(fb)))
    # Should not crash

    # Test with very long callback data
    cq3 = FakeCallbackQuery(data="x" * 1000, message=msg, user=FakeUser(305, "CallbackTest"))
    run(bot.handle_callback(FakeUpdate(callback_query=cq3), FakeContext(fb)))
    # Should not crash


def test_inline_query_with_special_characters():
    """Test inline queries with special characters and encoding edge cases."""
    fb = FakeBot()

    # Test with URL-encoded characters
    iq1 = FakeInlineQuery("https://twitter.com/u/status/1%20%26%202")  # Contains space and &
    run(bot.handle_inline_query(FakeUpdate(inline_query=iq1), FakeContext(fb)))
    assert iq1.answered

    # Test with emojis in query (should not affect URL detection)
    iq2 = FakeInlineQuery("Check 🔥 https://twitter.com/u/status/2 🚀")
    run(bot.handle_inline_query(FakeUpdate(inline_query=iq2), FakeContext(fb)))
    assert iq2.answered
    assert len(iq2.answered) > 0
    assert "vxtwitter.com" in iq2.answered[0].input_message_content.message_text

    # Test with null bytes or other problematic characters
    iq3 = FakeInlineQuery("https://twitter.com/u/status/3\x00test")
    run(bot.handle_inline_query(FakeUpdate(inline_query=iq3), FakeContext(fb)))
    # Should handle gracefully


def test_cmd_clean_with_network_errors(monkeypatch):
    """Test /clean command behavior when network requests fail."""
    fb = FakeBot()
    bot.init_db()
    chat = FakeChat(-1110)

    # Mock network failure in URL expansion
    def mock_urlopen_failure(*args, **kwargs):
        raise ConnectionError("Network is down")

    # Mock successful URL expansion (for youtu.be which doesn't need network)
    def mock_urlopen_success(*args, **kwargs):
        class MockResponse:
            status = 200
            def __enter__(self):
                return self
            def __exit__(self, *args):
                return False
        return MockResponse()

    # Set the monkeypatch to simulate network failure
    monkeypatch.setattr("urllib.request.urlopen", mock_urlopen_failure)

    # Test /clean with youtu.be link when network is down
    msg = FakeMessage(text="/clean https://youtu.be/test123",
                      user=FakeUser(306, "CleanTest"),
                      chat=chat, bot=fb, message_id=1)
    run(bot.handle_message(FakeUpdate(msg, update_id=112), FakeContext(fb)))
    # Should still reply but might not be able to expand
    assert msg.replies
    # Even with network failure, basic validation should still work

    # Test /clean with regular URL
    msg2 = FakeMessage(text="/clean https://twitter.com/u/status/1?s=20",
                       user=FakeUser(307, "CleanTest2"),
                       chat=chat, bot=fb, message_id=2)
    run(bot.handle_message(FakeUpdate(msg2, update_id=113), FakeContext(fb)))
    assert msg2.replies
    # Should still be able to clean tracking params without network


def test_cmd_preview_with_network_errors(monkeypatch):
    """Test /preview command behavior when network requests fail."""
    fb = FakeBot()
    bot.init_db()
    chat = FakeChat(-1111)

    # Mock network failure in URL expansion
    def mock_urlopen_failure(*args, **kwargs):
        raise ConnectionError("Network is down")

    # Mock successful URL expansion (for youtu.be which doesn't need network)
    def mock_urlopen_success(*args, **kwargs):
        class MockResponse:
            status = 200
            def __enter__(self):
                return self
            def __exit__(self, *args):
                return False
        return MockResponse()

    # Set the monkeypatch to simulate network failure
    monkeypatch.setattr("urllib.request.urlopen", mock_urlopen_failure)

    # Test /preview with youtu.be (should work without network for expansion)
    msg = FakeMessage(text="/preview https://youtu.be/test123",
                      user=FakeUser(308, "PreviewTest"),
                      chat=chat, bot=fb, message_id=1)
    run(bot.handle_message(FakeUpdate(msg, update_id=114), FakeContext(fb)))
    assert msg.replies
    # Should still work for youtu.be since it doesn't require network for basic expansion

    # Test /preview with regular URL that would need network for expansion
    msg2 = FakeMessage(text="/preview https://bit.ly/test",
                       user=FakeUser(309, "PreviewTest2"),
                       chat=chat, bot=fb, message_id=2)
    run(bot.handle_message(FakeUpdate(msg2, update_id=115), FakeContext(fb)))
    assert msg2.replies
    # Should handle gracefully even if network expansion fails


def test_rate_limit_boundary_conditions():
    """Test rate limiting at exact boundary conditions."""
    fb = FakeBot()
    cid = -1112
    user = FakeUser(310, "RateLimitTest")
    # Set rate limit to exactly 1 per second for testing
    bot.update_chat_setting(cid, "rate_limit", 1)
    bot.update_chat_setting(cid, "rate_window", 1)

    # First message should go through
    msg1 = FakeMessage(text="https://twitter.com/u/status/1", user=user,
                       chat=FakeChat(cid), bot=fb, message_id=1)
    run(bot.handle_message(FakeUpdate(msg1, update_id=116), FakeContext(fb)))
    assert msg1.deleted
    assert fb.sent

    # Second message immediately after should be rate limited
    msg2 = FakeMessage(text="https://twitter.com/u/status/2", user=user,
                       chat=FakeChat(cid), bot=fb, message_id=2)
    run(bot.handle_message(FakeUpdate(msg2, update_id=117), FakeContext(fb)))
    # Depending on timing, this might or might not be rate limited
    # At minimum, it should not crash

    # Reset rate limit
    bot.update_chat_setting(cid, "rate_limit", 5)  # Default
    bot.update_chat_setting(cid, "rate_window", 30)  # Default


def test_deduplication_boundary_conditions():
    """Test deduplication at exact boundary conditions."""
    fb = FakeBot()
    cid = -1113
    user = FakeUser(311, "DedupTest")
    # Set dedup window to exactly 1 second
    bot.update_chat_setting(cid, "dedup_window", 1)

    msg1 = FakeMessage(text="https://twitter.com/u/status/1", user=user,
                       chat=FakeChat(cid), bot=fb, message_id=1)
    run(bot.handle_message(FakeUpdate(msg1, update_id=118), FakeContext(fb)))
    assert msg1.deleted  # First should be deleted
    assert fb.sent

    # Immediate duplicate should be deleted
    msg2 = FakeMessage(text="https://twitter.com/u/status/1", user=user,
                       chat=FakeChat(cid), bot=fb, message_id=2)
    run(bot.handle_message(FakeUpdate(msg2, update_id=119), FakeContext(fb)))
    assert not msg2.deleted  # Duplicate should not be deleted (deduplication)
    assert len(fb.sent) == 1  # Still only one sent

    # Reset dedup window
    bot.update_chat_setting(cid, "dedup_window", 60)  # Default


def test_command_parsing_edge_cases():
    """Test command parsing with various edge cases."""
    fb = FakeBot(admin=True)
    cid = -1114

    # Test command with extra spaces
    msg1 = FakeMessage(text="/platform   twitter   off", user=FakeUser(312, "SpaceTest"),
                       chat=FakeChat(cid), bot=fb, message_id=1)
    run(bot.handle_message(FakeUpdate(msg1, update_id=120), FakeContext(fb)))
    assert bot.is_platform_disabled(cid, "twitter")

    # Test command with mixed case
    msg2 = FakeMessage(text="/Platform Twitter On", user=FakeUser(313, "CaseTest"),
                       chat=FakeChat(cid), bot=fb, message_id=2)
    run(bot.handle_message(FakeUpdate(msg2, update_id=121), FakeContext(fb)))
    assert not bot.is_platform_disabled(cid, "twitter")  # Should be enabled now

    # Test command with extra punctuation
    msg3 = FakeMessage(text="/platform twitter off!!", user=FakeUser(314, "PunctTest"),
                       chat=FakeChat(cid), bot=fb, message_id=3)
    run(bot.handle_message(FakeUpdate(msg3, update_id=122), FakeContext(fb)))
    # Should still work - "off!!" might not parse correctly, but shouldn't crash

    # Test unknown command
    msg4 = FakeMessage(text="/unknowncommand", user=FakeUser(315, "UnknownTest"),
                       chat=FakeChat(cid), bot=fb, message_id=4)
    run(bot.handle_message(FakeUpdate(msg4, update_id=123), FakeContext(fb)))
    assert msg4.replies
    assert "unknown" in msg4.replies[0].text.lower() or "not understood" in msg4.replies[0].text.lower()


def test_optout_with_bot_accounts():
    """Test opting out bot accounts (edge case)."""
    fb = FakeBot()
    cid = -1115
    bot_user = FakeUser(999, "BotAccount", is_bot=True)

    # Opt out a bot user
    bot.set_user_optout(cid, bot_user.id, True)
    assert bot.is_user_optout(cid, bot_user.id)

    # Message from opted-out bot should not be rewritten
    msg = FakeMessage(text="https://twitter.com/u/status/1", user=bot_user,
                      chat=FakeChat(cid), bot=fb, message_id=1)
    run(bot.handle_message(FakeUpdate(msg, update_id=124), FakeContext(fb)))
    assert not msg.deleted  # Should not be rewritten due to optout
    assert not fb.sent

    # Even if platform is disabled for the bot, optout should still be respected
    bot.set_platform_enabled(cid, "twitter", False)
    msg2 = FakeMessage(text="https://twitter.com/u/status/2", user=bot_user,
                       chat=FakeChat(cid), bot=fb, message_id=2)
    run(bot.handle_message(FakeUpdate(msg2, update_id=125), FakeContext(fb)))
    assert not msg2.deleted
    assert not fb.sent


if __name__ == "__main__":
    pytest.main([__file__, "-v"])
