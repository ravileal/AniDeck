Leia `/home/ravi/AGENTS-DEVELOPMENT.md` inteiro antes de começar.

# 74 — Backdrop das Configurações nas telas da TV (com blur/distorção)

> **Emenda explícita — spec 80 (`spec/80-fixed-shell-backdrop.md`)**: decisão posterior do operador
> (2026-12-26) muda o contrato de composição. A camada fixa `tv-settings-backdrop` passa a ser o
> fundo efetivamente visível em `/`, `/season` e 404, e os backdrops dinâmicos por anime do shelf e
> da temporada foram removidos dessas telas (não ficam mais por cima). As telas excluídas
> (`/series/:id`, `/anilist/:id`, `/play`) e `/logs` canonico permanecem como aqui definido. O
> «Resultado medido» abaixo registra o estado original da spec 74 antes da emenda.

## Problema / pedido do operador
O backdrop de `/logs` (`/brand/logs-backdrop.svg`, arte crepuscular azul/roxo usada como fundo da tela de
Configurações, spec 57) deve aparecer também nas demais telas do shell da TV, com blur/distorção, **exceto
na tela de detalhes do anime** (`/series/:id`, `TvSeriesPage`). O objetivo é uma identidade visual única:
a arte das Configurações vira o fundo padrão das telas, atrás das camadas de conteúdo e dos backdrops
dinâmicos já existentes.

## Escopo de rotas (decisão por contrato)
| Rota | Shell | Decisão | Motivo |
|---|---|---|---|
| `/` (estante) | `TvShellPage` | **Coberta** | Recebe a camada base como fundo efetivo (emenda 80: sem backdrop dinâmico por cima); aparece em loading, vazio, erro e com dados/foco. |
| `/season` (lançamentos) | `TvShellPage` | **Coberta** | Idem; fundo efetivo (emenda 80: sem `tv-season-backdrop` dinâmico). |
| `/logs` (Configurações) | `TvShellPage` | **Mantida como está** | É a tela canônica da arte: `.tv-shell.tv-shell--logs` já pinta a arte em `center / cover` sem blur. Não duplicar camada. |
| 404 / catch-all | `TvShellPage` | **Coberta** | `NotFoundPage` fica dentro do shell; a camada base dá o fundo da marca ao vazio. |
| `/anilist/:anilistId` (prévia) | `TvDetailShell` | **Excluída** | Contrato S61-A: a prévia pinta a arte do próprio anime (banner > capa) em blur full-bleed e **nada** quando não há arte; `.tv-preview` tem fundo opaco próprio. Injetar o backdrop das Configurações violaria “nada quando não há arte”. |
| `/series/:id` (detalhes do anime) | `TvDetailShell` | **Excluída (explícita)** | Tela de detalhes do anime; já tem `.tv-series-backdrop` com a arte da série e fundo próprio. Não tocar. |
| `/play` (player) | `TvPlayPage` | **Excluída** | Player de vídeo full-bleed (`position: fixed; z-index: 40; background: #000`), fora do shell; o backdrop ficaria oculto atrás do vídeo/overlay ou piscaria no carregamento. |

## Contrato
1. **Camada única reutilizável** (`apps/web/src/tv/TvBackdrop.tsx` + `apps/web/src/tv/tvBackdrop.css`)
   - Componente `TvBackdrop` renderiza uma única `div` decorativa:
     `className="tv-settings-backdrop"`, `data-testid="tv-settings-backdrop"`, `data-tv-settings-backdrop`,
     `aria-hidden="true"`.
   - Sem handlers, sem foco, sem texto, sem role; `pointer-events: none` no CSS.
   - CSS usa o asset existente `url('/brand/logs-backdrop.svg')` em `center / cover no-repeat` sobre
     `var(--bg)`; `position: fixed; inset: 0; z-index: -1;` (mesma camada dos backdrops dinâmicos);
     `filter: blur(...) saturate(...)` e `transform: scale(1.08)` para o blur/distorção e para não mostrar
     borda transparente; scrim `::after` em gradiente usando `color-mix(in srgb, var(--bg) …)` para manter
     contraste/legibilidade sem hex/rgb literal novo. GPU-friendly (só `filter`/`transform`/`opacity`).
2. **`TvShellPage`** (`apps/web/src/tv/TvShellPage.tsx`)
   - Renderiza `<TvBackdrop />` como filho do `.tv-shell`, **depois do `TvSplash`** (que continua sendo o
     `firstElementChild`) e **antes** do `TvTopNav`/`.tv-shell-main`, fora de `.tv-home` (a máscara de
     fade do scroller não pode recortar a camada).
   - **Não renderiza** quando `pathname === '/logs'` (a tela canônica mantém `.tv-shell--logs` e o fundo
     próprio sem blur). Negativo testado.
   - Vale para `/`, `/season` e 404, inclusive loading/erro/vazio.
3. **Regressão zero nos backdrops dinâmicos e telas excluídas**
   - ~~`.tv-shelf-backdrop` (`tv-focus-backdrop`) e `.tv-season-backdrop` continuam por cima…~~
     **Substituído pela spec 80**: os backdrops dinâmicos do shelf e da temporada saem do DOM/CSS;
     a camada fixa é o fundo efetivo. Foco, anel e persistência de foco permanecem.
   - `TvDetailShell`, `TvPreviewPage`, `TvSeriesPage`, `TvPlayPage`, CSS de série/prévia/player e
     `tvLogs.css` não mudam (o backdrop próprio do anime em série/prévia continua preservado).
   - Nenhuma alteração de layout/geometria: camada `position: fixed`, `pointer-events: none`, sem fluxo.
4. **Testes (RED → GREEN, antes/durante/depois, positivo e negativo)**
   - Novo `apps/web/src/tv/TvSettingsBackdrop.test.tsx` cobrindo:
     - `/` ANTES (fetch pendente → loading): 1 camada, `aria-hidden="true"`, sem texto/role, filha do
       `.tv-shell` fora de `.tv-home`, depois do splash; DURANTE (resposta vazia → estado vazio): camada
       permanece; DEPOIS (erro de fetch → alerta): camada permanece; negativa: sem `.tv-shell--logs`,
       sem camada duplicada.
     - `/season` loading e erro: camada presente; negativa: não dentro de `.tv-home`/`.tv-topnav`.
     - `/logs`: positiva `.tv-shell--logs`; negativa: zero `tv-settings-backdrop`.
     - 404 `/nao-existe`: camada presente + `EmptyState`; negativa: sem `.tv-shell--logs`.
     - `TvDetailShell` em `/series/:id` e `/anilist/:id`: negativa zero `tv-settings-backdrop`.
     - `/play`: negativa zero `tv-settings-backdrop` (fora do player).
     - CSS observável: `pointer-events: none`, `position: fixed`, `z-index: -1`, asset
       `/brand/logs-backdrop.svg`, `filter: blur(`, `transform: scale(`, scrim com `color-mix` e `var(--bg)`,
       sem hex/rgb literal; componente importa o CSS.
     - Backdrops dinâmicos existentes seguem funcionando (reaproveitar/rodar testes de shelf/season/logs).
   - Checklist 16 itens do `AGENTS-DEVELOPMENT.md`: 1 renderização por props/rota; 2 variantes (rotas
     cobertas e excluídas); 3 ausência (logs/série/prévia/play); 4-7 interação/estado/transição (sem
     interação; estados loading/vazio/erro medidos antes/durante/depois); 8 ciclo assíncrono (loading →
     vazio/erro); 9 dados degradados (erro de API mantém camada); 10 acessibilidade (`aria-hidden`, sem
     foco/role, contraste via scrim); 11 estilo observável (classes/atributos/CSS); 12 layout real
     (Playwright sem overflow/regressão de geometria); 13 fronteira de erro (n/a: componente sem estado);
     14 contrato backend (não consome API); 15 conteúdo/formato (sem texto novo); 16 determinismo (mesma
     rota → mesma camada, contagem 1).
5. **Docs**: atualizar `README.md`/`docs/architecture.md` se houver seção de telas/TV aplicável; `TODO.md`
   com o plano; `spec/74-settings-backdrop.md` com resultado medido. Sem mudança de comportamento de API.

## Owner paths
- Novos: `apps/web/src/tv/TvBackdrop.tsx`, `apps/web/src/tv/tvBackdrop.css`,
  `apps/web/src/tv/TvSettingsBackdrop.test.tsx`, `spec/74-settings-backdrop.md`.
- Alterados: `apps/web/src/tv/TvShellPage.tsx`, `TODO.md`, `README.md`/`docs/architecture.md` se necessário.
- BAN-LIST: `apps/web/src/tv/TvDetailShell.tsx`, `TvPreviewPage.tsx`, `TvSeriesPage.tsx`, `TvPlayPage.tsx`,
  `tvSeries.css`, `tvPlay.css`, `tvLogs.css`, `TvLogsPage.tsx`, `apps/api/**`, `scripts/events.json`,
  `provision.yaml`, `VERSION`, workflows, nginx, `webos/`, `client/`, `/opt/stacks`, worktrees
  `anideck-tauri-*`; sem push/merge/deploy/tag; sem `git add -A`; sem alterar tolerâncias visuais.

## Provas de aceite
- [ ] Testes novos RED antes da implementação (falhando por ausência de `TvBackdrop`/camada) e GREEN depois.
- [ ] Suítes focadas verdes (novo teste + `TvShellPage`, `TvShelfPage`, `TvSeasonPage`, `TvLogsRoute`,
      `TvLogsPage`, `TvDetailShell`, `TvPreviewPage`, `TvSeriesPage`, `TvPlayPage`/`TvPlayRoute`).
- [ ] `node scripts/gate.sh` → `GATE: PASS`; `pnpm -s format:check` exit 0.
- [ ] `pnpm visual` sem regressão de geometria; se baseline mudar de forma intencional, re-registrar com
      `VISUAL_UPDATE=1` e registrar o diff no corpo do commit (nunca alargar tolerância; `/tv/play` é só
      skip doc).
- [ ] Skill `web-design-guidelines` validada (achados aplicados/waiver declarado).
- [ ] Commits locais com paths explícitos na branch `feat/settings-backdrop` (sem push/merge/deploy).

## Resultado medido (branch `feat/settings-backdrop`)
- Camada única `TvBackdrop` (`/brand/logs-backdrop.svg`, `position: fixed`, `z-index: -1`,
  `pointer-events: none`, `filter: blur(16px) saturate(1.15)`, `transform: scale(1.08)`, scrim `::after`
  em gradiente `color-mix(in srgb, var(--bg) 52%→82%, transparent)`) renderizada por `TvShellBackdrop`
  em `TvShellPage` após o splash e antes da barra/main; `/logs` devolve `null` e mantém
  `.tv-shell.tv-shell--logs` sem blur. Sem mudança em `TvDetailShell`, prévia, série, player, logs ou CSS
  existentes.
- RED: `pnpm -s exec nx test web -- src/tv/TvSettingsBackdrop.test.tsx` → exit 1,
  `7 failed | 3 passed (10)` (camada ausente nas rotas cobertas; CSS/componente inexistentes).
- GREEN focado inicial: 10 arquivos / 451 testes verdes (novo 10; shell/logs/detalhe/prévia/play 7 arq./172;
  shelf/season/series 3 arq./279).
- Gate: `node scripts/gate.sh` → exit 0, `GATE: PASS` (8/10 steps verdes; player-contract e visual
  pulados sem `VISUAL=1`); `pnpm -s format:check` → exit 0; suíte web no gate `106 passed (106)` /
  `1588 passed (1588)`, 5 projetos Nx.
- Quality: `QUALITY: PASS`; baseline atualizado só em `apps/web/src/tv/TvShellPage.tsx`
  (`lines` 134→136, `functionLines` 45→46) pelo import/JSX da camada; `complexity`/`cognitive` inalterados.
- Visual: `/tv` 4/4 viewports (`1280x800`, `1440x900`, `1920x1080`, `3840x2160`) PASS; `logs.spec.ts@1920`
  3/3 PASS; `/tv/season@1920` geometria de boxes idêntica (diff só de contagem `offToken` branco +1 em
  elemento existente, não da camada — a camada mede `border=0px`, `bg=rgb(11,20,34)`). `/tv/anilist@1920`
  falha pré-existente por seletor `[data-tv-preview-cover]` ausente no fixture; `/tv/series@1920` timeout no
  anchor pré-existente; `/nao-existe` baseline espera rail desktop antigo (x=88, y=24) e falha por drift
  pré-existente. Nenhum baseline visual re-registrado e nenhuma tolerância alargada.
- Prints de revisão em Chromium 1920x1080: `/tmp/opencode/backdrop-shelf.png`, `backdrop-season.png`,
  `backdrop-404.png` (o 404 mostra a arte crepuscular borrada, lua/cidade e texto legível sobre o scrim).
- `web-design-guidelines`: camada decorativa com `aria-hidden="true"`, sem role/foco/handlers/texto,
  `pointer-events: none`, sem animação (reduced-motion N/A), sem overflow/deslocamento de layout; nenhum
  achado pendente.
- Commits locais com paths explícitos na branch `feat/settings-backdrop`; sem push, merge, deploy ou tag.
