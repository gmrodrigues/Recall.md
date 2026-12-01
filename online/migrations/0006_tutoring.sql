CREATE TABLE tutorships (
  id TEXT PRIMARY KEY,
  tutor TEXT NOT NULL,
  pupil TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('requested', 'pending', 'active', 'ended')),
  token_digest TEXT UNIQUE,
  expires_at INTEGER NOT NULL,
  CHECK (tutor <> pupil),
  UNIQUE (tutor, pupil)
);
CREATE INDEX tutorships_pupil ON tutorships(pupil, state);
CREATE INDEX tutorships_tutor ON tutorships(tutor, state);
ALTER TABLE login_links ADD COLUMN tutor_ticket TEXT;
