// "Conhecimento" de uma banca = perfil consolidado (Fase 2) + padrões de cobrança + questões reais de exemplo.
// Só entram provas READY e questões que passaram na varredura de segurança (flagged = false).
import crypto from 'node:crypto';
import * as conhecimentoRepo from '../repositories/conhecimento.js';
import * as feedbackRepo from '../repositories/feedback.js';
import { COMANDOS, PEGADINHAS } from '../lib/cobranca.js';
import { BANCA } from '../lib/bancas.js';
import { enqueue, registerJob } from '../jobs/queue.js';
import { scanText, SEV } from '../security/text-scan.js';

// Ordem dos exemplos: varia por dia, mas é a mesma para todos os alunos no dia (system estável → cache do provedor)
const diaBR = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date());
const desempate = (id, dia) => parseInt(crypto.createHash('md5').update(String(id) + dia).digest('hex').slice(0, 6), 16) / 0xffffff;

const tally = (lists, max) => {
  const m = new Map();
  for (const l of lists) for (const x of l || []) { const k = String(x).trim(); if (k) m.set(k, (m.get(k) || 0) + 1); }
  return [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, max).map((e) => e[0]);
};

const resumoDeAnalises = (an) => ({
  caracteristicas: tally(an.map((a) => a.caracteristicas), 10),
  padroes: tally(an.map((a) => a.padroes_enunciado), 8),
  pegadinhas: tally(an.map((a) => a.pegadinhas), 8),
});

const fmtContagens = (rows, vocab) => rows.map((r) => `${vocab ? vocab[r.k] || r.k : r.k} (${r.n} questões)`);

const textoSeguro = (s) => !s || SEV[scanText(String(s)).severity] < SEV.medium;

async function coletarAprendizadoFeedback(banca, materia, userId) {
  try {
    const rows = await feedbackRepo.aprendizadoPorBanca({ banca, materia: materia || null, userId: userId || null });
    const exemplosPositivos = [];
    const exemplosEvitar = [];
    for (const r of rows) {
      if (r.tipo === 'positivo') {
        const alts = Array.isArray(r.alternativas) ? r.alternativas : [];
        if (!r.enunciado || !textoSeguro([r.enunciado, ...alts].join('\n'))) continue;
        exemplosPositivos.push({
          materia: r.materia || materia || '',
          enunciado: String(r.enunciado).slice(0, 1200),
          alternativas: alts.slice(0, 5).map((a) => String(a).slice(0, 300)),
          gabarito: r.gabarito || '',
        });
      } else if (r.tipo === 'evitar' && r.explicacao && textoSeguro(r.explicacao) && textoSeguro(r.enunciado)) {
        const mat = r.materia ? `[${r.materia}] ` : '';
        const ctx = r.enunciado ? ` (trecho: "${String(r.enunciado).slice(0, 120).replace(/\s+/g, ' ').trim()}...")` : '';
        exemplosEvitar.push(`${mat}${String(r.explicacao).slice(0, 260).trim()}${ctx}`);
      }
    }
    return { exemplosPositivos, exemplosEvitar };
  } catch (e) {
    console.warn('[conhecimento] aprendizado de feedback indisponível:', e.message);
    return { exemplosPositivos: [], exemplosEvitar: [] };
  }
}

const formatarPadroes = (rows) => (rows || []).map((r) => {
  const local = [r.materia, r.topico].filter(Boolean).join(' · ');
  return local ? `${local}: ${r.descricao} (${r.frequencia}×)` : `${r.descricao} (${r.frequencia}×)`;
});

const STOP = new Set(['para', 'como', 'mais', 'pelo', 'pela', 'seus', 'suas', 'sobre', 'entre', 'apos', 'ante', 'cada', 'qual', 'quais', 'quando', 'onde', 'porque', 'este', 'esta', 'esse', 'essa', 'isso', 'aquilo', 'todo', 'toda', 'todos', 'todas', 'outro', 'outra']);
const tokenize = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').split(' ').filter((w) => w.length >= 4 && !STOP.has(w));

async function selecionarExemplos(banca, materia, nExemplos, editalId, assunto, pIds) {
  if (nExemplos <= 0) return [];
  const dia = diaBR();
  let pool = [];
  if (materia) {
    pool = await conhecimentoRepo.exemplosDaMateria({ banca, materia, editalId, provaIds: pIds, dia });
  }
  if (pool.length < nExemplos) {
    const ids = pool.map((e) => e.id);
    const extra = await conhecimentoRepo.exemplosDaBanca({ banca, excluirIds: ids, editalId, provaIds: pIds, dia, limite: 30 });
    pool = pool.concat(extra);
  }
  const kw = tokenize(`${materia || ''} ${assunto || ''}`);
  if (kw.length || pIds.length) {
    pool.forEach((q) => {
      const textNorm = String(`${q.materia || ''} ${q.enunciado || ''}`).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
      let hits = 0;
      for (const w of kw) if (textNorm.includes(w)) hits++;
      q._score = (q.from_caderno ? 8 : 0) + (q.from_edital ? 5 : 0) + hits * 2 + desempate(q.id, dia) * 0.5;
    });
    pool.sort((a, b) => (b._score || 0) - (a._score || 0));
  }
  return pool.slice(0, nExemplos).map(({ id, materia: mat, enunciado, alternativas, gabarito }) => ({ id, materia: mat, enunciado, alternativas, gabarito }));
}

async function montarPerfilConsolidado(banca, materiaExata, resumo) {
  const filtro = materiaExata ? `%${materiaExata}%` : null;
  const [stats, pegs, cmds, disps, habs] = await Promise.all([
    conhecimentoRepo.estatisticasDaBanca(banca, filtro),
    conhecimentoRepo.pegadinhasDaBanca(banca, filtro),
    conhecimentoRepo.comandosDaBanca(banca),
    conhecimentoRepo.dispositivosDaBanca(banca, filtro),
    conhecimentoRepo.habilidadesDaBanca(banca, filtro),
  ]);
  return {
    banca,
    materia: materiaExata || '',
    baseProvas: stats?.base_provas || 0,
    baseQuestoes: stats?.base_questoes || 0,
    tamanhoMedioEnunciado: stats?.tamanho_medio_enunciado || 0,
    distHabilidades: Object.fromEntries((habs || []).map((h) => [h.k, h.n])),
    ...resumo,
    pegadinhasReais: fmtContagens(pegs, PEGADINHAS),
    comandosReais: fmtContagens(cmds, COMANDOS),
    dispositivosReais: fmtContagens(disps, null),
  };
}

/** Reconstrói o perfil versionado (geral + por matéria) e os padrões de cobrança de uma banca (custo 0 de IA). */
export async function reconstruirPerfilBanca(banca) {
  if (!banca || !BANCA[banca]) return null;
  const [provas, materias] = await Promise.all([
    conhecimentoRepo.analisesDaBanca(banca, null, []),
    conhecimentoRepo.materiasDaBanca(banca),
  ]);
  const resumo = resumoDeAnalises(provas.map((p) => p.analysis || {}));

  const geral = await montarPerfilConsolidado(banca, '', resumo);
  const { versao } = await conhecimentoRepo.upsertPerfil(geral);

  for (const mat of materias) {
    const perfilMat = await montarPerfilConsolidado(banca, mat, resumo);
    await conhecimentoRepo.upsertPerfil(perfilMat);
  }
  await conhecimentoRepo.limparPerfisObsoletos(banca, materias);

  const brutos = await conhecimentoRepo.coletarPadroesDaBanca(banca);
  const linhas = brutos.map((r) => ({
    materia: r.materia,
    topico: r.topico,
    tipo: r.tipo,
    descricao: PEGADINHAS[r.tipo] || r.tipo,
    exemplos: r.exemplos || [],
    frequencia: r.frequencia,
    ultimaVez: r.ultima_vez,
  }));
  await conhecimentoRepo.substituirPadroesDaBanca(banca, linhas);
  return { banca, versao, materias: materias.length, padroes: linhas.length, baseProvas: geral.baseProvas };
}

/** Agenda reconstrução em segundo plano sem duplicar tarefas na fila. */
export async function agendarReconstrucaoBanca(banca) {
  if (!banca || !BANCA[banca]) return false;
  if (await conhecimentoRepo.temRebuildNaFila(banca)) return false;
  await enqueue('conhecimento.rebuild', { banca });
  return true;
}

registerJob('conhecimento.rebuild', {
  run: async ({ banca }) => {
    if (!banca) return;
    const res = await reconstruirPerfilBanca(banca);
    if (res) console.log(`[conhecimento] perfil ${res.banca} v${res.versao} consolidado (${res.baseProvas} provas, ${res.materias} matérias, ${res.padroes} padrões)`);
  },
  maxAttempts: 3,
  prioridade: -5,
});

export async function getResumoPorBanca(bancasComProvas = null) {
  const perfis = await conhecimentoRepo.listarPerfisGerais();
  const out = Object.fromEntries(perfis.map((p) => [p.banca, {
    caracteristicas: p.caracteristicas || [],
    padroes: p.padroes || [],
    pegadinhas: p.pegadinhas || [],
  }]));

  const faltantes = Array.isArray(bancasComProvas)
    ? bancasComProvas.filter((b) => !(b in out))
    : (perfis.length ? [] : null);

  if (faltantes === null || faltantes.length) {
    const rows = await conhecimentoRepo.analisesTodasBancas();
    const porBanca = new Map();
    for (const r of rows) {
      if (faltantes && !faltantes.includes(r.banca)) continue;
      if (!porBanca.has(r.banca)) porBanca.set(r.banca, []);
      porBanca.get(r.banca).push(r.analysis || {});
    }
    for (const [banca, an] of porBanca.entries()) out[banca] = resumoDeAnalises(an);
  }
  return out;
}

export async function getKnowledge(banca, materia, nExemplos = 6, editalId = null, assunto = '', provaIds = [], userId = null) {
  const pIds = Array.isArray(provaIds) ? provaIds.filter((id) => /^[0-9a-f-]{36}$/i.test(id)) : [];
  const [perfil, padroesRows, exemplos, feedback] = await Promise.all([
    conhecimentoRepo.buscarPerfilParaContexto(banca, materia || ''),
    conhecimentoRepo.padroesConsolidados(banca, materia || null, 5),
    selecionarExemplos(banca, materia, nExemplos, editalId, assunto, pIds),
    nExemplos > 0 ? coletarAprendizadoFeedback(banca, materia, userId) : Promise.resolve({ exemplosPositivos: [], exemplosEvitar: [] }),
  ]);

  if (perfil) {
    return {
      provas: perfil.base_provas || 0,
      baseQuestoes: perfil.base_questoes || 0,
      versaoPerfil: perfil.versao || 1,
      tamanhoMedioEnunciado: perfil.tamanho_medio_enunciado || 0,
      distHabilidades: perfil.dist_habilidades || {},
      caracteristicas: perfil.caracteristicas || [],
      padroes: perfil.padroes || [],
      pegadinhas: perfil.pegadinhas || [],
      pegadinhasReais: perfil.pegadinhas_reais || [],
      comandosReais: perfil.comandos_reais || [],
      dispositivosReais: perfil.dispositivos_reais || [],
      padroesCobranca: formatarPadroes(padroesRows),
      exemplosPositivos: feedback.exemplosPositivos,
      exemplosEvitar: feedback.exemplosEvitar,
      exemplos,
    };
  }

  // Fallback ao vivo quando o perfil ainda não foi consolidado (ex.: provas inseridas fora da fila)
  const provas = await conhecimentoRepo.analisesDaBanca(banca, editalId, pIds);
  const an = provas.map((p) => p.analysis || {});
  let pegadinhasRotuladas = [];
  let comandosRotulados = [];
  let dispositivosRotulados = [];
  try {
    const filtroMateria = materia ? `%${materia}%` : null;
    const [pegs, cmds, disps] = await Promise.all([
      conhecimentoRepo.pegadinhasDaBanca(banca, filtroMateria),
      conhecimentoRepo.comandosDaBanca(banca),
      conhecimentoRepo.dispositivosDaBanca(banca, filtroMateria),
    ]);
    pegadinhasRotuladas = fmtContagens(pegs, PEGADINHAS);
    comandosRotulados = fmtContagens(cmds, COMANDOS);
    dispositivosRotulados = fmtContagens(disps, null);
  } catch (e) {
    console.warn('[conhecimento] DNA da banca indisponível:', e.message);
  }

  return {
    provas: provas.length,
    ...resumoDeAnalises(an),
    pegadinhasReais: pegadinhasRotuladas,
    comandosReais: comandosRotulados,
    dispositivosReais: dispositivosRotulados,
    padroesCobranca: formatarPadroes(padroesRows),
    exemplosPositivos: feedback.exemplosPositivos,
    exemplosEvitar: feedback.exemplosEvitar,
    exemplos,
  };
}
