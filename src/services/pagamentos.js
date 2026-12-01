// Serviço de Pagamentos, Cartões Recorrentes, Desconto com Estrelas e Assinaturas (Mercado Pago)
import { HttpError } from '../lib/http.js';
import { PLANOS, calcularDescontoEstrelas } from '../lib/planos.js';
import { config } from '../config.js';
import * as planosRepo from '../repositories/planos.js';
import * as cartoesRepo from '../repositories/cartoes.js';
import * as estrelasRepo from '../repositories/estrelas.js';
import { registerJob } from '../jobs/queue.js';
import {
  criarPagamentoPix,
  criarPagamentoCartaoSalvo,
  consultarPagamento,
  validarAssinaturaWebhook,
  salvarCartaoClienteMercadoPago,
  removerCartaoClienteMercadoPago,
} from '../lib/mercadopago.js';
import { sendUpgradePedidoEmail, sendPlanoAtivadoEmail } from '../lib/mailer.js';

export function formatarPedido(p) {
  if (!p) return null;
  const valor = Number(p.valor);
  const valorOriginal = p.valor_original != null ? Number(p.valor_original) : valor;
  return {
    id: p.id,
    plano: p.plano,
    planoNome: PLANOS[p.plano]?.nome || p.plano,
    periodicidade: p.periodicidade,
    valor,
    valorOriginal,
    descontoEstrelas: Number(p.desconto_estrelas || 0),
    estrelasUsadas: Number(p.estrelas_usadas || 0),
    metodoPagamento: p.metodo_pagamento || 'pix',
    paymentMethodId: p.payment_method_id || null,
    status: p.status,
    gateway: p.gateway || 'manual',
    pixCopiaCola: p.pix_copia_cola || null,
    pixQrCodeBase64: p.pix_qr_code_base64 || null,
    checkoutUrl: p.checkout_url || null,
    expiraEm: p.expira_em || null,
    pagoEm: p.pago_em || null,
    createdAt: p.created_at,
  };
}

function cartaoVencido(c) {
  const agora = new Date();
  const ano = agora.getUTCFullYear();
  const mes = agora.getUTCMonth() + 1;
  return c.exp_year < ano || (c.exp_year === ano && c.exp_month < mes);
}

/** Cria pedido de upgrade (Pix ou Cartão salvo), aplicando desconto opcional com estrelas. */
export async function criarPedidoUpgrade(user, plano, periodicidade, {
  usarEstrelas = false,
  metodoPagamento = 'pix',
  cartaoId = null,
  cardToken = null,
} = {}) {
  if (user.role === 'ADMIN') {
    throw new HttpError(400, 'Administradores já têm acesso completo.');
  }

  const p = PLANOS[plano];
  if (!p || plano === 'gratis') {
    throw new HttpError(400, 'Plano inválido para upgrade.');
  }
  if (!['mensal', 'anual'].includes(periodicidade)) {
    throw new HttpError(400, 'Periodicidade inválida (use mensal ou anual).');
  }
  if (!['pix', 'cartao'].includes(metodoPagamento)) {
    throw new HttpError(400, 'Forma de pagamento inválida.');
  }

  let cartao = null;
  if (metodoPagamento === 'cartao') {
    const lista = await cartoesRepo.listarPorUsuario(user.id);
    cartao = cartaoId ? lista.find((c) => c.id === cartaoId) : lista.find((c) => c.is_default) || lista[0];
    if (!cartao) throw new HttpError(400, 'Cadastre um cartão antes de pagar no cartão.');
    if (!cartao.recorrente_ativo) throw new HttpError(400, 'A cobrança recorrente está pausada para este cartão.');
    if (cartaoVencido(cartao)) throw new HttpError(400, 'Este cartão está com a validade vencida.');
  }

  const valorBase = periodicidade === 'anual' ? p.precoAnual : p.precoMensal;
  const saldoInfo = usarEstrelas ? await estrelasRepo.saldo(user.id) : null;
  const calc = calcularDescontoEstrelas({
    valorBase,
    saldoEstrelas: saldoInfo?.stars_balance || 0,
    usarEstrelas,
    porReal: config.stars.porReal,
    descontoMaxPct: config.stars.descontoMaxPct,
  });

  let pedido;
  try {
    pedido = await planosRepo.pedirUpgrade(user.id, plano, periodicidade, calc.valorFinal, {
      valorOriginal: calc.valorOriginal,
      descontoEstrelas: calc.descontoValor,
      estrelasUsadas: calc.estrelasUsadas,
      metodoPagamento,
      paymentMethodId: cartao?.id || null,
    });
  } catch (err) {
    if (err?.isSaldoEstrelas) throw new HttpError(400, err.message);
    throw err;
  }

  if (metodoPagamento === 'cartao') {
    const temCartaoNoGateway = Boolean(config.mercadopago.accessToken && ((cartao.gateway_customer_id && cartao.gateway_card_id) || cardToken));
    if (temCartaoNoGateway) {
      let cobranca;
      try {
        cobranca = await criarPagamentoCartaoSalvo({
          pedidoId: pedido.id,
          valor: calc.valorFinal,
          descricao: `HelpConcurso — Assinatura Plano ${p.nome} (${periodicidade})`,
          customerId: cartao.gateway_customer_id,
          cardId: cartao.gateway_card_id,
          brand: cartao.brand,
          email: user.email,
          token: cardToken,
        });
      } catch (err) {
        await planosRepo.cancelarPendenteDoAluno(user.id).catch(() => {});
        throw new HttpError(402, err.message || 'Pagamento recusado no cartão. Suas estrelas não foram descontadas.');
      }

      if (cobranca.aprovado) {
        const ativ = await planosRepo.aprovarEAtivarPlano(pedido.id, user.id, plano, periodicidade, {
          gatewayId: cobranca.gatewayId,
          gatewayRaw: cobranca.gatewayRaw,
          ativarRecorrencia: true,
        });
        if (ativ?.usuario) {
          sendPlanoAtivadoEmail(ativ.usuario, { plano: p.nome, ate: ativ.usuario.plano_ate });
          return formatarPedido(ativ.pedido);
        }
      } else if (cobranca.status === 'rejected' || cobranca.status === 'cancelled') {
        await planosRepo.cancelarPendenteDoAluno(user.id).catch(() => {});
        throw new HttpError(402, `Pagamento no cartão não aprovado (${cobranca.statusDetail || cobranca.status}).`);
      } else if (cobranca.ativo && cobranca.gatewayId) {
        pedido = await planosRepo.atualizarDadosGateway(pedido.id, {
          gateway: 'mercadopago',
          gatewayId: cobranca.gatewayId,
          pixCopiaCola: null,
          pixQrCodeBase64: null,
          checkoutUrl: null,
          expiraEm: null,
          gatewayRaw: cobranca.gatewayRaw,
        });
      }
      return formatarPedido(pedido);
    }

    // Sem credencial de gateway ativa (desenvolvimento/manual): avisa admin para confirmação
    for (const to of config.adminEmails || []) {
      sendUpgradePedidoEmail(to, { aluno: user, plano: p.nome, periodicidade, valor: calc.valorFinal });
    }
    return formatarPedido(pedido);
  }

  // Pix instantâneo via Mercado Pago
  if (config.mercadopago.accessToken) {
    try {
      const pix = await criarPagamentoPix({
        pedidoId: pedido.id,
        valor: calc.valorFinal,
        descricao: `HelpConcurso — Assinatura Plano ${p.nome} (${periodicidade})`,
        pagador: {
          email: user.email,
          nome: user.name,
        },
        expiraEmMinutos: 60,
      });

      if (pix.ativo && pix.gatewayId) {
        pedido = await planosRepo.atualizarDadosGateway(pedido.id, {
          gateway: 'mercadopago',
          gatewayId: pix.gatewayId,
          pixCopiaCola: pix.pixCopiaCola,
          pixQrCodeBase64: pix.pixQrCodeBase64,
          checkoutUrl: pix.checkoutUrl,
          expiraEm: pix.expiraEm,
          gatewayRaw: pix.gatewayRaw,
        });
      }
    } catch (err) {
      console.warn('[pagamentos] Falha ao gerar Pix no Mercado Pago, mantendo pedido manual:', err.message);
    }
  } else {
    for (const to of config.adminEmails || []) {
      sendUpgradePedidoEmail(to, { aluno: user, plano: p.nome, periodicidade, valor: calc.valorFinal });
    }
  }

  return formatarPedido(pedido);
}

/** Consulta o pedido pendente do aluno com os dados do Pix */
export async function obterPedidoPendente(userId) {
  const p = await planosRepo.pendenteDoAluno(userId);
  return formatarPedido(p);
}

/** Cancela o pedido de upgrade pendente */
export async function cancelarPedidoUpgrade(userId) {
  await planosRepo.cancelarPendenteDoAluno(userId);
  return { ok: true };
}

/**
 * Processa notificações assíncronas (Webhooks) do Mercado Pago.
 * Verifica o status diretamente na API oficial e ativa o plano imediatamente com idempotência.
 */
export async function processarWebhookMercadoPago({ body = {}, query = {}, headers = {} }) {
  const paymentId = body.data?.id || query['data.id'] || query.id || body.id;
  const topic = query.topic || body.type || body.action;

  if (!paymentId) {
    return { processado: false, motivo: 'sem_id' };
  }

  // Se houver segredo de webhook configurado, valida a assinatura
  const xSignature = headers['x-signature'];
  const xRequestId = headers['x-request-id'];
  if (config.mercadopago.webhookSecret && !validarAssinaturaWebhook({ xSignature, xRequestId, dataId: paymentId })) {
    throw new HttpError(401, 'Assinatura inválida no webhook.');
  }

  // Consulta o pagamento na API oficial do Mercado Pago para validação definitiva
  const pagamento = await consultarPagamento(paymentId);
  if (!pagamento) {
    return { processado: false, motivo: 'pagamento_nao_encontrado_no_mp' };
  }

  // Só prossegue se o pagamento foi aprovado
  if (pagamento.status !== 'approved') {
    return { processado: true, status: pagamento.status };
  }

  const pedidoId = pagamento.external_reference;
  let pedido = null;

  if (pedidoId && /^[0-9a-f-]{36}$/i.test(pedidoId)) {
    pedido = await planosRepo.buscarPedido(pedidoId);
  }
  if (!pedido) {
    pedido = await planosRepo.buscarPorGatewayId(String(paymentId));
  }

  if (!pedido) {
    console.warn(`[pagamentos] Webhook MP: Pedido não localizado para o pagamento ${paymentId}`);
    return { processado: false, motivo: 'pedido_nao_localizado' };
  }

  if (pedido.status !== 'pendente') {
    return { processado: true, status: pedido.status, jaDecidido: true };
  }

  // Ativação atômica com idempotência (ativa recorrência automática se o pagamento foi no cartão)
  const ativarRecorrencia = pedido.metodo_pagamento === 'cartao' ? true : null;
  const res = await planosRepo.aprovarEAtivarPlano(
    pedido.id,
    pedido.user_id,
    pedido.plano,
    pedido.periodicidade,
    { gatewayId: String(paymentId), gatewayRaw: pagamento, ativarRecorrencia }
  );

  if (res && res.usuario) {
    console.log(`[pagamentos] Plano ${res.pedido.plano} ativado com sucesso para ${res.usuario.email} via Mercado Pago (Pix)`);
    sendPlanoAtivadoEmail(res.usuario, {
      plano: PLANOS[res.pedido.plano]?.nome || res.pedido.plano,
      ate: res.usuario.plano_ate,
    });
  }

  return { processado: true, status: 'aprovado', pedidoId: pedido.id };
}

// ---------- Cartões de Crédito para Cobrança Recorrente ----------
export function formatarCartao(r) {
  if (!r) return null;
  return {
    id: r.id,
    gateway: r.gateway,
    brand: r.brand,
    last4: r.last4,
    expMonth: Number(r.exp_month),
    expYear: Number(r.exp_year),
    holderName: r.holder_name,
    docLast4: r.doc_last4 || null,
    isDefault: Boolean(r.is_default),
    recorrenteAtivo: Boolean(r.recorrente_ativo),
    conectadoGateway: Boolean(r.gateway_card_id),
    createdAt: r.created_at,
  };
}

export const cobrancaConfigPublica = () => ({
  mercadoPagoPublicKey: config.mercadopago.publicKey || null,
  gatewayAtivo: Boolean(config.mercadopago.accessToken),
});

export const descontoEstrelasConfig = (user) => ({
  porReal: config.stars.porReal,
  descontoMaxPct: config.stars.descontoMaxPct,
  saldo: Number(user?.stars_balance || 0),
});

export async function listarCartoesUsuario(userId) {
  const rows = await cartoesRepo.listarPorUsuario(userId);
  return rows.map(formatarCartao);
}

export async function adicionarCartaoRecorrente(user, payload) {
  const agora = new Date();
  const anoAtual = agora.getUTCFullYear();
  const mesAtual = agora.getUTCMonth() + 1;
  if (payload.expYear < anoAtual || (payload.expYear === anoAtual && payload.expMonth < mesAtual)) {
    throw new HttpError(400, 'Este cartão está com a validade vencida.');
  }

  let gateway = config.mercadopago.accessToken ? 'mercadopago' : 'sandbox';
  let gatewayCustomerId = null;
  let gatewayCardId = null;
  let brand = payload.brand.toLowerCase();
  let last4 = payload.last4;
  let expMonth = payload.expMonth;
  let expYear = payload.expYear;
  let holderName = payload.holderName;

  if (config.mercadopago.accessToken && payload.cardToken) {
    try {
      const mp = await salvarCartaoClienteMercadoPago({
        email: user.email,
        nome: payload.holderName,
        token: payload.cardToken,
      });
      if (mp) {
        gateway = 'mercadopago';
        gatewayCustomerId = mp.customerId;
        gatewayCardId = mp.cardId;
        brand = (mp.brand || brand).toLowerCase();
        last4 = mp.last4 || last4;
        expMonth = mp.expMonth || expMonth;
        expYear = mp.expYear || expYear;
        holderName = mp.holderName || holderName;
      }
    } catch (err) {
      throw new HttpError(400, err.message || 'Falha ao validar cartão no gateway de pagamento.');
    }
  }

  const row = await cartoesRepo.adicionarComoPadrao(user.id, {
    gateway,
    gatewayCustomerId,
    gatewayCardId,
    brand,
    last4,
    expMonth,
    expYear,
    holderName,
    docLast4: payload.docLast4 || null,
    recorrenteAtivo: payload.recorrenteAtivo !== false,
  });

  return formatarCartao(row);
}

export async function atualizarCartaoRecorrente(userId, cardId, { recorrenteAtivo, isDefault }) {
  const row = await cartoesRepo.atualizar(cardId, userId, { recorrenteAtivo, isDefault });
  if (!row) throw new HttpError(404, 'Cartão não encontrado.');
  return formatarCartao(row);
}

export async function removerCartaoRecorrente(userId, cardId) {
  const removido = await cartoesRepo.remover(cardId, userId);
  if (!removido) throw new HttpError(404, 'Cartão não encontrado.');
  if (removido.gateway_customer_id && removido.gateway_card_id) {
    await removerCartaoClienteMercadoPago({
      customerId: removido.gateway_customer_id,
      cardId: removido.gateway_card_id,
    });
  }
  return { ok: true };
}

// ---------- Renovação Automática Recorrente ----------
export async function processarRenovacoesPendentes(cobrarFn = criarPagamentoCartaoSalvo) {
  if (!config.mercadopago.accessToken && cobrarFn === criarPagamentoCartaoSalvo) {
    return { processadas: 0, renovadas: 0, falhas: 0 };
  }
  const alvos = await planosRepo.listarParaRenovacao(20);
  let renovadas = 0, falhas = 0;

  for (const al of alvos) {
    const p = PLANOS[al.plano];
    if (!p) continue;
    if (cartaoVencido(al)) {
      await planosRepo.registrarFalhaRenovacao(al.user_id, 'Cartão padrão vencido.');
      falhas++;
      continue;
    }
    const per = al.periodicidade === 'anual' ? 'anual' : 'mensal';
    const valor = per === 'anual' ? p.precoAnual : p.precoMensal;
    try {
      const pedido = await planosRepo.pedirUpgrade(al.user_id, al.plano, per, valor, {
        valorOriginal: valor,
        metodoPagamento: 'cartao',
        paymentMethodId: al.payment_method_id,
        gateway: 'mercadopago',
      });
      const res = await cobrarFn({
        pedidoId: pedido.id,
        valor,
        descricao: `HelpConcurso — Renovação Plano ${p.nome} (${per})`,
        customerId: al.gateway_customer_id,
        cardId: al.gateway_card_id,
        brand: al.brand,
        email: al.email,
      });
      if (res?.aprovado) {
        const ativ = await planosRepo.aprovarEAtivarPlano(pedido.id, al.user_id, al.plano, per, {
          gatewayId: res.gatewayId,
          gatewayRaw: res.gatewayRaw,
          ativarRecorrencia: true,
        });
        if (ativ?.usuario) sendPlanoAtivadoEmail(ativ.usuario, { plano: p.nome, ate: ativ.usuario.plano_ate });
        renovadas++;
      } else {
        await planosRepo.cancelarPendenteDoAluno(al.user_id).catch(() => {});
        await planosRepo.registrarFalhaRenovacao(al.user_id, res?.statusDetail || res?.status || 'Cobrança não aprovada.');
        falhas++;
      }
    } catch (err) {
      await planosRepo.cancelarPendenteDoAluno(al.user_id).catch(() => {});
      await planosRepo.registrarFalhaRenovacao(al.user_id, err.message);
      falhas++;
    }
  }
  return { processadas: alvos.length, renovadas, falhas };
}

registerJob('assinatura.renovar', {
  run: async () => {
    const r = await processarRenovacoesPendentes();
    if (r.processadas) console.log(`[pagamentos] renovação recorrente: ${r.renovadas} renovadas, ${r.falhas} falha(s) de ${r.processadas}`);
  },
  maxAttempts: 2,
  prioridade: -3,
});
