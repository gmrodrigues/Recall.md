CREATE TABLE tutoring_invites (
  id TEXT PRIMARY KEY,
  creator TEXT NOT NULL,
  recipient_role TEXT NOT NULL CHECK (recipient_role IN ('tutor', 'pupil')),
  token_digest TEXT NOT NULL UNIQUE,
  expires_at INTEGER NOT NULL
);
CREATE INDEX tutoring_invites_expiration ON tutoring_invites(expires_at);
