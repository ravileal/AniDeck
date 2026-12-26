# 81 — Detalhe da série mobile no visual de referência (436 CSS px)

## Objetivo

Adaptar a tela de detalhes do anime (`/series/:id`) ao layout mobile da referência do operador
(~436 CSS px, tema escuro): arte do anime em fundo cheio com scrim, controles circulares de voltar
e configurações no topo, ficha compacta (eyebrow, título, meta, gêneros, nota, sinopse), ações
`Monitorando` + `Remover da biblioteca` na mesma linha, seção de episódios com cartões horizontais
compactos (thumb 16:9, código/título/status, orb de play e ação circular) e a pill de navegação de
vidro na base com três abas. Preserva desktop/TV (1280, 1440, 1920, 3840) e o backdrop fixo da
spec 80.

## Gaps medidos no estado atual (`detail-before-436x780.png`)

- Navegação: no detalhe o topo mantém a marca + pill central de destinos e **não** tem a pill fixa
  inferior; a referência pede topo só com voltar (esquerda) e gear (direita) sobre a arte, e a
  mesma pill de vidro da home na base (Biblioteca ativa com gradiente/underline).
- Voltar fica abaixo da barra do topo (posição ~76 px) e o conteúdo começa ainda mais abaixo; a
  referência sobrepõe os círculos à arte e começa a ficha logo abaixo (~68 px).
- Tipografia da ficha grande demais para o telefone: eyebrow 20 px, título 32 px, meta 18 px,
  gêneros/nota 19–20 px, sinopse 22 px, botões 21 px, hint 19 px, heading 24 px.
- Ordem/ações: `Remover da biblioteca` fica em linha própria abaixo do hint; a referência quer
  `Monitorando` (gradiente) e `Remover da biblioteca` (vidro com borda) lado a lado, com o hint
  pequeno abaixo.
- Episódios: cartões com thumb 128×72, texto 24 px, orb 64 px e ação 46 px; a referência pede
  cartões escuros translúcidos raio ~14 px, thumb ~110×62, código 12 px, título ~15 px, tag pill
  12 px, orb ~44 px com anel gradiente e ação circular ~36 px; focado com borda gradiente e glow.
- O scroller `.tv-series` tem máscara de topo/baixo e padding 24 px; no mobile precisa rolar a
  página toda sob a pill fixa, sem máscara cortando a arte, com respiro inferior para o último
  cartão ficar acima da pill.

## Decisões (não reabrir sem motivo medido)

- Reusar `TvDetailShell`, `TvTopNav`, `SeriesView`, `SeriesFacts`, `SituationColumn`,
  `EpisodeList`, `MediaItemCard` e os sheets `tvNav.css`/`tvSeries.css`; nenhuma rota ou tela
  duplicada.
- Breakpoint mobile único: `@media (max-width: 640px)` (coerente com a spec 79). O bloco existente
  `@media (max-width: 900px)` fica intacto para 641–900 px; o novo bloco entra depois dele em
  `tvSeries.css`.
- `TvTopNav` ganha a classe `tv-topnav--detail` em `/series/:id` e `/anilist/:id` (mesmo shell),
  mantendo `--home` em `/` e `/tv`; `/season` e `/logs` continuam sem pill inferior.
  - Em `<= 640px` com `--detail`: a barra vira overlay transparente no topo
    (`position: fixed`, sem fundo, `pointer-events: none`; apenas os botões e a pill respondem),
    a marca/`.tv-topnav-left` some e o gear fica circular à direita; `.tv-topnav-items` usa o
    mesmo desenho da pill inferior da home (fixa, `left/right: 16px`,
    `bottom: calc(16px + env(safe-area-inset-bottom))`, raio 34 px, blur, 3 abas coluna com rótulo
    >= 12 px, ativa com label em gradiente e underline).
  - A pill inferior e o gear são os únicos alvos do topo; o botão voltar continua sendo
    `.tv-series-back` (stop do anel), agora 40 px em `top: 12px; left: 16px` sobre a arte.
- `tvSeries.css` no bloco `<= 640px`:
  - `.tv-series`: padding `68px 16px calc(104px + env(safe-area-inset-bottom))`, `row-gap: 18px`,
    máscara removida, `overflow-y: auto`, scroller da página inteira sob a pill fixa.
  - `.tv-series-backdrop-image`: blur ~18 px e brilho ~0.72; scrim vertical escuro sobre a arte
    (mantém o backdrop próprio do detalhe, spec 80).
  - `.tv-series-info`: gap 10 px, sem padding-top (o padding da seção reserva o topo), ordem
    visual com `.tv-series-chips` e `.tv-series-removal` na mesma linha e `.tv-series-chip-hint`
    depois (via `order` no flex column, sem mudar o DOM).
  - Ficha: eyebrow 13 px `--tv-brand-from`; título 30 px/1.06 em até 2 linhas; meta 14 px;
    gênero 12 px pill translúcida; nota 12 px pill `--tv-brand-grad`; sinopse 14 px até 3 linhas;
    chip `Monitorando`/`Remover da biblioteca` 14 px com altura ~36–40 px e gap 8–10 px; hint
    12 px muted; heading `Episódios` 20 px e legenda 12 px à direita.
  - Episódios: `.tv-series-item` raio 14 px, padding 8 px, gap 10 px, borda reservada 2 px,
    `min-height: 0`; thumb `clamp(92px, 26vw, 110px)` em 16:9 raio 10 px; body flexível com
    code 12 px, título 15 px/700, tag 12 px; orb 44 px (face 4 px, glifo ~18 px, unidade 12 px);
    ações circulares 36 px com glifo ~16 px; foco mantém borda gradiente + glow com `inset: -2px`.
  - Cores só tokens de `theme.css`; piso de fonte 12 px em todo o bloco mobile; sem overflow
    horizontal.
- Fixture/contrato: o contrato Playwright usa `series-detail.json` (`/series/2`) nos viewports
  436×780 e 390×844, mais 1280×800 para provar ausência de vazamento; a referência visual não é
  versionada e as medidas ficam pinadas no teste.

## Owner paths

- `spec/81-detail-mobile-layout.md`
- `TODO.md`
- `apps/web/src/tv/components/TvTopNav.tsx`
- `apps/web/src/tv/tvNav.css`
- `apps/web/src/tv/tvSeries.css`
- testes: `apps/web/src/tv/TvDetailMobileLayout.test.tsx` (novo: regras mobile + classes de rota),
  `apps/web/src/tv/TvSeriesPage.test.tsx` (se necessário para âncoras de markup/estado),
  `tests/visual/detail-mobile.spec.ts` (novo contrato Playwright mobile + desktop)
- `quality-baseline.json` (métricas dos arquivos alterados, se o refactor expuser clone)

## Ban-list (não tocar)

- Repo principal `/home/ravi/projects/AniDeck`, outras worktrees
- `apps/api`, `packages/*`, `infra/*`, rotas/contratos de API, fixtures existentes
- `tests/visual/baseline.json` e tolerâncias; `pnpm visual` completo não é gate verde no ambiente
- Produção/DNS/avahi/nginx, `/opt/stacks/anime2`, self-deploy do hub, tags de executor
  (`hub-executor:trace-95538a3`, `hub-executor:local`), releases `client-v0.1.0/0.1.1/0.1.2`
- Push/merge/deploy/tag sem ok explícito do operador após gate + prints + reviewer

## Critério de aceite

- **A1 fundo e topo:** em 436×780 e 390×844 o backdrop do detalhe é fixo e cobre o viewport
  (arte do anime com scrim, sem o backdrop fixo de Configurações), o botão voltar (40 px, raio
  circular) fica em `top: 12/left: 16` e o gear circular à direita no topo, sem marca visível; a
  pill inferior de vidro fica fixa a 16 px da base, com 3 abas em coluna (rótulos >= 12 px) e
  Biblioteca ativa com gradiente/underline; `docWidth === innerWidth`.
- **A2 ficha:** conteúdo com margens 16 px; eyebrow 13 px coral uppercase; título 30 px branco em
  até 2 linhas; meta 14 px; pills de gênero 12 px translúcidas; pill de nota 12 px com gradiente
  e `★ 7.7`; sinopse 14 px limitada; `Monitorando` (gradiente) e `Remover da biblioteca` (borda
  translúcida) na mesma linha, hint 12 px abaixo; sem sobreposição entre blocos.
- **A3 episódios:** heading 20 px com legenda 12 px à direita; cartões raio 14 px com thumb 16:9
  (~92–110 px), code 12 px, título 15 px, tag 12 px, orb 44 px com anel gradiente e ação circular
  ~36 px; cartão focado (`data-focused="true"`) com borda gradiente + glow; último cartão alcança
  acima da pill ao rolar até o fim (padding inferior >= 104 px); estados pronta/baixando/baixado/
  falhou/em breve preservados.
- **A4 navegação/rotas:** `TvTopNav` marca `tv-topnav--detail` em `/series/:id` e `/anilist/:id`,
  mantém `--home` em `/` e nenhuma pill inferior em `/season`; clicar Biblioteca na pill do
  detalhe volta para `/`; desktop 1280×800 mantém grid 2 colunas, padding 48/64, back 60 px,
  thumb 176 px, sem regras mobile vazando.
- **A5 backdrop/regressão:** `/series/:id` mantém `.tv-series-backdrop` próprio (não usa
  `tv-settings-backdrop`); na home o backdrop fixo da spec 80 permanece; testes existentes verdes.
- **A6 testes/estados:** TDD com testes RED antes do fix; regras CSS mobile pinadas dentro de
  `@media (max-width: 640px)` com asserções positivas (regra presente) e negativas (base desktop
  intacta / regra não vaza); `font-size` >= 12 px no bloco mobile; componente cobre rotas e
  markup presente/ausente; Playwright mede antes/durante/depois (geometria, scroll, navegação)
  em 436×780, 390×844 e 1280×800.
- **A7 qualidade/entrega:** `web-design-guidelines` validada no print final; reviewer read-only
  separado; `pnpm -s format:check`, `git diff --check`, `node scripts/gate.sh` (`GATE: PASS`),
  `pnpm -s quality` (`QUALITY: PASS`); worktree limpa; commits com paths explícitos; sem
  push/merge/deploy/tag antes do ok do operador.

## Riscos / limitações

- O print Godot/Chromium usa viewport mobile, não o app Tauri/Android; a arte remota do fixture
  pode não carregar no teste e é validada por DOM/estilo (presença do img e do scrim).
- A pill inferior fixa sobrepõe o scroller; o respiro `104px + safe-area` é a garantia de que o
  último cartão não fica sob ela (medido no Playwright ao rolar até o fim).
- `pnpm visual` completo continua com falhas/timeout pré-existentes no ambiente; a verificação de
  desktop fica no caso focado 1280×800 e nos testes existentes.

## Result

- Layout mobile do detalhe implementado em `apps/web/src/tv/components/TvTopNav.tsx`, `apps/web/src/tv/tvNav.css` e `apps/web/src/tv/tvSeries.css` (bloco `@media (max-width: 640px)`): header overlay com engrenagem, pill inferior fixa reaproveitada, voltar fixo 40 px, ficha compacta em grid (monitor + remover na mesma linha), cards de episódio compactos com orb/ação 36 px e foco gradiente.
- Testes: `TvDetailMobileLayout.test.tsx` (novo, regras CSS/rotas), ajuste de âncora em `TvSeriesPage.test.tsx`, ajuste do helper de seletor agrupado em `TvShelfMobileLayout.test.tsx` (necessário pelo agrupamento `.tv-topnav--home,.tv-topnav--detail`), e `tests/visual/detail-mobile.spec.ts` (Playwright 436×780/390×844 + desktop 1280×800). Focados: 5 arquivos/239 testes verdes; Playwright detalhe 3/3 verde.
- Qualidade: `pnpm -s format:check` OK, `git diff --check` OK, `pnpm -s quality` PASS (baseline atualizada apenas para métricas de `apps/web/src/tv/components/TvTopNav.tsx`), `node scripts/gate.sh` = `GATE: PASS` (8/10; player/visual pulados).
- Validação visual/guidelines: prints depois em `/tmp/opencode/detail-after-436x780.png` e `/tmp/opencode/detail-after-1280x800.png` (antes e referência em `/tmp/opencode/`); sem hover/`transition:all`/cores literais no bloco novo, `aria-label` preservado, foco por `data-focused`, safe-area no padding inferior, sem overflow horizontal no contrato.
- Review read-only separado (`ses_d4dbe5a40ffe5KYKcaw10ilfn7`): **PASS**, sem blockers. Riscos menores aceitos/registrados: toque fora do owner path só no helper do teste shelf (justificado pelo seletor agrupado), classe `tv-topnav--detail` global porém restrita a `@media (max-width: 640px)`, z-index fixo do voltar/pill intencional.
- Publicação: nenhum push/merge/deploy/tag realizado; aguardando ok explícito do operador.
