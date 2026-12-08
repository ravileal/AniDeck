# Spec 02 — Una a permissão de ações e limpe textos/contractos do card

Leia `~/AGENTS-DEVELOPMENT.md` inteiro antes de começar.

## Contrato

1. **Uma fonte de permissão**: `dataGateReason` (`episode-card/service/evaluator.ts:47-61`) reimplementa `actionsFor`/`allows` (`tv/episode/actions.ts:58-66`) e a tabela `stateActionConfig.ts` diverge em `missing` com comentário admitindo a divergência. Fazer o avaliador consultar a mesma tabela de permissão e remover a divergência (ou documentar a exceção em um único lugar, com teste que a pinne). A decisão de `play`/`cancel` em teclado e ponteiro deve ser a mesma.
2. **Literal repetido**: `Preparando o player…` aparece em `slotSpec.ts:82`, `info.tsx:84` e `useStartWatch.ts:40`. Criar UMA constante em `apps/web/src/tv/episode/episode-card/service/copy.ts`, exportá-la e usar nos três módulos. O módulo `useStartWatch.ts` é owner da frente 03 — **apenas adicione o import e troque o literal**; não altere lógica nem guards nesse arquivo.
3. **Predicado de espera duplicado**: `queuing || waiting` em `episode-card/service/state.ts:149-150` e `MediaItemCard.tsx:29-30`. Usar um único helper exportado.
4. **Documentação**: `docs/contracts.md:992` cita `playerTarget.ts`, que não existe; o helper é `apps/web/src/player/playbackTarget.ts`. Corrigir a referência.
5. **Código morto**: `apps/web/src/tv/tvNavigation.ts` non tem chamadas em `src` (`docs/dead-code.md:93` já registra). Remover o arquivo se nenhum teste/import o usar.

## Owner paths (somente estes)

- `apps/web/src/tv/episode/actions.ts`
- `apps/web/src/tv/episode/episode-card/service/evaluator.ts`
- `apps/web/src/tv/episode/episode-card/service/state.ts`
- `apps/web/src/tv/episode/episode-card/service/copy.ts` (novo)
- `apps/web/src/tv/episode/episode-card/media-item/double-button/stateActionConfig.ts`
- `apps/web/src/tv/episode/episode-card/media-item/MediaItemCard.tsx`
- `apps/web/src/tv/episode/episode-card/media-item/info.tsx`
- `apps/web/src/tv/episode/episode-card/service/slotSpec.ts`
- `apps/web/src/tv/series-screen/useStartWatch.ts` (somente o literal/import)
- `apps/web/src/tv/tvNavigation.ts`
- `apps/web/src/tv/episode/actions.test.ts`
- `apps/web/src/tv/episode/episode-card/service/evaluator.test.ts`
- `apps/web/src/tv/episode/episode-card/service/state.test.ts`
- `apps/web/src/tv/episode/episode-card/service/facade.test.ts`
- `apps/web/src/tv/episode/EpisodeCard.test.tsx`
- `docs/contracts.md`

## Ban-list

- `apps/api/src/**`
- `apps/web/src/tv/series-screen/useEpisodeActions.ts`
- `apps/web/src/tv/TvSeriesPage.test.tsx`
- `apps/web/src/tv/episode/useWatchWait.ts`
- mudanças de comportamento fora da unificação de permissão e dos textos

## Critério de aceite

- Teste de regressão falhando antes e passando depois para `missing`/`downloading`/`preparing` (permissão de play/cancel idêntica entre avaliador e `actionsFor`).
- Teste cobrindo transição proibida (ex.: `cancel` em `imported` sem arquivo é recusado).
- `node scripts/gate.sh` → `GATE: PASS` com número real no log.
- Um commit na branch `hygiene/action-rules`, mensagem convencional, `git add` com caminhos explícitos.
- `git status` limpo ao final.
