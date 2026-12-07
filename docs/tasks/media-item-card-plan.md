# MediaItemCard — rename + bloqueio a nível de botão (plano)

## Decisões fechadas (conversa)
- `StillCard` → **`MediaItemCard`**; pasta `still/` → `media-item/`. Classes CSS `tv-series-*` não mudam.
- Bloqueio de card sobe para **nível de botão**: cada slot da config carrega `blocked`; botão bloqueado renderiza desabilitado e press é recusado pelo evaluator. Sai o `pointer-events: none` do wrapper em `removing` e o `onClick={undefined}` por `cancelOwnsCard` no card.
- Clique no primary (o próprio card) passa pela fachada: `press('primary', state, {play/retry → onActivate da tela})`; bloqueado → erro capturado, handler não chamado. `onPointerDown` (foco) não muda.
- `pending` mantém botão visualmente ativo; press recusado na fachada (comportamento já pinado no T1 anterior).

## Tarefas
- **T1 — rename mecânico**: `StillCard.tsx` → `MediaItemCard.tsx`, pasta `still/` → `media-item/`, imports em `EpisodeCard.tsx`, comentários que nomeiam a skin. Sem mudar comportamento/DOM/testes. Prova: focados verdes + typecheck.
- **T2 — bloqueio a nível de botão**:
  - `SlotSpec.blocked` na fachada (mode bloqueado/visual/ausente → true; pending → false, press recusado pelo evaluator).
  - `DoubleButton`: secondary com `blocked` renderiza `disabled` no `ActionButton`.
  - `MediaItemCard`: clique roteia por `facade.press('primary', ...)` com play/retry delegando ao `onClick` da tela; remove `cancelOwnsCard` do `onClick` (mantém `data-card-cancel-*` e `aria-disabled` derivados da config do primary quando bloqueado).
  - CSS: remover regra `.tv-series-item-wrap[data-removing='true'] { pointer-events: none; }`.
  - Testes novos no `EpisodeCard.test.tsx`: clique no card em `removing` e em cancel-confirming não chama `onClick`; em `downloaded` chama 1×.
  - Prova: focados + novos verdes, typecheck, quality.
- **T3 — review/gate/push develop**: revisor por tarefa, gate do gestor, push fast-forward `feat/media-item-card:develop` ao fim de T1 e T2.
