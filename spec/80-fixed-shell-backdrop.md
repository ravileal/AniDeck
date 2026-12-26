Leia `/home/ravi/AGENTS-DEVELOPMENT.md` inteiro antes de começar.

# 80 — Backdrop fixo das Configurações como fundo efetivo do shell (emenda da spec 74)

## Motivo (decisão do operador)
A spec 74 colocou a camada fixa `tv-settings-backdrop` (`/brand/logs-backdrop.svg` com blur, scale e
scrim) atrás dos backdrops dinâmicos por anime (`.tv-focus-backdrop`/`.tv-shelf-backdrop` e
`.tv-season-backdrop`). Como o backdrop do card/poster focado ficava por cima com `opacity: 1` nas
telas de biblioteca e prateleira, a camada fixa ficava invisível na prática. O operador respondeu:
«Aí é inútil ter background....» — ou seja, o backdrop fixo deve ser o fundo efetivamente visível
nas telas do shell, não apenas uma camada escondida atrás do anime.

## Contrato (substitui os itens de backdrop dinâmico da spec 74)
1. **Rotas cobertas** (`/`, `/season`, 404 catch-all): `TvShellPage` continua renderizando uma única
   camada `TvBackdrop` (`data-testid="tv-settings-backdrop"`, `aria-hidden="true"`) depois do splash
   e fora de `.tv-home`/`.tv-topnav`. Essa camada é o fundo efetivamente visível em loading, vazio,
   erro, dados e com foco em card/poster com arte.
2. **Sem camada dinâmica por cima nas rotas do shell**:
   - `TvShelfPage` não renderiza mais `.tv-focus-backdrop`/`.tv-shelf-backdrop`.
   - `SeasonView` não renderiza mais `.tv-focus-backdrop`/`.tv-season-backdrop`.
   - Os hooks `useShelfBackdrop` e `usePosterBackdrop` (exclusivos dessas camadas) e as regras CSS
     `.tv-shelf-backdrop`/`.tv-season-backdrop` são removidos, não apenas ocultados por `z-index`.
   - Foco, anel (`data-focused`), foco persistido (`tvFocusMemory`), scroll, cabeçalho e barra não
     mudam; a decisão de foco continua com os mesmos donos.
3. **Telas excluídas preservadas**:
   - `/series/:id` (`TvDetailShell` + `TvSeriesPage`) mantém o backdrop próprio do anime
     (`[data-tv-backdrop]`/`.tv-series-backdrop`).
   - `/anilist/:id` (`TvDetailShell` + `TvPreviewPage`) mantém o backdrop próprio da prévia
     (`.tv-preview-backdrop-image`), inclusive o contrato S61-A de nada quando não há arte.
   - `/play` permanece excluído, sem `tv-settings-backdrop`.
   - `/logs` permanece a tela canônica sem blur/duplicada (`.tv-shell--logs`, sem
     `tv-settings-backdrop`).

## Motivo técnico da remoção em JSX + CSS (não z-index)
Remover o nó dinâmico em `TvShelfPage`/`SeasonView` elimina a disputa de pintura e o estado que só
existia para alimentar o backdrop; um `z-index` por cima do fixo mascararia o problema e deixaria
código morto (hooks/CSS) e transições de opacidade inúteis. O backdrop fixo já vive no shell, fora
da máscara de fade do scroller, com `position: fixed; inset: 0; z-index: -1; pointer-events: none`.

## Owner paths
- Alterados: `apps/web/src/tv/TvShelfPage.tsx`, `apps/web/src/tv/season-screen/SeasonView.tsx`,
  `apps/web/src/tv/TvBackdrop.tsx`, `apps/web/src/tv/shelf-screen/shelf.css`,
  `apps/web/src/tv/tvSeason.css`.
- Removidos: `apps/web/src/tv/shelf-screen/useShelfBackdrop.ts`,
  `apps/web/src/tv/season-screen/usePosterBackdrop.ts`.
- Testes: `apps/web/src/tv/TvSettingsBackdrop.test.tsx`, `apps/web/src/tv/TvShelfPage.test.tsx`,
  `apps/web/src/tv/TvSeasonPage.test.tsx`, `apps/web/src/tv/TvShellPage.test.tsx`.
- Docs/spec: `spec/80-fixed-shell-backdrop.md`, `spec/74-settings-backdrop.md`, `TODO.md`,
  `quality-baseline.json` se o quality exigir atualização.
- BAN-LIST: `apps/web/src/tv/TvDetailShell.tsx`, `TvPreviewPage.tsx`, `TvSeriesPage.tsx`,
  `TvPlayPage.tsx`, `tvSeries.css`, `tvPlay.css`, `tvLogs.css`, `TvLogsPage.tsx`, `apps/api/**`,
  `scripts/events.json`, `provision.yaml`, `VERSION`, workflows, nginx, `webos/`, `client/`,
  `/opt/stacks`, demais worktrees e o repo principal; sem push/merge/deploy/tag; sem `git add -A`;
  sem alargar tolerância visual.

## Testes de aceite (RED → GREEN)
- `/` e `/season` em loading, vazio, erro e com dados/foco em card/poster com arte:
  `tv-settings-backdrop` presente, único, visível (sem `opacity: 0`/`display: none`, filho do shell
  fora do scroller, depois do splash) e ausência total de `.tv-focus-backdrop`,
  `.tv-shelf-backdrop` e `.tv-season-backdrop` no DOM/CSS (negativa de camada dinâmica cobrindo).
- `/series/:id` e `/anilist/:id` via rotas reais: backdrop do anime presente e zero
  `tv-settings-backdrop`.
- `/logs`: `.tv-shell--logs` e zero `tv-settings-backdrop`; `/play`: zero `tv-settings-backdrop`.
- Testes existentes de shelf/season/shell atualizados: deixam de fixar o dinâmico por cima e passam
  a fixar o contrato novo, com justificativa nesta spec.
- Regressão de foco/anel: o foco continua mudando para o card/poster correto, sem backdrop dinâmico.
- Visual: prints reais em Chromium 1440x900 e 436x780 em `/` e `/season` mostrando a arte fixa
  crepuscular (não a capa do anime) em `/tmp/opencode/`.
- `node scripts/gate.sh` → `GATE: PASS`; `pnpm -s format:check` exit 0; `git diff --check` limpo;
  `pnpm -s quality` PASS; skill `web-design-guidelines` validada.

## Resultado medido

- **Código:** `TvBackdrop` continua sendo a única camada do shell em `/`, `/season` e 404; `TvShelfPage` e `SeasonView` perderam o nó dinâmico e os imports; `useShelfBackdrop.ts` e `usePosterBackdrop.ts` removidos; regras `.tv-shelf-backdrop`/`.tv-season-backdrop` removidas de `shelf.css`/`tvSeason.css`. `/series/:id` e `/anilist/:id` preservam seus backdrops próprios; `/logs` e `/play` seguem sem `tv-settings-backdrop`.
- **Testes:** `pnpm --dir apps/web exec vitest run src/tv/TvSettingsBackdrop.test.tsx src/tv/TvShelfPage.test.tsx src/tv/TvSeasonPage.test.tsx src/tv/TvShellPage.test.tsx` → **4 files, 163 passed**; casos novos cobrem loading/vazio/erro/dados e foco em banner/poster, `/season` com loading → resposta vazia (`role="status"` «Nenhum anime nesta temporada.», sem `tv-loading`/alert), foco e troca de card, rotas excluídas e ausência de `display: none`/`visibility: hidden`/`opacity: 0` no CSS da camada fixa. Reviewer read-only separado apontou a falta do caso vazio de `/season`, adicionado e re-testado.
- **Gate/qualidade:** `node scripts/gate.sh` → **`GATE: PASS` 8/10** (player-contract/visual pulados; vendor/conformance com aviso de checkout default `torrent-play-poc` ausente), domain 51, indexers 832 (1 skip), event-hub 39, api 2439 (1 skip), web 1592; `pnpm -s quality` → `QUALITY: PASS` (duplicação 0.31% vs baseline 0.35%); `pnpm -s format:check` exit 0; `git diff --check` exit 0.
- **Visual real:** Chromium/Playwright em `VISUAL_PORT=5407` nos viewports 1440×900 e 436×780 em `/` e `/season`: 1 `[data-testid="tv-settings-backdrop"]` visível (`opacity: 1`, `position: fixed`, `z-index: -1`, `backgroundImage: url(.../brand/logs-backdrop.svg)`, rect cobre a viewport), 0 camadas dinâmicas, `docWidth == innerWidth` (1440/436). Prints: `/tmp/opencode/fixed-backdrop-home-1440x900.png`, `/tmp/opencode/fixed-backdrop-season-1440x900.png`, `/tmp/opencode/fixed-backdrop-home-436x780.png`, `/tmp/opencode/fixed-backdrop-season-436x780.png` — revisados, mostram a arte crepuscular fixa e não a capa do anime.
- **`web-design-guidelines`:** skill carregada e guia atual consultado; sem achados novos (mudança remove uma camada decorativa `aria-hidden`, preserva foco/teclado, sem novo controle, animação, cor literal ou overflow).
- **Limitações:** `pnpm visual` completo não rodou (suíte longa; validação focada em Chromium cobre as rotas e viewports da spec); reviewer read-only separado não executou por `insufficient_balance` do provedor; revisão humana/operador recomendada antes de merge/push (ban-list).
