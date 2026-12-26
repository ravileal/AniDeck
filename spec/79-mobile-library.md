Leia `/home/ravi/AGENTS-DEVELOPMENT.md` inteiro antes de começar.

# 79 — Home/Biblioteca mobile no visual de referência (436 CSS px)

## Objetivo

Validar e adaptar a tela raiz (`/`) do AniDeck — a estante TV que também é a home/biblioteca —
para o layout mobile da referência do operador (~436 CSS px, tema escuro), sem duplicar tela nem
quebrar desktop/TV (1280, 1440, 1920, 3840), acessibilidade, rotas ou comportamento existente.
A validação usa Chromium/Playwright no viewport mobile com os stubs de fixture do contrato visual.

## Gaps medidos no estado atual (`mobile-before-*.png`)

- Cabeçalho: marca pequena à esquerda, pill central de ícones sem rótulo e gear à direita; a
  referência quer logo à esquerda + gear circular de vidro à direita, sem barra sólida, e a
  navegação em pill de vidro flutuante na base com três abas empilhadas (ícone + rótulo), ativa
  com gradiente/underline.
- Hero (`Continue assistindo`): cartão 4:3 com margens de 12 px, título quebrando em duas linhas;
  referência pede margens ~16–20 px, raio ~20–24 px, borda gradiente rosa→laranja sempre visível,
  título branco grande em uma linha, setas circulares translúcidas nas laterais, barra fina
  rosa/laranja e dots centralizados (5 quando há 5 entradas).
- "Lançando recentemente": a linha ainda herda `padding: 64px` e cartões 280×158 (16:9), então
  mostra ~1 cartão + peek com setas sobrepostas e terceira linha de título do episódio; referência
  pede carrossel horizontal com ~2 cartões completos + peek, cartões 170–190×~150 px, raio 14 px,
  base escura, título + código do episódio e badge pill preto translúcido ("ontem"/"hoje").
- "Biblioteca": grade vertical com pôsteres 180 px, título abaixo e meta oculta; referência pede
  estante horizontal com ~3,5 capas visíveis (110–120 px, 2:3, raio 14 px), título sobre gradiente
  escuro da capa e linha cinza de score · estúdio sob a capa (ex.: `7.7 · LIDENFILMS`).
- Altura/rolagem: `Lançando recentemente` fica longe do hero (padding vertical de 60 px) e a
  biblioteca começa abaixo da dobra; falta respiro inferior para a pill de navegação fixa.
- Sem overflow horizontal no documento no estado atual; a adaptação deve preservar isso.

## Decisões (não reabrir sem motivo medido)

- Reusar `TvShelfPage`, `TvShellPage`, `TvTopNav`, `ContinueBand`, `EpisodeTile`, `ShelfSection`,
  `TvHomeTile` e os CSS existentes; nenhuma rota/tela duplicada.
- Breakpoint mobile único: `@media (max-width: 640px)`, coerente com o breakpoint já usado em
  `tvNav.css` e `theme.css`. Em <= 640 px:
  - `TvTopNav`: cabeçalho compacto (marca + gear circular), `--tv-nav-h` efetivo ~72 px; a lista
    `.tv-topnav-items` vira pill fixa de vidro na base (`left/right: 16px`, `bottom: 16px`,
    raio 34 px, blur), itens em coluna com rótulo visível (>= 12 px), ativo com label em gradiente
    e underline gradiente. O campo de busca aberto vira overlay fixo no topo, sem overflow.
  - Hero: margens 16 px, cartão 4:3 com `max-height` mobile e raio 22 px, borda gradiente 2–3 px
    sempre visível, HUD com 16 px laterais, eyebrow 12–13 px, título `clamp()` em uma linha com
    ellipsis, episódio 14 px, barra 4–5 px, dots centralizados, setas 36–40 px translúcidas.
  - Episódios: linha com padding horizontal 16 px e gap 12 px; cartão `clamp(156px, 42vw, 184px)`
    por ~148 px, raio 14 px, badge pill translúcido no topo direito; no mobile oculta a linha do
    título do episódio (terceira linha) e as setas da linha (swipe/scroll nativo); mantém título
    da série + código `S04E13`.
  - Biblioteca: em <= 640 px `.tv-library-grid` vira linha flex horizontal com scroll próprio, sem
    overflow do documento; capa 110 px (2:3), raio 14 px, gap 8 px, título branco em até 2 linhas
    sobre gradiente escuro dentro da capa; linha `.tv-tile-submeta` (`score · estúdio`) abaixo da
    capa, 12 px, cor muted. Card ganha campo opcional `submeta?: string | null`; `libraryCard`
    preenche com `averageScore/10` formatado em 1 decimal e `mainStudio(studios)`, omitindo partes
    nulas; desktop continua ocultando `.tv-tile-submeta` e mantendo a grade vertical atual.
  - Padding inferior da `.tv-shelf` mobile >= 110 px para a pill flutuante não cobrir o fim da
    estante.
- Cores só com tokens existentes (`theme.css`), nenhum hex novo; piso de fonte 12 px; foco/teclado
  e `prefers-reduced-motion` preservados.
- Fixture de screenshot/teste mobile usa 5 séries com episódio recente + progresso para exercitar
  5 dots e carrossel com múltiplos cartões; o teste Playwright fixa o relógio em
  `2026-12-26T15:00:00Z` (badge "ontem").

## Owner paths

- `spec/79-mobile-library.md`
- `TODO.md`
- `apps/web/src/tv/shelf-screen/shelf.css`
- `apps/web/src/tv/shelf-screen/TvHomeTile.tsx`
- `apps/web/src/tv/shelf-screen/types.ts`
- `apps/web/src/tv/shelf-screen/cards.ts`
- `apps/web/src/tv/tvNav.css`
- `apps/web/src/tv/components/TvTopNav.tsx` (só se necessário para acessibilidade/semântrica)
- testes: `apps/web/src/tv/shelf-screen/TvHomeTile.test.tsx`,
  `apps/web/src/tv/shelf-screen/TvShelfMobileLayout.test.tsx` (novo, se necessário),
  `tests/visual/mobile-library.spec.ts` (novo contrato Playwright mobile)
- `apps/web/src/tv/TvShelfPage.test.tsx` (apenas se regressão exigir)
- `quality-baseline.json` (métricas dos arquivos alterados e clone pré-existente exposto pelo refactor)

## Ban-list (não tocar)

- Repo principal `/home/ravi/projects/AniDeck`, outras worktrees
  (`anideck-episode-centre-pointer`, `anideck-release-main-latest`)
- `spec/76*` (reservado por outro fix), prod/DNS/avahi/nginx, `/opt/stacks/anime2`
- Rotas, contratos de API/fixtures existentes, `apps/api`, `packages/*`, `infra/*`
- Baseline visual desktop (`tests/visual/baseline.json`) e tolerâncias
- Push/merge/deploy/tag

## Critério de aceite

- **A1 hero mobile:** no viewport 436×780 e 390×844 o cartão do hero tem margens ~16–20 px, raio
  ~22 px, borda gradiente visível, título em uma linha, eyebrow/episódio/barra/dots presentes e
  dentro do cartão; sem overflow horizontal.
- **A2 recentes:** carrossel horizontal com cartões 170–190×~140–155 px, raio 14 px, pelo menos
  2 cartões completos + peek em 436 px, badge pill "ontem"/"hoje", título + `S04E13`; sem setas de
  linha sobrepostas no mobile.
- **A3 biblioteca:** estante horizontal com capas 110–120 px em 2:3, ~3,5 capas visíveis em 436 px,
  título sobre a capa em gradiente escuro, linha `score · estúdio` 12 px abaixo; documento sem
  overflow horizontal; desktop mantém grade vertical.
- **A4 navegação mobile:** cabeçalho compacto (marca/esquerda + gear circular/direita), pill de
  vidro fixa na base com 3 abas ícone+rótulo empilhados, Biblioteca ativa com gradiente/underline,
  rótulos >= 12 px, margens 16–20 px, sem cobrir o conteúdo; campo de busca aberto sem overflow.
- **A5 dados:** `libraryCard(...).submeta` formata score e estúdio corretamente, omite quando
  ausente; `TvHomeTile` renderiza `.tv-tile-submeta` só quando presente e mantém aria-label atual
  para cards sem submeta.
- **A6 regressão/estados:** testes de componente (TDD: RED antes do fix, GREEN depois) cobrem
  presente/ausente/degradado de submeta e regras CSS mobile; suites desktop existentes verdes;
  `pnpm visual` desktop sem diff no baseline nos casos cobertos; contrato mobile Playwright mede
  geometria real antes/durante/depois com asserções positivas e negativas.
- **A7 qualidade/entrega:** `web-design-guidelines` carregada e validada no print final; reviewer
  read-only separado; `pnpm -s format:check`, `git diff --check`, `node scripts/gate.sh`
  (`GATE: PASS`), worktree limpa; commits com paths explícitos; sem push/merge/deploy/tag.

## Riscos / limitações

- Screenshot/validação em Chromium mobile viewport, não em emulador Android nem app Tauri; arte
  remota AniList é carregada nos prints, mas os testes de contrato usam fixtures e podem abortar
  rede externa (fallback de iniciais já coberto).
- A referência visual exata não fica versionada no repo; medidas seguem a descrição do operador e
  ficam pinadas no teste Playwright mobile.
- Desktop/TV em 1280–3840 continua com o layout de 10 pés; a verificação de baseline desktop é
  por rota cobrida em `tests/visual`, sujeita às falhas pré-existentes nomeadas no Result.

## Resultado (medido)

- **Implementação:** `TvTopNav` ganha `tv-topnav--home` em `/` e `/tv`; `shelf.css` aplica o bloco
  `@media (max-width: 640px)` (herói 4:3 com margem 16 px, raio 22 px e moldura gradiente sempre
  visível; recentes horizontais com cartões `clamp(134px, 34vw, 148px)` de altura; biblioteca
  horizontal com capas 112 px em 2:3, scrim, título sobre a capa e `.tv-tile-submeta`); `tvNav.css`
  converte `.tv-topnav--home .tv-topnav-items` em pill fixa inferior de vidro com 3 abas em coluna;
  `cards.ts`/`types.ts`/`TvHomeTile.tsx` adicionam `submeta` opcional (`scoreLabel` 0–100 em 0–10,
  `mainStudio`, omissão de partes nulas) e o incluem no `aria-label`.
- **Testes de componente:** `TvHomeTile.test.tsx` cobre presente/ausente/vazio do submeta e
  `aria-label`; `TvShelfPage.test.tsx` cobre `7.7 · LIDENFILMS`, só estúdio, só score e nulos/fora
  de faixa; `TvShelfMobileLayout.test.tsx` pina as regras CSS dentro de `@media (max-width: 640px)`
  e ausência de vazamento para desktop.
- **Contrato visual real (Chromium/Playwright):**
  `pnpm exec playwright test tests/visual/mobile-library.spec.ts --project=1280x800 --reporter=line`
  → **3 passed (47.5s)**: 436×780, 390×844 e 1280×800 (sem vazamento mobile no desktop);
  `docWidth === innerWidth` nos dois viewports mobile. Prints before/after:
  `/tmp/opencode/mobile-before-{436x780,390x844,1280x800}.png` e
  `/tmp/opencode/mobile-after-{436x780,390x844,1280x800}.png`.
- **Qualidade/entrega:** `pnpm -s quality` → `QUALITY: PASS` (duplicação 0.26% vs baseline 0.35%);
  `pnpm -s format:check` exit 0; `git diff --check` exit 0; `node scripts/gate.sh` →
  `GATE: PASS` 8/10 (player-contract/visual pulados; `vendor:check` e `conformance` avisam ausência
  do checkout default `torrent-play-poc`), domain 51, indexers 832 (1 skip), event-hub 39,
  api 2439 (1 skip), web 1598. `quality-baseline.json` registra a métrica nova dos arquivos
  alterados e o bloco duplicado pré-existente `tv.css ↔ tvSeries.css` exposto ao remover a máscara
  repetida de `shelf.css`; o CSS mobile passou a usar `--tv-frame-mask` no lugar de repetir o bloco.
- **Validação `web-design-guidelines`:** skill carregada e guia atual consultado; sem achados
  novos (botão nativo com `aria-label` já existente ampliado com `submeta`; nenhum div clicável,
  animação nova, `transition: all`, placeholder sem label ou overflow horizontal; foco/teclado
  preservados; tokens existentes e piso 12 px mantidos).
- **Revalidação pós-rebase (sobre `main` `a855003b`, spec 80 incluída):** foco 3 arquivos
  `73 passed`; `node scripts/gate.sh` → `GATE: PASS` 8/10 (player/visual pulados; domain 51,
  indexers 832 com 1 skip, event-hub 39, api 2439 com 1 skip, web 1638); contrato Playwright
  `tests/visual/mobile-library.spec.ts` → **3 passed (47.6s)** em 436×780, 390×844 e 1280×800;
  `pnpm -s quality` → `QUALITY: PASS` (0.26% vs 0.35%); `format:check` e `git diff --check`
  exit 0. Prints finais `mobile-final-{home,season}-{436x780,390x844,1280x800}.png` mostram o
  backdrop fixo crepuscular sem capa de anime; o rebase preservou as remoções da spec 80.
- **Reviewer read-only separado:** PASS em A1–A7 sem achados bloqueantes; não bloqueantes
  registrados: `pnpm visual` completo tem falhas/timeout pré-existentes fora do escopo;
  `--tv-nav-h: 64px` vs ~72 px, gap da biblioteca 10 px vs 8 px e hero mobile sem `max-height`
  próprio; `quality-baseline.json` agora declarado em owner paths.
- **Publicação:** release `anideck-release` run 1216 `succeeded` após merge ff-only/push da `main`; `main`, `latest` e `v1.19.0` no commit `5c84a1e1`; container `anime2-anideck` no digest `sha256:5f3abb3d…`, label `1.19.0`, `/health` e `/config` `version: 1.19.0`, bundle `assets/index-CfvDD0a7.js`/`assets/index-Dtqh1ldW.css`.
- **Limitações:** `pnpm visual` completo não fecha verde no ambiente (falhas/timeout
  pré-existentes em `anilist`, `continue-watching-time`, `episode-states` e `library-layers`);
  a verificação desktop ficou no caso focado 1280×800 e o contrato cobre os dois viewports mobile.
