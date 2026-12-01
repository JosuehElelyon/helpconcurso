// Direitos do titular (LGPD, art. 18) e aceite dos termos: exportar dados, excluir a conta, registrar aceite.
import { HttpError } from '../lib/http.js';
import { checkPassword, hashPassword, publicUser } from '../lib/auth.js';
import { deleteFile } from '../lib/storage.js';
import { versaoDosTermos } from '../lib/termos.js';
import { PLANOS, planoDoUsuario } from '../lib/planos.js';
import { sendUpgradePedidoEmail } from '../lib/mailer.js';
import { config } from '../config.js';
import { generationQuota } from './quota.js';
import { criarPedidoUpgrade, obterPedidoPendente, listarCartoesUsuario } from './pagamentos.js';
import { obterMetas } from './metas.js';
import { summary as resumoEstrelas } from './stars.js';
import { listarConfigIa } from './byok.js';
import * as contas from '../repositories/contas.js';
import * as usuarios from '../repositories/usuarios.js';
import * as planos from '../repositories/planos.js';
export { obterMetas, atualizarMetas } from './metas.js';

export const aceitarTermos = (user) => contas.registrarAceiteTermos(user.id, versaoDosTermos());

/** Portabilidade: todos os dados pessoais do aluno num JSON. */
export async function exportarDados(user) {
  return { geradoEm: new Date().toISOString(), formato: 'HelpConcurso — exportação de dados pessoais (LGPD art. 18, V)', ...(await contas.dadosDoAluno(user.id)) };
}

/**
 * Eliminação: confere a senha, apaga a conta (cascata no banco) e os arquivos do aluno no S3.
 * Admin não se exclui por aqui (evita ficar sem administrador por engano).
 */
export async function excluirConta(user, senha) {
  if (user.role === 'ADMIN') throw new HttpError(403, 'Conta de administrador não pode ser excluída por aqui.');
  const hash = await contas.hashDaSenha(user.id);
  if (!hash || !(await checkPassword(String(senha || ''), hash))) throw new HttpError(400, 'Senha incorreta.');
  const arquivos = await contas.arquivosDoAluno(user.id);
  await contas.excluirUsuario(user.id);
  // Arquivos depois do banco: se o S3 falhar, a conta já não existe e o arquivo fica órfão (registrado no log)
  for (const k of arquivos) await deleteFile(k).catch((e) => console.error('[ERRO-INTERNO] [LGPD] arquivo não apagado ao excluir conta:', k, e.message));
  return { ok: true, arquivosApagados: arquivos.length };
}

// ---------- Minha conta ----------
const perfil = (u) => ({
  ...publicUser(u),
  telefone: u.telefone || '', concursoAlvo: u.concurso_alvo || '', bancaPreferida: u.banca_preferida || '',
  dataProva: u.data_prova ? new Date(u.data_prova).toISOString().slice(0, 10) : '', metaDiaria: u.meta_diaria || null,
  membroDesde: u.created_at,
});

/** Tela "Minha conta": perfil, gamificação, plano, cartões recorrentes, uso de hoje e pedido de upgrade pendente. */
export async function visaoConta(u) {
  const plano = planoDoUsuario(u);
  const [uso, pedido, contagem, metasDados, estrelasDados, cartoes, iaConfig] = await Promise.all([
    generationQuota(u),
    planos.pendenteDoAluno(u.id),
    contas.contagemEditaisECadernos(u.id),
    obterMetas(u),
    resumoEstrelas(u.id),
    listarCartoesUsuario(u.id),
    listarConfigIa(u.id),
  ]);
  const g = metasDados.gamificacao || {};
  return {
    perfil: perfil(u),
    plano: { id: plano.id, nome: plano.nome, ate: plano.id === u.plano ? u.plano_ate : null, limites: plano.limites },
    uso: { simuladosHoje: uso.usedToday, dificeisHoje: uso.dificeisHoje, creditosExtras: uso.bonus, editais: contagem.editais, cadernos: contagem.cadernos },
    gamificacao: {
      xp: g.xp || 0,
      nivelId: g.nivelId || 'desbravador',
      proximoNivelId: g.proximoNivelId || null,
      xpParaProximo: g.xpParaProximo || 0,
      progressoNivelPct: g.progressoNivelPct || 0,
      estrelasTotal: estrelasDados.total || 0,
      estrelasSaldo: estrelasDados.balance || 0,
      nivelComunitario: estrelasDados.level?.nome || 'Iniciante',
      nivelComunitarioIcone: estrelasDados.level?.icone || '☆',
      sequenciaAtual: metasDados.sequencia?.atual || 0,
      sequenciaRecorde: metasDados.sequencia?.recorde || 0,
      totalRespondidas: g.totalRespondidas || 0,
      totalAcertos: g.totalAcertos || 0,
      taxaAcertoHistorico: g.taxaAcertoHistorico || 0,
      diasAtivos: g.diasAtivos || 0,
    },
    cartoes,
    iaConfig,
    assinatura: {
      ativa: Boolean(u.assinatura_recorrente),
      periodicidade: u.assinatura_periodicidade || null,
      falhas: Number(u.assinatura_falhas || 0),
      ultimoErro: u.assinatura_ultimo_erro || null,
    },
    cobrancaConfig: {
      mercadoPagoPublicKey: config.mercadopago.publicKey || null,
      gatewayAtivo: Boolean(config.mercadopago.accessToken),
    },
    pedidoPendente: pedido ? {
      ...pedido,
      valor: Number(pedido.valor),
      valorOriginal: pedido.valor_original != null ? Number(pedido.valor_original) : Number(pedido.valor),
      descontoEstrelas: Number(pedido.desconto_estrelas || 0),
      estrelasUsadas: Number(pedido.estrelas_usadas || 0),
      metodoPagamento: pedido.metodo_pagamento || 'pix',
      planoNome: PLANOS[pedido.plano]?.nome || pedido.plano,
    } : null,
  };
}

export async function atualizarPerfil(user, dados) {
  let u = await usuarios.atualizarPerfil(user.id, dados);
  if (typeof dados.assinaturaRecorrente === 'boolean') {
    await planos.configurarAssinatura(user.id, { ativa: dados.assinaturaRecorrente });
    u = await usuarios.buscar(user.id);
  }
  return visaoConta(u);
}

/** Confere a senha atual e grava a nova (invalida as outras sessões). Devolve o usuário para renovar a sessão. */
export async function trocarSenha(user, senhaAtual, novaSenha) {
  const hash = await contas.hashDaSenha(user.id);
  if (!hash || !(await checkPassword(senhaAtual, hash))) throw new HttpError(400, 'Senha atual incorreta.');
  return usuarios.definirSenha(user.id, await hashPassword(novaSenha));
}

/** Troca o avatar e só depois apaga o arquivo antigo (se a gravação falhar, o aluno não fica sem foto). */
export async function trocarAvatar(userId, avatarUrl, avatarKey) {
  const antigo = await usuarios.avatar(userId);
  const u = await usuarios.definirAvatar(userId, avatarUrl, avatarKey);
  if (antigo?.avatar_key && antigo.avatar_key !== avatarKey) await deleteFile(antigo.avatar_key).catch(() => {});
  return visaoConta(u);
}

/** Pedido de upgrade: aplica estrelas se solicitado e cobra via Cartão salvo ou Pix (ou cria pedido manual). */
export async function pedirUpgrade(user, plano, periodicidade, opcoes = {}) {
  const pedido = await criarPedidoUpgrade(user, plano, periodicidade, opcoes);
  const atualizado = (await usuarios.buscar(user.id)) || user;
  return { pedido, conta: await visaoConta(atualizado) };
}

export async function cancelarUpgrade(user) {
  await planos.cancelarPendenteDoAluno(user.id);
  return visaoConta(user);
}

export const obterPedidoUpgrade = (userId) => obterPedidoPendente(userId);

/** Foto de perfil pública (rota sem login, usada em <img>). */
export const avatarPublico = (userId) => usuarios.avatar(userId);
