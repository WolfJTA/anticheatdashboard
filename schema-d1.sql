-- D1 (SQLite dialect) schema for AntiCheatDashboard.
-- Same shape as the original MySQL schema.sql, adapted for SQLite:
--   - AUTO_INCREMENT -> INTEGER PRIMARY KEY AUTOINCREMENT
--   - BOOLEAN -> INTEGER (0/1), D1/SQLite has no native boolean type
--   - TIMESTAMP DEFAULT CURRENT_TIMESTAMP -> TEXT DEFAULT (kept as ISO8601 string,
--     written explicitly by the Worker on insert rather than relied on here,
--     since the plugin already sends its own timestamp)

CREATE TABLE IF NOT EXISTS offenses (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    player_uuid TEXT NOT NULL,
    player_name TEXT NOT NULL,
    source TEXT NOT NULL,           -- 'Themis', 'Grim', or 'TotemGuard'
    check_name TEXT NOT NULL,
    violation_score REAL NOT NULL DEFAULT 0,
    details TEXT,
    action_taken INTEGER NOT NULL DEFAULT 0,   -- 0 = false, 1 = true
    created_at TEXT NOT NULL                    -- ISO8601, set by the Worker on insert
);

CREATE INDEX IF NOT EXISTS idx_player ON offenses (player_uuid);
CREATE INDEX IF NOT EXISTS idx_source ON offenses (source);
CREATE INDEX IF NOT EXISTS idx_created ON offenses (created_at);
