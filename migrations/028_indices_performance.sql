-- =========================================================
-- HelpConcurso — 028: Índices para chaves estrangeiras, filtros e ordenação
-- =========================================================

CREATE INDEX IF NOT EXISTS prova_questoes_prova_idx
  ON prova_questoes(prova_id, numero NULLS LAST, created_at);

CREATE INDEX IF NOT EXISTS prova_questoes_sem_rotulo_idx
  ON prova_questoes(prova_id)
  WHERE comando IS NULL AND NOT flagged;

CREATE INDEX IF NOT EXISTS prova_questoes_divergencias_idx
  ON prova_questoes(prova_id)
  WHERE consenso_gabarito = false AND NOT anulada;

CREATE INDEX IF NOT EXISTS question_feedback_user_report_idx
  ON question_feedback(user_id, updated_at DESC)
  WHERE report_status <> 'none';

CREATE INDEX IF NOT EXISTS question_feedback_user_created_idx
  ON question_feedback(user_id, created_at);

CREATE INDEX IF NOT EXISTS materials_user_edital_idx
  ON materials(user_id, edital_id)
  WHERE edital_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS question_sets_user_edital_idx
  ON question_sets(user_id, edital_id)
  WHERE edital_id IS NOT NULL;
