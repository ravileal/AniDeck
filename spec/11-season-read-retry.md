# Spec 11 — Leitura da temporada com retry após falha

Leia `~/AGENTS-DEVELOPMENT.md` inteiro antes de começar.

## Contrato

`useApi.ts:66-76` substitui `data` só no sucesso; uma rejeição mantém o `data` antigo e zera `loading`. A temporada não tem loop de retry — `useEpisodeData.ts:176-188` só retrya `/playback`. As ações chamam `reload()` uma única vez (`useEpisodeActions.ts:175-182`, `:253-256`, `:355-358`); se essa leitura falhar, o `download.state` antigo sobrevive até um reload manual do documento — outra forma do “eternamente baixando”.

Corrigir:

1. A leitura da temporada deve oferecer **retry explícito** quando a última leitura falhou, sem polling cego: `refresh()` após falha substitui `data` pela resposta seguinte; um estado `error` observável não pode coexistir com `data` stale como se fosse sucesso.
2. Manter a semântica atual de não apagar `data` durante uma leitura em voo (evita flicker), mas marcar a falha de modo que o chamador possa decidir retry.
3. Não mexer no retry de `/playback` nem em `invalidate()` (que apaga só a resposta de playback).

## Owner paths

- `apps/web/src/state/useApi.ts`
- `apps/web/src/state/useApi.test.tsx`
- `apps/web/src/tv/episode/useEpisodeData.ts`
- `apps/web/src/tv/episode/useEpisodeData.test.ts`

## Ban-list

- `apps/api/**`
- `packages/**`
- `docs/**`
- `apps/web/src/tv/episode/useEpisodeTransfers.ts`
- `apps/web/src/tv/TvSeriesPage.tsx`
- `apps/web/src/api/transferJoin.ts`

## Critério de aceite

- Teste em `useApi.test.tsx` falhando antes e passando depois: loader com 1º `resolve('downloading')`, 2º `reject`, 3º `resolve('imported')`; após `refresh()` que falha, um novo `refresh()` substitui `data` para `imported`.
- Teste em `useEpisodeData.test.ts`: `reload()` após falha substitui os episódios sem depender de remontagem.
- ANTES/DURANTE/DEPOIS com asserção positiva e negativa (estado de erro observável; sem flicker de `data` durante a leitura).
- `NX_SKIP_NX_CACHE=true node scripts/gate.sh` → `GATE: PASS` com número real.
- UM commit em `fix/season-read-retry`, mensagem convencional, `git add` de caminhos explícitos, `git status` limpo.
