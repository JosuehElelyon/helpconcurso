// Integração com o Mercado Pago (API REST oficial v1)
// Suporte nativo a Pix instantâneo e consulta de pagamentos com liberação automática
import crypto from 'node:crypto';
import { config } from '../config.js';

const MP_API_URL = 'https://api.mercadopago.com';

/** Cria um pagamento via Pix para o pedido de plano */
export async function criarPagamentoPix({ pedidoId, valor, descricao, pagador = {}, expiraEmMinutos = 60 }) {
  const token = config.mercadopago.accessToken;
  if (!token) {
    return {
      ativo: false,
      gateway: 'manual',
      gatewayId: null,
      status: 'pending',
      pixCopiaCola: null,
      pixQrCodeBase64: null,
      checkoutUrl: null,
      expiraEm: null,
      gatewayRaw: null,
    };
  }

  const nome = String(pagador.nome || 'Aluno HelpConcurso').trim();
  const partesNome = nome.split(/\s+/);
  const firstName = partesNome[0] || 'Aluno';
  const lastName = partesNome.slice(1).join(' ') || 'HelpConcurso';
  const expiraEm = new Date(Date.now() + expiraEmMinutos * 60 * 1000).toISOString();

  const payload = {
    transaction_amount: Number(Number(valor).toFixed(2)),
    description: String(descricao || 'HelpConcurso — Assinatura de Plano').slice(0, 120),
    payment_method_id: 'pix',
    payer: {
      email: pagador.email,
      first_name: firstName,
      last_name: lastName,
    },
    external_reference: String(pedidoId),
    notification_url: `${config.appUrl}/api/v1/webhooks/mercadopago`,
    date_of_expiration: expiraEm,
  };

  const res = await fetch(`${MP_API_URL}/v1/payments`, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${token}`,
      'X-Idempotency-Key': String(pedidoId),
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
  });

  const data = await res.json();
  if (!res.ok) {
    const msg = data.message || data.error || 'Falha ao comunicar com o Mercado Pago';
    console.error('[mercadopago] Erro ao criar pagamento Pix:', msg, data);
    throw new Error(`Erro no Mercado Pago: ${msg}`);
  }

  const txData = data.point_of_interaction?.transaction_data || {};
  return {
    ativo: true,
    gateway: 'mercadopago',
    gatewayId: String(data.id),
    status: data.status,
    pixCopiaCola: txData.qr_code || null,
    pixQrCodeBase64: txData.qr_code_base64 || null,
    checkoutUrl: txData.ticket_url || null,
    expiraEm: data.date_of_expiration || expiraEm,
    gatewayRaw: {
      id: data.id,
      status: data.status,
      status_detail: data.status_detail,
      payment_method_id: data.payment_method_id,
    },
  };
}

/** Consulta os dados de um pagamento no Mercado Pago pelo ID da transação */
export async function consultarPagamento(paymentId) {
  const token = config.mercadopago.accessToken;
  if (!token || !paymentId) return null;

  const res = await fetch(`${MP_API_URL}/v1/payments/${encodeURIComponent(paymentId)}`, {
    method: 'GET',
    headers: {
      'Authorization': `Bearer ${token}`,
    },
  });

  if (!res.ok) {
    console.warn(`[mercadopago] Pagamento ${paymentId} não encontrado ou erro na API (${res.status})`);
    return null;
  }

  return res.json();
}

/** Valida a assinatura do webhook do Mercado Pago (se configurado o segredo) */
export function validarAssinaturaWebhook({ xSignature, xRequestId, dataId }) {
  const secret = config.mercadopago.webhookSecret;
  if (!secret || !xSignature) return true; // Se o secret não foi fornecido, a autenticação é garantida pela consulta direta ao MP

  try {
    const parts = Object.fromEntries(xSignature.split(',').map((part) => {
      const [k, v] = part.split('=');
      return [k.trim(), v ? v.trim() : ''];
    }));

    const ts = parts.ts;
    const v1 = parts.v1;
    if (!ts || !v1) return false;

    // Manifest: "id:[data.id_url];request-id:[x-request-id_header];ts:[ts_header];"
    const manifest = `id:${dataId};request-id:${xRequestId};ts:${ts};`;
    const hmac = crypto.createHmac('sha256', secret).update(manifest).digest('hex');
    return hmac === v1;
  } catch (e) {
    console.warn('[mercadopago] Falha ao verificar x-signature:', e.message);
    return false;
  }
}

/** Garante Customer no Mercado Pago e associa um token de cartão (Customer & Cards API) para cobrança recorrente. */
export async function salvarCartaoClienteMercadoPago({ email, nome, token }) {
  const accessToken = config.mercadopago.accessToken;
  if (!accessToken || !token) return null;

  const headers = {
    'Authorization': `Bearer ${accessToken}`,
    'Content-Type': 'application/json',
  };

  let customerId = null;
  const searchRes = await fetch(`${MP_API_URL}/v1/customers/search?email=${encodeURIComponent(email)}`, { headers });
  if (searchRes.ok) {
    const searchData = await searchRes.json();
    customerId = searchData?.results?.[0]?.id || null;
  }

  if (!customerId) {
    const partes = String(nome || 'Aluno HelpConcurso').trim().split(/\s+/);
    const createCust = await fetch(`${MP_API_URL}/v1/customers`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        email,
        first_name: partes[0] || 'Aluno',
        last_name: partes.slice(1).join(' ') || 'HelpConcurso',
      }),
    });
    const custData = await createCust.json();
    if (!createCust.ok) {
      throw new Error(custData.message || 'Falha ao cadastrar pagador no Mercado Pago.');
    }
    customerId = String(custData.id);
  }

  const cardRes = await fetch(`${MP_API_URL}/v1/customers/${encodeURIComponent(customerId)}/cards`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ token }),
  });
  const cardData = await cardRes.json();
  if (!cardRes.ok) {
    throw new Error(cardData.message || 'Não foi possível validar o cartão no Mercado Pago.');
  }

  return {
    customerId: String(customerId),
    cardId: String(cardData.id),
    brand: cardData.payment_method?.id || null,
    last4: cardData.last_four_digits || null,
    expMonth: cardData.expiration_month || null,
    expYear: cardData.expiration_year || null,
    holderName: cardData.cardholder?.name || nome,
  };
}

/** Remove um cartão salvo do Customer no Mercado Pago (best-effort). */
export async function removerCartaoClienteMercadoPago({ customerId, cardId }) {
  const accessToken = config.mercadopago.accessToken;
  if (!accessToken || !customerId || !cardId) return;
  try {
    await fetch(`${MP_API_URL}/v1/customers/${encodeURIComponent(customerId)}/cards/${encodeURIComponent(cardId)}`, {
      method: 'DELETE',
      headers: { 'Authorization': `Bearer ${accessToken}` },
    });
  } catch { /* remoção remota é best-effort; registro local já foi removido */ }
}

/** Cobra uma assinatura usando cartão salvo no Customer do Mercado Pago (ou token novo de cartão). */
export async function criarPagamentoCartaoSalvo({ pedidoId, valor, descricao, customerId, cardId = null, brand = null, email, token = null }) {
  const accessToken = config.mercadopago.accessToken;
  if (!accessToken || (!customerId && !token)) {
    return { ativo: false, aprovado: false, status: 'pending', statusDetail: null, gatewayId: null, gatewayRaw: null };
  }

  const payload = {
    transaction_amount: Number(Number(valor).toFixed(2)),
    description: String(descricao || 'HelpConcurso — Assinatura de Plano').slice(0, 120),
    installments: 1,
    payer: customerId ? { type: 'customer', id: customerId, email } : { email },
    external_reference: String(pedidoId),
    notification_url: `${config.appUrl}/api/v1/webhooks/mercadopago`,
  };
  if (token) payload.token = token;
  if (cardId && !token) payload.payer.card_id = cardId;
  if (brand && brand !== 'outro') payload.payment_method_id = brand;

  const res = await fetch(`${MP_API_URL}/v1/payments`, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
      'X-Idempotency-Key': String(pedidoId),
    },
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.message || `Falha na cobrança do cartão (Mercado Pago ${res.status}).`);
  }

  return {
    ativo: true,
    aprovado: data.status === 'approved',
    status: data.status || 'pending',
    statusDetail: data.status_detail || null,
    gatewayId: data.id ? String(data.id) : null,
    gatewayRaw: data,
  };
}
