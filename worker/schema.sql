CREATE TABLE IF NOT EXISTS votes (
  article_id TEXT NOT NULL,
  voter_id TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (article_id, voter_id)
);

CREATE INDEX IF NOT EXISTS idx_votes_article ON votes (article_id);
