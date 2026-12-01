-- =========================================================
-- HelpConcurso — 030: Assinatura recorrente + desconto com estrelas
-- =========================================================

ALTER TABLE plano_pedidos
  ADD COLUMN IF NOT EXISTS valor_original     numeric(10,2),
  ADD COLUMN IF NOT EXISTS desconto_estrelas  numeric(10,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS estrelas_usadas    int NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS metodo_pagamento   text NOT NULL DEFAULT 'pix',
  ADD COLUMN IF NOT EXISTS payment_method_id  uuid REFERENCES user_payment_methods(id) ON DELETE SET NULL;

ALTER TABLE plano_pedidos DROP CONSTRAINT IF EXISTS plano_pedidos_metodo_check;
ALTER TABLE plano_pedidos ADD CONSTRAINT plano_pedidos_metodo_check
  CHECK (metodo_pagamento IN ('pix', 'cartao', 'manual'));

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS assinatura_recorrente       boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS assinatura_periodicidade    text,
  ADD COLUMN IF NOT EXISTS assinatura_falhas           int NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS assinatura_ultima_tentativa timestamptz,
  ADD COLUMN IF NOT EXISTS assinatura_ultimo_erro      text;

ALTER TABLE users DROP CONSTRAINT IF EXISTS users_assinatura_periodicidade_check;
ALTER TABLE users ADD CONSTRAINT users_assinatura_periodicidade_check
  CHECK (assinatura_periodicidade IS NULL OR assinatura_periodicidade IN ('mensal', 'anual'));

CREATE INDEX IF NOT EXISTS users_assinatura_renovacao_idx
  ON users(plano_ate)
  WHERE assinatura_recorrente = true;
