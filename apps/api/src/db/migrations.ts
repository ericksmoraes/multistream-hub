/**
 * Migrações do banco, em ordem. Regras (ver docs/ROLLBACK.md): só aditivas, para que a release
 * anterior continue funcionando depois de um rollback. Nunca edite uma migração já publicada.
 */
export const MIGRATIONS: ReadonlyArray<{ id: string; sql: string }> = [
  {
    id: "001_etapa3_destinos_historico",
    sql: `
CREATE TABLE destinations (
  id                 uuid PRIMARY KEY,
  name               text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 64),
  url                text NOT NULL CHECK (url ~ '^rtmps?://'),
  stream_key_enc     text NOT NULL CHECK (stream_key_enc LIKE 'v1:%'),
  key_fingerprint    text NOT NULL,
  flagged_duplicate  boolean NOT NULL DEFAULT false,
  enabled            boolean NOT NULL DEFAULT true,
  mode               text NOT NULL CHECK (mode IN ('auto','copy','transcode')),
  video_bitrate_kbps integer CHECK (video_bitrate_kbps BETWEEN 300 AND 20000),
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now()
);
-- Mesma URL + mesma key = duplicado (a impressão é um HMAC; a key nunca fica em claro).
CREATE UNIQUE INDEX destinations_fingerprint_uq ON destinations (key_fingerprint) WHERE NOT flagged_duplicate;

CREATE TABLE ingest (
  id         smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  username   text NOT NULL,
  key_hash   text NOT NULL CHECK (key_hash LIKE 'scrypt:%'),
  rotated_at timestamptz NOT NULL
);

CREATE TABLE live_sessions (
  id           bigserial PRIMARY KEY,
  started_at   timestamptz NOT NULL DEFAULT now(),
  ended_at     timestamptz,
  end_reason   text,
  destinations jsonb NOT NULL DEFAULT '[]'
);
CREATE INDEX live_sessions_started_idx ON live_sessions (started_at DESC);

CREATE TABLE engine_events (
  id               bigserial PRIMARY KEY,
  at               timestamptz NOT NULL DEFAULT now(),
  type             text NOT NULL,
  destination_id   uuid,
  destination_name text,
  live_session_id  bigint REFERENCES live_sessions(id) ON DELETE SET NULL,
  message          text
);
CREATE INDEX engine_events_at_idx ON engine_events (at DESC);
CREATE INDEX engine_events_dest_idx ON engine_events (destination_id, at DESC);
CREATE INDEX engine_events_session_idx ON engine_events (live_session_id);

CREATE TABLE admin_sessions (
  id_hash      text PRIMARY KEY,
  created_at   timestamptz NOT NULL DEFAULT now(),
  expires_at   timestamptz NOT NULL,
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  ip           text
);

CREATE TABLE app_meta (
  key        text PRIMARY KEY,
  value      text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
`,
  },
  {
    id: "002_etapa4_link_checks",
    sql: `
CREATE TABLE link_checks (
  id             bigserial PRIMARY KEY,
  destination_id uuid NOT NULL REFERENCES destinations(id) ON DELETE CASCADE,
  at             timestamptz NOT NULL,
  status         text NOT NULL CHECK (status IN ('healthy','degraded','unreachable','unknown')),
  tcp_ms         real,
  total_ms       real NOT NULL,
  result         jsonb NOT NULL
);
CREATE INDEX link_checks_dest_at_idx ON link_checks (destination_id, at DESC);
`,
  },
  {
    id: "003_etapa5_live_tests",
    sql: `
CREATE TABLE live_tests (
  id         bigserial PRIMARY KEY,
  started_at timestamptz NOT NULL,
  ended_at   timestamptz,
  status     text CHECK (status IN ('completed','cancelled','failed')),
  verdict    text CHECK (verdict IN ('aprovado','alertas','reprovado')),
  report     jsonb
);
CREATE INDEX live_tests_started_idx ON live_tests (started_at DESC);
`,
  },
];
