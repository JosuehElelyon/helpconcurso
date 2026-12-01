-- Chaves de IA próprias dos alunos (BYOK — Bring Your Own Key) criptografadas com AES-256-GCM
CREATE TABLE IF NOT EXISTS user_ai_keys (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id          uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider         text NOT NULL,
  key_encrypted    text NOT NULL,
  key_mask         text NOT NULL,
  modelo_preferido text,
  active           boolean NOT NULL DEFAULT true,
  last_tested_at   timestamptz,
  last_error       text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, provider)
);

CREATE INDEX IF NOT EXISTS user_ai_keys_user_idx ON user_ai_keys (user_id, active);

ALTER TABLE ai_usage ADD COLUMN IF NOT EXISTS byok boolean NOT NULL DEFAULT false;
