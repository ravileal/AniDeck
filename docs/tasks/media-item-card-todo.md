# TODO — MediaItemCard (branch feat/media-item-card → develop)

Plano: `docs/tasks/media-item-card-plan.md`

- [ ] **T1 — rename StillCard → MediaItemCard**
  - Mover `still/` → `media-item/`, `StillCard.tsx` → `MediaItemCard.tsx`, atualizar imports/comentários.
  - Prova: focados (`EpisodeCard.test.tsx`, service, statusTag) + typecheck verdes, sem mudar testes.
  - Status: pending

- [ ] **T2 — bloqueio a nível de botão**
  - `SlotSpec.blocked`; secondary desabilitado; clique primary via fachada; remover pointer-events do wrapper e onClick condicional do card.
  - Testes novos de clique (removing/cancel-confirming não chamam; downloaded chama 1×).
  - Prova: focados + typecheck + quality verdes.
  - Status: pending

- [ ] **T3 — review + gate + push develop**
  - Review read-only por tarefa; gate do gestor; push fast-forward para `develop` ao fim de T1 e T2.
  - Status: pending
