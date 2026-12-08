# Spec 01 — Unificar regras derivadas da API e do front de playback

Leia `~/AGENTS-DEVELOPMENT.md` inteiro antes de começar.

## Contrato

Consolidar as regras derivadas que hoje têm várias cópias divergentes no fluxo de play/watch:

1. **Estados vivos**: `ACTIVE_QUEUE_STATES` (`apps/api/src/db/types/states.ts`) exclui `importing`, mas `DOWNLOAD_IN_FLIGHT_STATES` (`apps/api/src/watch/watch.service.ts`), `player.target.ts` e `LIVE_DOWNLOAD_STATES` (`apps/web/src/tv/episodePlayback.ts`) incluem. Definir UMA lista canônica com o significado explícito de cada uso (idempotência do grab vs. "pode tocar"), importá-la onde for necessário e nomear os aliases pelo que fazem, não pelo que parecem.
2. **Regra `playable`**: hoje reimplementada em `player.resolver.ts`, `player.answers.ts`, `player.library.ts`, `focus/series/episode.ts`, `tv/episode/state.ts` e `player/playbackTarget.ts`. Centralizar a decisão em um helper puro com nome honesto e fazer todos os consumidores chamá-lo; preservar a correção de `imported`-sem-arquivo (`state.ts:228`).
3. **Hash**: `normaliseInfoHash` (`packages/domain/src/guards.ts`), `normaliseHash` (`player.target.ts`) e `normaliseHash` (`progress/episode-list.enricher.ts`) fazem a mesma normalização. Usar um único helper do domínio; manter o contrato de retorno (`null` no vazio) explícito onde ele importa.
4. **`phase` derivado**: cinco derivações (`db/types/states.ts`, `queue-item.dto.ts`, `series.episode.download.ts`, `watch.resume.ts`, `watch.service.ts`) mais um fallback no front. Usar o `phase` do DTO quando ele existir e uma única função de fallback.
5. **Morto/nome enganoso**: remover `phaseOfState` (`watch.service.ts:276`, exportado e não usado); corrigir o comentário de `watch.service.ts:18-23`, que afirma que nenhuma saída espera pelo player (o ramo `hasFile` chama `forEpisode`).
6. **DTO de playback redundante**: documentar ou remover campos deriváveis (`subtitle.source` vs `subtitle.track.source`, `playerUrl` vs `playerBaseUrl+playerToken`), sem quebrar consumidores. Se a remoção mexer no contrato HTTP, atualizar `docs/contracts.md` na mesma unidade.

## Owner paths (somente estes)

- `apps/api/src/**`
- `packages/domain/src/**`
- `apps/web/src/tv/episodePlayback.ts`
- `apps/web/src/tv/focus/series/episode.ts`
- `apps/web/src/tv/episode/state.ts`
- `apps/web/src/player/playbackTarget.ts`
- `docs/contracts.md`

## Ban-list

- `apps/web/src/tv/episode/episode-card/**`
- `apps/web/src/tv/series-screen/**`
- `apps/web/src/tv/TvSeriesPage.test.tsx`
- `apps/web/src/tv/episode/useWatchWait.ts`
- qualquer mudança de comportamento observável fora da consolidação das regras acima

## Critério de aceite

- Teste de regressão falhando antes e passando depois para cada regra consolidada (estado `importing`, `imported` sem arquivo, hash com maiúscula/espaço).
- Estados cobertos com ANTES/DURANTE/DEPOIS quando a mudança tocar máquina de estado.
- `node scripts/gate.sh` → `GATE: PASS`, com número real no log.
- `pnpm -s format:check` limpo.
- Um commit na branch `hygiene/api-rules`, mensagem convencional, caminhos explícitos no `git add`.
- `git status` limpo ao final.
