// Front do HelpConcurso — Shell Bento Pulse & Dock (Header enxuto, Drawer em 4 pilares e Dock Flutuante).
import { S, isAdmin } from './estado.js';
import { ic } from './icones.js';
import { esc, renderAvatar } from './util.js';

function viewShell(body) {
  const u = S.user;
  const ativo = (v) => S.view === v || (v === 'questoes' && ['simulado', 'caderno'].includes(S.view));
  const item = ([v, l, i]) => `<button class="nav-item ${ativo(v) ? 'on' : ''}" data-go="${v}" ${ativo(v) ? 'aria-current="page"' : ''}>${ic(i)} <span>${l}</span>${v === 'questoes' && (S.cadernos.length || S.sets.length) ? `<span class="badge">${S.cadernos.length || S.sets.length}</span>` : ''}${v === 'edital' && S.activeEdital ? `<span class="badge brand">${S.activeEdital.resumo?.coberturaPct ?? 0}%</span>` : ''}</button>`;

  const navHtml = `
    <div class="nav-sep">Estudar</div>
    ${item(['home', 'Início', 'home'])}
    ${item(['gerar', 'Gerar questões com IA', 'spark'])}
    ${item(['questoes', 'Cadernos de questões', 'book'])}
    ${item(['edital', 'Meu edital', 'target'])}

    <div class="nav-sep">Evolução & Provas</div>
    ${item(['desempenho', 'Desempenho & Radar', 'chart'])}
    ${item(['bancas', 'Bancas e estilos', 'layers'])}
    ${item(['contribuir', 'Enviar provas', 'upload'])}
    ${item(['estrelas', 'Minhas estrelas', 'star'])}

    <div class="nav-sep">Sua conta</div>
    ${item(['metas', 'Minhas metas', 'flame'])}
    ${item(['conta', 'Minha conta & BYOK', 'user'])}
    ${item(['planos', 'Planos & Estrelas', 'crown'])}
    ${isAdmin() ? `<div class="nav-sep">Administração</div>${item(['provas', 'Base de provas (Treinar IA)', 'brain'])}` : ''}`;

  const plano = u.plano && !isAdmin()
    ? `<button class="plan-chip p-${esc(u.plano.id)}" data-go="planos" title="Seu plano: ${esc(u.plano.nome)}">${ic('crown', 'sm')}<span>${esc(u.plano.nome)}</span></button>`
    : '';
  const streakChip = S.hoje?.sequencia?.atual
    ? `<button class="streak-chip" data-go="metas" title="Sua ofensiva atual de estudos"><span>🔥</span><b>${S.hoje.sequencia.atual}d</b></button>`
    : '';

  const tabs = [
    ['home', 'Início', 'home'],
    ['gerar', 'Gerar', 'spark'],
    ['questoes', 'Cadernos', 'book'],
    ['edital', 'Edital', 'target'],
    ['conta', 'Conta', 'user'],
  ];

  const isSimulado = S.view === 'simulado';

  return `<header class="header bento-header"><div class="header-in">
      <div class="logo" data-go="home"><span class="logo-mark bento-logo">${ic('logo')}</span><span class="logo-txt">Help<b>Concurso</b></span></div>
      <div class="spacer"></div>
      ${streakChip}
      ${S.stars ? `<button class="star-chip" data-go="estrelas" title="${esc(S.stars.level.nome)} · ${S.stars.total} estrelas no total"><span class="star-ic" id="starIc">★</span><b>${S.stars.balance}</b><span class="lvl">${esc(S.stars.level.nome)}</span></button>` : ''}
      ${plano}
      <button class="user-chip" data-go="conta" title="Minha conta · ${esc(u.email)}">${renderAvatar(u)}<span class="nm">${esc(u.name)}</span></button>
      <button class="icon-btn menu-btn" id="openMenu" aria-label="Abrir menu completo" title="Todos os módulos">${ic('menu')}</button>
    </div></header>

    <div class="layout bento-layout">
      <main class="main bento-main" id="conteudo">${body}</main>
    </div>

    <div class="drawer-bg" data-close></div>
    <aside class="drawer" aria-label="Menu completo">
      <div class="drawer-head">${renderAvatar(u, 'lg')}<div style="min-width:0"><div style="font-weight:800">${esc(u.name)}${isAdmin() ? '<span class="admin-badge">ADMIN</span>' : ''}</div><div class="em">${esc(u.email)}</div></div><button class="icon-btn" style="margin-left:auto;width:36px;height:36px" data-close aria-label="Fechar menu">${ic('x', 'sm')}</button></div>
      <nav>${navHtml}</nav>
      <div class="drawer-foot"><button class="nav-item" data-open-termos>${ic('shield', 'sm')} <span>Privacidade (LGPD)</span></button><button class="nav-item" data-logout>${ic('logout')} <span>Sair</span></button></div>
    </aside>

    <div class="bento-dock-wrap ${isSimulado ? 'focus-muted' : ''}">
      <nav class="tabbar bento-dock" aria-label="Navegação rápida">
        ${tabs.map(([v, l, i]) => `<button class="${ativo(v) ? 'on' : ''}" data-go="${v}" ${ativo(v) ? 'aria-current="page"' : ''}>${ic(i)}<span>${l}</span></button>`).join('')}
      </nav>
    </div>`;
}

export { viewShell };
