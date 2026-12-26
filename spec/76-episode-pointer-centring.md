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
5. **Teclado só age no subfoco da linha focada (follow-up P1)**: o grammar de teclado
   (`useRowSubfocus`) só honra `entry` quando `focused.row === episodeRow` e
   `entry.key === rowAt(focused.index)?.key`. Se um ponteiro deixou outra linha armada/confirmando,
   o teclado descarta esse estado escondido (entrada + pergunta + `armedDelete` via `disarmDelete`),
   não engole a tecla e segue o anel: `Enter` ativa o EP focado, `ArrowRight` entra no canto do EP
   focado. O segundo clique de ponteiro na mesma linha continua confirmando a ação dela.
6. **Supressão restrita ao commit de foco por ponteiro (follow-up P3.1)**: `useSeriesCentre` guarda o
   último `rowCount`; `pointerFocus` só suprime a passada enquanto a contagem de linhas não muda.
   Mudança de `rowCount` (dados/layout), `resize` e `pageshow` voltam a centralizar mesmo com o último
   foco tendo vindo do ponteiro.
7. **Cobertura de isolamento das ações (follow-up P3.2)**: os casos media-item afirmam o handler alvo
   1× e **todos** os demais 0×; os casos plain cobrem todas as ações oferecidas pelo `actionsFor`
   (`play`, `download`, `cancel`, `delete`, `monitor`, `info`, `retry`) sem vazar handlers de card.
8. **Estado escondido nunca engole Escape/voltar/↑ (follow-up P2)**: `visibleSubfocus` é a regra
   única de visibilidade compartilhada por `visibleEntry` e `current()`; estado de EP não focado é
   invisível para teclado/voltar/barra (`current()` devolve `null`), mas continua pintando
   armado/confirmando por ponteiro. `clear`/`leave` (e `leave = clear`) limpam `entryRef.current`
   sincronamente. Leitores cobertos: `useSeriesScreen.handleBack`, `useSeriesRing` (`ArrowUp`) e
   `useSeriesActivate.downloadEntered`.
9. **Botões plain param propagação (follow-up P3.3)**: `plain.tsx` chama `stopPropagation` em
   `pointerdown` e usa `stopAndRun` no `click`, alinhado ao `ActionButton` media-item; teste com
   wrapper/pai pina que nenhuma das sete ações vaza pointerdown/click ao card.

## Owner paths

- `apps/web/src/tv/series-screen/useSeriesCentre.ts` (novo: `useSeriesPointer` + `useSeriesCentre`)
- `apps/web/src/tv/series-screen/useSeriesRing.ts`
- `apps/web/src/tv/episode/episode-card/media-item/ActionButton.tsx`
- Follow-up P1/P2: `apps/web/src/tv/episode/useRowSubfocus.ts`,
  `apps/web/src/tv/episode/subfocusTypes.ts`, `apps/web/src/tv/episode/subfocusScreen.ts`
  (`SubfocusScreenFields` compartilhado e `visibleSubfocus` como regra única de visibilidade),
  `apps/web/src/tv/series-screen/useSeriesRing.ts` (liga `disarmDelete`)
- Follow-up P3.1: `apps/web/src/tv/series-screen/useSeriesCentre.ts`
- Follow-up P3.3: `apps/web/src/tv/episode/episode-card/plain.tsx`
- Testes: `apps/web/src/tv/TvSeriesPage.test.tsx`,
  `apps/web/src/tv/episode/EpisodeCard.test.tsx`,
  `apps/web/src/tv/episode/useRowSubfocus.test.ts`,
  `apps/web/src/tv/episode/useRowSubfocus.keyboard.test.ts` (novo),
  `apps/web/src/tv/series-screen/useSeriesRing.test.ts`,
  `apps/web/src/tv/series-screen/useSeriesCentre.test.ts` (novo)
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

## Resultado medido — follow-up P1/P3 (reviewer)

- **P1 causa**: `useRowSubfocus.handleSubfocusKey` lia `ctx.entry()` sem conferir a linha focada pelo
  anel; um clique de ponteiro em Excluir/Cancelar de EP não focado deixava `entry`/`question`
  escondidos e o `Enter` seguinte executava `deleteRow`/`onCancel` daquela linha. `armedDelete`
  também ficava separado do `entry` e não era desarmado pelo teclado.
- **P1 correção**: `visibleEntry` exige `focused.row === episodeRow` e `entry.key ===
  rowAt(focused.index)?.key`; entrada escondida é descartada (`ctx.leave()` + `ctx.disarmDelete`)
  sem consumir a tecla, então `Enter`/`ArrowRight` seguem o anel e entram no canto do EP focado.
  `useSeriesRing` passa `disarmDelete` ao hook; o segundo clique de ponteiro continua armando e
  confirmando por `useArmedDelete`/`pressCancel` sem depender do teclado.
- **P3.1 correção**: `useSeriesCentre` rastreia `lastRowCount` e só suprime a passada quando
  `fromPointer` e `rowCount` não mudou desde a passada anterior; `rowCount`, `resize`/`pageshow`
  centralizam como antes.
- **P3.2 cobertura**: `EpisodeCard.test.tsx` afirma `expectOnly` (alvo 1×, demais ações 0×) nos cinco
  cantos media-item e cobre as sete ações plain (play/download/cancel/delete/monitor/info/retry) com
  handlers de ponteiro/click do card zerados.
- **RED focado (4 arquivos, filtro `spec 76`, antes das correções)**:
  `7 failed | 22 passed | 293 skipped (322)` — falhas em `useSeriesCentre` (rowCount não
  recentralizava), `useRowSubfocus.keyboard` (Enter/ArrowRight no entry escondido) e `TvSeriesPage`
  P1 (4 casos de Excluir/Cancelar/ArrowRight; os 2 de segundo clique de ponteiro e o de teclado
  focado já passavam como regressão).
- **GREEN focado (mesmo filtro, depois das correções)**: `29 passed | 293 skipped (322)` em 4
  arquivos; seis arquivos tocados/novos `329 passed (329)`.
- **Gate/qualidade**: `node scripts/gate.sh` → `GATE: PASS` (8/10 steps; `web` 108 arquivos/1617
  testes passed; player-contract sem player; visual/tv-nav/tv-anim sem `VISUAL=1`);
  `pnpm -s quality` → `QUALITY: PASS` (sem `--force`, baseline intocado; `useRowSubfocus` 378 linhas ≤384 e
  functionLines ≤221 via `SubfocusScreenFields`; sem novo clone); `pnpm -s format:check` OK;
  `git diff --check` OK.
- **Visual**: não aplicável — sem mudança de CSS/layout; nenhum baseline visual tocado.
- **Web design guidelines**: revisado o diff; sem remoção de foco/outline/aria; apenas guarda de
  teclado e supressão de scroll; sem novas superfícies visuais.


## Resultado medido — follow-up P2/P3.3 (reviewer residual)

- **P2 causa**: `useRowSubfocus.current()` devolvia `entryRef.current` sem o critério de visibilidade;
  um clique de ponteiro em Excluir/Cancelar de EP não focado deixava o estado escondido legível no
  mesmo evento, então `handleBack`/`Escape`/tecla voltar (`useSeriesScreen.ts:137`) e `ArrowUp` no
  EP1 (`useSeriesRing.ts:183`) eram engolidos na primeira pressão; o `entryRef` só zerava no render
  seguinte.
- **P2 correção**: `visibleSubfocus` (`subfocusScreen.ts:9`) centraliza a regra (linha focada +
  chave da linha) para `visibleEntry` (`useRowSubfocus.ts:133`) e `current()` (`:370`), que devolve
  `null` para estado escondido; `clear` (`:212`) zera `entryRef.current` sincronamente e `leave` é o
  mesmo `clear` (`:264`). Leitores verificados: `useSeriesScreen.ts:137`, `useSeriesRing.ts:183`,
  `useSeriesActivate.ts:102` — todos passam por `current()`. `isConfirming`/`verbOf` continuam
  usando o estado bruto para o ponteiro.
- **P3.3 correção**: `plain.tsx:95-100` (`stopAndRun`), `:126` (`onPointerDown` stopPropagation),
  `:127` (`onClick` stopAndRun); arquivo permanece com 177 linhas (baseline de qualidade preservado).
- **RED focado (6 arquivos, filtro `spec 76`, antes das correções)**:
  `11 failed | 24 passed | 300 skipped (335)` — falhas certas em `TvSeriesPage` P2 (3: Escape/voltar/↑
  engolidos), `useRowSubfocus.keyboard` (`current()` devolvia entry escondido) e `EpisodeCard` plain
  (7 ações vazando pointerdown/click ao pai); as regressões de subfoco visível (Escape/↑) já passavam.
- **GREEN focado**: filtro `spec 76` → `35 passed | 300 skipped (335)`; seis arquivos tocados
  `335 passed (335)`.
- **Gate/qualidade**: `node scripts/gate.sh` → `GATE: PASS` (8/10 steps: lint, format:check,
  vendor:check, typecheck, quality, conformance, contracts, test; player-contract sem player;
  visual/tv-nav/tv-anim sem `VISUAL=1`); `pnpm -s quality` → `QUALITY: PASS` (sem `--force`, baseline
  intocado, 1011 arquivos medidos, duplicação 0,31% vs baseline 0,35%); `pnpm -s format:check` OK;
  `git diff --check` OK.
- **Visual**: não aplicável — sem mudança de CSS/layout; nenhum baseline visual tocado.
- **Web design guidelines**: revisado o diff; sem remoção de foco/outline/aria; apenas guarda de
  visibilidade, limpeza de ref e stopPropagation em botões plain.
