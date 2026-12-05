Leia `~/AGENTS-DEVELOPMENT.md` inteiro antes de começar.

# TV episode card — feedback round (failure, loading, progress, no captions)

Branch: `tv-episode-feedback`

## Problema

No modo TV, o card do episódio ainda mistura texto e estado: o OK num card `failed` tenta um novo
`POST …/watch` (o play não sumiu de fato), o preparo do player só tem um spinner de 16 px na linha de
meta, o progresso do download mora longe do botão que iniciou o download e o cancelamento não mostra
espera no próprio botão. O dono pediu cinco ajustes e a remoção de toda legenda visível do card.

## Contrato

### C1 — Falhou: sem play, retry no download, info no play

Quando `state.kind === 'failed'`:

- o card **não** oferece play: OK (teclado) e clique (ponteiro) abrem o `TvFailureDialog` daquele
  episódio e **não** chamam `POST …/watch` nem navegam para `/tv/play`;
- o círculo central (o play visível) vira info: `data-tv-orb="info"`, glifo `i`, e o `aria-label` do
  card diz `Por que <código> falhou`; o clique no círculo segue a regra do card (abre o diálogo);
- a ação de download vira retry: `data-retry="true"`, glifo de retry (seta circular, novo), rótulo
  `Tentar de novo <código>`; o clique dispara `retry` exatamente uma vez;
- o corner de info continua existindo para a navegação espacial da TV e abre o mesmo diálogo;
- quando `failed` não é retryable (arquivo recusado pelo player), o slot de download continua sendo
  a lixeira, como a tabela de ações já decide — o contrato de retry vale só quando `retry` é
  concedido.

### C2 — Play: loading na borda do play até o player abrir

- Enquanto a última ação daquela linha for um play (`pending.action === 'watch'`) e a fase for
  `queuing` ou `waiting`, o círculo central mostra a borda girando:
  `data-play-busy="true"`, `aria-busy="true"`, animação visível, **sem texto**.
- A borda some quando o player abre (navegação) ou quando o estado vira `error`.
- Um play pendente **não** acende o anel do corner de download; as esperas são separadas por ação.

### C3 — Download: progresso na borda do botão e espera no início

O corner que ocupa o slot de download (`Baixar` quando falta arquivo; `Cancelar` quando há linha na
fila) carrega o anel:

- `pending.action === 'download'` e fase `queuing`/`waiting` → anel indeterminado girando
  (`data-download-busy="true"`), como o T86 faz hoje;
- `state.kind === 'preparing'` (aceito, ainda sem bytes) ou `downloading` sem amostra utilizável /
  veredito de cliente `queued` → anel indeterminado girando no mesmo slot;
- `state.kind === 'downloading'` com percentual 0–100 → aro determinado no percentual
  (`data-download-progress="42"`, `--download-progress: 42`), sem texto;
- `importing` (100 %) → aro completo, sem giro;
- o anel do círculo central (progresso de download que já existe) continua funcionando.

O `Baixar` que acabou de ser apertado e ainda não virou linha de fila usa o mesmo anel
indeterminado do T86; a diferença é que agora ele só acende para ação de download.

### C4 — Cancelar: loading no botão enquanto o cancelamento é confirmado

- A primeira pressão no `Cancelar` arma a pergunta (estado de perigo, **sem legenda**); a segunda
  chama `DELETE …/cancel`.
- Enquanto essa chamada está pendente (`pending.action === 'cancel'`, fase `queuing`), o botão de
  cancelar mostra `data-cancel-busy="true"`, `aria-busy="true"` e o anel girando.
- Uma segunda pressão enquanto a chamada está pendente não dispara outro DELETE.
- No sucesso o botão some com o estado; no erro o loading some e a linha entra em `error`.

### C5 — Nenhuma legenda visível no card

O card de TV deixa de pintar texto de estado:

- sem selo (`pronto para assistir`, `PT-BR`, `ao vivo`, `sem legenda`);
- sem a frase de meta (tag `Fila de download`, `Baixando N%`, `Preparando o player…`,
  `Cancelar o download? OK confirma`, frases de falha, `removido`);
- sem a linha de detalhe do erro.

Ficam: código (`S01E01`), título do episódio, o número do círculo (minutos/percentual, indicador
funcional) e os controles. Tudo o que saiu do pixel continua no `aria-label`, para o leitor de tela
não perder o estado. A legenda da seção (`Baixar • Assistir enquanto baixa`, fora do card) não muda.

## Owner paths (só estes podem mudar)

- `apps/web/src/tv/episode/episode-card/still/StillCard.tsx`
- `apps/web/src/tv/episode/episode-card/still/buttons.tsx`
- `apps/web/src/tv/episode/episode-card/still/orb.tsx`
- `apps/web/src/tv/episode/episode-card/still/info.tsx`
- `apps/web/src/tv/episode/episode-card/still/glyphs.tsx`
- `apps/web/src/tv/episode/episode-card/types.ts`
- `apps/web/src/tv/episode/episode-card/still/types.ts`
- `apps/web/src/tv/episode/display.ts`
- `apps/web/src/tv/episode/EpisodeListItem.tsx`
- `apps/web/src/tv/episode/EpisodeList.tsx`
- `apps/web/src/tv/series-screen/pending.ts`
- `apps/web/src/tv/series-screen/useEpisodeActions.ts`
- `apps/web/src/tv/series-screen/useStartWatch.ts`
- `apps/web/src/tv/series-screen/useSeriesActivate.ts`
- `apps/web/src/tv/series-screen/useSeriesScreen.ts`
- `apps/web/src/tv/series-screen/SeriesView.tsx`
- `apps/web/src/tv/tvSeries.css`
- `apps/web/src/tv/episode/EpisodeCard.test.tsx`
- `apps/web/src/tv/episode/episodeFlow.test.tsx`
- `apps/web/src/tv/episode/failureDialogFlow.test.tsx`
- `apps/web/src/tv/series-screen/useEpisodeActions.test.ts`
- `apps/web/src/tv/series-screen/useSeriesActivate.test.ts` (se existir)
- `apps/web/src/tv/TvSeriesPage.test.tsx`
- `tests/tv-anim/animations.spec.ts` (só os casos do spinner/anel do card da TV)
- `tests/visual/baseline.json` (somente chaves `/tv/series/2@*`) e
  `tests/visual/tv-series.spec.ts` se a geometria mudar de propósito
- `TODO.md`
- `docs/tasks/tv-episode-card-feedback.md` (só a seção Resultado)

## Ban-list

- Não tocar em desktop: `pages/queue-screen/*`, `pages/components/episodeActions.css`,
  `pages/components/PlayControl.tsx`, `pages/SeriesPage*`.
- Não tocar no player vendorizado (`vendor/*`, `scripts/vendor-*`, `packages/player-*`) nem no
  backend/API.
- Não tocar em `tv.css` (outra lane é dona), nem em `TvPlayPage*`/`playerLoad*` (o `/tv/play` já tem
  o próprio loading; o pedido é o card da série).
- Não remover o `aria-label` do card nem dos controles; legenda sai do pixel, não da acessibilidade.
- Não usar `disabled` no `Cancelar`/`Baixar` durante a espera (a navegação espacial não pode perder o
  controle); use `aria-busy` + atributos de dados.
- Não alterar a tabela `EPISODE_CARD_ACTIONS` além do necessário; `failed` continua `info+retry` ou
  `info+retry+delete`.
- Não editar baseline de outras rotas nem tolerâncias; `/tv/play` continua fora do contrato visual.
- Não reescrever `state.ts`/`row.ts`/`transfer.ts`: o card é pintura, a decisão já existe.

## Critérios de aceite (cada item com prova)

| # | Critério | Prova exigida |
| --- | --- | --- |
| A1 | `failed` retryable: OK no card abre o diálogo e **não** faz `POST /watch`; clique idem | teste de jornada em `TvSeriesPage.test.tsx`/`episodeFlow.test.tsx`, com `fetch` espiado: 0 chamadas de watch, diálogo visível |
| A2 | `failed` retryable: círculo central `data-tv-orb="info"` com glifo info e sem glifo de play; `aria-label` diz `Por que … falhou` | teste de componente em `EpisodeCard.test.tsx` |
| A3 | `failed` retryable: corner de download tem `data-retry="true"`, glifo de retry e `aria-label="Tentar de novo …"`; um clique chama `retry` 1 vez | teste de componente + interação |
| A4 | Play pendente (`action: watch`, `queuing`/`waiting`): círculo com `data-play-busy="true"`, animação e sem texto; corner de download **sem** `data-download-busy` | teste de componente + transição antes/durante/depois em `TvSeriesPage.test.tsx` |
| A5 | Download pendente (`action: download`): corner `Baixar` com anel indeterminado; círculo **sem** `data-play-busy` | teste de transição |
| A6 | `preparing` ou `downloading` sem amostra: corner `Cancelar` com `data-download-busy="true"` e anel girando | teste de componente (matriz de estados) |
| A7 | `downloading` com 42 %: corner `Cancelar` com `data-download-progress="42"` e `--download-progress` 42; sem texto de percentual | teste de componente + contrato CSS |
| A8 | Cancelamento em voo: `data-cancel-busy="true"`, `aria-busy="true"`, anel girando; segundo OK não chama DELETE de novo; depois some | teste de transição com `fetch` pendente |
| A9 | Card sem legendas: `textContent` do card não contém `Fila de download`, `Baixando`, `Preparando`, `Cancelar o download?`, `removido`, `pronto para assistir`, `PT-BR`, `ao vivo`, `sem legenda`; código e título presentes | teste de ausência varrendo o card inteiro |
| A10 | `aria-label` do card continua descrevendo estado/falha (não perde acessibilidade) | asserção de `aria-label` por estado |
| A11 | `prefers-reduced-motion: reduce`: os três anéis novos não giram (`animation: none`) | teste de contrato CSS |
| A12 | Nenhuma regressão: `pnpm -s exec nx test web` verde e `node scripts/gate.sh` com `GATE: PASS` | saída no Resultado |
| A13 | Geometria: `/tv/series/2` re-gravado só nas chaves dessa rota; `pnpm visual` verde | diff do baseline + saída |

## Regressão pinada (vermelho antes / verde depois)

1. **A1** é o bug real: hoje o OK num `failed` chama `startWatch`. Escrever o teste primeiro e mostrar
   `watch` chamado 1 vez (vermelho), depois rotas para o diálogo (verde).
2. **A9** hoje encontra selo/frases no card; escrever a ausência primeiro e mostrar o texto presente
   (vermelho), depois remover a pintura (verde).
3. **A4/A6/A7** hoje não existem: o teste novo falha por atributo nulo antes da implementação.

## Camadas de teste

- **componente**: `EpisodeCard.test.tsx` (C1–C3, C5; props fixas, positivo e negativo).
- **transição**: `TvSeriesPage.test.tsx` e `episodeFlow.test.tsx` (A1, A4, A5, A8), medindo ANTES,
  DURANTE (fetch pendente) e DEPOIS, com o que não pode aparecer em cada fase.
- **estilo observável**: contrato de CSS em `TvSeriesPage.test.tsx`/`EpisodeCard.test.tsx`
  (`animation`, `prefers-reduced-motion`, custom property).
- **browser**: `tests/visual` para `/tv/series/2`; `tests/tv-anim` para o giro real do anel (trocar o
  caso do spinner de meta pelo anel novo, removendo a medição do comportamento extinto com o motivo
  escrito no mesmo commit).

## Decisões de produto (registradas para o reviewer)

- "Toda legenda" = texto de **estado** do card (selo, frase de meta, detalhe, banda de removido). O
  código e o título do episódio ficam; o número do círculo (minutos/percentual) fica por ser
  indicador funcional, não legenda de status. Se o dono quiser o círculo sem número, é um segundo
  passo.
- O play da TV é o card inteiro (não há `<button>` de play); "o play vira info" foi implementado como
  ativação do card → diálogo + círculo com glifo de info.
- "Até o vídeo iniciar" termina na navegação para `/tv/play`; dali em diante o loading é do player,
  que já tem o próprio tratamento e está fora deste spec.

## Resultado

| # | Veredito | Prova |
| --- | --- | --- |
| A1 | PASS | `pnpm -s exec nx test web -- TvSeriesPage`: `144 passed (144)`. OK e clique em `TvSeriesPage.test.tsx:4534` e `:4544` abrem `[data-tv-dialog]` com `watch` em 0 chamadas. |
| A2 | PASS | `pnpm -s exec nx test web -- EpisodeCard`: `58 passed (58)`. `EpisodeCard.test.tsx:620`: `data-tv-orb="info"`, `.tv-series-info-glyph` presente, play glyph ausente, `aria-label` com `Por que S01E01 falhou`. |
| A3 | PASS | `EpisodeCard.test.tsx:632`: `data-retry="true"`, `.tv-series-retry-glyph`, `aria-label="Tentar de novo S01E01"`, um clique chama `retry` 1×. |
| A4 | PASS | Componente em `EpisodeCard.test.tsx:646`; jornada em `TvSeriesPage.test.tsx:4556` (antes sem `data-play-busy`, durante `data-play-busy="true"` + `.tv-series-orb-busy` + `aria-busy`, download sem anel; depois o player abre e o marcador some). |
| A5 | PASS | Componente em `EpisodeCard.test.tsx:661`; jornada em `TvSeriesPage.test.tsx:4598`: durante `data-download-busy="true"` + `.tv-series-download-ring`, círculo sem `data-play-busy`. |
| A6 | PASS | `EpisodeCard.test.tsx:675`/`:697`: `preparing`, `downloading` com `undetermined` e `queued` → `Cancelar` com `data-download-busy="true"`, `aria-busy="true"` e `.tv-series-cancel-ring`. |
| A7 | PASS | `EpisodeCard.test.tsx:706`: `data-download-progress="42"`, `--download-progress: 42`, `.tv-series-cancel-progress`; `textContent` sem `Baixando`/`42%`. |
| A8 | PASS | `TvSeriesPage.test.tsx:4658`: durante `data-cancel-busy="true"`, `aria-busy="true"`, `.tv-series-cancel-ring`, sem `disabled`; terceiro clique mantém `POST /cancel` em 1; depois o botão some. Guarda em `useEpisodeActions.ts:137`/`:147`/`:168`. |
| A9 | PASS | `EpisodeCard.test.tsx:740`/`:761` varre os 7 estados e falha se `Fila de download`, `Baixando`, `Preparando`, `Cancelar o download?`, `removido`, `pronto para assistir`, `PT-BR`, `ao vivo` ou `sem legenda` aparecerem; código/título continuam. Jornadas confirmam em `episodeFlow.test.tsx` que o card não pinta o estado. |
| A10 | PASS | `EpisodeCard.test.tsx:775`/`:802` cobre `Em breve`, `pronto para assistir`, `Baixando 42%`, `sem arquivo`, `Por que S01E01 falhou` e `removido` no `aria-label`; composição real em `display.ts:110`–`:116`. |
| A11 | PASS | `TvSeriesPage.test.tsx:4723`/`:4732`/`:4741` lê o CSS: `tvSeries.css:565` e `:819` giram, `:594`/`:842` desligam em `prefers-reduced-motion`, e `:834` é o aro determinado sem `animation`. |
| A12 | PASS | `pnpm -s exec nx test web`: `137 files`, `1692 passed (1692)`; `node scripts/gate.sh` → `GATE: PASS` (8/10: lint, format:check, vendor:check, typecheck, quality, conformance, contracts, test; player-contract sem player e visual sem `VISUAL=1`). |
| A13 | PASS | `VISUAL_UPDATE=1 pnpm visual` mudou só `offToken` de `/tv/series/2@{1280x800,1440x900,1920x1080}` (`tests/visual/baseline.json`); `pnpm visual` → `108 passed`, `3 skipped`. `pnpm tv-anim` → `10 passed` (anel do play gira e para em reduced motion). |
