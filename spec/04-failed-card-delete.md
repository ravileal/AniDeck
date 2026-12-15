# Spec 04 — Card `failed` com arquivo oferece Excluir

Leia `~/AGENTS-DEVELOPMENT.md` inteiro antes de começar.

## Contrato

Hoje `state.ts:216-228` produz `{kind:'failed', retryable:false}` quando `hasFile === true` e o playback não é jogável, e `actions.ts:83` concede só `info` + `retry` para `failed`. Resultado: a thumb aparece (`display.ts:171`), mas não há lixeira e o “Tentar de novo” não faz POST (`useEpisodeActions.ts:344-346`) — o arquivo fica preso na tela.

1. O card `failed` **com arquivo** deve oferecer `delete` (segundo clique confirma, padrão de remoção), mantendo `info` para explicar a recusa do player e `retry` apenas quando fizer sentido.
2. O card `failed` **sem arquivo** continua com `info` + `retry` — não ganha lixeira.
3. A distinção precisa ser derivada de um dado real do episódio (presença de arquivo), não de um booleano novo sem fonte. Se o `EpisodeCardState.failed` não carrega esse dado, acrescente-o ao contrato do estado com nome honesto e atualize os construtores/testes.
4. A tabela `stateActionConfig.ts` e o avaliador devem continuar com uma única fonte de permissão (usar `allows`, não reimplementar).
5. Nenhuma mudança no fluxo de `Baixar`/`Cancelar` ou no retry de `failed` sem arquivo.

## Owner paths

- `apps/web/src/tv/episode/state.ts`
- `apps/web/src/tv/episode/actions.ts`
- `apps/web/src/tv/episode/episode-card/service/state.ts`
- `apps/web/src/tv/episode/episode-card/media-item/double-button/stateActionConfig.ts`
- `apps/web/src/tv/episode/episode-card/service/evaluator.ts`
- `apps/web/src/tv/episode/state.test.ts`
- `apps/web/src/tv/episode/actions.test.ts`
- `apps/web/src/tv/episode/EpisodeCard.test.tsx`
- `apps/web/src/tv/episode/episode-card/service/evaluator.test.ts`
- `apps/web/src/tv/TvSeriesPage.test.tsx`

## Ban-list

- `apps/api/src/**`
- `apps/web/src/tv/series-screen/**`
- `apps/web/src/tv/episode/episode-card/service/copy.ts`
- `apps/web/src/tv/episodePlayback.ts`
- `apps/web/src/player/**`

## Critério de aceite

- Teste de regressão falhando antes e passando depois: `hasFile:true` + playback recusado → `failed` com `[data-delete-id]` e sem `[data-download-id]`; `hasFile:false` → `failed` sem lixeira e com retry.
- Asserção positiva e negativa nos dois casos; transição ANTES/DURANTE/DEPOIS do clique de delete.
- `node scripts/gate.sh` → `GATE: PASS` com número real.
- UM commit em `fix/failed-card-delete`, mensagem convencional, `git add` com caminhos explícitos; `git status` limpo.
