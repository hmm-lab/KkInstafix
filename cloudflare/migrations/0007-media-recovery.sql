CREATE TABLE IF NOT EXISTS chat_recovery_sync (chat_id INTEGER PRIMARY KEY, days INTEGER NOT NULL DEFAULT 7, checked_until INTEGER NOT NULL DEFAULT 0, override_days INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS telegram_media_ids (media_key TEXT PRIMARY KEY, expires INTEGER NOT NULL, ids TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS idx_telegram_media_ids_expiry ON telegram_media_ids(expires);
