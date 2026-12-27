-- D1 schema for mcp-plugin-oaf (Onions-and-Flagons JSON Entity & Graph Store)

CREATE TABLE IF NOT EXISTS oaf_entities (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL DEFAULT 'character',
  name TEXT NOT NULL,
  system TEXT NOT NULL DEFAULT 'generic',
  campaign TEXT NOT NULL DEFAULT 'default',
  owner TEXT NOT NULL DEFAULT '',
  tags TEXT NOT NULL DEFAULT '[]',
  sheet TEXT NOT NULL DEFAULT '{}',
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_oaf_entities_sys_camp ON oaf_entities(system, campaign, kind);

CREATE TABLE IF NOT EXISTS oaf_edges (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source_id TEXT NOT NULL,
  relation TEXT NOT NULL,
  target_id TEXT NOT NULL,
  campaign TEXT NOT NULL DEFAULT 'default',
  weight REAL NOT NULL DEFAULT 1.0,
  properties TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(source_id, relation, target_id)
);

CREATE INDEX IF NOT EXISTS idx_oaf_edges_source ON oaf_edges(source_id, relation);
CREATE INDEX IF NOT EXISTS idx_oaf_edges_target ON oaf_edges(target_id, relation);

CREATE TABLE IF NOT EXISTS oaf_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  entity_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  summary TEXT NOT NULL,
  ops TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_oaf_history_entity ON oaf_history(entity_id, version DESC);
