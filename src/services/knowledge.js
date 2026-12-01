// "Conhecimento" de uma banca = perfil base + estilo agregado das provas + questões reais de exemplo.
// Só entram provas READY e questões que passaram na varredura de segurança (flagged = false).
import crypto from 'node:crypto';
import * as conhecimentoRepo from '../repositories/conhecimento.js';
import { COMANDOS, PEGADINHAS } from '../lib/cobranca.js';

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

export async function getResumoPorBanca() {
  const rows = await conhecimentoRepo.analisesTodasBancas();
  const porBanca = new Map();
  for (const r of rows) {
    if (!porBanca.has(r.banca)) porBanca.set(r.banca, []);
    porBanca.get(r.banca).push(r.analysis || {});
  }
  return Object.fromEntries([...porBanca.entries()].map(([banca, an]) => [banca, resumoDeAnalises(an)]));
}

const STOP = new Set(['para', 'como', 'mais', 'pelo', 'pela', 'seus', 'suas', 'sobre', 'entre', 'apos', 'ante', 'cada', 'qual', 'quais', 'quando', 'onde', 'porque', 'este', 'esta', 'esse', 'essa', 'isso', 'aquilo', 'todo', 'toda', 'todos', 'todas', 'outro', 'outra']);
const tokenize = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').split(' ').filter((w) => w.length >= 4 && !STOP.has(w));

export async function getKnowledge(banca, materia, nExemplos = 6, editalId = null, assunto = '', provaIds = []) {
  const pIds = Array.isArray(provaIds) ? provaIds.filter((id) => /^[0-9a-f-]{36}$/i.test(id)) : [];
  const provas = await conhecimentoRepo.analisesDaBanca(banca, editalId, pIds);
  const an = provas.map((p) => p.analysis || {});
  let exemplos = [];
  const dia = diaBR();
  if (nExemplos > 0) {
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
    exemplos = pool.slice(0, nExemplos).map(({ id, materia: mat, enunciado, alternativas, gabarito }) => ({ id, materia: mat, enunciado, alternativas, gabarito }));
  }

  // DNA da banca (Fase 2): como a banca cobra, contado sobre TODAS as questões rotuladas (sem sorteio → o system do prompt
  // fica igual para todos os alunos da banca/matéria e o cache do provedor funciona). Pegadinhas e leis: só da matéria pedida;
  // comandos: da banca inteira (é estilo de enunciado). Códigos do vocabulário fechado viram descrição legível.
  let pegadinhasRotuladas = [];
  let comandosRotulados = [];
  let dispositivosRotulados = [];
  try {
    const filtroMateria = materia ? `%${materia}%` : null;
    const fmt = (rows, vocab) => rows.map((r) => `${vocab ? vocab[r.k] || r.k : r.k} (${r.n} questões)`);
    const [pegs, cmds, disps] = await Promise.all([
      conhecimentoRepo.pegadinhasDaBanca(banca, filtroMateria),
      conhecimentoRepo.comandosDaBanca(banca),
      conhecimentoRepo.dispositivosDaBanca(banca, filtroMateria),
    ]);
    pegadinhasRotuladas = fmt(pegs, PEGADINHAS);
    comandosRotulados = fmt(cmds, COMANDOS);
    dispositivosRotulados = fmt(disps, null);
  } catch (e) {
    console.warn('[conhecimento] DNA da banca indisponível:', e.message);
  }

  return {
    provas: provas.length,
    ...resumoDeAnalises(an),
    pegadinhasReais: pegadinhasRotuladas,
    comandosReais: comandosRotulados,
    dispositivosReais: dispositivosRotulados,
    exemplos,
  };
}
