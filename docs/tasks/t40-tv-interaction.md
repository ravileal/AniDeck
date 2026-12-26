# T40 — Modo TV: um clique basta, foco de EP centralizado, sem fullscreen/X

Branch: `feat/tv-interaction`.

Cinco queixas do modo TV, todas com causa medida. Quatro são `apps/web` puro; a do pill vem do
pacote do player e já está corrigida na 0.3.11 (o app roda 0.3.10).

## 1. "Preciso clicar 2x na seção do banner, deveria ser uma vez"

Medido:

- O banner é `<img data-tv-backdrop>` dentro de um `div aria-hidden`, **sem `onClick`**, e não é
  parada do anel de foco (`TvSeriesPage.tsx:982-987`; o anel só conhece
  `BACK_ROW`/`CHIP_ROW`/`EPISODE_ROW`, `:323-326`).
- O anel é **só teclado**: o único listener é `useTvFocus.ts:633`; não existe handler de ponteiro,
  então um clique nunca move `data-focused`.
- O primeiro clique é consumido por `inDownload`: `onFocus` do ícone Baixar seta
  `setInDownload(row.key)` (`TvSeriesPage.tsx:1198`), o listener de captura transforma Enter em
  `downloadOnly` (`:881-887`) e `activate` checa antes de tudo (`:824-827`); `inDownload` só é limpo
  **quando o anel se move** (`:863-865`) — e clique não move o anel.
- `enabled: detail.error === null && rows.length > 0` (`:852`) faz `useTvFocus.ts:589` sair antes de
  instalar a escuta: presses durante o fetch da série são perdidos e uma temporada sem episódio nunca
  ganha anel.

Regra: **um clique num alvo visível foca e ativa.** Ponteiro (click/pointerdown) move o anel para o
alvo sob o cursor e o ativa, sem depender de `inDownload`; `inDownload` é limpo também por ponteiro e
ao trocar de alvo; o anel é instalado mesmo enquanto `detail` está carregando (um press durante o
fetch é guardado e aplicado ao primeiro render com rows, nunca descartado). O banner deixa de ser
decorativo: clique na arte foca e ativa o still correspondente.

## 2. Fullscreen e (x) não existem no modo TV — e a pill de próximo EP também não aparece

Medido: os dois botões existem no pacote (`src/template.js:54-55`, `#pl-full`/`#player-close`) e o CSS
`.is-tv` já os esconde (`player-ui.css:743-746`), mas **o app nunca pede TV**: `TvPlayPage.tsx:87-96`
não passa `tv: true`, e `apps/web/src/player/liveplay-player.d.ts` nem declara `tv`. Como `onClose` é
passado, os dois botões são pintados. A pill "Próximo episódio" também não existe porque o host não
passa `onNext`.

Regra: `TvPlayPage` passa `tv: true` e um `onNext` real (próximo episódio da série quando existir);
`liveplay-player.d.ts` declara `tv?: boolean` e `onNext?: () => void`.

## 3. O foco de EP deve ficar centralizado, movendo a lista

Medido: a lista é vertical e o único scroller é `.tv-series-list` (`tvSeries.css:359-377`,
`overflow-y:auto`, `data-tv-shelf`). Há **duas** passadas de scroll que brigam:
`useTvFocus.ts:709-734` → `clampScroll` (`:282-305`) pousa colado na borda e não move nada se o card
já está visível; depois `TvSeriesPage.tsx:936-948` `keepFocusedWhole` → `focusScrollDelta`
(`seriesNavigation.ts:556-601`, margem de 20 px em `:532`) move "só o suficiente para ficar inteiro",
explicitamente **não** centralizado (comentário `:537-544`).

Regra: o card focado fica **no centro** da faixa sempre que a lista puder rolar naquela direção; a
lista anda junto a cada mudança de foco (nunca "só quando sai da borda"), e `clampScroll` deixa de
reposicionar depois — uma passada só. Nas pontas (primeiro/último) o centro vira o limite natural.
O teste atual `TvSeriesPage.test.tsx:645` ("keeps a focused episode whole, with a margin, and never
drifts") descreve o comportamento antigo: reescrever com a regra nova, nunca apagar.

> Vigência (spec 76): a centralização automática vale para mudanças de foco por **setas / teclado /
> controle de TV**; foco ou clique por **ponteiro** (mouse/toque) move o ring sem rolar a lista, e
> clique em botão de ação executa só o botão, sem focar/ativar o card inteiro. `resize` e `pageshow`
> continuam re-centralizando o EP focado.

## 4. O pill não pode roubar a seleção com a HUD na tela

Medido no pacote: `createExtras.claim()` faz `if (ctx.ui.hidden()) return false` (`src/extras.js:91`,
dist `17136`) — condição invertida; corrigido em **0.3.11** por `fa0a97b` (`if (!ctx.ui.hidden()) return
false`). O app roda **0.3.10**, então o fix não chegou.

No app há um segundo caminho: `onFocus={() => setInDownload(row.key)}` (`TvSeriesPage.tsx:1198`) move a
seleção para o ícone Baixar em qualquer foco, sem guarda.

Regra: bump de `@ravileal/liveplay-player` para **0.3.11** (`apps/web/package.json` →
`file:../../vendor/liveplay-player-0.3.11.tgz`, tarball já presente em `vendor/`, gerado do repo do
player no commit `fa0a97b`) e `onFocus` do Baixar guardado: com a HUD/controles visíveis o foco do
usuário não é movido.

## 5. Cancelar o download pela tela de série do modo TV

Medido: `POST /api/v1/queue/:id/cancel` existe e é destrutivo (`queue.controller.ts:62` →
`queue.service.ts:260`: só `queued|published|downloading`, escreve `cancelled`, remove o torrent com
`delete-local-data`). A fila web tem botão (`QueueRow.tsx:274-286`), a série desktop também
(`SeriesPage.tsx:452-468`), mas **`apps/web/src/tv` não tem nenhum caller** — e
`apps/web/src/tv/tvSeriesApi.ts:207` não tem helper para a rota.

Regra: a tela de série do modo TV ganha a ação Cancelar na linha em voo (mesma semântica da fila:
`canCancel`), com confirmação, usando um helper novo em `tvSeriesApi.ts`.

## 6. A mensagem de falha do "assistir enquanto baixa" deve dizer o motivo

Medido (`TvSeriesPage.tsx:632`, `:742-745`, `:1097-1098`; `seriesNavigation.ts:714`; `watchReadiness.ts:56`):

- `swapped` é tratado como falha (`:720`) — é o watchdog trocando o torrent, não o player.
- `queued` fica de fora de `DOWNLOADING_QUEUE_STATES` (`apps/api/src/series/series.episodes.ts:79`) e
  `findEpisodeDownload` cai para "a mais nova em qualquer estado" (`:126-127`): um grab cujo hub está
  fora deixa a linha `queued`, e o GET imediatamente depois devolve uma linha **antiga e falhada** →
  falha instantânea sem download algum.
- O orçamento de 2 min reprova um torrent saudável `published|downloading`.
- `fail()` ignora o motivo: cancelamento do usuário, `download_dir_missing`, swap e timeout dizem
  todos "o player não liberou a tempo"; o `lastError` é descartado no snapshot (`watchReadiness.ts:69-72`)
  e 404/409/502 viram todos "não foi possível preparar o player".

Regra: `queued` conta como em voo na leitura do episódio; `swapped` mantém a espera (a cadeia
continua); o snapshot carrega `lastError` e a tela mostra o motivo real (cancelado pelo usuário,
erro de import, release sem peers, tempo esgotado), com o 404 `no_release` separado dos erros de
preparo. O teste que fixa o texto atual (`TvSeriesPage.test.tsx:1530`) é reescrito com os motivos.

## 7. Legenda PT-BR embutida é a principal e não se traduz

Medido: o modal web já respeita o veredito (`PlayerModal.tsx:189` — `translate: answer.subtitle?.state
=== 'live'`), mas **a TV não**: `TvSeriesPage.tsx:468` (`useState(subtitlePreference.read() ?? true)`) e
`:597` (`translate: subtitleOn`) decidem por preferência local, com default `true`, independente do
`subtitle.state` que a API já responde `ptbr/embedded` para um arquivo MultiSub.

Regra: a TV deriva `translate` do veredito do mesmo jeito que o modal — com legenda PT-BR presente,
nada de tradução. A preferência local continua valendo só para o caso em que o veredito pede tradução.

## Owner paths

- `apps/web/src/tv/TvSeriesPage.tsx` — ponteiro/ativo, `inDownload`, cancelar, mensagens, `translate`
- `apps/web/src/tv/useTvFocus.ts` — instalar com `detail` carregando, `clampScroll` sem brigar
- `apps/web/src/tv/seriesNavigation.ts` — `focusScrollDelta` centralizado, `swapped`/motivo
- `apps/web/src/tv/watchReadiness.ts` — `lastError` no snapshot
- `apps/web/src/tv/TvPlayPage.tsx` — `tv: true`, `onNext`
- `apps/web/src/tv/tvSeriesApi.ts` — helper de cancelamento
- `apps/web/src/tv/tvSeries.css` — faixa/medida do centro
- `apps/web/src/player/liveplay-player.d.ts` — `tv?`, `onNext?`
- `apps/web/package.json` — pin 0.3.11
- `apps/web/src/tv/TvSeriesPage.test.tsx`, `seriesNavigation.test.ts`/`watchReadiness.test.ts`
- `apps/api/src/series/series.episodes.ts` — `queued` em voo
- este arquivo

Não tocar em `apps/web/src/pages/**` (outra lane) nem no repo do player (o tarball já está em
`vendor/`).

## Measured acceptance

- Gate cache-less `GATE: PASS` com as contagens por projeto.
- Testes novos citados: clique único ativando o alvo; press durante o fetch aplicado depois; foco
  centralizado (posição do card focado ≠ borda); `tv: true` presentes no markup (sem `#pl-full` e sem
  `#player-close` no DOM do player em modo TV); `swapped` mantendo a espera; mensagem com motivo.
- Se o sandbox estiver de pé: `/tv/series/10` num navegador headless confirmando um clique só, e o
  bundle servido citando 0.3.11.

### Resultado medido

Medido em `feat/tv-interaction`, 15/nov, com `NX_SKIP_NX_CACHE=true node scripts/gate.sh` →
`GATE: PASS` (lint, typecheck, test nos cinco projetos e `player contract ok: v0.3.10 (contract 1)`):
domain 44, event-hub 39, indexers 631 passed | 1 skipped, web 566, api 1157 passed | 1 skipped.
`web` saiu de 534 para 566 (32 testes novos) e `api` de 1156 para 1157 (o `queued` em voo).

Cada regra ficou com o teste que a fixa: um clique no still/clip/banner ativando o alvo e movendo o
anel (inclusive depois de o ícone `Baixar` ter a ênfase), a tecla apertada durante o fetch guardada e
replicada, o card focado no centro da faixa (`focusScrollDelta` e uma leitura de DOM com
`getBoundingClientRect`), `swapped` mantendo a espera, o `lastError` chegando ao snapshot com o motivo
real, o `Cancelar` com confirmação em teclado e ponteiro, o `translate` derivado de
`ptbr/embedded`/`live`, e o markup do player real em modo TV sem `#pl-full`/`#player-close` mas com
`#seek-next-episode`.

Sandbox de pé (player, api e web respondendo em 8481/8498): `/tv/series/10` num Chromium headless,
um clique no still de S01E08 moveu o anel (`data-focused="true"`) e disparou
`POST /api/v1/series/10/episodes/1/8/watch`; a leitura da faixa deu card centrado (centro 391 contra
391 da faixa, `scrollTop` 751 de 1146, ou seja, nem no topo nem no fim); o dev server entrega
`@ravileal/liveplay-player` na versão 0.3.11.

Correção fora das owner paths, registrada porque o gate a exigia: `scripts/check-player-contract.sh`
rodava sob `set -u` e lia `$PLAYER_TOKEN` depois de só atribuí-lo condicionalmente — sem
`infra/sandbox/.env` o gate morria em "unbound variable" antes de perguntar nada ao player. Agora um
token ausente é o caso documentado de "manda sem header".

