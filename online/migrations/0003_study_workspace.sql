CREATE TABLE study_workspaces (
  owner TEXT PRIMARY KEY,
  project_id TEXT NOT NULL UNIQUE,
  revision INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE study_records (
  owner TEXT NOT NULL REFERENCES study_workspaces(owner),
  kind TEXT NOT NULL,
  id TEXT NOT NULL,
  data TEXT NOT NULL CHECK (json_valid(data)),
  PRIMARY KEY (owner, kind, id)
);
