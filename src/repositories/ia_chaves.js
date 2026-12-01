// Repositório de chaves de IA próprias do aluno (BYOK). Só SQL.
import { one, many, query } from '../db.js';

const COLS_PUBLICAS = `id, user_id, provider, key_mask, modelo_preferido, active, last_tested_at, last_error, created_at, updated_at`;

export const listarPorUsuario = (userId) => many(
  `SELECT ${COLS_PUBLICAS} FROM user_ai_keys WHERE user_id = $1 ORDER BY created_at ASC`,
  [userId],
);

export const buscarComSegredo = (userId, provider) => one(
  `SELECT id, user_id, provider, key_encrypted, key_mask, modelo_preferido, active, last_tested_at, last_error
   FROM user_ai_keys WHERE user_id = $1 AND provider = $2`,
  [userId, provider],
);

export const listarAtivasPorUsuario = (userId) => many(
  `SELECT provider, key_encrypted, modelo_preferido
   FROM user_ai_keys WHERE user_id = $1 AND active = true ORDER BY updated_at DESC`,
  [userId],
);

export const salvar = ({ userId, provider, keyEncrypted, keyMask, modeloPreferido = null, active = true }) => one(
  `INSERT INTO user_ai_keys (user_id, provider, key_encrypted, key_mask, modelo_preferido, active, last_error)
   VALUES ($1, $2, $3, $4, $5, $6, null)
   ON CONFLICT (user_id, provider) DO UPDATE SET
     key_encrypted = EXCLUDED.key_encrypted,
     key_mask = EXCLUDED.key_mask,
     modelo_preferido = EXCLUDED.modelo_preferido,
     active = EXCLUDED.active,
     last_error = null,
     updated_at = now()
   RETURNING ${COLS_PUBLICAS}`,
  [userId, provider, keyEncrypted, keyMask, modeloPreferido || null, Boolean(active)],
);

export const atualizarConfig = (userId, provider, { active, modeloPreferido }) => one(
  `UPDATE user_ai_keys
   SET active = coalesce($3, active),
       modelo_preferido = CASE WHEN $4::boolean THEN $5 ELSE modelo_preferido END,
       updated_at = now()
   WHERE user_id = $1 AND provider = $2
   RETURNING ${COLS_PUBLICAS}`,
  [userId, provider, active === undefined ? null : Boolean(active), modeloPreferido !== undefined, modeloPreferido || null],
);

export const registrarTeste = (userId, provider, { ok, error = null }) => query(
  `UPDATE user_ai_keys
   SET last_tested_at = now(),
       last_error = $3,
       updated_at = now()
   WHERE user_id = $1 AND provider = $2`,
  [userId, provider, ok ? null : String(error || 'Falha ao validar a chave.').slice(0, 300)],
);

export const remover = async (userId, provider) => {
  const { rowCount } = await query('DELETE FROM user_ai_keys WHERE user_id = $1 AND provider = $2', [userId, provider]);
  return rowCount > 0;
};
