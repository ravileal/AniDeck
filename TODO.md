# TODO — row-geometry

Re-record of the `/series/2` visual baseline with a structural guard, branch `row-geometry`.

| # | Step | Status | Proof |
| --- | --- | --- | --- |
| 1 | Measure the episode row at 1280/1440/1920 in the local build (tr, ring, buttons, cells) | done | `MEASURE` log: 65 px one-line rows, 67.5 px two-line rows, ring 42×42, 6 buttons, 5 cells all 65 |
| 2 | Re-record only the `/series/2` baseline keys, list the changed values | done | `VISUAL_UPDATE=1` printed 4 keys per viewport; `git diff tests/visual/baseline.json` touches only `/series/2@*` |
| 3 | Add `tests/visual/row-geometry.spec.ts`: height band 60–76, ring exactly 42, five cells as tall as the row, nothing of the status cell outside the row | done | spec green in three viewports (`6 passed`) |
| 4 | Prove sensitivity: ring at 60 px and extra row padding go red; re-recording the baseline does not rescue them | done | ring 60 → rows 83 px, `6 failed`; padding 18 px → 79 px, `6 failed`; re-record at 79 px keeps the structural spec red |
| 5 | `VISUAL=1` for the `/series/2` specs, then `node scripts/gate.sh` | done | `12 passed` for `series`, `series-scoring` and `row-geometry`; `node scripts/gate.sh` → `GATE: PASS` (8/10 steps green, visual skipped without `VISUAL=1`) |
| 6 | `VISUAL=1 node scripts/gate.sh` end to end | blocked | the `/series/2` suites pass; the step then fails in `tv-nav`, which is red on `main` itself: the same 2 failures at `e13f542` (port 5322) and at `694c14c` (93 graph changes). `ArrowRight` on the failed stills `4:6`–`4:8` paints `data-subfocus="true"` but leaves DOM focus on the card, so the recorded `inPlace: corner:download` is not seen. Not a desktop-table regression and not re-recordable from this branch. |

# TODO — tv-download-busy

O `Baixar` da TV ganha o anel de espera enquanto a linha está em `queuing`/`waiting`, como o
`episode-download` do desktop. Spec: `docs/tasks/t86-tv-download-busy.md`.

| # | Step | Status | Proof |
| --- | --- | --- | --- |
| 1 | Spec com contrato, ban-list e critérios A1–A9 em `docs/tasks/t86-tv-download-busy.md` | done | arquivo no branch `tv-download-busy` |
| 2 | Teste do anel em `EpisodeCard.test.tsx` falhando antes da implementação | done | `buttons.tsx` revertido + `nx test web -- EpisodeCard`: `3 failed \| 44 passed (47)`; A1 em `EpisodeCard.test.tsx:518`, A2 `:531`, A4 `:558`, todos com `data-download-busy` nulo |
| 3 | `data-download-busy`/`aria-busy`/anel no `DownloadCorner` + CSS com keyframes e reduced motion | done | `nx test web -- EpisodeCard`: `47 passed (47)` (A1–A5); `nx test web -- TvSeriesPage`: `136 passed (136)` (A6) |
| 4 | Jornada antes/durante/depois em `TvSeriesPage.test.tsx` | done | A7 em `136 passed (136)`: `data-pending="none"` sem anel → `queuing` com anel → re-leitura sem anel e `Cancelar` no lugar |
| 5 | `nx test web` e `node scripts/gate.sh` | done | `nx test web`: `137 passed (137)`, `1661 passed (1661)`; `node scripts/gate.sh` → `GATE: PASS` (8/10 steps green, visual e player-contract pulados sem `VISUAL=1`/player) |
| 6 | Reviewer read-only por item de aceite | done | re-review em `36ac4cf`: A1–A9 PASS, os 3 achados anteriores corrigidos (owner path do `TODO.md`, prova de A1 em `EpisodeCard.test.tsx:518`, moldura busy do lixo de volta depois de `.tv-series-delete[data-delete-focused='true']` em `tvSeries.css:747`); restou só o item 7 |
| 7 | Guarda contra clique duplo no `Baixar` durante `queuing` | pending | motivo: o handler mora em `useEpisodeActions.ts`, que está na ban-list; sem guarda, um segundo OK durante `queuing` dispara outro `POST …/watch`. Precisa de spec/decisão antes de tocar o arquivo. |

# TODO — tv-episode-card-feedback

Feedback do card da TV: falha sem play, loading no play, progresso no botão, loading no cancelar e
remoção das legendas. Spec: `docs/tasks/tv-episode-card-feedback.md` (branch `tv-episode-feedback`).

| # | Step | Status | Proof |
| --- | --- | --- | --- |
| 1 | Spec com contrato C1–C5, owner paths, ban-list e critérios A1–A13 | done | `docs/tasks/tv-episode-card-feedback.md` |
| 2 | Testes vermelhos primeiro: OK no `failed` não pode chamar `POST /watch`; card sem legendas; atributos novos de play/download/cancel nulos hoje | in progress | comandos e mensagens de falha no Resultado da spec |
| 3 | Separar a espera por ação (`watch`/`download`/`cancel`) no `pending` e no card | pending | testes de componente e transição |
| 4 | `failed`: ativação abre o diálogo, círculo vira info, download vira retry com glifo próprio | pending | A1–A3 |
| 5 | Play pendente: borda girando no círculo até navegar; sem anel no download | pending | A4 |
| 6 | Download: anel indeterminado no início e aro de progresso no `Cancelar` | pending | A5–A7 |
| 7 | Cancelar em voo: loading no botão e guarda contra segundo DELETE | pending | A8 |
| 8 | Remover selo, frase de meta, detalhe e banda `removido` do card; manter tudo no `aria-label` | pending | A9–A10 |
| 9 | Atualizar testes extintos, `tests/tv-anim`, baseline `/tv/series/2` e `docs/conformance.md` se aplicável | pending | diff do baseline, casos de animação |
| 10 | `nx test web`, `pnpm visual` e `node scripts/gate.sh` | pending | `GATE: PASS` no Resultado |
| 11 | Reviewer read-only por critério de aceite | pending | veredito por item, com arquivo:linha |
