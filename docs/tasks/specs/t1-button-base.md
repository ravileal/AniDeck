Leia `/home/ravi/AGENTS-DEVELOPMENT.md` inteiro antes de começar.

# T1 — ActionButtonBase + presets + migração dos cantos

## Objetivo
Refatorar os cantos de ação do card de episódio para uma base reutilizável, sem mudar comportamento/DOM observável pelos testes.

## Escopo (owner paths)
- `apps/web/src/tv/episode/episode-card/still/buttons.tsx`
- `apps/web/src/tv/episode/episode-card/still/info.tsx`
- `apps/web/src/tv/episode/episode-card/still/types.ts` (só se necessário)
- `apps/web/src/tv/episode/episode-card/still/ActionButton.tsx` (novo, se ajudar; nome pode ser o mais claro)
- `apps/web/src/tv/episode/episode-card/still/ConfirmActionButton.tsx` (novo, se ajudar)
- `apps/web/src/tv/episode/EpisodeCard.test.tsx` (NÃO mudar a menos que bug real no teste; preferir não mudar)
- `apps/web/src/tv/tvSeries.css` (somente regras dos botões/cantos/rings envolvidos)
- `docs/tasks/tv-button-components-todo.md` (atualizar status)

## Fora de escopo (ban-list)
- Não mudar `actionsFor` / `EpisodeCardState` / semântica de estados.
- Não mudar `StillCard.tsx` além do mínimo inevitável (ideal zero neste task).
- Não mudar handlers em `useEpisodeActions.ts`.
- Não criar `DoubleButton` de 2 slots.
- Não mexer em API/backend.

## Contrato / aceite
1. Existe um componente base de botão de ação (camada 1) que centraliza: `<button type="button">`, `tabIndex=-1`, `onClick` com `stopPropagation` + handler, `className`, `data-*`, `aria-label/title`, `disabled/aria-busy`, render de ícone e render de decoration (spinner/progress/none).
2. Presets de tom (camada 2): default/accent e danger (pelo menos via prop/config; CSS unificado).
3. `Cancel` e `Delete` usam preset de confirmação de 2 passos (camada 3/4): idle normal; armed vermelho sem spinner; pending translúcido com spinner vermelho (danger), mantendo labels/ações atuais.
4. `Download`/`Monitor`/`Info`/`RemovalCorner` usam a base/preset (sem mudar significado).
5. Mantém atributos observados por testes/uso atual (ex.: `data-download-id`, `data-download-focused`, `data-download-busy`, `data-cancel-id`, `data-cancel-confirm`, `data-cancel-busy`, `data-cancel-focused`, `data-download-progress`, `data-delete-id`, `data-delete-armed`, `data-delete-busy`, `data-delete-focused`, `data-monitor-id`, `data-monitor-monitored`, `data-monitor-busy`, `data-monitor-error`, `data-monitor-focused`, `data-info-id`, `data-info-focused`, classes `tv-series-download/cancel/delete/monitor/info-button` e rings).
6. CSS deduplica frame/ring onde seguro, sem regressão visual de estados (focus, armed, busy, progress).
7. Testes focados verdes: `pnpm -s exec nx test web --skip-nx-cache -- --run src/tv/episode/EpisodeCard.test.tsx src/tv/episode/statusTag.test.ts`.

## Como provar
- Rodar o comando de teste acima e reportar pass/fail.
- Mostrar `git diff --stat`.
- Atualizar `docs/tasks/tv-button-components-todo.md` (T1 done/in progress conforme real).

## Notas
- Prefira compatibilidade: pode manter wrappers `DownloadButton`/etc. chamando o base.
- O comportamento atual de cancel confirm (armado vermelho sem spinner; busy spinner danger; progress danger quando confirming) deve permanecer.
- Commit pequeno com paths explícitos (nunca `git add -A`).
