# TODO — TV action button layers

Plano: `docs/tasks/tv-button-components-plan.md`

- [x] `pending` não usado
- [x] **T1 — Base + presets + migração dos cantos** (`done`)
  - Criar `ActionButtonBase` (camada 1) e presets `ButtonDefault`/`ButtonDanger` (camada 2).
  - Criar `ConfirmActionButton`/`DangerDoubleCheckButton` (camadas 3-4) para `cancel` e `delete`.
  - Migrar `Download/Cancel/Delete/Monitor/Info/Removal` para usar a base, sem mudar comportamento.
  - Unificar CSS (frame/ring/focus/busy/armed) reduzindo duplicação; manter `data-*`/classes compatíveis com testes.
  - Prova: `pnpm -s exec nx test web --skip-nx-cache -- --run src/tv/episode/EpisodeCard.test.tsx src/tv/episode/statusTag.test.ts` verde; `git diff --stat` só nos arquivos do canto/CSS/spec.
  - Status: done (testes focados verdes; 2 files, 99 tests passed)

- [x] **T2 — EpisodeMediaAction (camada 7)** (`done`)
  - Criar `EpisodeMediaAction` que recebe `{ state, display, focus, handlers, seriesTitle }` e seleciona preset por `actionsFor(state)`.
  - `removing` curto-circuita para `RemovalCorner`.
  - `StillCard.Corners` substituído por `EpisodeMediaAction`.
  - Não criar `DoubleButton` de 2 slots (sem caso real).
  - Prova: `pnpm -s exec nx test web --skip-nx-cache -- --run src/tv/episode/EpisodeCard.test.tsx src/tv/episode/statusTag.test.ts` verde (2 files, 99 tests passed).
  - Status: done

- [x] **T3 — Revisão final / gate / merge main**
  - Rodar review read-only por item de aceite. (T1: CHANGES_REQUESTED só processo/nits; T2: CHANGES_REQUESTED só item 6 não reexecutado pelo reviewer)
  - Rodar gate do gestor (testes focados + build). `git status` limpo. (gestor: 99/99 PASS, build PASS)
  - Merge em `main` e push, acompanhar CI.
  - Status: in progress (merge/push)
