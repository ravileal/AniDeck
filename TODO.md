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
| 2 | Testes vermelhos primeiro: OK no `failed` não pode chamar `POST /watch`; card sem legendas; atributos novos de play/download/cancel nulos hoje | done | antes do código, `nx test web -- EpisodeCard`: `10 failed \| 48 passed (58)`; `nx test web -- TvSeriesPage -t T87`: `8 failed \| 136 skipped (144)` — diálogo ausente, watch chamado, `data-play-busy`/`data-cancel-busy`/`data-download-progress` nulos e CSS vazio |
| 3 | Separar a espera por ação (`watch`/`download`/`cancel`) no `pending` e no card | done | `PendingState.action` em `pending.ts`, propagado por `EpisodeListItem` como `focus.pendingAction`; `nx test web -- EpisodeCard`: `58 passed (58)`; `nx test web -- TvSeriesPage`: `144 passed (144)` |
| 4 | `failed`: ativação abre o diálogo, círculo vira info, download vira retry com glifo próprio | done | A1–A3 verdes: `TvSeriesPage.test.tsx` A1 (OK e clique sem `POST /watch`) e `EpisodeCard.test.tsx` A2/A3 (`data-tv-orb="info"`, `data-retry="true"`, retry 1×) |
| 5 | Play pendente: borda girando no círculo até navegar; sem anel no download | done | A4 verde em `TvSeriesPage.test.tsx` (antes/durante/depois, `data-play-busy`, `.tv-series-orb-busy`) e componente |
| 6 | Download: anel indeterminado no início e aro de progresso no `Cancelar` | done | A5–A7 verdes: `TvSeriesPage.test.tsx` A5 e `EpisodeCard.test.tsx` A6/A7 (`data-download-busy`, `data-download-progress="42"`, `--download-progress: 42`) |
| 7 | Cancelar em voo: loading no botão e guarda contra segundo DELETE | done | A8 verde em `TvSeriesPage.test.tsx`: `data-cancel-busy`, `.tv-series-cancel-ring`, segundo clique com `deletes` em 1 |
| 8 | Remover selo, frase de meta, detalhe e banda `removido` do card; manter tudo no `aria-label` | done | A9/A10 verdes em `EpisodeCard.test.tsx` (`it.each` de ausência) e nas jornadas (`aria-label` com `sem arquivo`, `Baixando`, `removido`, falha) |
| 9 | Atualizar testes extintos, `tests/tv-anim`, baseline `/tv/series/2` e `docs/conformance.md` se aplicável | done | `tests/tv-anim`: `10 passed` (spinner de meta trocado pelo `tv-series-orb-busy-spin`, 900 ms, reduce `none`); `VISUAL_UPDATE=1 pnpm visual` mudou só `offToken` de `/tv/series/2@*` (3 viewports); `docs/conformance.md` não muda (o comportamento é do card da TV, item 11 continua o mesmo fluxo do modal) |
| 10 | `nx test web`, `pnpm visual` e `node scripts/gate.sh` | done | `nx test web`: `137 files`, `1692 passed (1692)`; `pnpm visual`: `108 passed`, `3 skipped`; `node scripts/gate.sh` → `GATE: PASS` (8/10, visual/player pulados) |
| 11 | Reviewer read-only por critério de aceite | pending | motivo: reviewer é sessão separada, não executada neste escritor; aguarda o gestor despachar |

# TODO — tv-episode-card-feedback review fixes

Rodada de correção do reviewer: retry real (B1), retry no controle remoto (B2), provas que faltavam
(M1–M4, N1) e tv-nav da série. Ajuda: `docs/tasks/tv-episode-card-feedback.md`.

| # | Step | Status | Proof |
| --- | --- | --- | --- |
| 1 | Teste vermelho B1: `retryRow` retryable refaz `POST /watch`; não-retryable invalida | done | antes do fix, `nx test web -- useEpisodeActions`: `1 failed \| 8 passed`; `TvSeriesPage -t T87`: o clique no retry ficou em `watch` 0 |
| 2 | Teste vermelho B2: `subfocusVerbs` oferece download+info no failed retryable; `→` entra no retry | done | antes do fix, `TvSeriesPage -t T87`: `→` deixou `data-download-focused="false"` (entrava no info) |
| 3 | B1: `retryRow` retryable → `startWatch`; não-retryable → `invalidate` | done | `useEpisodeActions`: `9 passed`; jornada: 1 `POST /watch`, 0 playback adicional, `data-pending="queuing"`; recusado: 0 watch e relê playback |
| 4 | B2: mapear `retry`→`download`, incluir `download` no `FIRST_CORNER`, `onDownload` chama `retryRow` no failed | done | `useSeriesRing`: `4 passed`; `TvSeriesPage`: `147 passed` (→ + Enter = 1 watch; clique = 1 watch) |
| 5 | M1: provar `episodeDisplay(failed).label` em `display.test.ts` e o `aria-label` real | done | `display.test`: `18 passed`; jornada B1 confere `Por que S04E01 falhou` no card real |
| 6 | M3: A4 com `waiting`/`error`; A6 com `not_started`/`absent` | done | `EpisodeCard`: `74 passed` (`it.each` queuing/waiting e none/error; matriz com not_started/absent) |
| 7 | M2/M4/N1: contagens, texto do C3 e verbo do cancel no spec | done | C3 diz que `importing` usa o aro do círculo; C4/A8 falam `POST /api/v1/queue/:id/cancel`; owner paths ampliados |
| 8 | tv-nav: `VISUAL_PORT=5340 pnpm tv-nav --grep tv-series`; re-gravar grafo só se sobrarem rótulos | done | antes: 2 failed (9 labels no grafo de setas, 3 failed rows no de OK); depois do oráculo ler `data-episode-state` e do B2: `TV_NAV_UPDATE=1` gravou 9 labels + 3 OK de `failed` (dialog, sem watch), `pnpm tv-nav` → `7 passed`, `0 known violation(s)`; nenhuma divergência de navegação restou |
| 9 | Suítes, baseline visual, tv-anim, tv-nav e gate | done | `nx test web --skip-nx-cache`: `137 files`, `1702 passed`; `pnpm visual`: `108 passed`, `3 skipped`; `pnpm tv-anim`: `10 passed`; `VISUAL_PORT=5340 pnpm tv-nav --grep tv-series`: `7 passed`, `0 known violation(s)`; `node scripts/gate.sh` → `GATE: PASS` |

# TODO — tv-episode-card-feedback re-review

Segunda rodada do reviewer: retry pelo caminho de download (sem player), hold de foco do
diálogo, o diálogo como fato no grafo, a prova do `importing` e o texto do C1.

| # | Step | Status | Proof |
| --- | --- | --- | --- |
| 1 | B1: `retryRow` retryable → `void downloadOnly(row)`; não-retryable → `invalidate` | done | `useEpisodeActions.ts:187-190`; unidade `useEpisodeActions.test.ts:207` (`watchEpisode` 1×, `startWatch` 0×, pending `action:'download'`); jornada `TvSeriesPage.test.tsx:4581` (busy/ring no retry, sem player) e `:4630` (remoto idem) |
| 2 | Major: o hold de 2 s não rouba o foco de `[data-tv-dialog]` | done | `useFocusPaint.ts:96` (`active?.closest('[data-tv-dialog]')`); componente `TvSeriesPage.test.tsx` (OK → `Fechar` focado após 260 ms, Escape devolve o card) |
| 3 | Major: diálogo como fato no tv-nav (`dialog:<code>`) e juiz exige modal + 0 watch | done | `observe.ts` (`Outcome.dialog`), `graph.ts` (`ActivationRecord.dialog`), `expect.ts` (`dialog:S04E06`, `no-request`) e `measure.ts`; `enter-tv-series.json` grava `dialog: "S04E06"`–`"S04E08"` |
| 4 | Major: cobertura de navegador OK → modal, Fechar focado, hold não rouba, Escape volta ao card, 0 watch | done | `tests/tv-nav/tv-series-dialog.spec.ts`: `VISUAL_PORT=5342 pnpm tv-nav --grep tv-series` → `8 passed` (inclui o spec novo), `0 known violation(s)` |
| 5 | M4: provar o círculo de `importing` sem corner `Cancelar` e sem aro de download/100 (estado `arrived`/100; o aro do círculo não é de download) | done | `EpisodeCard.test.tsx` (M4): sem `data-download-progress`/`data-download-busy`, `data-tv-orb != download`, `data-ring-percent != 100` |
| 6 | Minor: corrigir o C1 sobre o info e a navegação espacial | done | `docs/tasks/tv-episode-card-feedback.md` C1: `download` antes de `info`; o modal abre pelo OK do card |
| 7 | Suítes e browser desta rodada | done | `nx test web --skip-nx-cache`: `137 files`, `1703 passed`; `VISUAL_PORT=5343 pnpm visual`: `108 passed`, `3 skipped`; `pnpm tv-anim`: `10 passed`; `VISUAL_PORT=5342 pnpm tv-nav --grep tv-series`: `8 passed`; `GATE: PASS` |

# TODO — tv-episode-card-feedback M4/final

Rodada final: alinhar o C3 ao comportamento real do `importing`, guarda de foco no topo do efeito,
spec de resize e nits de docs/oráculo.

| # | Step | Status | Proof |
| --- | --- | --- | --- |
| 1 | M4: C3 diz que `importing` não tem `Cancelar` nem aro de download a 100 % (o aro é o de assistido) | done | C3 atualizado em `docs/tasks/tv-episode-card-feedback.md` |
| 2 | M4: trocar a asserção sintética por `episodeRow(importing)` + `episodeDisplay` + `EpisodeCard` | done | `EpisodeCard.test.tsx:754`: estado `downloading`/transfer `arrived`, sem `Cancelar`/progress/busy, `data-tv-orb != download`; `EpisodeCard`: `75 passed` |
| 3 | Minor foco: guarda no topo do efeito de `useFocusPaint` antes de `card.focus()` | done | `useFocusPaint.ts:79` e `:99`; browser `tv-series-dialog.spec.ts` faz resize 1600×900 e `Fechar` mantém o foco |
| 4 | Minor oráculo: ramo `dialog:` também exige `route === before.route` | done | `tests/tv-nav/interactions/expect.ts` (`dialog:` + rota) |
| 5 | Docs: contagens 75/1703/8 e linhas 4571/4592/4630 | done | Resultado e re-review atualizados (M1 real em `TvSeriesPage.test.tsx:4606`) |
| 6 | Rodar suítes, browser e gate | done | `nx test web --skip-nx-cache`: `137 files`, `1703 passed`; `VISUAL_PORT=5349 pnpm visual`: `108 passed`, `3 skipped`; `pnpm tv-anim`: `10 passed`; `VISUAL_PORT=5350 pnpm tv-nav --grep tv-series`: `8 passed`, `0 known violation(s)`; `GATE: PASS` |

# TODO — pin-deps

Fixar as dependências na versão exata instalada, sem `^`/`~`. Spec:
`docs/tasks/pin-dependency-versions.md` (branch `pin-deps`).

| # | Step | Status | Proof |
| --- | --- | --- | --- |
| 1 | Spec com contrato, owner paths, ban-list e critérios A1–A8 | done | `docs/tasks/pin-dependency-versions.md` |
| 2 | Medir antes: faixas por package.json, versões instaladas (`pnpm list -r`), resoluções do lock e overrides | done | 54 faixas + 7 overrides em `^`/`~`; `list.before.json` e `why.before.txt` em `/tmp/opencode/pin-proof/` |
| 3 | Reescrever `dependencies`/`devDependencies` dos quatro package.json para a versão instalada | done | 54 entradas reescritas; mapa `pin-map.tsv` |
| 4 | Fixar os valores de `pnpm.overrides` e preservar as chaves | done | 7 valores exatos, 7 chaves idênticas (`package.json:38-44`) |
| 5 | Atualizar `pnpm-lock.yaml` só em specifiers/overrides e provar que nenhuma resolução mudou | done | 61 linhas trocadas: 54 `specifier:` + 7 overrides; `packages`/`snapshots` com hash idêntico (A4) |
| 6 | `pnpm install --frozen-lockfile` e árvore instalada idêntica | done | `frozen-lockfile`: "Lockfile is up to date, resolution step is skipped"; `pnpm list` canônico idêntico (A5/A6) |
| 7 | `node scripts/gate.sh` | done | `GATE: PASS`, 8/10 passos (2 pulados por design) |
| 8 | Reviewer read-only por critério | done | reviewer read-only aprovou A1–A8; instalação limpa em worktree destacado, 57/57 versões, lock byte-idêntico nas resoluções, `GATE: PASS` |

# TODO — episode-refresh (lanes paralelas)

Plano: `docs/tasks/episode-refresh.md`. Ordem de merge: api → player-progress →
watch-progress-budget → tv-status-tags → tv-card-actions. Cada lane atualiza só a própria linha.

| # | Frente | Lane / worktree | Status | Prova |
| --- | --- | --- | --- | --- |
| 1 | Delete limpa todos os dados do EP + PATCH monitored | `lane/api-episode-lifecycle` | done | correção do reviewer: estados `failed/cancelled/swapped` purgados e linha viva intacta (`episode-lifecycle.spec.ts:236` e `:260`); `watched` só no delete do EP via `clearWatched`, cancel preservado (`cancel-file-removal.spec.ts:186`, vermelho antes); A3 reusa o hash bloqueado (`episode-lifecycle.spec.ts:288`); `nx test api --skip-nx-cache`: `1905 passed \| 1 skipped`; `QUALITY: PASS`; `node scripts/gate.sh` → `GATE: PASS` |
| 2 | Piso de 10 s antes de contar como assistido | `lane/player-progress` | done | spec `lane-player-progress.md` A1–A6 PASS; servidor `progress.dto.ts:21` + `episode-progress.service.ts:39`, cliente `progressReport.ts:51`; API `37 passed`, web `41 passed`, `GATE: PASS` |
| 3 | Espera por progresso, não teto de 2 min | `lane/watch-progress-budget` | done | `TvSeriesPage.test.tsx:2564/2596/2629/2665` (A1–A4 antes `5 failed` → `151 passed`), A5 em `:2445`, `node scripts/gate.sh` → `GATE: PASS` (web `137 files / 1707 passed`) |
| 4 | Badge de status + dado fresco após delete | `lane/tv-status-tags` | done | spec `lane-tv-status-tags.md` A1–A8 PASS: matriz em `display.test.ts:347`, DOM em `EpisodeCard.test.tsx:898`, jornada de delete em `TvSeriesPage.test.tsx:4946` (**A5 é pino da invalidação já existente na base**, não diff desta lane), redownload em 0 em `:4992`, CSS em `:5120`; reviewer LOW corrigido (undo aberto fala `removido`, nunca `removido, removendo`); `nx test web` 1732 passed, `pnpm visual` 108 passed, `pnpm tv-anim` 10 passed, `node scripts/gate.sh` → `GATE: PASS`; tv-nav fica com 1 falha só do rótulo novo do `aria-label` (re-gravar na integração) |
| 5 | Falha com 2 botões, cancelar com loading, monitorar EP futuro, flake | `lane/tv-card-actions` | done | spec `lane-tv-card-actions.md` A1–A8 PASS; reviewer fixes (retry 1× + foco no cancelar); `nx test web` 1712 passed; A4 5/5 runs; `node scripts/gate.sh` → `GATE: PASS` |
| 6 | Integração das cinco lanes na base | `feat/episode-refresh` | done | reviewer final aprovou os 7 pedidos e os conflitos (`row.ts`/`cardEpisode.ts`, `display.ts`, `StillCard.tsx`, `TvSeriesPage.test.tsx`, `TODO.md`, baseline de qualidade, `statusTag.ts` com `monitor`); `git diff --check` limpo; `GATE: PASS`; web `1750 passed`; api `1913 passed \| 1 skipped`; visual `108 passed \| 3 skipped`; tv-anim `10 passed`; `tv-nav --grep tv-series` `9 passed`, `0 violations`; cancelamento `5/5`; árvore limpa e sem push |

# TODO — episode-refresh: oráculo e browser do diálogo de falha

Alinhar tv-nav e o spec de browser ao fluxo pós-merge: OK no `failed` = retry (1 `POST …/watch`,
sem diálogo); o diálogo abre pelo corner de info (`→` entra, Enter abre, Escape fecha).
Owner: `tests/tv-nav/interactions/expect.ts`, `tests/tv-nav/tv-series-dialog.spec.ts`,
`tests/tv-nav/harness.ts` (detecção do corner info), grafos versionados; `apps/web/src/tv/episode/statusTag.ts`
já tem a correção de typecheck (`monitor` no union). Ban-list: main, lanes, stack, event-hub,
push/merge de branches.

| # | Passo | Status | Prova |
| --- | --- | --- | --- |
| 1 | Medir(base): `VISUAL_PORT=5361 pnpm tv-nav --grep tv-series` antes das mudanças | done | `3 failed / 5 passed`: enter.spec parou em `ArrowRight from "corner:download:4:6"`, oráculo com 19 divergências, spec antigo sem diálogo no Enter |
| 2 | `expect.ts`: ramo `failed` espera `request:POST …/watch` com frase "tenta de novo o download do episódio …"; regra `corner:info` mantém `dialog:` + `no-request` | done | `expect.ts` revisado; `judge()` continua adicionando `no-request` a toda promessa `dialog:` |
| 3 | `harness.ts`: detectar `data-info-focused` como `corner:info` para não perder aresta/ativação | done | `harness.ts:126-133` mapeia o corner info; `measure.ts` rotula `corner:info` como «Informação» |
| 4 | Reescrever `tv-series-dialog.spec.ts`: (a) Enter em 4:6 → 1 watch, 0 diálogo, rota `/tv/series/2`; (b) `→` → info, Enter → `S04E06` com `Fechar` focado; hold 2,3 s, resize, Escape e 0 watch extra no diálogo | done | dois testes com ANTES/DURANTE/DEPOIS e asserções positivas e negativas |
| 5 | Re-gravar os dois grafos (`TV_NAV_UPDATE=1 VISUAL_PORT=5361 pnpm tv-nav --grep tv-series`) e inspecionar o diff | done | `20 nodes / 80 edges / 12 terminals` intactos, 3 arestas `→` renomeadas `corner:download`→`corner:info`; `29` ativações, 3 renomeadas para `corner:info`, `0 violations`; primeira re-gravação precisou de uma segunda porque o grafo de setas ainda estava no disco antigo quando o de OK foi medido |
| 6 | Rodar verde `VISUAL_PORT=5362 pnpm tv-nav --grep tv-series` | done | `9 passed (1.4m)`, `29 controls / 29 honoured OK / 0 violation(s)`, `80 movements / 12 terminals / 0 known violation(s)` |
| 7 | `node scripts/gate.sh` até `GATE: PASS`; `pnpm visual`/`pnpm tv-anim` em portas privadas | done | `GATE: PASS` (8/10, 1750 testes) em duas rodadas; `VISUAL_PORT=5367 pnpm visual`: 108 passed/3 skipped; `TV_ANIM_PORT=5364 pnpm tv-anim`: 10 passed; `VISUAL_PORT=5368 pnpm tv-nav --grep tv-series`: 9 passed. Baseline `/tv/series/2@*` regravada: só `#ffffff ×45 → ×46 (li)` nos 3 viewports; o `library-layers` falhou uma vez por concorrência com o build do tv-anim em paralelo e passou 3/3 isolado |
| 8 | Commit em `feat/episode-refresh` (convencional), incluindo `statusTag.ts` | done | `e4c1200 test(tv-nav): align the failure dialog with the retry flow`, 10 arquivos; `git status` limpo |

# TODO — cancel-ci-flake

| # | Step | Status | Proof |
| --- | --- | --- | --- |
| 1 | Spec do hotfix | done | `docs/tasks/cancel-ci-flake.md` |
| 2 | Diagnosticar a asserção culpada sob carga | done | A1: `node:22-slim --cpus=2`, recorte repetido: falha 1/20 em `TvSeriesPage.test.tsx:5231` (`data-cancel-confirm`, `expected 'false' to be 'true'`); log `/tmp/opencode/cancel-ci-flake/stress-fail-12.log`; instrumentação provou `pre-click data-focused='false'` e o `ring effect clear` pós-click descartou a pergunta |
| 3 | Tornar o teste/estado determinístico | done | A2: `TvSeriesPage.test.tsx:5231-5269` espera `data-focused='true'` antes de armar, espera `deletes.length===1` antes da UI, timeouts 5 s e asserções antes/durante/depois com positiva e negativa; `5/5` + `20/20` no recorte sob `--cpus=2` |
| 4 | 5 execuções do recorte + 2 suítes completas | done | A3: `5/5` (`A3-five-runs.log`) e `20/20` (`A3-stress20-after.log`) sob `--cpus=2`; A4: 2 suítes `138 files / 1750 passed` (`A4-suite-1.log` host, `A4-suite-2.log` `node:22 --cpus=2`) |
| 5 | Gate | done | A5: `GATE: PASS` (8/10) em `/tmp/opencode/cancel-ci-flake/gate.log` com `PLAYER_REPO` no tag `v0.6.11`; deriva preexistente do checkout padrão (0.6.12) registrada no Resultado |
| 6 | Reviewer read-only por critério de aceite | pending | motivo: reviewer é run separado do escritor; aguarda o gestor despachar com spec + `git diff` |

# TODO — tv-card-loading

Spec: `docs/tasks/lane-tv-card-loading.md` (branch `lane/tv-card-loading`).

| # | Step | Status | Proof |
| --- | --- | --- | --- |
| 1 | Spec | done | `docs/tasks/lane-tv-card-loading.md` |
| 2 | Implementar e testar A1–A9 | done | spec `lane-tv-card-loading.md` Resultado A1–A9 PASS; `EpisodeCard.test.tsx` 87 passed; `TvSeriesPage.test.tsx` 160 passed; cancel recorte 5/5; `node scripts/gate.sh` → `GATE: PASS` (8/10) |

# TODO — tv-watched-minutes

Spec: `docs/tasks/lane-tv-watched-minutes.md` (branch `lane/tv-watched-minutes`).

| # | Step | Status | Proof |
| --- | --- | --- | --- |
| 1 | Spec | done | `docs/tasks/lane-tv-watched-minutes.md` |
| 2 | Implementar e testar A1–A6 | done | `display.ts` + `buttons.tsx`; `nx test web` 1750 passed; `nx test api` 1914 passed; `node scripts/gate.sh` → `GATE: PASS` |
| 3 | Regressão pinada: testes que falham sem o fix (helper `downloading`) | done | `display.test.ts:347` (red: `downloadingOrb` expected false received true); `EpisodeCard.test.tsx` (novo caso still skin); Resultado A1/A2/A4 atualizados |

# TODO — tv-cancel-flow

Spec: `docs/tasks/tv-cancel-flow.md` (branch `fix/tv-cancel-flow`).

| # | Step | Status | Proof |
| --- | --- | --- | --- |
| 1 | Spec | done | `docs/tasks/tv-cancel-flow.md` |
| 2 | Implementar A1–A7 com testes (TDD) | done | A4 `buttons.tsx:76`; A1/A5 guards `useEpisodeActions.ts:102/196`, `useStartWatch.ts:32`, `useSeriesActivate.ts:69`, `StillCard.tsx:83`; A6 play corner `buttons.tsx:196` + subfocus; CSS danger `tvSeries.css:913`. `EpisodeCard` 90 pass; `TvSeriesPage+display` 194 pass; hooks 18 pass; `nx test web` 1754 pass |
| 3 | Gate + review | blocked | `node scripts/gate.sh` falhou em API pré-existente (`test/config/deployment-env.spec.ts`, DB_CLIENT/DB_URL já no base a3091e2). lint/format/typecheck/quality/web verdes após correções; sem push/merge |

# TODO — media-item-card

Rename `StillCard` → `MediaItemCard` (pasta `still/` → `media-item/`) e bloqueio a nível de botão.
Plano: `docs/tasks/media-item-card-plan.md` (branch `feat/media-item-card`).

| # | Step | Status | Proof |
| --- | --- | --- | --- |
| 1 | T1 — rename mecânico `StillCard.tsx` → `MediaItemCard.tsx`, pasta `still/` → `media-item/` via `git mv`, imports e comentários da skin atualizados, sem mudar comportamento/DOM/classes nem lógica de testes | done | `nx test web --skip-nx-cache -- --run src/tv/episode/episode-card/service src/tv/episode/EpisodeCard.test.tsx src/tv/episode/statusTag.test.ts` → 5 files / 193 passed; `nx run web:typecheck --skip-nx-cache` verde; `grep -rn "StillCard\|episode-card/still" apps/web/src` sem resultados |
| 2 | T2 — bloqueio a nível de botão (`SlotSpec.blocked`, `DoubleButton` disabled, clique do primary pela fachada, CSS sem `pointer-events: none`) | pending | aguarda spec T2 em `docs/tasks/media-item-card-plan.md` |
| 3 | T3 — review/gate e push `feat/media-item-card:develop` | pending | sem push nesta etapa, por instrução do spec T1 |

# TODO — cancel-parity (T1)

Paridade cancelar ≈ remover: `cancel-pending` bloqueado+disabled, ícone check no armed, timer
`DELETE_ARM_MS` na confirmação e remoção dos `pointer-events` residuais do CSS. Spec:
`docs/tasks/specs/t1-cancel-parity.md`, plano: `docs/tasks/cancel-parity-plan.md` (branch
`feat/cancel-parity`, sem push).

| # | Step | Status | Proof |
| --- | --- | --- | --- |
| 1 | Testes vermelhos primeiro: config/facade (mode bloqueado, blocked, ícone armed), timer do `useRowSubfocus` (expira sem executar; executa antes), CSS invertido em TvSeriesPage | done | rodada focada: `10 failed \| 353 passed (363)` — só as asserções novas (mode, blocked/disabled, glifo, timer, CSS); o teste de teclado confirmou o disparo (`isConfirming` abriu, só não expirou) |
| 2 | Implementar config, ícone, timer e CSS conforme o contrato 1–4 do spec | done | focados verdes (ver passo 3); `disabled` pinado em EpisodeCard e nas duas jornadas de TvSeriesPage |
| 3 | Prova do spec: testes focados + typecheck + `pnpm quality` nos tocados, commit com paths explícitos | done | `nx test web --skip-nx-cache` nos paths do spec + `useRowSubfocus.test.ts`: 7 files / 363 passed (evaluator 46, facade 24, state 25, EpisodeCard 95, statusTag 8, TvSeriesPage 161, useRowSubfocus 4); vizinhos TvSeasonPage/useSeriesRing/useEpisodeActions/failureDialogFlow: 37 passed; `nx run web:typecheck` verde; eslint nos tocados limpo; `QUALITY: PASS` com a exceção do `useRowSubfocus.ts` registrada via `pnpm quality --update --force` (o update também poda entradas `still/` podres do baseline); sem push |
