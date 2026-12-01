// Frente E — Preparo para produção: LGPD_*, operadores BYOK/OpenAI/DeepSeek, FCC_STRONG_MODEL e pricing 4.5.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { obterTermosEPrivacidade, operadoresDeIA } from '../src/lib/termos.js';
import { config } from '../src/config.js';
import { costUsd } from '../src/ai/pricing.js';

test('LGPD: termos refletem LGPD_CONTATO, LGPD_ENCARREGADO, LGPD_HOSPEDAGEM e transparência BYOK', () => {
  const prevContato = process.env.LGPD_CONTATO;
  const prevDpo = process.env.LGPD_ENCARREGADO;
  const prevHosp = process.env.LGPD_HOSPEDAGEM;
  const prevPais = process.env.LGPD_HOSPEDAGEM_PAIS;
  const prevOpenai = config.ai.keys.openai;
  const prevExtract = config.ai.tasks.prova_extract.primary;

  try {
    process.env.LGPD_CONTATO = 'privacidade@helpconcurso.test';
    process.env.LGPD_ENCARREGADO = 'DPO Teste HelpConcurso';
    process.env.LGPD_HOSPEDAGEM = 'Servidor Próprio (Brasil)';
    process.env.LGPD_HOSPEDAGEM_PAIS = 'Brasil';
    config.ai.keys.openai = 'sk-test-openai';
    config.ai.tasks.prova_extract.primary = 'openai:gpt-4o-mini';

    const termos = obterTermosEPrivacidade();
    assert.equal(termos.controlador.contato, 'privacidade@helpconcurso.test');
    assert.equal(termos.encarregado.nome, 'DPO Teste HelpConcurso');
    assert.ok(termos.operadoresInfra.some((o) => o.fornecedor.includes('Servidor Próprio')));

    const iaOps = operadoresDeIA();
    assert.ok(iaOps.some((o) => o.fornecedor === 'OpenAI, LLC'));

    const secaoIa = termos.secoes.find((s) => s.titulo === 'Inteligência artificial');
    assert.ok(secaoIa?.paragrafos?.some((p) => /BYOK/.test(p)));
  } finally {
    process.env.LGPD_CONTATO = prevContato;
    process.env.LGPD_ENCARREGADO = prevDpo;
    process.env.LGPD_HOSPEDAGEM = prevHosp;
    process.env.LGPD_HOSPEDAGEM_PAIS = prevPais;
    config.ai.keys.openai = prevOpenai;
    config.ai.tasks.prova_extract.primary = prevExtract;
  }
});

test('FCC_STRONG_MODEL e pricing cobrem Claude 4.5 além do Claude 5.5', () => {
  const fcc = config.ai.freeCatalog.find((a) => a.provider === 'fcc');
  assert.ok(fcc?.fast);
  assert.ok(fcc?.strong);

  const custoSonnet45 = costUsd('claude-sonnet-4-5', 1_000_000, 0, 0, false, 'anthropic');
  assert.equal(custoSonnet45, 3.0);
  const custoFccGratis = costUsd(fcc.strong, 1_000_000, 100_000, 0, false, 'fcc');
  assert.equal(custoFccGratis, 0);
});
