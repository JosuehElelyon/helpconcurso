// Componente UI puro: Skeletons com efeito shimmer para carregamento inicial sem saltos de layout.
import { esc } from '../util.js';

function cardSkeleton(linhas = 3) {
  const widths = ['62%', '90%', '76%', '48%'];
  return `<div class="sk-card">
    ${Array.from({ length: linhas }, (_, i) => `<div class="sk sk-line ${i === 0 ? 'lg' : ''}" style="width:${widths[i % widths.length]}"></div>`).join('')}
  </div>`;
}

export function skeletonTela(tipo = 'painel', legenda = 'Carregando…') {
  let corpo = '';
  if (tipo === 'planos') {
    corpo = `<div class="sk-grid cols-3">${cardSkeleton(4)}${cardSkeleton(4)}${cardSkeleton(4)}</div>`;
  } else if (tipo === 'conta') {
    corpo = `${cardSkeleton(2)}<div class="sk-grid cols-2">${cardSkeleton(5)}${cardSkeleton(5)}</div>`;
  } else if (tipo === 'caderno') {
    corpo = `${cardSkeleton(2)}<div class="sk-grid">${cardSkeleton(4)}${cardSkeleton(4)}</div>`;
  } else {
    corpo = `<div class="sk-grid cols-3">${cardSkeleton(2)}${cardSkeleton(2)}${cardSkeleton(2)}</div><div class="sk-grid cols-2">${cardSkeleton(4)}${cardSkeleton(4)}</div>`;
  }
  return `<section class="sk-wrap" aria-busy="true" aria-label="${esc(legenda)}">
    <div class="sk-head">
      <div class="sk sk-line lg" style="width:220px"></div>
      <div class="sk sk-line sm" style="width:140px"></div>
    </div>
    ${corpo}
  </section>`;
}
