-- CANFACS Server-Side Opaque Session Store
-- Migration 0017: sessions table for cryptographically secure, revocable sessions

CREATE TABLE IF NOT EXISTS sessions (
    id TEXT PRIMARY KEY, -- SHA-256 hex hash of the raw 256-bit opaque session cookie token
    member_id TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL,
    revoked_at TEXT,
    FOREIGN KEY (member_id) REFERENCES members(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_sessions_member_id ON sessions(member_id);
CREATE INDEX IF NOT EXISTS idx_sessions_expires_at ON sessions(expires_at);
