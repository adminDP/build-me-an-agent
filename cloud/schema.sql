-- Every message, for good. Nothing in the Worker deletes a row.
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY,
  chat TEXT NOT NULL,
  thread TEXT NOT NULL DEFAULT '',
  ts TEXT NOT NULL,
  dir TEXT NOT NULL CHECK (dir IN ('in', 'out')),
  user TEXT, -- the person, also on the answers to them
  text TEXT NOT NULL,
  question TEXT,
  at INTEGER NOT NULL,
  UNIQUE (chat, ts)
);
-- The history of one channel or direct message.
CREATE INDEX IF NOT EXISTS messages_chat ON messages (chat, id);
CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(text, content='messages', content_rowid='id', tokenize='unicode61 remove_diacritics 2');
CREATE TRIGGER IF NOT EXISTS messages_ai AFTER INSERT ON messages BEGIN INSERT INTO messages_fts(rowid, text) VALUES (new.id, new.text); END;
CREATE TRIGGER IF NOT EXISTS messages_ad AFTER DELETE ON messages BEGIN INSERT INTO messages_fts(messages_fts, rowid, text) VALUES ('delete', old.id, old.text); END;
-- One row per question that started a cloud session. The code itself is never stored, only its hash.
CREATE TABLE IF NOT EXISTS questions (
  id TEXT PRIMARY KEY,
  code_hash TEXT NOT NULL,
  chat TEXT NOT NULL,
  thread TEXT NOT NULL DEFAULT '',
  ts TEXT NOT NULL,
  user TEXT NOT NULL,
  status TEXT NOT NULL,
  session TEXT,
  at INTEGER NOT NULL,
  answered_at INTEGER
);
CREATE INDEX IF NOT EXISTS questions_open ON questions (status, at);
-- What the agent wants to remember, one note per channel or direct message. The key is the chat.
CREATE TABLE IF NOT EXISTS notes (key TEXT PRIMARY KEY, note TEXT NOT NULL, at INTEGER NOT NULL);
-- 'preferences': how the agent should be, as the owner tuned it (src/tuning.ts). 'tuning': how many more messages a tuning goes on.
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
