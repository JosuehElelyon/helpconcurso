// Repositório dos pedidos de plano (tabela plano_pedidos) e da ativação/recorrência do plano no usuário. Só SQL.
import crypto from 'node:crypto';
import { one, many, query, transacao } from '../db.js';

export const listarPedidos = () => many(
  `SELECT pp.id, pp.plano, pp.periodicidade, pp.valor, pp.valor_original, pp.desconto_estrelas, pp.estrelas_usadas,
          pp.metodo_pagamento, pp.status, pp.gateway, pp.gateway_id, pp.pago_em, pp.pix_copia_cola, pp.created_at,
          u.id AS user_id, u.name, u.email, u.avatar_url, u.plano AS plano_atual, u.plano_ate
   FROM plano_pedidos pp JOIN users u ON u.id = pp.user_id
   ORDER BY (pp.status = 'pendente') DESC, pp.created_at DESC LIMIT 200`);

export const buscarPedido = (id) =>
  one(`SELECT pp.id, pp.user_id, pp.plano, pp.periodicidade, pp.valor, pp.valor_original, pp.desconto_estrelas,
              pp.estrelas_usadas, pp.metodo_pagamento, pp.payment_method_id, pp.status, pp.gateway, pp.gateway_id,
              u.name, u.email, u.plano AS plano_atual, u.plano_ate
       FROM plano_pedidos pp JOIN users u ON u.id = pp.user_id WHERE pp.id = $1`, [id]);

export const buscarPorGatewayId = (gatewayId) =>
  one(`SELECT pp.id, pp.user_id, pp.plano, pp.periodicidade, pp.valor, pp.valor_original, pp.desconto_estrelas,
              pp.estrelas_usadas, pp.metodo_pagamento, pp.payment_method_id, pp.status, pp.gateway, pp.gateway_id,
              u.name, u.email, u.plano AS plano_atual, u.plano_ate
       FROM plano_pedidos pp JOIN users u ON u.id = pp.user_id WHERE pp.gateway_id = $1`, [gatewayId]);

export const pedidoPendente = (id) => one(
  "SELECT id, user_id, plano, periodicidade, estrelas_usadas, metodo_pagamento FROM plano_pedidos WHERE id=$1 AND status='pendente'",
  [id]
);

export const decidirPedido = (id, status, adminId) =>
  query('UPDATE plano_pedidos SET status=$2, decidido_por=$3, decidido_em=now() WHERE id=$1', [id, status, adminId]);

export const recusarComEstorno = (id, adminId) => transacao(async (c) => {
  const r = await c.query(
    `UPDATE plano_pedidos SET status='recusado', decidido_por=$2, decidido_em=now()
     WHERE id=$1 AND status='pendente' RETURNING id, user_id, estrelas_usadas`,
    [id, adminId]
  );
  if (!r.rowCount) return null;
  const p = r.rows[0];
  if (p.estrelas_usadas > 0) {
    await c.query('UPDATE users SET stars_balance = stars_balance + $2, updated_at=now() WHERE id=$1', [p.user_id, p.estrelas_usadas]);
    await c.query(
      'INSERT INTO star_events(user_id, kind, stars, ref_id, note) VALUES ($1,$2,$3,$4,$5)',
      [p.user_id, 'estorno_plano', p.estrelas_usadas, `${p.id}:${crypto.randomUUID()}`, 'Estorno de estrelas por recusa do pedido']
    );
  }
  return p;
});

export const aprovarPedidoComGateway = (pedidoId, { gatewayId = null, gatewayRaw = null } = {}) =>
  one(`UPDATE plano_pedidos
       SET status='aprovado', decidido_em=now(), pago_em=now(),
           gateway_id=coalesce($2, gateway_id), gateway_raw=coalesce($3, gateway_raw)
       WHERE id=$1 AND status='pendente'
       RETURNING *`, [pedidoId, gatewayId, gatewayRaw ? JSON.stringify(gatewayRaw) : null]);

/** Aprovação e ativação atômica com idempotência para gateways e webhooks */
export const aprovarEAtivarPlano = (pedidoId, userId, plano, periodicidade, { gatewayId = null, gatewayRaw = null, ativarRecorrencia = null } = {}) =>
  transacao(async (c) => {
    const ped = await c.query(
      `UPDATE plano_pedidos
       SET status='aprovado', decidido_em=now(), pago_em=now(),
           gateway_id=coalesce($2, gateway_id), gateway_raw=coalesce($3, gateway_raw)
       WHERE id=$1 AND status='pendente'
       RETURNING *`,
      [pedidoId, gatewayId, gatewayRaw ? JSON.stringify(gatewayRaw) : null]
    );
    if (!ped.rowCount) return null;
    const usr = await c.query(
      `UPDATE users SET plano=$2,
         plano_ate = greatest(coalesce(CASE WHEN plano=$2 THEN plano_ate END, now()), now()) + (CASE WHEN $3='anual' THEN interval '1 year' ELSE interval '1 month' END),
         assinatura_recorrente = coalesce($4, assinatura_recorrente),
         assinatura_periodicidade = CASE WHEN $4 IS TRUE THEN $3 WHEN $4 IS FALSE THEN NULL ELSE assinatura_periodicidade END,
         assinatura_falhas = 0,
         assinatura_ultimo_erro = NULL,
         updated_at=now()
       WHERE id=$1 RETURNING *`,
      [userId, plano, periodicidade, ativarRecorrencia]
    );
    return { pedido: ped.rows[0], usuario: usr.rows[0] };
  });

export const atualizarDadosGateway = (pedidoId, { gateway, gatewayId, pixCopiaCola, pixQrCodeBase64, checkoutUrl, expiraEm, gatewayRaw }) =>
  one(`UPDATE plano_pedidos
       SET gateway=$2, gateway_id=$3, pix_copia_cola=$4, pix_qr_code_base64=$5,
           checkout_url=$6, expira_em=$7, gateway_raw=$8
       WHERE id=$1
       RETURNING *`,
    [pedidoId, gateway, gatewayId, pixCopiaCola, pixQrCodeBase64, checkoutUrl, expiraEm, gatewayRaw ? JSON.stringify(gatewayRaw) : null]);

/** Ativa o plano; renovação do mesmo plano soma ao período que ainda resta. */
export const ativarPlano = (userId, plano, periodicidade) => one(
  `UPDATE users SET plano=$2,
     plano_ate = greatest(coalesce(CASE WHEN plano=$2 THEN plano_ate END, now()), now()) + (CASE WHEN $3='anual' THEN interval '1 year' ELSE interval '1 month' END),
     updated_at=now() WHERE id=$1 RETURNING *`, [userId, plano, periodicidade]);

export const pendenteDoAluno = (userId) =>
  one(`SELECT id, plano, periodicidade, valor, valor_original, desconto_estrelas, estrelas_usadas,
              metodo_pagamento, payment_method_id, status, gateway, gateway_id,
              pix_copia_cola, pix_qr_code_base64, checkout_url, expira_em, created_at
       FROM plano_pedidos WHERE user_id=$1 AND status='pendente'`, [userId]);

/** Cria o pedido de upgrade ou troca o pendente (um pendente por aluno), reservando/estornando estrelas em transação. */
export const pedirUpgrade = (userId, plano, periodicidade, valor, {
  valorOriginal = null,
  descontoEstrelas = 0,
  estrelasUsadas = 0,
  metodoPagamento = 'pix',
  paymentMethodId = null,
  gateway = 'manual',
  gatewayId = null,
  pixCopiaCola = null,
  pixQrCodeBase64 = null,
  checkoutUrl = null,
  expiraEm = null,
  gatewayRaw = null,
} = {}) => transacao(async (c) => {
  const prev = await c.query(
    "SELECT id, estrelas_usadas FROM plano_pedidos WHERE user_id=$1 AND status='pendente' FOR UPDATE",
    [userId]
  );
  if (prev.rowCount && prev.rows[0].estrelas_usadas > 0) {
    const est = prev.rows[0].estrelas_usadas;
    await c.query('UPDATE users SET stars_balance = stars_balance + $2, updated_at=now() WHERE id=$1', [userId, est]);
    await c.query(
      'INSERT INTO star_events(user_id, kind, stars, ref_id, note) VALUES ($1,$2,$3,$4,$5)',
      [userId, 'estorno_plano', est, `${prev.rows[0].id}:${crypto.randomUUID()}`, 'Estorno ao substituir pedido de plano']
    );
  }

  if (estrelasUsadas > 0) {
    const deb = await c.query(
      'UPDATE users SET stars_balance = stars_balance - $2, updated_at=now() WHERE id=$1 AND stars_balance >= $2 RETURNING stars_balance',
      [userId, estrelasUsadas]
    );
    if (!deb.rowCount) {
      throw Object.assign(new Error('Saldo de estrelas insuficiente para aplicar o desconto.'), { status: 400, isSaldoEstrelas: true });
    }
  }

  const r = await c.query(
    `INSERT INTO plano_pedidos(
       user_id, plano, periodicidade, valor, valor_original, desconto_estrelas, estrelas_usadas,
       metodo_pagamento, payment_method_id, gateway, gateway_id, pix_copia_cola, pix_qr_code_base64,
       checkout_url, expira_em, gateway_raw
     )
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)
     ON CONFLICT (user_id) WHERE status = 'pendente'
     DO UPDATE SET plano=EXCLUDED.plano, periodicidade=EXCLUDED.periodicidade, valor=EXCLUDED.valor,
                   valor_original=EXCLUDED.valor_original, desconto_estrelas=EXCLUDED.desconto_estrelas,
                   estrelas_usadas=EXCLUDED.estrelas_usadas, metodo_pagamento=EXCLUDED.metodo_pagamento,
                   payment_method_id=EXCLUDED.payment_method_id,
                   gateway=EXCLUDED.gateway, gateway_id=EXCLUDED.gateway_id,
                   pix_copia_cola=EXCLUDED.pix_copia_cola, pix_qr_code_base64=EXCLUDED.pix_qr_code_base64,
                   checkout_url=EXCLUDED.checkout_url, expira_em=EXCLUDED.expira_em,
                   gateway_raw=EXCLUDED.gateway_raw, created_at=now()
     RETURNING *`,
    [
      userId, plano, periodicidade, valor, valorOriginal ?? valor, descontoEstrelas, estrelasUsadas,
      metodoPagamento, paymentMethodId, gateway, gatewayId, pixCopiaCola, pixQrCodeBase64,
      checkoutUrl, expiraEm, gatewayRaw ? JSON.stringify(gatewayRaw) : null,
    ]
  );

  const ped = r.rows[0];
  if (estrelasUsadas > 0) {
    await c.query(
      'INSERT INTO star_events(user_id, kind, stars, ref_id, note) VALUES ($1,$2,$3,$4,$5)',
      [userId, 'desconto_plano', -estrelasUsadas, `${ped.id}:${crypto.randomUUID()}`, `Desconto no plano ${plano}`]
    );
  }
  return ped;
});

export const cancelarPendenteDoAluno = (userId) => transacao(async (c) => {
  const r = await c.query(
    "UPDATE plano_pedidos SET status='cancelado', decidido_em=now() WHERE user_id=$1 AND status='pendente' RETURNING id, estrelas_usadas",
    [userId]
  );
  if (r.rowCount && r.rows[0].estrelas_usadas > 0) {
    const est = r.rows[0].estrelas_usadas;
    await c.query('UPDATE users SET stars_balance = stars_balance + $2, updated_at=now() WHERE id=$1', [userId, est]);
    await c.query(
      'INSERT INTO star_events(user_id, kind, stars, ref_id, note) VALUES ($1,$2,$3,$4,$5)',
      [userId, 'estorno_plano', est, `${r.rows[0].id}:${crypto.randomUUID()}`, 'Estorno de estrelas ao cancelar pedido']
    );
  }
  return r.rowCount > 0;
});

export const listarParaRenovacao = (limite = 20) => many(
  `SELECT u.id AS user_id, u.name, u.email, u.plano, u.assinatura_periodicidade AS periodicidade, u.plano_ate, u.assinatura_falhas,
          pm.id AS payment_method_id, pm.gateway_customer_id, pm.gateway_card_id, pm.brand, pm.exp_month, pm.exp_year
   FROM users u
   JOIN user_payment_methods pm ON pm.user_id = u.id AND pm.is_default = true AND pm.recorrente_ativo = true
   WHERE u.assinatura_recorrente = true
     AND u.plano IN ('essencial', 'aprovacao')
     AND u.plano_ate IS NOT NULL
     AND u.plano_ate <= now() + interval '12 hours'
     AND u.assinatura_falhas < 3
     AND (u.assinatura_ultima_tentativa IS NULL OR u.assinatura_ultima_tentativa < now() - interval '6 hours')
     AND pm.gateway_customer_id IS NOT NULL
     AND pm.gateway_card_id IS NOT NULL
   ORDER BY u.plano_ate ASC
   LIMIT $1`,
  [limite]
);

export const registrarFalhaRenovacao = (userId, erro) => query(
  `UPDATE users
   SET assinatura_falhas = assinatura_falhas + 1,
       assinatura_ultima_tentativa = now(),
       assinatura_ultimo_erro = $2,
       assinatura_recorrente = CASE WHEN assinatura_falhas + 1 >= 3 THEN false ELSE assinatura_recorrente END,
       updated_at = now()
   WHERE id = $1`,
  [userId, String(erro || 'Falha na cobrança recorrente').slice(0, 300)]
);

export const configurarAssinatura = (userId, { ativa }) => one(
  `UPDATE users
   SET assinatura_recorrente = $2,
       assinatura_falhas = CASE WHEN $2 THEN 0 ELSE assinatura_falhas END,
       assinatura_ultimo_erro = CASE WHEN $2 THEN NULL ELSE assinatura_ultimo_erro END,
       updated_at = now()
   WHERE id = $1
   RETURNING id, assinatura_recorrente, assinatura_periodicidade, assinatura_falhas, assinatura_ultimo_erro`,
  [userId, Boolean(ativa)]
);
