CREATE TABLE oauth_storage (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  metadata TEXT,
  expires_at INTEGER
);
CREATE INDEX oauth_storage_expiry ON oauth_storage(expires_at);
