CREATE TABLE oauth_continuations (
  ticket TEXT PRIMARY KEY,
  query TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
ALTER TABLE login_links ADD COLUMN oauth_ticket TEXT;
