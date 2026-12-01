// Dados do próprio usuário: estrelas, perfil ("Minha conta"), senha, plano e pedido de upgrade
import { Router } from 'express';
import { senhaLimit, avatarLimit, exportarLimit } from '../middleware/limites.js';
import { z } from 'zod';
import { ah, parseBody, HttpError } from '../lib/http.js';
import { requireAuth, publicUser, setSession, clearSession } from '../lib/auth.js';
import * as Contas from '../services/contas.js';
import * as Metas from '../services/metas.js';
import * as Pagamentos from '../services/pagamentos.js';
import * as Byok from '../services/byok.js';
import { summary, redeem } from '../services/stars.js';
import { resumoHoje } from '../services/atividade.js';
import { obterDesempenhoCompleto } from '../services/desempenho.js';
import { catalogoPlanos, planoDoUsuario } from '../lib/planos.js';
import { BANCA } from '../lib/bancas.js';
import { zodEstrategia } from '../lib/estrategia.js';
import { scanText, SEV } from '../security/index.js';
import { scanWithClamAV } from '../security/antivirus.js';
import { uploader, fileOf } from '../lib/upload.js';
import { putFile, makeKey } from '../lib/storage.js';
import { PRESET_AVATARS, MAX_AVATAR_BYTES, detectImageType, stripImageMetadata } from '../lib/avatars.js';

const r = Router();
r.use(requireAuth);

r.get('/estrelas', ah(async (req, res) => res.json(await summary(req.user.id))));
r.post('/estrelas/trocar', ah(async (req, res) => {
  const b = parseBody(z.object({ geracoes: z.coerce.number().int().min(1, 'Quantidade inválida.').max(50) }), req.body);
  res.json(await redeem(req.user.id, b.geracoes));
}));

// Tela "Hoje": meta diária, sequência de dias de estudo, últimos 7 dias e contagem até a prova
r.get('/hoje', ah(async (req, res) => res.json(await resumoHoje(req.user))));

// Painel Visual de Desempenho, Produtividade, Horas e Radar da Banca
r.get('/desempenho', ah(async (req, res) => res.json(await obterDesempenhoCompleto(req.user, req.query.editalId))));

// Texto livre do aluno: tamanho limitado e varrido (pode vir a entrar em prompt — ex.: concurso alvo)
const textoLivre = (max) => z.string().trim().max(max).optional().default('')
  .refine((v) => SEV[scanText(v).severity] < SEV.medium, 'Conteúdo não permitido.');

const schemaEstrategia = zodEstrategia(z);

// ---------- Metas & Planejamento de Estudos ----------
r.get('/metas', ah(async (req, res) => res.json(await Metas.obterMetas(req.user))));
r.patch('/metas', ah(async (req, res) => {
  const b = parseBody(z.object({
    metaDiaria: z.coerce.number().int().min(0, 'Meta diária deve ser zero ou positiva.').max(500, 'Meta máxima de 500 questões/dia.').optional().nullable(),
    concursoAlvo: textoLivre(120),
    bancaPreferida: z.string().trim().optional().default('').refine((v) => !v || BANCA[v], 'Banca inválida.'),
    dataProva: z.string().trim().optional().default('').refine((v) => !v || /^\d{4}-\d{2}-\d{2}$/.test(v), 'Data inválida.'),
    estrategia: schemaEstrategia.optional().nullable(),
  }), req.body);
  res.json(await Metas.atualizarMetas(req.user, b));
}));

// ---------- Minha conta ----------
const contaView = (u) => Contas.visaoConta(u);

r.get('/conta', ah(async (req, res) => res.json(await contaView(req.user))));

r.patch('/conta', ah(async (req, res) => {
  const b = parseBody(z.object({
    name: z.string().trim().min(2, 'Informe seu nome.').max(80).refine((v) => SEV[scanText(v).severity] < SEV.medium, 'Nome com conteúdo não permitido.'),
    telefone: z.string().trim().max(20).regex(/^[\d\s()+-]*$/, 'Telefone inválido.').optional().default(''),
    concursoAlvo: textoLivre(120),
    bancaPreferida: z.string().trim().optional().default('').refine((v) => !v || BANCA[v], 'Banca inválida.'),
    dataProva: z.string().trim().optional().default('').refine((v) => !v || /^\d{4}-\d{2}-\d{2}$/.test(v), 'Data inválida.'),
    metaDiaria: z.coerce.number().int().min(0).max(500).optional().nullable(),
    assinaturaRecorrente: z.boolean().optional(),
  }), req.body);
  res.json(await Contas.atualizarPerfil(req.user, b));
}));

r.post('/conta/senha', senhaLimit, ah(async (req, res) => {
  const b = parseBody(z.object({ senhaAtual: z.string().min(1, 'Informe a senha atual.'), novaSenha: z.string().min(8, 'A nova senha precisa ter ao menos 8 caracteres.').max(200) }), req.body);
  setSession(res, await Contas.trocarSenha(req.user, b.senhaAtual, b.novaSenha));
  res.json({ ok: true });
}));

// ---------- LGPD: aceite dos termos, portabilidade e eliminação ----------
r.post('/termos/aceite', ah(async (req, res) => res.json({ user: publicUser(await Contas.aceitarTermos(req.user)) })));

r.get('/exportar', exportarLimit, ah(async (req, res) => {
  res.set('Content-Disposition', `attachment; filename="helpconcurso-meus-dados-${new Date().toISOString().slice(0, 10)}.json"`);
  res.json(await Contas.exportarDados(req.user));
}));

r.delete('/conta', senhaLimit, ah(async (req, res) => {
  const b = parseBody(z.object({
    senha: z.string().min(1, 'Informe sua senha.'),
    confirmacao: z.literal('EXCLUIR', { errorMap: () => ({ message: 'Digite EXCLUIR para confirmar.' }) }),
  }), req.body);
  const out = await Contas.excluirConta(req.user, b.senha);
  clearSession(res);
  res.json(out);
}));

// ---------- Avatar ----------

r.get('/avatar/presets', ah(async (_req, res) => res.json({ presets: PRESET_AVATARS })));


const presetIds = PRESET_AVATARS.map((p) => p.id);
r.patch('/avatar/preset', ah(async (req, res) => {
  const b = parseBody(z.object({ preset: z.string().refine((p) => presetIds.includes(p), 'Avatar pré-definido inválido.') }), req.body);
  res.json(await Contas.trocarAvatar(req.user.id, `/avatars/${b.preset}`, null));
}));

r.post('/avatar', avatarLimit, uploader([{ name: 'avatar', maxCount: 1 }], { maxMb: MAX_AVATAR_BYTES / (1024 * 1024) }), ah(async (req, res) => {
  const f = fileOf(req, 'avatar');
  if (!f) throw new HttpError(400, 'Selecione uma imagem para o avatar.');
  const detected = detectImageType(f.buffer);
  if (!detected) throw new HttpError(400, 'Formato inválido. Envie uma imagem PNG, JPEG, WebP ou GIF.');
  let limpa;
  try { limpa = stripImageMetadata(f.buffer, detected.ext); } catch { throw new HttpError(400, 'Imagem corrompida. Tente outra foto.'); }

  const av = await scanWithClamAV(limpa);
  if (av.status === 'infected') throw new HttpError(400, 'Arquivo rejeitado pelo antivírus.');
  if (av.status === 'error') throw new HttpError(500, 'Não foi possível verificar a segurança da imagem.');

  const key = makeKey('avatars', `avatar-${req.user.id}.${detected.ext}`);
  await putFile(key, limpa, detected.mime);
  res.json(await Contas.trocarAvatar(req.user.id, `/api/v1/users/${req.user.id}/avatar?t=${Date.now()}`, key));
}));

r.delete('/avatar', ah(async (req, res) => res.json(await Contas.trocarAvatar(req.user.id, null, null))));

// ---------- Planos ----------
r.get('/planos', ah(async (req, res) => res.json({
  planos: catalogoPlanos(),
  atual: planoDoUsuario(req.user).id,
  descontoEstrelas: Pagamentos.descontoEstrelasConfig(req.user),
})));

// Pedido de upgrade: Pix ou cartão salvo (Mercado Pago), com desconto opcional por estrelas
r.get('/conta/upgrade', ah(async (req, res) => {
  res.json({ pedido: await Contas.obterPedidoUpgrade(req.user.id) });
}));
r.post('/conta/upgrade', ah(async (req, res) => {
  const b = parseBody(z.object({
    plano: z.enum(['essencial', 'aprovacao']),
    periodicidade: z.enum(['mensal', 'anual']),
    usarEstrelas: z.boolean().optional().default(false),
    metodoPagamento: z.enum(['pix', 'cartao']).optional().default('pix'),
    cartaoId: z.string().uuid().optional().nullable(),
    cardToken: z.string().trim().min(4).max(200).optional().nullable(),
  }), req.body);
  res.status(201).json(await Contas.pedirUpgrade(req.user, b.plano, b.periodicidade, b));
}));
r.delete('/conta/upgrade', ah(async (req, res) => {
  res.json(await Contas.cancelarUpgrade(req.user));
}));

// ---------- Cartões para Cobrança Recorrente (PCI-safe: nunca recebe PAN/CVV em claro) ----------
const BANDEIRAS_CARTAO = ['visa', 'mastercard', 'elo', 'amex', 'hipercard', 'outro'];

r.get('/conta/cartoes', ah(async (req, res) => {
  res.json({
    cartoes: await Pagamentos.listarCartoesUsuario(req.user.id),
    cobrancaConfig: Pagamentos.cobrancaConfigPublica(),
  });
}));

r.post('/conta/cartoes', ah(async (req, res) => {
  const b = parseBody(z.object({
    brand: z.enum(BANDEIRAS_CARTAO).default('outro'),
    last4: z.string().regex(/^\d{4}$/, 'Últimos 4 dígitos inválidos.'),
    expMonth: z.coerce.number().int().min(1, 'Mês de validade inválido.').max(12, 'Mês de validade inválido.'),
    expYear: z.coerce.number().int().min(2024, 'Ano de validade inválido.').max(2100),
    holderName: z.string().trim().min(3, 'Informe o nome impresso no cartão.').max(120)
      .refine((v) => SEV[scanText(v).severity] < SEV.medium, 'Nome com conteúdo não permitido.'),
    docLast4: z.string().regex(/^\d{4}$/).optional().nullable(),
    cardToken: z.string().trim().min(4).max(200).optional().nullable(),
    recorrenteAtivo: z.boolean().optional().default(true),
  }).strict('Não envie número completo ou CVV do cartão.'), req.body);

  const cartao = await Pagamentos.adicionarCartaoRecorrente(req.user, b);
  res.status(201).json({ cartao, conta: await Contas.visaoConta(req.user) });
}));

r.patch('/conta/cartoes/:id', ah(async (req, res) => {
  const { id } = parseBody(z.object({ id: z.string().uuid('Identificador de cartão inválido.') }), req.params);
  const b = parseBody(z.object({
    recorrenteAtivo: z.boolean().optional(),
    isDefault: z.boolean().optional(),
  }).refine((x) => x.recorrenteAtivo !== undefined || x.isDefault !== undefined, 'Informe a alteração desejada.'), req.body);

  const cartao = await Pagamentos.atualizarCartaoRecorrente(req.user.id, id, b);
  res.json({ cartao, conta: await Contas.visaoConta(req.user) });
}));

r.delete('/conta/cartoes/:id', ah(async (req, res) => {
  const { id } = parseBody(z.object({ id: z.string().uuid('Identificador de cartão inválido.') }), req.params);
  await Pagamentos.removerCartaoRecorrente(req.user.id, id);
  res.json({ ok: true, conta: await Contas.visaoConta(req.user) });
}));

// ---------- Minha IA (BYOK — Bring Your Own Key) ----------
const BYOK_PROVIDER_ENUM = z.enum(Byok.PROVEDORES_BYOK_IDS);

r.get('/ia', ah(async (req, res) => {
  res.json(await Byok.listarConfigIa(req.user.id));
}));

r.put('/ia', ah(async (req, res) => {
  const b = parseBody(z.object({
    provider: BYOK_PROVIDER_ENUM,
    apiKey: z.string().trim().min(12, 'Informe uma chave de API válida.').max(512),
    modeloPreferido: z.string().trim().max(120).optional().nullable(),
    active: z.boolean().optional().default(true),
  }), req.body);
  const out = await Byok.salvarChaveIa(req.user.id, b);
  res.json({ ...out, conta: await Contas.visaoConta(req.user) });
}));

r.patch('/ia/:provider', ah(async (req, res) => {
  const { provider } = parseBody(z.object({ provider: BYOK_PROVIDER_ENUM }), req.params);
  const b = parseBody(z.object({
    active: z.boolean().optional(),
    modeloPreferido: z.string().trim().max(120).optional().nullable(),
  }).refine((x) => x.active !== undefined || x.modeloPreferido !== undefined, 'Informe a alteração desejada.'), req.body);
  const out = await Byok.atualizarChaveIa(req.user.id, provider, b);
  res.json({ ...out, conta: await Contas.visaoConta(req.user) });
}));

r.post('/ia/testar', ah(async (req, res) => {
  const b = parseBody(z.object({
    provider: BYOK_PROVIDER_ENUM,
    apiKey: z.string().trim().min(12, 'Chave de API inválida.').max(512).optional().nullable(),
    model: z.string().trim().max(120).optional().nullable(),
  }), req.body);
  const out = await Byok.testarChaveIa(req.user.id, b);
  res.json({ ...out, conta: await Contas.visaoConta(req.user) });
}));

r.delete('/ia/:provider', ah(async (req, res) => {
  const { provider } = parseBody(z.object({ provider: BYOK_PROVIDER_ENUM }), req.params);
  const out = await Byok.removerChaveIa(req.user.id, provider);
  res.json({ ...out, conta: await Contas.visaoConta(req.user) });
}));

export default r;
