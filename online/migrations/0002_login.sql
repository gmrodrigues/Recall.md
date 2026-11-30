CREATE TABLE accounts (
  email TEXT PRIMARY KEY,
  approved_at INTEGER,
  last_link_at INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE login_links (
  digest TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TABLE approval_reminders (
  day TEXT PRIMARY KEY
);
