import { Router } from 'express';
import { contagemPorBanca } from '../services/provas.js';
import { ah } from '../lib/http.js';
import { requireAuth } from '../lib/auth.js';
import { BANCAS, MATERIAS, NIVEIS } from '../lib/bancas.js';
import { getResumoPorBanca } from '../services/knowledge.js';

// ---------- Leitura (todos os usuários logados) ----------
export const bancasRouter = Router();
bancasRouter.use(requireAuth);

bancasRouter.get('/', ah(async (_req, res) => {
  const countsRows = await contagemPorBanca();
  const resumos = await getResumoPorBanca(countsRows.filter((r) => r.n > 0).map((r) => r.banca));
  const counts = Object.fromEntries(countsRows.map((r) => [r.banca, r]));
  const vazio = { caracteristicas: [], padroes: [], pegadinhas: [] };
  const bancas = BANCAS.map((b) => ({
    ...b,
    provasTreinadas: counts[b.id]?.n || 0,
    questoesReais: counts[b.id]?.q || 0,
    aprendido: resumos[b.id] || vazio,
  }));
  res.json({ bancas, materias: MATERIAS, niveis: NIVEIS });
}));

