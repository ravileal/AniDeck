# 57 — Logs do Sistema: rodada visual translúcida (foto de referência)

Leia `/home/ravi/AGENTS-DEVELOPMENT.md` inteiro antes de começar.

Feedback do operador: a tela `/logs` ficou opaca e com paleta própria, diferente da foto
translúcida. A foto mostra: topo com botão circular voltar (esquerda), wordmark AniDeck, pílula
de vidro Biblioteca/Lançamentos/Buscar, e engrenagem circular (direita); fundo de arte
crepuscular azul/roxo com nuvens, estrelas, lua crescente, cidade e poste; sidebar de
configurações em cartão de vidro translúcido arredondado (`Configurações` com ícone de
engrenagem + item ativo `Logs do Sistema` com ícone de documento, borda/brilho gradiente
laranja/rosa da marca); painel principal também em cartão de vidro arredondado contendo
cabeçalho (`Logs do Sistema` + status verde inline `Em tempo real • Ativo`, `Uptime 04h 12m`
abaixo, ações de vidro à direita com ícones), filtros em vidro (segmento Todos/INFO/WARN/
ERROR/DEBUG com ativo claro translúcido; select Todos os módulos com chevron; busca com lupa e
placeholder sem rótulo visível), lista de logs em caixa interna escura translúcida com grade
sutil, linhas monoespaçadas com prefixo `[HH:MM:SS] [MÓDULO]` neutro, badge de nível colorido
(`INFO` azul, `SUCCESS` verde-água, `WARN` âmbar, `ERROR` rosa/vermelho, `DEBUG` rosa/roxo) e
mensagem clara; rodapé `Total: 1.842 eventos • Auto-scroll ativo` e `Auto-scroll` com caixa
laranja marcada.

## Regras de design (obrigatórias)
- **Sem cor nova/custom fora do design system**: remover os tokens `--tv-logs-*` adicionados
  em `theme.css`/`design-tokens.json` (inclusive live/live-soft/debug/info/success/warn/error/
  panel/panel-soft/line/star/star-dim). Usar apenas tokens existentes: `--bg`, `--surface`,
  `--text`, `--muted`, `--accent`, `--danger`, `--tv-brand-*`, `--tv-light-*`, `--tv-blue-14`,
  `--tv-accent-18`, `--tv-red-16/18`, `--tv-amber-95`, `--tv-rose-92`, `--tv-copy-*`,
  `--tv-black-*`, `--tv-clear`, `--ui-shadow*`, etc. Para vidro translúcido usar
  `color-mix(in srgb, var(--surface) 40%..58%, transparent)` (ou alpha equivalente derivado
  de token existente), nunca hex/rgb literal novo em CSS; manter `check-tokens` e
  `test-no-hardcoded-colors` coerentes (remover tokens custom mantém JSON/CSS sincronizados).
- **Vidro real**: `.tv-logs-sidebar` e `.tv-logs-main` são cartões separados com
  `backdrop-filter: blur(...) saturate(...)`, fundo translúcido (alpha visível através do
  blur), borda `1px` `--tv-light-16/18`, cantos ~22-28px, sombra/inset highlight; nada de
  painel opaco `--tv-navy-88`/`--tv-slate-96` como fundo principal. Controles (ações, abas,
  select, busca, botões circulares do topo) também em vidro; lista é caixa interna escura
  translúcida com grade sutil (`linear-gradient` com `--tv-light-4/6`) e borda `--tv-light-12`.
- **Fundo**: criar `apps/web/public/brand/logs-backdrop.svg` (arte vetorial leve, sem rede)
  aproximando a foto: céu crepuscular azul-índigo→roxo→rosa/laranja no horizonte, estrelas,
  lua crescente, nuvens suaves, silhueta de cidade/terraços, poste com fios à direita; usar
  somente cores derivadas da paleta existente (hex de tokens como `#0b1422`, `#101c2e`,
  `#ff4d8d`, `#ff9a3d`, `#4ea1ff`, `--tv-brand-cyan` etc.). Aplicar a arte atrás de **todo** o
  viewport do `/logs` (inclusive atrás da barra do topo): classe no shell quando `pathname ===
  '/logs'` (ex.: `.tv-shell--logs`) com `background: var(--bg) url('/brand/logs-backdrop.svg')
  center / cover no-repeat`, e `.tv-logs` transparente. Remover o starfield CSS antigo.
- **Top nav no `/logs`**: botão circular de vidro `Voltar` (ícone seta, `aria-label="Voltar"`,
  navega para `/`) antes do wordmark e botão circular de vidro `Configurações` (ícone
  engrenagem, `aria-label="Configurações"`, ativo) à direita. Manter as rotas atuais (`/`,
  `/season`, etc.) exatamente como estavam — mudanças do topo só em `/logs`; baseline `/tv`
  intocado.
- **Estrutura/DOM**: manter os seletores/contratos usados pelos testes e pelo medidor:
  `.tv-logs`, `.tv-logs-sidebar`, `.tv-logs-main`, `.tv-logs-header`, `.tv-logs-filters`,
  `.tv-logs-list`, `.tv-logs-line`, `.tv-logs-line--success/warn/error/debug/info`
  (`data-level`), `.tv-logs-line-text` (fonte mono >= 12px), `.tv-logs-footer`; labels
  acessíveis `Módulo`/`Buscar` podem ficar visualmente ocultas (`.tv-logs-sr-only`) para sumir
  da foto sem quebrar `getByLabelText`. `role=log`, `aria-live`, `aria-pressed`, `aria-current`,
  foco visível, botões/checkbox acessíveis por teclado permanecem.
- **Linhas**: renderizar spans separados (prefixo `[HH:MM:SS] [MÓDULO]` em `--tv-copy-82`/
  `--text` suave, badge de nível colorido com fundo `color-mix(currentColor 12-16%, transparent)`
  e mensagem em `--text`), mantendo `textContent` contíguo igual a
  `formatLogLine(record)` (`[HH:MM:SS] [MÓDULO] NÍVEL mensagem`) para testes/contrato.
- **Cabeçalho**: título e status na mesma linha (status sem pílula fechada, ponto verde com
  glow), `Uptime` logo abaixo; ações com ícones inline (copiar, baixar, lixeira) à direita.
- **Sidebar**: título `Configurações` grande/branco com ícone engrenagem; item ativo com borda
  gradiente `--tv-brand-grad`/brilho laranja-rosa, fundo translúcido, ícone de documento e texto
  branco.
- **Rodapé**: checkbox `Auto-scroll` com acento laranja da marca (`--tv-brand-to`), feedback de
  copiar/exportar só quando existir (sem linha vazia permanente se possível).
- **Estados** loading/vazio/erro/offline/reconectando continuam funcionando e em pt-BR, com o
  mesmo vidro; print de erro não pode mostrar mensagem inglesa.

## Owner paths
- `apps/web/src/tv/TvLogsPage.tsx`, `apps/web/src/tv/tvLogs.css`, `apps/web/src/tv/TvShellPage.tsx`
  (classe do shell em `/logs`), `apps/web/src/tv/components/TvTopNav.tsx` + `tvNav.css` (controles
  só em `/logs`), `apps/web/src/theme.css`, `apps/web/src/design-system/design-tokens.json`
  (remover `--tv-logs-*`), `apps/web/public/brand/logs-backdrop.svg` (novo)
- testes: `apps/web/src/tv/TvLogsPage.test.tsx` (atualizar/adds), `TvLogsRoute.test.tsx`,
  `tests/visual/logs.spec.ts` (medir também `backdropFilter`/translucidez e atualizar prints),
  `tests/visual/api-stub.ts` se preciso; `spec/56-logs-ui.md`, `TODO.md`, `docs/evidence/logs-*.png`.
- BAN-LIST: não tocar backend (`apps/api`), `~/projects/nervature`, `/opt/stacks`, segredos,
  baselines de `/tv` existentes, `pnpm visual` legado desktop; sem push/merge/deploy.

## Provas de aceite
- [x] Nenhum token `--tv-logs-*` restante em `theme.css`/`design-tokens.json`/CSS; nenhum
  hex/rgb literal novo em `tvLogs.css`/`tvNav.css` para cores (usar tokens/color-mix).
- [x] `node scripts/design-system/check-tokens.mjs` → `TOKENS_OK`; `test-no-hardcoded-colors`
  onde aplicável; `pnpm -s quality`/`node scripts/gate.sh` verdes (registrar números reais).
- [x] Testes focados web verdes (`TvLogsPage`, `TvLogsRoute`, `logsModel`, `logsStream`) e
  `tests/visual/logs.spec.ts` (9 passed + 3 skipped) + baseline `/tv` 4/4; prints atualizados
  em `docs/evidence/logs-{live,empty,error}-1920x1080.png` e `logs-live-{1280x800,1440x900}.png`.
- [x] Chromium mede `backdropFilter` com `blur` em sidebar e main, fundo da arte carregado
  (`logs-backdrop.svg`), sem overflow horizontal em 1280/1440/1920/3840, fonte mono >=12px,
  `navCurrent=0`, foco visível, auto-scroll funcional e cópia/limpeza local inalterados.
- [x] Diff focado só na frente visual; comentários existentes preservados; commit local
  explícito na branch `feat/tv-logs-ui` (sem push/merge/deploy).


## Resultado medido (branch `feat/tv-logs-ui`)

- Tokens: 12 `--tv-logs-*` removidos de `apps/web/src/theme.css` e `apps/web/src/design-system/design-tokens.json`;
  `node scripts/design-system/check-tokens.mjs` → `TOKENS_OK`. `tvLogs.css` e adições de `tvNav.css`: 0
  literais hex/rgb (somente tokens existentes e `color-mix`).
- Arte: `apps/web/public/brand/logs-backdrop.svg` criado e servido em `/brand/logs-backdrop.svg` (HTTP 200,
  body `<svg>` com céu crepuscular, estrelas, lua, nuvens, cidade e poste/fios); `.tv-shell--logs` aplica a
  arte em `center / cover` cobrindo topo e conteúdo.
- Top nav: em `/logs`, botões circulares de vidro `Voltar` (`aria-label="Voltar"`, navega `/`) e
  `Configurações` (`aria-label="Configurações"`, `aria-pressed="true"`, ativo) antes/depois do wordmark;
  rotas atuais mantidas (baseline `/tv` 4/4).
- Tela: sidebar/main em vidro (`backdrop-filter: blur(22px) saturate(1.35)`), alpha computado 0.52/0.44,
  sidebar com título/engrenagem e item ativo com borda gradiente; lista em caixa escura translúcida com grade
  sutil; linhas em spans (`prefix`, badge `level`, `message`) com `textContent` contínuo igual a
  `formatLogLine`; labels `Módulo`/`Buscar` em `.tv-logs-sr-only`; checkbox `Auto-scroll` laranja da marca;
  feedback só visível quando há mensagem (`:empty`).
- Testes: web focados (TvLogsPage/route/logsModel/logsStream) 4 arquivos / 36 testes verdes; `TvTopNav` +
  `TvShellPage` 71 testes verdes no total de 6 arquivos / 107; Chromium `tests/visual/logs.spec.ts` 9 passed
  + 3 skipped e `/tv` 4 passed nos 4 viewports (1280/1440/1920/3840 sem overflow, `overflowX=0`, 5/5
  landmarks, mono 14px, `navCurrent=0`, blur/alpha/arte medidos, auto-scroll funcional, erro pt-BR sem texto
  inglês); prints regenerados em `docs/evidence/logs-{live,empty,error}-1920x1080.png` e
  `logs-live-{1280x800,1440x900}.png`.
- Gate (`node scripts/gate.sh`) → `GATE: PASS` (8/10 steps green: lint, format:check, vendor:check,
  typecheck, quality, conformance, contracts, test; web 101 arquivos / 1495 testes; skips nomeados:
  player-contract por player down e visual por `VISUAL` não setado). `git diff --check` EXIT=0.
- Bloqueio residual nomeado: `node scripts/design-system/test-no-hardcoded-colors.mjs` falha por 64
  literais pré-existentes em `apps/web/src/tv/tv.css` e `tvSeries.css`, arquivos não tocados por esta frente;
  os arquivos novos/alterados não adicionam literal de cor.
