-- =========================================================
-- HelpConcurso — 029: Base de conhecimento, Fase 2 (docs/ARQUITETURA-CONHECIMENTO.md)
-- Perfis consolidados e versionados por banca/matéria + catálogo de padrões de cobrança
-- =========================================================

CREATE TABLE IF NOT EXISTS perfil_banca (
  banca                    text NOT NULL,
  materia                  text NOT NULL DEFAULT '',
  versao                   int NOT NULL DEFAULT 1,
  base_provas              int NOT NULL DEFAULT 0,
  base_questoes            int NOT NULL DEFAULT 0,
  caracteristicas          jsonb NOT NULL DEFAULT '[]'::jsonb,
  padroes                  jsonb NOT NULL DEFAULT '[]'::jsonb,
  pegadinhas               jsonb NOT NULL DEFAULT '[]'::jsonb,
  pegadinhas_reais         jsonb NOT NULL DEFAULT '[]'::jsonb,
  comandos_reais           jsonb NOT NULL DEFAULT '[]'::jsonb,
  dispositivos_reais       jsonb NOT NULL DEFAULT '[]'::jsonb,
  dist_habilidades         jsonb NOT NULL DEFAULT '{}'::jsonb,
  tamanho_medio_enunciado  int NOT NULL DEFAULT 0,
  gerado_em                timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (banca, materia)
);

CREATE TABLE IF NOT EXISTS padroes_cobranca (
  id          bigserial PRIMARY KEY,
  banca       text NOT NULL,
  materia     text NOT NULL DEFAULT '',
  topico      text NOT NULL DEFAULT '',
  tipo        text NOT NULL,
  descricao   text NOT NULL,
  exemplos    jsonb NOT NULL DEFAULT '[]'::jsonb,
  frequencia  int NOT NULL DEFAULT 1,
  ultima_vez  timestamptz,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (banca, materia, topico, tipo)
);

CREATE INDEX IF NOT EXISTS padroes_cobranca_lookup_idx
  ON padroes_cobranca(banca, materia, frequencia DESC);
