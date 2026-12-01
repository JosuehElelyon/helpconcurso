// Repositório do "conhecimento" de uma banca: estilo das provas prontas, perfis consolidados, padrões e questões reais.
// Só SQL. Só entram provas READY e questões válidas (questaoValida).
import { many, one, query, transacao } from '../db.js';
import { questaoValida } from '../lib/questoes-validas.js';

// Prioridade: provas do caderno ($pIds) primeiro, depois as ligadas ao edital por algum aluno (provas_editais)
const DO_EDITAL = (p) => `(EXISTS (SELECT 1 FROM provas_editais pe WHERE pe.prova_id = p.id AND pe.edital_id = ${p}))`;

/** Análises de estilo das provas prontas da banca (até 40). */
export const analisesDaBanca = (banca, editalId, provaIds) => many(
  `SELECT p.id, p.analysis FROM provas p
   WHERE p.banca=$1 AND p.status='READY'
   ORDER BY (p.id = ANY($3::uuid[])) DESC, ${DO_EDITAL('$2')} DESC, p.created_at DESC LIMIT 40`,
  [banca, editalId || null, provaIds]);

/** Até 40 análises de estilo mais recentes por banca (1 consulta para todas). */
export const analisesTodasBancas = () => many(
  `SELECT banca, analysis FROM (
     SELECT p.banca, p.analysis,
            ROW_NUMBER() OVER (PARTITION BY p.banca ORDER BY p.created_at DESC) AS rn
     FROM provas p
     WHERE p.status='READY' AND p.banca IS NOT NULL
   ) t WHERE rn <= 40`
);

const BASE_EXEMPLOS = `SELECT q.id, q.materia, q.enunciado, q.alternativas, q.gabarito,
                         ${DO_EDITAL('$3')} AS from_edital, (p.id = ANY($4::uuid[])) AS from_caderno
                  FROM prova_questoes q JOIN provas p ON p.id=q.prova_id
                  WHERE q.banca=$1 AND p.status='READY' AND ${questaoValida('q')}`;

/** Questões reais da banca na matéria (até 40), em ordem que varia por dia (mesma para todos no dia). */
export const exemplosDaMateria = ({ banca, materia, editalId, provaIds, dia }) => many(
  `${BASE_EXEMPLOS} AND q.materia ILIKE $2 ORDER BY (p.id = ANY($4::uuid[])) DESC, ${DO_EDITAL('$3')} DESC, md5(q.id::text || $5) LIMIT 40`,
  [banca, `%${materia}%`, editalId || null, provaIds, dia]);

/** Questões reais da banca de qualquer matéria, fora as já escolhidas. */
export const exemplosDaBanca = ({ banca, excluirIds, editalId, provaIds, dia, limite = 30 }) => many(
  `${BASE_EXEMPLOS} AND NOT (q.id = ANY($2::uuid[])) ORDER BY (p.id = ANY($4::uuid[])) DESC, ${DO_EDITAL('$3')} DESC, md5(q.id::text || $6) LIMIT $5`,
  [banca, excluirIds, editalId || null, provaIds, limite, dia]);

/** Pegadinhas mais usadas pela banca (na matéria, se informada). */
export const pegadinhasDaBanca = (banca, filtroMateria) => many(
  `SELECT q.pegadinha_tipo AS k, count(*)::int AS n FROM prova_questoes q JOIN provas p ON p.id = q.prova_id
   WHERE q.banca=$1 AND p.status='READY' AND ${questaoValida('q')} AND q.pegadinha_tipo IS NOT NULL AND q.pegadinha_tipo <> 'nenhuma'
     AND ($2::text IS NULL OR q.materia ILIKE $2)
   GROUP BY 1 ORDER BY n DESC, k LIMIT 6`, [banca, filtroMateria]);

/** Comandos de enunciado mais usados pela banca (banca inteira: é estilo). */
export const comandosDaBanca = (banca) => many(
  `SELECT q.comando AS k, count(*)::int AS n FROM prova_questoes q JOIN provas p ON p.id = q.prova_id
   WHERE q.banca=$1 AND p.status='READY' AND ${questaoValida('q')} AND q.comando IS NOT NULL AND q.comando <> 'outro'
   GROUP BY 1 ORDER BY n DESC, k LIMIT 5`, [banca]);

/** Dispositivos legais citados ao menos 2 vezes pela banca (na matéria, se informada). */
export const dispositivosDaBanca = (banca, filtroMateria) => many(
  `SELECT d AS k, count(*)::int AS n FROM prova_questoes q JOIN provas p ON p.id = q.prova_id,
          jsonb_array_elements_text(coalesce(q.dispositivos, '[]'::jsonb)) AS d
   WHERE q.banca=$1 AND p.status='READY' AND ${questaoValida('q')} AND ($2::text IS NULL OR q.materia ILIKE $2)
   GROUP BY 1 HAVING count(*) >= 2 ORDER BY n DESC, k LIMIT 6`, [banca, filtroMateria]);

// ---------- Fase 2: perfis consolidados e padrões de cobrança ----------

export const buscarPerfil = (banca, materia = '') => one(
  `SELECT banca, materia, versao, base_provas, base_questoes, caracteristicas, padroes, pegadinhas,
          pegadinhas_reais, comandos_reais, dispositivos_reais, dist_habilidades, tamanho_medio_enunciado, gerado_em
   FROM perfil_banca WHERE banca=$1 AND materia=$2`,
  [banca, materia]
);

export const buscarPerfilParaContexto = (banca, materia = '') => one(
  `SELECT banca, materia, versao, base_provas, base_questoes, caracteristicas, padroes, pegadinhas,
          pegadinhas_reais, comandos_reais, dispositivos_reais, dist_habilidades, tamanho_medio_enunciado, gerado_em
   FROM perfil_banca
   WHERE banca=$1 AND materia IN ($2, '')
   ORDER BY CASE WHEN materia=$2 AND $2 <> '' THEN 0 ELSE 1 END
   LIMIT 1`,
  [banca, materia || '']
);

export const listarPerfisGerais = () => many(
  `SELECT banca, versao, base_provas, base_questoes, caracteristicas, padroes, pegadinhas, gerado_em
   FROM perfil_banca WHERE materia = ''`
);

export const materiasDaBanca = async (banca) => (await many(
  `SELECT DISTINCT q.materia
   FROM prova_questoes q JOIN provas p ON p.id = q.prova_id
   WHERE q.banca=$1 AND p.status='READY' AND ${questaoValida('q')} AND q.materia IS NOT NULL AND btrim(q.materia) <> ''
   ORDER BY q.materia`,
  [banca]
)).map((r) => r.materia);

export const estatisticasDaBanca = (banca, filtroMateria = null) => one(
  `SELECT count(DISTINCT p.id)::int AS base_provas,
          count(q.id)::int AS base_questoes,
          coalesce(round(avg(length(q.enunciado)))::int, 0) AS tamanho_medio_enunciado
   FROM provas p
   LEFT JOIN prova_questoes q ON q.prova_id = p.id AND ${questaoValida('q')}
     AND ($2::text IS NULL OR q.materia ILIKE $2)
   WHERE p.banca=$1 AND p.status='READY'`,
  [banca, filtroMateria]
);

export const habilidadesDaBanca = (banca, filtroMateria = null) => many(
  `SELECT q.habilidade AS k, count(*)::int AS n
   FROM prova_questoes q JOIN provas p ON p.id = q.prova_id
   WHERE q.banca=$1 AND p.status='READY' AND ${questaoValida('q')} AND q.habilidade IS NOT NULL AND q.habilidade <> ''
     AND ($2::text IS NULL OR q.materia ILIKE $2)
   GROUP BY 1 ORDER BY n DESC, k`,
  [banca, filtroMateria]
);

export const upsertPerfil = (p) => one(
  `INSERT INTO perfil_banca (
     banca, materia, versao, base_provas, base_questoes, caracteristicas, padroes, pegadinhas,
     pegadinhas_reais, comandos_reais, dispositivos_reais, dist_habilidades, tamanho_medio_enunciado, gerado_em
   ) VALUES ($1,$2,1,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,now())
   ON CONFLICT (banca, materia) DO UPDATE SET
     versao = perfil_banca.versao + 1,
     base_provas = EXCLUDED.base_provas,
     base_questoes = EXCLUDED.base_questoes,
     caracteristicas = EXCLUDED.caracteristicas,
     padroes = EXCLUDED.padroes,
     pegadinhas = EXCLUDED.pegadinhas,
     pegadinhas_reais = EXCLUDED.pegadinhas_reais,
     comandos_reais = EXCLUDED.comandos_reais,
     dispositivos_reais = EXCLUDED.dispositivos_reais,
     dist_habilidades = EXCLUDED.dist_habilidades,
     tamanho_medio_enunciado = EXCLUDED.tamanho_medio_enunciado,
     gerado_em = now()
   RETURNING versao`,
  [
    p.banca,
    p.materia || '',
    p.baseProvas || 0,
    p.baseQuestoes || 0,
    JSON.stringify(p.caracteristicas || []),
    JSON.stringify(p.padroes || []),
    JSON.stringify(p.pegadinhas || []),
    JSON.stringify(p.pegadinhasReais || []),
    JSON.stringify(p.comandosReais || []),
    JSON.stringify(p.dispositivosReais || []),
    JSON.stringify(p.distHabilidades || {}),
    p.tamanhoMedioEnunciado || 0,
  ]
);

export const limparPerfisObsoletos = (banca, materiasAtivas) => query(
  `DELETE FROM perfil_banca WHERE banca=$1 AND materia <> '' AND NOT (materia = ANY($2::text[]))`,
  [banca, materiasAtivas]
);

export const padroesConsolidados = (banca, materia = null, limite = 5) => many(
  `SELECT materia, topico, tipo, descricao, exemplos, frequencia, ultima_vez
   FROM padroes_cobranca
   WHERE banca=$1 AND ($2::text IS NULL OR materia ILIKE $2 OR materia = '')
   ORDER BY CASE WHEN $2::text IS NOT NULL AND materia ILIKE $2 THEN 0 ELSE 1 END, frequencia DESC, id
   LIMIT $3`,
  [banca, materia ? `%${materia}%` : null, limite]
);

export const coletarPadroesDaBanca = (banca) => many(
  `SELECT coalesce(nullif(btrim(q.materia), ''), '') AS materia,
          coalesce(nullif(btrim(q.topico), ''), '') AS topico,
          q.pegadinha_tipo AS tipo,
          count(*)::int AS frequencia,
          (array_agg(q.id ORDER BY p.created_at DESC, q.created_at DESC))[1:3] AS exemplos,
          max(p.created_at) AS ultima_vez
   FROM prova_questoes q JOIN provas p ON p.id = q.prova_id
   WHERE q.banca=$1 AND p.status='READY' AND ${questaoValida('q')}
     AND q.pegadinha_tipo IS NOT NULL AND q.pegadinha_tipo <> 'nenhuma'
   GROUP BY 1, 2, 3
   ORDER BY frequencia DESC, materia, topico`,
  [banca]
);

export const substituirPadroesDaBanca = (banca, linhas) => transacao(async (tx) => {
  await tx.query('DELETE FROM padroes_cobranca WHERE banca=$1', [banca]);
  for (const r of linhas) {
    await tx.query(
      `INSERT INTO padroes_cobranca (banca, materia, topico, tipo, descricao, exemplos, frequencia, ultima_vez, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,now())`,
      [banca, r.materia || '', r.topico || '', r.tipo, r.descricao, JSON.stringify(r.exemplos || []), r.frequencia, r.ultimaVez || null]
    );
  }
});

export const temRebuildNaFila = async (banca) => !!(await one(
  `SELECT 1 FROM jobs WHERE type='conhecimento.rebuild' AND status IN ('queued','running') AND payload->>'banca' = $1 LIMIT 1`,
  [banca]
));
