Leia `/home/ravi/AGENTS-DEVELOPMENT.md` inteiro antes de começar.

# 76 — Centralização automática do EP só para teclado/TV (ponteiro não rola a lista)

## Objetivo

Na tela de detalhes da série (`/tv/series/:id` / `/series/:id`, `TvSeriesPage` + `SeriesView` +
`EpisodeList`), a centralização automática do EP focado na lista (`useSeriesCentre`, T40 §3) passa a
acontecer apenas quando o foco muda por **setas / teclado / controle de TV**. Em **desktop e mobile**
(ponteiro: mouse/toque), focar ou clicar num EP não move a lista automaticamente.

Click num **botão de ação** do card (baixar, cancelar, excluir, monitorar, info etc.) executa somente a
ação daquele controle — não move o foco para outro EP, não rola/centraliza a lista e não ativa o card
inteiro (play/retry) por engano.

## Bug (causa medida)

- `EpisodeListItem` liga no `MediaItemCard`: `onPointerDown={props.onFocus}` e `onClick={props.onActivate}`.
- O card inteiro (`div.tv-series-item[data-tv-card]`) recebe o `pointerdown` e o `click`.
- Os botões de ação media-item (`ActionButton`) já param a propagação do `click`, mas **não** do
  `pointerdown`; o `pointerdown` no botão sobe até o card, chama `focusByPointer` → `ring.focusOn`
  e muda `ring.focused`.
- `useSeriesCentre` roda em **toda** mudança de `focused` e executa `focusScrollDelta`, movendo
  `scrollTop` da lista mesmo quando a origem foi o ponteiro (botão de ação ou card inteiro).
- O card plain (`PlainEpisodeCard`) não recebe `onPointerDown`/`onClick` do `EpisodeCard`: seus
  botões executam só a ação e não ativam o card; o teste de unidade pina isso, sem alteração extra
  em `plain.tsx`.
- Referência histórica: T40 §3 (`docs/tasks/t40-tv-interaction.md`) definia a centralização a cada
  mudança de foco; esta spec restringe a origem (ponteiro vs teclado/TV) mantendo a regra de
  centralização/limites intacta.

> Nota de specs de negócio: `~/projects/specs/` não tem domínio `AniDeck` (gap registrado no
> relatório); a fonte desta mudança é o texto do operador + T40 §1/§3 + T83 §3.

## Decisão

1. **Modalidade de entrada, não viewport**: pointer/touch **não** centraliza; setas/teclado/TV
   **centralizam**, independente de largura de tela (desktop/mobile/TV). Não usar media query.
2. **Origem do foco**: `useSeriesRing` guarda o último alvo focado pelo ponteiro
   (`focusByPointer` / `activateByPointer`). `useSeriesCentre` só chama `centreFocused()` quando a
   mudança de `focused` não corresponde a esse alvo de ponteiro. Foco inicial, troca de linhas por
   dados (`rowCount`) e os re-centramentos de `resize`/`pageshow` continuam como antes (layout e
   retorno do player).
3. **Botão de ação isolado**: `ActionButton` para a propagação de `pointerdown` **e** `click`; o
   clique no botão executa só a ação (uma vez) e não foca/ativa o card inteiro. O card plain não
   tem handlers de ponteiro/click do card no `EpisodeCard`, então seus botões também não ativam o
   card inteiro. O clique no card inteiro (fora de botão) continua focando (`data-focused`) e
   ativando o card (play/retry), mas sem auto-centralizar a lista.
4. **Teclado/TV preservado**: setas movem foco e centralizam o EP; Enter ativa o card/controle como
   antes; `focusByPointer` em chips/removal/banner também fica marcado como ponteiro (sem efeito de
   scroll na lista de episódios).

## Owner paths

- `apps/web/src/tv/series-screen/useSeriesCentre.ts` (novo: `useSeriesPointer` + `useSeriesCentre`)
- `apps/web/src/tv/series-screen/useSeriesRing.ts`
- `apps/web/src/tv/episode/episode-card/media-item/ActionButton.tsx`
- Testes: `apps/web/src/tv/TvSeriesPage.test.tsx`,
  `apps/web/src/tv/episode/EpisodeCard.test.tsx`
- `spec/76-episode-pointer-centring.md`, `TODO.md`, `docs/tasks/t40-tv-interaction.md` (nota de
  vigência)

## Ban-list

- `scripts/events.json`, `provision.yaml`, `VERSION`, workflows, `nginx/nginx.conf`, `webos/`,
  `client/`, `apps/api/**`, `packages/**`, `infra/**`, outras worktrees/repos.
- Sem push/merge/deploy/tag; sem `git add -A`; sem alterar tolerâncias/baselines visuais.

## Critério de aceite

- **A1** Clique (pointerdown + click) em botão de ação de EP não centralizado executa a ação uma vez,
  mantém o foco no EP original, não muda `scrollTop` e não ativa o card inteiro (sem navegação/play).
- **A2** Pointerdown no card inteiro foca o card (`data-focused`) sem mudar `scrollTop`/centralizar.
- **A3** Navegação por seta (ArrowDown) continua mudando `scrollTop` para centralizar o EP focado
  (regressão pinada).
- **A4** `resize`/`pageshow` continuam re-centralizando o EP focado (regressão pinada).
- **A5** Botões media-item (download/cancel/delete/monitor/info) param `pointerdown`/`click`;
  handler chamado uma vez; card inteiro não recebe evento. Botões plain executam só a ação e o card
  plain não ativa handlers de ponteiro.
- **A6** Testes RED antes do fix (falham no código atual pelos motivos certos) e GREEN depois;
  focados + `node scripts/gate.sh` (`GATE: PASS`) + `pnpm -s format:check` + `git diff --check`.

## Resultado medido

- **RED (execução inicial, 10 testes)**: `pnpm -s exec vitest run src/tv/TvSeriesPage.test.tsx src/tv/episode/EpisodeCard.test.tsx -t "spec 76"` → `9 failed | 1 passed` (o teste de setas/Enter passou como regressão; 9 novos falharam por `pointerdown` borbulhando ao card ou `scrollTop` mudando). O caso plain foi refinado depois para pinar o contrato real (card plain não recebe handlers de ponteiro) e um caso de viewport estreito foi adicionado antes do GREEN final.
- **GREEN focado (spec 76, final)**: `11 passed | 293 skipped` (2 arquivos).
- **Gate/qualidade**: `node scripts/gate.sh` → `GATE: PASS` (8/10 steps verdes; player-contract sem player e visual/tv-nav/tv-anim sem `VISUAL=1`); suíte `web` 106 arquivos / 1599 testes passed; `pnpm -s quality` → `QUALITY: PASS` (ratchet preservado, sem `--force`, baseline intocado); `pnpm -s format:check` OK; `git diff --check` OK.
- **Visual**: não aplicável — mudança de handlers/hook em JS sem CSS/layout; nenhum baseline/tolerância tocado.
- **Web design guidelines**: revisado o diff; sem `outline` removido, botão continua `type="button"` com `aria-label`/foco existentes, `stopPropagation` em `pointerdown` não altera acessibilidade nem foco visível.
- **Nota de specs externas**: `~/projects/specs/AniDeck/index.md` não existe (gap registrado); contrato local em `docs/tasks/t40-tv-interaction.md` §1/§3 e T83.
