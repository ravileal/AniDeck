Leia `/home/ravi/AGENTS-DEVELOPMENT.md` inteiro antes de começar.

# T2 — EpisodeMediaAction (camada 7)

## Objetivo
Criar um componente único que mapeia estado do episódio para o(s) canto(s) de ação, e usar no `StillCard`.

## Escopo (owner paths)
- `apps/web/src/tv/episode/episode-card/still/EpisodeMediaAction.tsx` (novo)
- `apps/web/src/tv/episode/episode-card/still/StillCard.tsx`
- `apps/web/src/tv/episode/episode-card/still/buttons.tsx` (apenas se precisar exportar/ajustar; manter compat)
- `docs/tasks/tv-button-components-todo.md`

## Fora de escopo
- Não mudar `actionsFor`, `EpisodeCardState`, handlers, API.
- Não criar container `DoubleButton` de 2 slots reais (sem caso real).
- Não mudar CSS (T1 já unificou).
- Não mudar testes salvo bug real.

## Contrato / aceite
1. Existe `EpisodeMediaAction` com props `{ state, display, focus, handlers, seriesTitle }`.
2. `removing` curto-circuita para `RemovalCorner`.
3. Para os demais estados, renderiza cantos com base em `actionsFor(state)` usando os componentes/presets existentes (`StillButton`/wrappers ou mapeamento explícito).
4. `StillCard` usa `EpisodeMediaAction` no lugar de `Corners`.
5. Comportamento/`data-*`/aria-labels permanecem iguais.
6. Testes focados verdes: `pnpm -s exec nx test web --skip-nx-cache -- --run src/tv/episode/EpisodeCard.test.tsx src/tv/episode/statusTag.test.ts`.

## Como provar
- Comando de teste acima.
- `git diff --stat`.
- Atualizar TODO.
