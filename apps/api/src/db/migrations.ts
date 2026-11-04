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
  {
    id: "004_etapa6_usuarios_auditoria",
    sql: `
CREATE TABLE users (
  id                  uuid PRIMARY KEY,
  username            text NOT NULL UNIQUE CHECK (username ~ '^[a-z0-9][a-z0-9._-]{1,31}$'),
  password_hash       text NOT NULL CHECK (password_hash LIKE 'scrypt:%'),
  role                text NOT NULL CHECK (role IN ('admin','operator','viewer')),
  totp_secret_enc     text,
  totp_pending_enc    text,
  totp_last_step      bigint,
  disabled            boolean NOT NULL DEFAULT false,
  failed_logins       integer NOT NULL DEFAULT 0,
  locked_until        timestamptz,
  password_changed_at timestamptz NOT NULL DEFAULT now(),
  last_login_at       timestamptz,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now()
);
-- Sessões do login provisório (token) deixam de valer: todos entram de novo com usuário e senha.
DELETE FROM admin_sessions;
ALTER TABLE admin_sessions ADD COLUMN user_id uuid REFERENCES users(id) ON DELETE CASCADE;
ALTER TABLE admin_sessions ADD COLUMN user_agent text;
CREATE INDEX admin_sessions_user_idx ON admin_sessions (user_id);

-- Auditoria só de acréscimo; cada linha guarda o hash da anterior (adulteração detectável).
CREATE TABLE audit_log (
  id        bigserial PRIMARY KEY,
  at        timestamptz NOT NULL DEFAULT now(),
  actor     text NOT NULL,
  role      text,
  ip        text,
  action    text NOT NULL,
  target    text,
  result    text NOT NULL CHECK (result IN ('ok','denied','error')),
  details   jsonb NOT NULL DEFAULT '{}',
  prev_hash text NOT NULL,
  hash      text NOT NULL UNIQUE
);
CREATE INDEX audit_log_at_idx ON audit_log (at DESC);
CREATE INDEX audit_log_actor_idx ON audit_log (actor, at DESC);
`,
  },
  {
    id: "005_v1_1_publico",
    sql: `
ALTER TABLE destinations ADD COLUMN audience_channel text CHECK (audience_channel ~ '^[A-Za-z0-9_.@-]{2,64}$');
-- credenciais das APIs de contagem de público (cifradas com STREAM_KEY_ENCRYPTION_KEY)
CREATE TABLE audience_providers (
  provider   text PRIMARY KEY CHECK (provider IN ('youtube','twitch','kick')),
  creds_enc  text NOT NULL CHECK (creds_enc LIKE 'v1:%'),
  updated_at timestamptz NOT NULL DEFAULT now()
);
`,
  },
  {
    id: "006_v1_2_cortes_publicacao",
    sql: `
CREATE TABLE app_settings (
  key        text PRIMARY KEY,
  value      jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE clips (
  id         uuid PRIMARY KEY,
  created_at timestamptz NOT NULL,
  status     text NOT NULL CHECK (status IN ('processing','ready','approved','discarded','failed')),
  data       jsonb NOT NULL
);
CREATE INDEX clips_created_idx ON clips (created_at DESC);
CREATE TABLE social_accounts (
  network    text PRIMARY KEY CHECK (network IN ('x','tiktok','instagram')),
  data       jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE social_posts (
  id         uuid PRIMARY KEY,
  clip_id    uuid NOT NULL,
  network    text NOT NULL,
  status     text NOT NULL,
  created_at timestamptz NOT NULL,
  data       jsonb NOT NULL
);
CREATE INDEX social_posts_created_idx ON social_posts (created_at DESC);
`,
  },
];
