// Conhecimento Fase 2: perfil_banca consolidado e versionado, padrões de cobrança e pacote de contexto curto.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { one, query, pool } from '../src/db.js';
import {
  reconstruirPerfilBanca,
  agendarReconstrucaoBanca,
  getKnowledge,
  getResumoPorBanca,
} from '../src/services/knowledge.js';
import { promptGenerate } from '../src/lib/prompts.js';

const RUN = Date.now().toString(36);
let provaId = null;

before(async () => {
  const analysis = {
    caracteristicas: ['Contextualização no setor bancário', 'Interpretação de texto densa'],
    padroes_enunciado: ['Texto-base seguido de pergunta direta'],
    pegadinhas: ['Troca de conectivo concessivo por causal'],
  };
  const prova = await one(
    `INSERT INTO provas (banca, file_name, file_key, status, titulo, analysis)
     VALUES ('cesgranrio', $1, $2, 'READY', 'Prova Cesgranrio Fase 2', $3)
     RETURNING id`,
    [`cesg-${RUN}.pdf`, `cesg-f2-${RUN}`, JSON.stringify(analysis)]
  );
  provaId = prova.id;

  await query(
    `INSERT INTO prova_questoes
       (prova_id, banca, materia, topico, numero, enunciado, alternativas, gabarito, comando, pegadinha_tipo, habilidade, dispositivos)
     VALUES
       ($1, 'cesgranrio', 'Língua Portuguesa', 'Crase e regência', 1,
        'No trecho apresentado no texto-base, a substituição da expressão destacada mantém a correção gramatical apenas em:',
        '["a) à medida","b) a medida","c) às expensas","d) à respeito","e) à partir"]'::jsonb,
        'A', 'assinale_correta', 'troca_termo', 'aplicacao', '["CF/88 art. 5º"]'::jsonb),
       ($1, 'cesgranrio', 'Língua Portuguesa', 'Crase e regência', 2,
        'Considerando a norma-padrão da Língua Portuguesa e o sentido global do parágrafo final, conclui-se corretamente que:',
        '["a) opção 1","b) opção 2","c) opção 3","d) opção 4","e) opção 5"]'::jsonb,
        'B', 'conclui_se', 'troca_termo', 'interpretacao', '["CF/88 art. 5º"]'::jsonb)`,
    [provaId]
  );
});

after(async () => {
  await query("DELETE FROM jobs WHERE type='conhecimento.rebuild' AND payload->>'banca'='cesgranrio'").catch(() => {});
  await query("DELETE FROM padroes_cobranca WHERE banca='cesgranrio'").catch(() => {});
  await query("DELETE FROM perfil_banca WHERE banca='cesgranrio'").catch(() => {});
  if (provaId) await query('DELETE FROM provas WHERE id=$1', [provaId]).catch(() => {});
  await pool.end();
});

test('Fase 2: reconstruirPerfilBanca consolida perfil geral, por matéria, versão e padrões de cobrança', async () => {
  const r1 = await reconstruirPerfilBanca('cesgranrio');
  assert.ok(r1 && r1.versao === 1);
  assert.ok(r1.baseProvas >= 1);
  assert.ok(r1.materias >= 1);
  assert.ok(r1.padroes >= 1);

  const r2 = await reconstruirPerfilBanca('cesgranrio');
  assert.equal(r2.versao, 2, 'segunda reconstrução deve incrementar versão');

  const resumo = await getResumoPorBanca(['cesgranrio']);
  assert.ok(resumo.cesgranrio.caracteristicas.includes('Contextualização no setor bancário'));
});

test('Fase 2: getKnowledge lê do perfil consolidado e padroes_cobranca sem re-agregar ao vivo', async () => {
  let consultas = 0;
  const orig = pool.query.bind(pool);
  pool.query = (...args) => { consultas++; return orig(...args); };
  let k;
  try {
    k = await getKnowledge('cesgranrio', 'Língua Portuguesa', 2);
  } finally {
    pool.query = orig;
  }

  assert.equal(k.versaoPerfil, 2);
  assert.ok(k.tamanhoMedioEnunciado > 50);
  assert.equal(k.distHabilidades.aplicacao, 1);
  assert.equal(k.distHabilidades.interpretacao, 1);
  assert.ok(k.padroesCobranca.some((p) => p.includes('Crase e regência') && p.includes('2×')));
  assert.equal(k.exemplos.length, 2);
  assert.ok(consultas <= 4, `esperava até 4 queries usando perfil consolidado, fez ${consultas}`);

  const { system } = promptGenerate({
    banca: 'cesgranrio',
    materia: 'Língua Portuguesa',
    nivel: 'Médio',
    qtd: 2,
    text: 'Conteúdo sobre crase e regência verbal na norma-padrão.',
    knowledge: k,
  });
  assert.match(system, /PADRÕES DE COBRANÇA CONSOLIDADOS/);
  assert.match(system, /TAMANHO MÉDIO DE ENUNCIADO NAS PROVAS/);
});

test('Fase 2: agendarReconstrucaoBanca deduplica jobs pendentes na fila', async () => {
  await query("DELETE FROM jobs WHERE type='conhecimento.rebuild' AND payload->>'banca'='cesgranrio'");
  const primeiro = await agendarReconstrucaoBanca('cesgranrio');
  const segundo = await agendarReconstrucaoBanca('cesgranrio');
  assert.equal(primeiro, true);
  assert.equal(segundo, false);
});
