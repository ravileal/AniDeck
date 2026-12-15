# Spec 03 — Assíncrono do play: guards, dispatch morto e testes de disputa

Leia `~/AGENTS-DEVELOPMENT.md` inteiro antes de começar.

## Contrato

1. **Cobrir a disputa cancel/remover vs. continuação do play**: as guardas em `useStartWatch.ts:73-84` (`blocked`/`tokenIs`) e `useEpisodeActions.ts:122-131,237` (`cancelOwns`/`bumpToken`) não têm teste próprio. Escrever testes que provem ANTES/DURANTE/DEPOIS: uma resposta do `POST /watch` que chega depois de um cancel confirmado **não** abre o player; uma remoção iniciada durante a espera **não** abre o player. Asserções positivas e negativas em cada ponto.
2. **Testes diretos de hooks**: criar `useStartWatch.test.ts` e `useWatchWait.test.ts` cobrindo: segundo `begin` substitui o primeiro; `stop`/unmount fecha stream e timers; `ready` sem alvo de player cai no fallback; falha do poll de fallback não encerra a espera; orçamento de silêncio de 2 min.
3. **`pending` de erro inconsistente**: falha do wait grava `pending` sem `detail` (`useEpisodeActions.ts:108-109`), falha do POST usa `watchFailureLine` (`watchFailure.ts:13-17`) com `detail`. Padronizar sem perder a mensagem.
4. **Dispatch ocioso**: `service/dispatch.ts:44` (`dispatchPress`), `intentRegistry.ts:43` (`buildEpisodeIntentRegistry`) e `createWatchAction` (`intentFactories.ts:52`) só aparecem em testes; produção usa `runAction(create…)` direto. Remover a camada paralela **ou** adotá-la como caminho único — escolher a opção de menor risco e justificar no commit.
5. **Complexidade morta**: quatro `new AbortController().signal` nunca abortados e `undefined as never` em `useEpisodeActions.ts:195,270,346,404`. Remover ou tornar o abort real.
6. **Ramos de erro do player**: `useTvPlayMount.ts:122-125,146-150` (sem target e exceção do mount) e `TvPlayPage.test.tsx` com `stubApi({next:null})` nunca usado. Cobrir "próximo episódio sem playback".
7. **Refetch durante `waiting`**: releitura da temporada (`pageshow`/`refreshDetail`) com play pendente pode sobrescrever `pending`. Cobrir em `TvSeriesPage.test.tsx`.

## Owner paths (somente estes)

- `apps/web/src/tv/series-screen/useEpisodeActions.ts`
- `apps/web/src/tv/series-screen/useSeriesActivate.ts`
- `apps/web/src/tv/series-screen/useStartWatch.test.ts` (novo)
- `apps/web/src/tv/series-screen/useEpisodeActions.test.ts`
- `apps/web/src/tv/episode/useWatchWait.ts`
- `apps/web/src/tv/episode/useWatchWait.test.ts` (novo)
- `apps/web/src/tv/episode/episode-card/service/dispatch.ts`
- `apps/web/src/tv/episode/episode-card/service/intentRegistry.ts`
- `apps/web/src/tv/episode/episode-card/service/intentFactories.ts`
- `apps/web/src/tv/episode/episode-card/service/facade.ts`
- `apps/web/src/tv/TvSeriesPage.test.tsx`
- `apps/web/src/tv/TvPlayPage.test.tsx`
- `apps/web/src/tv/useTvPlayMount.ts`

## Ban-list

- `apps/api/src/**`
- `apps/web/src/tv/episode/episode-card/service/evaluator.ts`
- `apps/web/src/tv/episode/episode-card/service/state.ts`
- `apps/web/src/tv/episode/episode-card/media-item/double-button/stateActionConfig.ts`
- `apps/web/src/tv/episode/actions.ts`
- `apps/web/src/tv/series-screen/useStartWatch.ts` (a frente 02 altera só o literal; não edite este arquivo)
- mudanças de comportamento fora do escopo acima

## Critério de aceite

- Cada item 1-7 com teste nomeado e falhando antes da correção (quando aplicável), passando depois.
- Placar explícito no relatório: estados/transições × antes/durante/depois, com o que deve e o que não deve existir.
- `node scripts/gate.sh` → `GATE: PASS` com número real no log.
- Um commit na branch `hygiene/play-async`, mensagem convencional, `git add` com caminhos explícitos.
- `git status` limpo ao final.
