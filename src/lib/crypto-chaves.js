// Criptografia simétrica autenticada (AES-256-GCM) para chaves de IA próprias do aluno (BYOK).
// A chave em claro nunca é gravada no banco nem devolvida pela API; apenas uma máscara parcial vai ao front.
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from 'node:crypto';
import { config } from '../config.js';

const VERSAO = 'v1';
const ALGO = 'aes-256-gcm';

function derivarChave(segredoExplicito) {
  const base = segredoExplicito ?? config.byokSecret ?? config.jwtSecret;
  if (!base || String(base).length < 16) {
    throw new Error('BYOK_SECRET ou JWT_SECRET é obrigatório para criptografar chaves de IA.');
  }
  if (config.byokSecret && !segredoExplicito) {
    return createHash('sha256').update(`helpconcurso:byok:explicit:${base}`).digest();
  }
  return createHmac('sha256', String(base)).update('helpconcurso:byok:v1').digest();
}

export function criptografarChave(textoPlano, segredo) {
  const limpo = String(textoPlano || '').trim();
  if (!limpo) throw new Error('Chave de API vazia.');
  const key = derivarChave(segredo);
  const iv = randomBytes(12);
  const cipher = createCipheriv(ALGO, key, iv);
  const enc = Buffer.concat([cipher.update(limpo, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${VERSAO}:${iv.toString('base64')}:${tag.toString('base64')}:${enc.toString('base64')}`;
}

export function descriptografarChave(pacote, segredo) {
  const parts = String(pacote || '').split(':');
  if (parts.length !== 4 || parts[0] !== VERSAO) throw new Error('Formato de chave criptografada inválido.');
  const [, ivB64, tagB64, encB64] = parts;
  const key = derivarChave(segredo);
  const decipher = createDecipheriv(ALGO, key, Buffer.from(ivB64, 'base64'));
  decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
  const plain = Buffer.concat([decipher.update(Buffer.from(encB64, 'base64')), decipher.final()]);
  return plain.toString('utf8');
}

export function mascararChave(chave) {
  const s = String(chave || '').trim();
  if (!s) return '';
  if (s.length <= 8) return '••••' + s.slice(-2);
  const prefixo = s.slice(0, Math.min(6, s.length - 6));
  const sufixo = s.slice(-4);
  return `${prefixo}••••${sufixo}`;
}
