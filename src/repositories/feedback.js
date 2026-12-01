// Repositório de avaliações e reportes de erro das questões (tabela question_feedback). Só SQL.
import { one, many, query } from '../db.js';

export const avaliar = (setId, i, userId, banca, materia, nota) => one(
  `INSERT INTO question_feedback(set_id,q_index,user_id,banca,materia,rating) VALUES ($1,$2,$3,$4,$5,$6)
   ON CONFLICT (set_id,q_index,user_id) DO UPDATE SET rating=EXCLUDED.rating, updated_at=now() RETURNING *`, [setId, i, userId, banca, materia, nota]);

export const reportesNas24h = async (userId) =>
  (await one("SELECT count(*)::int AS n FROM question_feedback WHERE user_id=$1 AND report_status <> 'none' AND updated_at > now() - interval '24 hours'", [userId])).n;

export const situacaoDoReporte = (setId, i, userId) =>
  one('SELECT report_status FROM question_feedback WHERE set_id=$1 AND q_index=$2 AND user_id=$3', [setId, i, userId]);

export const registrarReporte = (setId, i, userId, banca, materia, motivo) => one(
  `INSERT INTO question_feedback(set_id,q_index,user_id,banca,materia,report_reason,report_status) VALUES ($1,$2,$3,$4,$5,$6,'pending')
   ON CONFLICT (set_id,q_index,user_id) DO UPDATE SET report_reason=EXCLUDED.report_reason, report_status='pending', report_result=NULL, updated_at=now() RETURNING *`,
  [setId, i, userId, banca, materia, motivo]);

export const doSimulado = (setId, userId) => many(
  'SELECT q_index, rating, report_status, report_reason, report_result FROM question_feedback WHERE set_id=$1 AND user_id=$2',
  [setId, userId]
);

export const buscar = (id) => one(
  'SELECT id, set_id, q_index, user_id, report_reason, report_status FROM question_feedback WHERE id=$1',
  [id]
);

/** Fecha o reporte: confirmed | rejected | failed, com o resultado da verificação. */
export const concluirReporte = (id, situacao, resultado) =>
  query('UPDATE question_feedback SET report_status=$2, report_result=$3, updated_at=now() WHERE id=$1', [id, situacao, JSON.stringify(resultado)]);

/**
 * Aprendizado por banca/matéria: até 2 questões bem avaliadas (públicas ou do próprio aluno)
 * e até 3 lições de erros confirmados (sem expor enunciado privado de outro aluno).
 */
export const aprendizadoPorBanca = ({ banca, materia = null, userId = null }) => many(
  `(
     SELECT 'positivo' AS tipo,
            coalesce(f.materia, s.materia) AS materia,
            (s.questoes->f.q_index)->>'enunciado' AS enunciado,
            (s.questoes->f.q_index)->'alternativas' AS alternativas,
            (s.questoes->f.q_index)->>'gabarito' AS gabarito,
            NULL::text AS explicacao
     FROM question_feedback f
     JOIN question_sets s ON s.id = f.set_id
     WHERE f.banca = $1
       AND f.rating = 1
       AND f.report_status NOT IN ('pending', 'confirmed')
       AND ($2::text IS NULL OR f.materia ILIKE $2 OR s.materia ILIKE $2)
       AND (s.origem = 'prova_real' OR ($3::uuid IS NOT NULL AND s.user_id = $3))
       AND jsonb_typeof(s.questoes->f.q_index) = 'object'
       AND coalesce((s.questoes->f.q_index)->>'anulada', 'false') <> 'true'
     ORDER BY CASE WHEN s.origem = 'prova_real' THEN 0 ELSE 1 END, f.updated_at DESC
     LIMIT 2
   )
   UNION ALL
   (
     SELECT 'evitar' AS tipo,
            coalesce(f.materia, s.materia) AS materia,
            CASE WHEN ($3::uuid IS NOT NULL AND s.user_id = $3) OR s.origem = 'prova_real'
                 THEN (s.questoes->f.q_index)->>'enunciado'
                 ELSE NULL END AS enunciado,
            NULL::jsonb AS alternativas,
            NULL::text AS gabarito,
            f.report_result->>'explicacao' AS explicacao
     FROM question_feedback f
     JOIN question_sets s ON s.id = f.set_id
     WHERE f.banca = $1
       AND f.report_status = 'confirmed'
       AND ($2::text IS NULL OR f.materia ILIKE $2 OR s.materia ILIKE $2)
       AND coalesce(f.report_result->>'explicacao', '') <> ''
     ORDER BY f.updated_at DESC
     LIMIT 3
   )`,
  [banca, materia ? `%${materia}%` : null, userId || null]
);
