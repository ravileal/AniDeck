# Spec 10 — Re-ler a temporada quando a queue termina com a tela aberta

Leia `~/AGENTS-DEVELOPMENT.md` inteiro antes de começar.

## Contrato

Bug: episódio baixado/importado continua “eternamente baixando” na TV com a aba visível; recarregar resolve. A API está correta (`imported`, `hasFile=true`), mas o card lê `episode.download` do `series` em cache (`useEpisodeData.ts:134`, `useApi.ts:57-83`), e nada re-lê a temporada quando o import termina. `useEpisodeTransfers.ts:88-105` recebe os frames `queue`/`progress`/`state` e só recomputa o mapa de veredito.

Corrigir:

1. **Refetch da temporada ao ver estado terminal da queue.** Quando um frame de queue/estado mostrar que o download do episódio chegou a estado terminal (`imported`/`failed`/`cancelled`/`import_failed`) ou que `hasFile` virou verdadeiro, disparar `reload()` da temporada — sem `pageshow`/`visibilitychange`, sem esperar o usuário sair e voltar. O reload deve ser no máximo uma vez por transição observada (dedupe por id+estado), não um polling cego.
2. **Guarda de revision do stream.** `useEpisodeTransfers.ts:40-41` aceita `snapshot.items` ignorando `snapshot.revision`, embora o contrato (`api/queueStream.ts:34-37`) exija “maior revision”. Um frame atrasado não pode sobrescrever um veredito mais novo. Corrigir e cobrir com teste.
3. **Escolha do row do episódio.** `api/transferJoin.ts:33-43` pega o primeiro row que cobre o episódio; usar o critério de `watchReadiness.ts:78-82` (mais recente / com arquivo), para que um row antigo em flight não mantenha o anel de progresso depois de um row terminal.
4. Não mudar o contrato HTTP nem a derivação do card (`episode/state.ts`). O anel/texto de download continua vindo do veredito de transferência, mas o `status` do card passa a vir do DTO fresco.

## Owner paths

- `apps/web/src/tv/episode/useEpisodeTransfers.ts`
- `apps/web/src/tv/episode/useEpisodeTransfers.test.ts` (novo)
- `apps/web/src/api/transferJoin.ts`
- `apps/web/src/api/transferJoin.test.ts` (se existir; senão criar)
- `apps/web/src/tv/series-screen/useSeriesScreen.ts`
- `apps/web/src/tv/TvSeriesPage.tsx`
- `apps/web/src/tv/TvSeriesPage.test.tsx`

## Ban-list

- `apps/api/**`
- `packages/**`
- `docs/**`
- `apps/web/src/state/useApi.ts`
- `apps/web/src/tv/episode/useEpisodeData.ts`
- `apps/web/src/tv/episode/state.ts`

## Critério de aceite

- Teste de regressão em `TvSeriesPage.test.tsx` falhando antes e passando depois: 1ª leitura `downloading`, `POST /watch` 202, trocar a resposta para `hasFile:true` + `download.state:'imported'`; com `FakeEventSource`, emitir frame terminal **sem** `pageshow`/`visibility`; `waitFor` → `data-playable="true"`, sem `[data-cancel-id]`, sem anel de percentual de download.
- Teste em `useEpisodeTransfers.test.ts`: frame `revision:2` com row `imported` e depois `revision:1` com row `downloading` → veredito final permanece `settled`/`null`.
- ANTES/DURANTE/DEPOIS com asserção positiva e negativa; dedupe comprovado (uma leitura extra por transição, não uma por frame).
- `NX_SKIP_NX_CACHE=true node scripts/gate.sh` → `GATE: PASS` com número real (reexecutar uma vez se falhar por timeout transitório de boot/DB).
- UM commit em `fix/season-refetch-on-terminal`, mensagem convencional, `git add` de caminhos explícitos, `git status` limpo.
