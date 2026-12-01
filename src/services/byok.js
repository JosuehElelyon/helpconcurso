// Serviço de chaves próprias de IA (BYOK — Bring Your Own Key).
import { HttpError } from '../lib/http.js';
import { criptografarChave, descriptografarChave, mascararChave } from '../lib/crypto-chaves.js';
import { BYOK_PROVIDERS, BYOK_PROVIDER_MAP } from '../ai/byok-providers.js';
import { testarConexaoChave } from '../ai/index.js';
import * as iaChaves from '../repositories/ia_chaves.js';

export const PROVEDORES_BYOK_IDS = BYOK_PROVIDERS.map((p) => p.id);

function formatarChavePublica(row) {
  return {
    id: row.id,
    provider: row.provider,
    keyMask: row.key_mask,
    modeloPreferido: row.modelo_preferido || null,
    active: Boolean(row.active),
    lastTestedAt: row.last_tested_at || null,
    lastError: row.last_error || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export async function listarConfigIa(userId) {
  const rows = await iaChaves.listarPorUsuario(userId);
  return {
    providers: BYOK_PROVIDERS,
    keys: rows.map(formatarChavePublica),
  };
}

export async function salvarChaveIa(userId, { provider, apiKey, modeloPreferido = null, active = true }) {
  const meta = BYOK_PROVIDER_MAP.get(provider);
  if (!meta) throw new HttpError(400, 'Provedor de IA não suportado.');
  const limpa = String(apiKey || '').trim();
  if (limpa.length < 12 || limpa.length > 512 || /\s/.test(limpa)) {
    throw new HttpError(400, 'Chave de API inválida. Confira se copiou o token completo sem espaços.');
  }
  const modelo = modeloPreferido ? String(modeloPreferido).trim().slice(0, 120) : null;
  const keyEncrypted = criptografarChave(limpa);
  const keyMask = mascararChave(limpa);
  const saved = await iaChaves.salvar({ userId, provider, keyEncrypted, keyMask, modeloPreferido: modelo, active });
  return { key: formatarChavePublica(saved), ...(await listarConfigIa(userId)) };
}

export async function atualizarChaveIa(userId, provider, { active, modeloPreferido }) {
  if (!BYOK_PROVIDER_MAP.has(provider)) throw new HttpError(400, 'Provedor de IA não suportado.');
  const modelo = modeloPreferido === undefined ? undefined : (modeloPreferido ? String(modeloPreferido).trim().slice(0, 120) : null);
  const updated = await iaChaves.atualizarConfig(userId, provider, { active, modeloPreferido: modelo });
  if (!updated) throw new HttpError(404, 'Chave não encontrada para este provedor.');
  return { key: formatarChavePublica(updated), ...(await listarConfigIa(userId)) };
}

export async function removerChaveIa(userId, provider) {
  if (!BYOK_PROVIDER_MAP.has(provider)) throw new HttpError(400, 'Provedor de IA não suportado.');
  const ok = await iaChaves.remover(userId, provider);
  if (!ok) throw new HttpError(404, 'Chave não encontrada para este provedor.');
  return { ok: true, ...(await listarConfigIa(userId)) };
}

export async function testarChaveIa(userId, { provider, apiKey = null, model = null }) {
  const meta = BYOK_PROVIDER_MAP.get(provider);
  if (!meta) throw new HttpError(400, 'Provedor de IA não suportado.');
  let segredo = apiKey ? String(apiKey).trim() : null;
  let salva = false;
  let modeloSalvo = null;
  if (!segredo) {
    const row = await iaChaves.buscarComSegredo(userId, provider);
    if (!row) throw new HttpError(404, 'Nenhuma chave salva para este provedor. Informe a chave para testar.');
    segredo = descriptografarChave(row.key_encrypted);
    modeloSalvo = row.modelo_preferido || null;
    salva = true;
  } else {
    const existente = await iaChaves.buscarComSegredo(userId, provider);
    if (existente) salva = true;
  }
  if (segredo.length < 12 || /\s/.test(segredo)) {
    throw new HttpError(400, 'Chave de API inválida. Confira se copiou o token completo sem espaços.');
  }
  const resultado = await testarConexaoChave({ provider, apiKey: segredo, model: model || modeloSalvo });
  if (salva && !apiKey) {
    await iaChaves.registrarTeste(userId, provider, { ok: resultado.ok, error: resultado.error });
  }
  return { resultado, ...(await listarConfigIa(userId)) };
}
