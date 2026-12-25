# 69 — Tela da série: toggle «Monitorar»/«Monitorando» e «Remover da biblioteca»

Leia `/home/ravi/AGENTS-DEVELOPMENT.md` inteiro antes de começar.

## Problema / pedido do operador
Na tela da série da TV (`/series/:id`, `TvSeriesPage`), a coluna esquerda oferece hoje três chips de
situação — «Automático», «Monitorando» e «Pausada» — e o botão «Remover da biblioteca». O operador
pediu:

> Tira a opção de pausada e deixa só monitorar como toggle button que vira monitorando e remove
> automático tbm. Aí deixa só monitorando e remover

Ou seja: sobram exatamente **um toggle** («Monitorar» quando desligado, «Monitorando» quando ligado)
e **«Remover da biblioteca»**. As opções «Automático» e «Pausada» deixam de existir na UI.

## Contrato
1. **Modelo único do toggle (`apps/web/src/tv/focus/series/situation.ts`)**
   - Substituir a tabela de três situações (`SERIES_SITUATIONS`, `SeriesSituation`,
     `situationOf`, `situationFlags`) por um modelo de toggle único, exportado e re-exportado por
     `apps/web/src/tv/seriesNavigation.ts`:
     - `MONITOR_CHIP_KEY = 'situation:monitor'`;
     - `monitorToggle(tracking: { monitored: boolean; autoDownload: boolean })` devolvendo
       `{ key, label, active, description, flags }`;
     - `toggledTracking(tracking)` devolvendo o próximo par de flags.
   - Mapa de estados (decisão canônica, igual aos pares do modo de adicionar `future`/`none`):
     - **Ligado**: `active: true`, `label: 'Monitorando'`, `description: 'para de monitorar os novos episódios'`,
       `flags: { monitored: true, autoDownload: true }`.
     - **Desligado**: `active: false`, `label: 'Monitorar'`, `description: 'monitora os novos episódios e baixa sozinho'`,
       `flags: { monitored: false, autoDownload: false }`.
     - `active` é derivado **somente** de `tracking.monitored` (`true` → ligado/«Monitorando»;
       `false` → desligado/«Monitorar»), inclusive nos estados legados `{true,false}` e `{false,true}`.
     - `toggledTracking` inverte o estado: ligado → `{monitored:false, autoDownload:false}`;
       desligado → `{monitored:true, autoDownload:true}`.
   - Nenhum rótulo/descrição/flags de «Automático» ou «Pausada» pode permanecer no módulo.

2. **Chip único na tela (`apps/web/src/tv/tvSeriesScreen.ts`)**
   - `seriesChips(tracking)` devolve um array com **exatamente 1** `TvChip`, mapeado de
     `monitorToggle(tracking)`: `key: 'situation:monitor'`, `label`, `active`, `description`.
   - Comentários que ainda falam em «three situations»/«três situações» passam a falar do toggle.
   - `SituationColumn.tsx` continua renderizando `chips` (agora 1) no grupo `aria-label="Situação da série"`,
     com `aria-pressed={chip.active}`, `aria-label={chip.label}`, `data-chip-id`, `data-active`,
     `data-focused` e foco/ativação por ponteiro. O botão «Remover da biblioteca» segue fora do grupo,
     inalterado (texto, `aria-label`, `data-tv-remove-series`, `data-removing`).
   - `useSeriesActivate.ts`: opção `toggleMonitoring: () => void` no lugar de
     `applySituation(situation)`; `CHIP_ROW` chama `toggleMonitoring()` **somente** quando existe chip
     em `chips[focus.index]` (índice sem chip continua sem efeito).
   - `screenData.ts`: remover `SITUATION_PREFIX`, `situationOfChip` e `situationAt` (sem uso);
     `chipHint(removeStopFocused, focusedChip)` continua: remoção focado → sentença atual da remoção;
     chip focado → `focusedChip.description`; coluna sem foco → `'monitora os novos episódios da série'`.
   - `useSeriesScreen.ts` passa `toggleMonitoring: situation.toggleMonitoring` para o activate.

3. **Escrita e estado otimista (`apps/web/src/tv/series-screen/useSeriesSituation.ts`)**
   - `SeriesSituationState` expõe `toggleMonitoring(): void` no lugar de `applySituation`.
   - `toggleMonitoring` lê `trackingRef.current`, calcula `toggledTracking(previous)`, aplica
     otimisticamente (`setTracking`, atualiza a ref de forma síncrona para não ler render velho),
     limpa `notice`, chama `patchTracking(seriesId, next)` uma única vez e:
     - sucesso → atualiza `confirmedRef`/`trackingRef` e `setTracking(answer)` (a resposta da API é a verdade);
     - falha → restaura o último estado confirmado pelo servidor (`confirmedRef.current`, não o `previous` otimista intermediário) e `setNotice('Não foi possível mudar a situação: <mensagem>')`.
   - `liveTracking` antes da série chegar continua `{ monitored: false, autoDownload: false }` →
     toggle desligado («Monitorar»).
   - Nenhuma mudança de API/backend: `PATCH /api/v1/series/:id` segue recebendo
     `{monitored, autoDownload}`.

4. **Testes (RED → GREEN, cobertura de estados ANTES/DURANTE/DEPOIS, positiva e negativa)**
   - Antes do fix: atualizar/adicionar os asserts abaixo contra o código atual e rodar os arquivos
     alvo, registrando comando, exit code e falhas (devem falhar pelos motivos certos: 3 chips,
     rótulos antigos, `applySituation`).
   - `apps/web/src/tv/focus/series/situation.test.ts` (novo): cobre os 4 pares de flags possíveis
     (`true/true`, `true/false`, `false/false`, `false/true`): rótulo/estado ativo, descrição,
     flags, `toggledTracking`, ausência de «Automático»/«Pausada», determinismo (2 chamadas iguais).
   - `apps/web/src/tv/series-screen/SituationColumn.test.tsx`: exatamente 1 chip no grupo
     («Monitorando» ligado / «Monitorar» desligado), `aria-pressed`/`data-active`/`aria-label`
     corretos nos dois estados, ausência de «Automático»/«Pausada», clique/pointerDown com índice 0
     disparando cada handler 1 vez, foco `data-focused`, remoção ausente antes da série e presente
     depois, «Removendo…», `notice` (role=alert) e `flash` (role=status).
   - `apps/web/src/tv/series-screen/screenData.test.ts`: `chipHint` com remoção, com chip focado
     (descrição de ligado/desligado) e coluna sem foco (texto padrão novo); remover testes de
     `situationOfChip`/`situationAt`.
   - `apps/web/src/tv/series-screen/useSeriesSituation.test.tsx`:
     - ligado → desligado: ANTES `liveTracking` `{true,true}` / `patch` 0 chamadas; DURANTE
       (promise pendente) `{false,false}` / `patch` 1 chamada com `{false,false}`; DEPOIS resolve
       resposta da API, mantém `{false,false}`, `notice` nulo, sem 2ª chamada;
     - desligado → ligado: mesmo trio com `{true,true}`;
     - API recusa: reverte ao par anterior e escreve o motivo em `notice`;
     - resposta fora do otimista (API devolve par diferente) vence no DEPOIS;
     - antes da série (`series === null`): começa `{false,false}`, toggle chama patch `{true,true}`;
     - `clearMessages` continua limpando os dois lados.
   - `apps/web/src/tv/series-screen/useSeriesActivate.test.ts`: índice 0 do `CHIP_ROW` chama
     `toggleMonitoring` 1 vez; índice 9 não chama; remover/back inalterados.
   - `apps/web/src/tv/series-screen/useSeriesScreen.test.ts` e `.stream.test.ts`: mocks de
     `situation` com `toggleMonitoring: vi.fn()`; hint padrão novo no teste de `useSeriesScreen`.
   - `apps/web/src/tv/TvSeriesPage.test.tsx`:
     - mapeamento de `seriesChips`: `[{ key:'situation:monitor', label:'Monitorando', active:true }]`
       para `{true,true}`; `label:'Monitorar', active:false` para `{false,false}`; sem os rótulos
       antigos;
     - DOM: exatamente 1 `[data-chip-id]` = `situation:monitor`, ausência de «Automático» e
       «Pausada», presença de «Remover da biblioteca»;
     - `CHIP_IDS = ['situation:monitor']` e todos os helpers/testes de teclado atualizados
       (`←` da temporada cai no toggle; `→` volta à temporada; `↓` vai à remoção; `↑` volta ao chip);
     - transição completa pela página com PATCH controlado (promise pendente): ANTES label
       «Monitorando», `aria-pressed=true`, `data-active=true`, 0 PATCH e ausência dos rótulos
       antigos; DURANTE o clique vira «Monitorar», `aria-pressed=false`, `data-active=false`, PATCH
       `{monitored:false,autoDownload:false}` 1 vez; DEPOIS da resposta segue «Monitorar»; clique de
       novo → DURANTE «Monitorando`, PATCH `{monitored:true,autoDownload:true}`; DEPOIS confirmado;
     - recusa da API na página: volta a «Monitorando» e pinta o alerta;
     - clique único no toggle focado (teste existente «focuses a chip...») atualizado para o novo
       id/body;
     - testes de estilo do chip (`data-chip-id`, ativo único) atualizados para `situation:monitor`.
   - `apps/web/src/tv/TvRailEdge.test.tsx`: fixture com `data-card-id="situation:monitor"` e texto
     «Monitorando» (só consistência de vocabulário).
   - `tests/visual/colored-pill-border.spec.ts`: fixture estático com «Monitorar»/«Monitorando».
   - Não tocar em `tests/tv-nav/**` (grafo gravado legado, fora do gate; a rota legada já está
     desatualizada).
   - Suíte cheia `pnpm -s exec nx test web` verde; `apps/web` é o único projeto afetado.

5. **Docs (`docs/contracts.md`)**
   - Adicionar um parágrafo curto na região das telas TV (perto do parágrafo da prévia/temporada)
     documentando a tela da série: um toggle «Monitorar»/«Monitorando» (`PATCH /api/v1/series/:id`
     com os pares canônicos `{monitored:true,autoDownload:true}` / `{monitored:false,autoDownload:false}`)
     e «Remover da biblioteca»; as opções «Automático» e «Pausada» não existem mais na UI.
   - Não reescrever `docs/tasks/*` históricos.

6. **Visual (opt-in) e front**
   - Carregar a skill `web-design-guidelines` antes de codar e validar o diff contra ela; registrar
     achados aplicados ou waiver no Resultado.
   - Tentar re-gravar somente as chaves `/tv/series/2@*` em porta privada:
     `VISUAL_PORT=5399 VISUAL_UPDATE=1 pnpm -s exec playwright test tests/visual/tv-series.spec.ts`
     e depois repetir sem `VISUAL_UPDATE`. Ler o diff antes de aceitar (`baseline.json` só pode ser
     tocado nas chaves `/tv/series/2@*`). Se a rota legada `/tv/series/:id` estiver bloqueada por
     redirect quebrado pré-existente (como `/tv/anilist/:anilistId` na spec 68), medir o bloqueio,
     registrar waiver e **não** editar `baseline.json` à mão nem outras chaves. Atualizar somente o
     comentário de `tests/visual/tv-series.spec.ts` se a descrição citar três chips.
   - Reviewer separado read-only deve abrir a tela real (Vite privado + API stubada com
     `tests/visual/fixtures/series-detail.json`/`tests/visual/api-stub.ts` ou playwright route
     intercepts), tirar prints dos dois estados («Monitorando» ligado e «Monitorar» desligado após
     clique) em 1920x1080 e revisar layout/texto/estados/ausência dos chips antigos/overflow.
     Prints em `/tmp/opencode/spec69-*.png`.

7. **TODO e Resultado**
   - `TODO.md`: adicionar `# Task 13: Toggle «Monitorar»/«Monitorando» e «Remover da biblioteca» (spec 69)`
     com Goal e Plan (Step 1 RED, Step 2 implementação, Step 3 docs/visual/guidelines, Step 4 GREEN
     gate/build/commit); status atualizado na mesma ação que a prova.
   - Preencher a seção Resultado desta spec com:
     - RED → GREEN (comandos, exit codes, contagens, falhas certas);
     - diff resumido e arquivos alterados;
     - checklist dos 16 itens de teste de componente (aplicável/não aplicável com motivo);
     - validação `web-design-guidelines` (skill carregada, achados/waiver);
     - gate completo `PLAYER_REPO=/home/ravi/projects/liveplay CONFORMANCE_STRICT=1 node scripts/gate.sh`
       → `GATE: PASS` (passos verdes/skip e contagens);
     - `pnpm -s exec nx run web:build` exit 0 e medição no bundle (`apps/web/dist` não commitado):
       «Pausada» 0, «Automático» 0, «Monitorar» presente, «Monitorando» presente,
       «Remover da biblioteca» presente, ausência de `situation:downloading`/`situation:paused`;
     - visual (re-gravação ou bloqueio pré-existente + waiver);
     - `git diff --check` limpo.

## Owner paths
- `apps/web/src/tv/focus/series/situation.ts`
- `apps/web/src/tv/focus/series/situation.test.ts` (novo)
- `apps/web/src/tv/seriesNavigation.ts`
- `apps/web/src/tv/tvSeriesScreen.ts`
- `apps/web/src/tv/series-screen/screenData.ts`
- `apps/web/src/tv/series-screen/screenData.test.ts`
- `apps/web/src/tv/series-screen/SituationColumn.tsx`
- `apps/web/src/tv/series-screen/SituationColumn.test.tsx`
- `apps/web/src/tv/series-screen/SeriesView.tsx` (somente comentário/props se necessário)
- `apps/web/src/tv/series-screen/useSeriesSituation.ts`
- `apps/web/src/tv/series-screen/useSeriesSituation.test.tsx`
- `apps/web/src/tv/series-screen/useSeriesActivate.ts`
- `apps/web/src/tv/series-screen/useSeriesActivate.test.ts`
- `apps/web/src/tv/series-screen/useSeriesScreen.ts`
- `apps/web/src/tv/series-screen/useSeriesScreen.test.ts`
- `apps/web/src/tv/series-screen/useSeriesScreen.stream.test.ts`
- `apps/web/src/tv/TvSeriesPage.tsx` (somente comentário/reexportação se necessário)
- `apps/web/src/tv/TvSeriesPage.test.tsx`
- `apps/web/src/tv/TvRailEdge.test.tsx`
- `tests/visual/colored-pill-border.spec.ts`
- `tests/visual/tv-series.spec.ts` (somente comentário, se citar três chips)
- `tests/visual/baseline.json` (somente chaves `/tv/series/2@*`, se a re-gravação rodar e o diff for aceito)
- `docs/contracts.md`
- `spec/69-series-monitor-toggle.md`
- `TODO.md`

## Ban-list
- Não alterar backend/API (`apps/api/**`), `packages/**`, `apps/web/src/api/**`, tela de adicionar
  (`addModeRows`, `TvPreviewPage`), monitoramento por episódio (`episode/**`) nem o CSS da série
  (salvo ajuste imprescindível, justificado).
- Não tocar em `tests/tv-nav/**`, `tests/tv-anim/**`, `apps/web/dist`, `vendor/**`, `liveplay`.
- Não fazer push, merge, deploy, tag, nem acionar pipeline.
- Não usar `git add -A`; commits com caminhos explícitos.
- Não tocar noutras worktrees nem no checkout principal `/home/ravi/projects/AniDeck`.

## Critério de aceite
- Worktree `/home/ravi/projects/.worktrees/AniDeck-monitor-toggle` (branch
  `feat/series-monitor-toggle` acima de `78737ad7`) com commit(s) contendo somente owner paths.
- Na tela da série existem exatamente: toggle «Monitorar»/«Monitorando» (ligado/desligado, com PATCH
  `{true,true}`/`{false,false}`) e «Remover da biblioteca»; «Automático» e «Pausada» ausentes.
- RED medido antes e GREEN depois com contagens, `nx test web` verde, `GATE: PASS`, build medido,
  `web-design-guidelines` validada, Resultado preenchido e `git diff --check` limpo.

## Resultado (medido)

### RED → GREEN
- **RED (antes do fix)**: `pnpm --dir apps/web exec vitest run src/tv/focus/series/situation.test.ts src/tv/series-screen/SituationColumn.test.tsx src/tv/series-screen/screenData.test.ts src/tv/series-screen/useSeriesSituation.test.tsx src/tv/series-screen/useSeriesActivate.test.ts src/tv/series-screen/useSeriesScreen.test.ts src/tv/series-screen/useSeriesScreen.stream.test.ts src/tv/TvSeriesPage.test.tsx src/tv/TvRailEdge.test.tsx` → exit 1, **7 failed | 2 passed (9)** arquivos, **38 failed | 211 passed (249)** testes. Falhas certas: `monitorToggle`/`toggledTracking`/`MONITOR_CHIP_KEY` ausentes (12/12 em `situation.test.ts`), 3 chips e rótulos antigos em `SituationColumn` (4), hint antigo em `screenData` (1) e `useSeriesScreen` (1), `toggleMonitoring is not a function` em `useSeriesSituation` (6), `applySituation` ainda usado em `useSeriesActivate` (1), mapeamento/DOM/teclado/PATCH antigos em `TvSeriesPage` (13).
- **RED da corrida (achado do reviewer)**: `pnpm --dir apps/web exec vitest run src/tv/series-screen/useSeriesSituation.test.tsx` → exit 1, **2 failed | 10 passed (12)** testes. Falhas certas: resposta antiga resolvida depois da nova sobrescrevia ON→OFF; recusa antiga depois do sucesso novo escrevia `notice` e rollback sobre a resposta mais nova.
- **RED da ressalva do re-review (rollback confirmado)**: `pnpm --dir apps/web exec vitest run src/tv/series-screen/useSeriesSituation.test.tsx` → exit 1, **1 failed | 12 passed (13)** testes. Falha certa: dois toggles concorrentes ON→OFF→ON ambos rejeitados voltavam para OFF (o `previous` otimista intermediário) em vez do último confirmado ON; `notice` já era a falha mais nova e não houve PATCH extra.
- **GREEN focado (depois do fix)**: mesmo comando nos 9 arquivos → exit 0, **9 passed (9)** arquivos, **255 passed (255)** testes. Cobrem toggle único `situation:monitor`, PATCH canônico `{true,true}`/`{false,false}`, estados otimistas antes/durante/depois, rollback confirmado, recusa e as três corridas de requisições em voo.
- **Suíte web completa**: `pnpm -s exec nx test web` → exit 0, **105 passed (105)** arquivos, **1577 passed (1577)** testes.

### Implementação e diff resumido
- `apps/web/src/tv/focus/series/situation.ts`: modelo único `MONITOR_CHIP_KEY = 'situation:monitor'`, `monitorToggle` e `toggledTracking`; `active` derivado só de `monitored`; pares canônicos `{true,true}`/`{false,false}`; removidos `SERIES_SITUATIONS`, `SeriesSituation`, `situationOf`, `situationFlags` e os rótulos antigos.
- `apps/web/src/tv/seriesNavigation.ts` e `apps/web/src/tv/tvSeriesScreen.ts`: reexportação do novo modelo; `seriesChips` devolve exatamente 1 `TvChip` mapeado de `monitorToggle`.
- `apps/web/src/tv/series-screen/screenData.ts`: removidos `SITUATION_PREFIX`, `situationOfChip` e `situationAt`; `chipHint` padrão `'monitora os novos episódios da série'`.
- `apps/web/src/tv/series-screen/SituationColumn.tsx` (comentários), `useSeriesSituation.ts` (`toggleMonitoring` otimista com ref síncrona, guarda de sequência `requestSeq` que ignora resposta/erro antigo fora de ordem sem sobrescrever nem fazer rollback do estado mais novo, `confirmedRef` sincronizada com a série/liveTracking enquanto não há toggle e atualizada em sucesso da API; no erro atual restaura `confirmedRef.current`, não o `previous` otimista intermediário, e escreve `'Não foi possível mudar a situação: <mensagem>'`), `useSeriesActivate.ts` (opção `toggleMonitoring`, só com chip no índice), `useSeriesScreen.ts` (fiação).
- Testes: novo `apps/web/src/tv/focus/series/situation.test.ts`; atualizados `SituationColumn.test.tsx`, `screenData.test.ts`, `useSeriesSituation.test.tsx` (inclui as duas corridas de toggle), `useSeriesActivate.test.ts`, `useSeriesScreen.test.ts`, `useSeriesScreen.stream.test.ts`, `TvSeriesPage.test.tsx`, `TvRailEdge.test.tsx`, `tests/visual/colored-pill-border.spec.ts`; `docs/contracts.md` atualizado (rota real `/series/:id`); `TODO.md` (Task 13, Step 2 corrigido para 252 testes medidos e Step 6 dos achados do reviewer); `tests/visual/tv-series.spec.ts` só teve o comentário atualizado para o toggle único, seletores `.tv-series-chips`/`.tv-series-chip` intactos.
- `tests/visual/baseline.json` não foi alterado; nenhum caminho fora dos owner paths foi tocado.

### Achados do reviewer read-only (PASS com achados) — corrigidos
1. **Corrida em `useSeriesSituation.ts`**: adicionada guarda `const requestSeq = useRef(0)` (declarada junto de `trackingRef` para caber no ratchet de statements); cada `toggleMonitoring` faz `++requestSeq.current` e grava a sequência; em sucesso/erro só aplica `trackingRef`/`setTracking`/`notice` se `requestSeq.current === seq`. O comportamento otimista e 1 PATCH por toggle foram preservados. `useSeriesSituation.test.tsx` ganhou dois testes: (a) duas requisições em voo, a primeira resolve depois da segunda → estado fica ON e `calls` tem exatamente os dois PATCHs, sem 2ª chamada extra; (b) a primeira rejeita depois do sucesso novo (resposta diferente `{monitored:true,autoDownload:false}`) → `live`/`ref` mantêm a resposta nova, `notice` fica `null`, sem rollback. O caminho normal (antes/durante/depois, rollback e resposta da API vence) continua coberto. RED 2 failed | 10 passed → GREEN 12 passed no arquivo; 9 arquivos focados 254 passed.
2. **Contagem do Step 2 em `TODO.md`**: `249 passed` corrigido para `252 passed` (número medido naquela rodada; a contagem final subiu a 254 com os dois testes de corrida).
3. **Rota em `docs/contracts.md`**: a tela da série agora documenta `/series/:id` como rota real e registra que `/tv/series/:id` é redirect legado quebrado, fora do contrato.
4. **Comentário de `tests/visual/tv-series.spec.ts`**: menções plurais a «chips» trocadas por «the monitor toggle»/«the toggle»; os seletores `.tv-series-chips` e `.tv-series-chip:first-child` e `baseline.json` não foram alterados.

### Re-review (ressalva não-bloqueante) — fechada
- `useSeriesSituation.ts` ganhou `confirmedRef` (inicializada e sincronizada com `liveTracking`/série enquanto `tracking === null`, atualizada em sucesso da API junto de `trackingRef`); o callback de erro atual restaura `confirmedRef.current` em vez do `previous` otimista. Para toggle único o resultado continua igual ao par anterior; com dois toggles concorrentes ON→OFF→ON ambos falhando, a UI volta ao último confirmado ON.
- Novo teste em `useSeriesSituation.test.tsx`: dois toggles em voo (ON→OFF→ON), ambos rejeitados (`falha antiga` e `falha nova`); depois das duas rejeições `live`/`ref` ficam ON, `notice` mostra `'Não foi possível mudar a situação: falha nova'` e `calls` tem exatamente os dois PATCHs canônicos, sem PATCH extra. RED 1 failed | 12 passed (13) → GREEN 13 passed (13); 9 focados 255 passed (255); `nx test web` 105 arquivos / 1577 passed.
- Quality ratchet mantido sem editar `quality-baseline.json` (arquivo com 89 linhas, abaixo do baseline 94); `nx lint web` exit 0.

### Checklist de 16 itens de teste de componente
1. **Renderização por props** — aplicável: `SituationColumn` afirma 1 filho no grupo, `aria-label`, `aria-pressed`, `data-chip-id`, `data-active`, texto e remoção; `TvSeriesPage` afirma o DOM real.
2. **Cobertura de variantes** — aplicável: 4 pares de flags (`true/true`, `true/false`, `false/false`, `false/true`), ligado/desligado na coluna e na página, antes/depois da temporada.
3. **Ausência** — aplicável: sem «Automático»/«Pausada» no módulo, DOM e página; sem ids antigos; sem chip de legenda.
4. **Interação** — aplicável: `pointerDown`/`click` no índice 0 disparam cada handler 1 vez; clique/Enter na página gera 1 PATCH canônico.
5. **Proteção contra repetição** — aplicável: promise pendente mantém 1 PATCH e a resposta não gera 2ª chamada nas duas direções; índice 9 em `useSeriesActivate` não chama `toggleMonitoring`.
6. **Estado interno de UI** — aplicável: `aria-pressed`/`data-active`, `data-removing`/«Removendo…», `notice` (alert) e `flash` (status).
7. **Transição de estado** — aplicável: hook e página medem ANTES/DURANTE/DEPOIS otimista e reversão; recusa restaura o último estado confirmado (inclusive após dois toggles concorrentes ON→OFF→ON ambos recusados, voltando a ON).
8. **Ciclo de vida assíncrono** — aplicável: pendente/sucesso/recusa, resposta da API diferente do otimista e respostas/erros fora de ordem (duas requisições em voo; a antiga que resolve ou rejeita depois da nova é ignorada, sem sobrescrever estado, rollback ou notice).
9. **Dados degradados** — aplicável: pares legados mistos, `series === null` antes da temporada, recusa HTTP 500.
10. **Acessibilidade** — aplicável: grupo rotulado, botão com `aria-label`/`aria-pressed`, anel `data-focused`, navegação por teclado/remoto atualizada (`←`/`→`/`↓`/`↑`).
11. **Estilo observável** — aplicável: chip ativo único com gradiente, `colored-pill-border.spec.ts` (8 passed), atributos `data-*`; sem novo CSS/animação.
12. **Layout real** — aplicável parcialmente: baseline `/tv/series/2` bloqueada por redirect legado pré-existente (waiver); tela real `/series/2` medida em 1920x1080 com fixtures stubadas (1 chip, sem rótulos antigos, `overflowX=0`, prints).
13. **Fronteira de erro** — não aplicável ao escopo: componente não possui error boundary; recusa é anunciada via `role="alert"` e coberta.
14. **Contrato com o backend** — aplicável: payload `PATCH /api/v1/series/:id` `{monitored,autoDownload}` coberto no hook e na página com fetch stub; leitura da fixture visual exercitada na verificação real.
15. **Conteúdo e formato** — aplicável: pt-BR «Monitorar», «Monitorando», «Remover da biblioteca», descrições e alerta; sem os rótulos antigos.
16. **Determinismo** — aplicável: `monitorToggle`/`toggledTracking` repetidos são iguais; suíte sem timers/aleatoriedade; verificação visual com relógio fixo.

### Validação `web-design-guidelines`
- Skill `web-design-guidelines` carregada e guia remoto consultado; diff validado sem achados/anti-patterns novos: `<button type="button">` nativo, nome acessível via `aria-label`, `aria-pressed` para o toggle, grupo `role="group"` existente, foco/anel preservados, remoção inalterada, nenhum novo CSS/animação/contraste. Sem waiver de design.

### Gate, build e bundle
- `PLAYER_REPO=/home/ravi/projects/liveplay CONFORMANCE_STRICT=1 node scripts/gate.sh` → exit 0, **`GATE: PASS`**, **8/10 steps green** (lint, format:check, vendor:check, typecheck, quality, conformance, contracts, test); `player-contract` skip (player down em `127.0.0.1:8498`), `visual` skip (`VISUAL` não é 1). Rodada após a ressalva do re-review: quality **976 files measured / PASS** sem editar `quality-baseline.json`; conformance **12 provados, 0 pendentes**; contracts **10 suítes green** + drift ratchet green; contagens: domain **51**, indexers **832 (1 skip)**, event-hub **39**, web **1577**, api **2289 (1 skip)**.
- `pnpm -s exec nx run web:build` → exit 0 (rodada após a ressalva); bundle `apps/web/dist/assets/index-D4yXqP87.js` (1.147,75 kB; gzip 364,85 kB; dist não commitado). Medição no bundle: «Pausada» **0**, «Monitorar» **4** (inclui prefixo de «Monitorando»), «Monitorando» **2**, «Remover da biblioteca» **2**, `situation:monitor` **1**, `situation:downloading` **0**, `situation:paused` **0**, `situation:monitoring` **0**. «Automático»: **2 ocorrências no bundle**, ambas no player vendorizado `@ravileal/liveplay-player/dist/player-ui.js` (rótulo de configuração do player, fonte `"Autom\xE1tico"`), **0 no código da tela da série e 0 no DOM** — vendor está na ban-list e não foi tocado; observação/waiver de medição registrado.
- `git diff --check` → limpo (exit 0); `git diff --cached --check` → limpo antes do commit.

### Visual (opt-in) — bloqueio pré-existente e waiver
- `VISUAL_PORT=5399 VISUAL_UPDATE=1 pnpm -s exec playwright test tests/visual/tv-series.spec.ts` → exit 1, **4/4 viewports falharam** (1280x800, 1440x900, 1920x1080, 3840x2160) aguardando `[data-tv-series] .tv-series-item`. Causa medida: a rota legada `/tv/series/:id` redireciona para o literal `/series/:id` (`apps/web/src/routes.tsx`), o parâmetro chega inválido, a página cai na série vazia sem episódios. Bloqueio pré-existente (rota não alterada nesta task). Repetição sem `VISUAL_UPDATE` → exit 1 igual (4/4).
- `tests/visual/baseline.json` permaneceu intacto (diff vazio); nenhuma chave foi editada. **Waiver declarado** para a re-gravação/verificação visual da baseline, conforme spec.
- `pnpm -s exec playwright test tests/visual/colored-pill-border.spec.ts` → exit 0, **8 passed**.
- Verificação real da tela em `/series/2` (Vite privado 5398 + `tests/visual/fixtures/series-detail.json`/`episode-playback.json` stubados, 1920x1080): 1 chip `situation:monitor`; ligado «Monitorando» (`aria-pressed=true`, `data-active=true`); após clique «Monitorar» (`aria-pressed=false`, `data-active=false`); «Remover da biblioteca» presente; 0 «Automático»/«Pausada»; `overflowX=0`; prints `/tmp/opencode/spec69-monitorando.png` e `/tmp/opencode/spec69-monitorar.png`.
- Reviewer read-only separado (sem editar arquivos): PASS no commit `ae102c9d` (21 arquivos, todos owner paths; `baseline.json`/`tests/tv-nav`/`apps/api`/`packages`/`apps/web/src/api` intactos; 9 focados 252/252; `nx test web` 1574/1574; tela real com Vite 5402 + Playwright: «Monitorando»→«Monitorar» no clique com PATCH `{monitored:false,autoDownload:false}` 1x, Enter de volta com `{monitored:true,autoDownload:true}` 1x, recusa 500 com rollback + alerta, 0 «Automático»/«Pausada», `overflowX=0`, prints `/tmp/opencode/spec69-review-ligado.png`, `-desligado.png`, `-rollback.png`). Achado de corrida nos toggles corrigido em `041a6c13` (`requestSeq` + 2 testes de resposta/erro fora de ordem, RED 2 failed → GREEN 12/12; re-review PASS); ressalva de rollback intermediário fechada em `4f5ed29` (`confirmedRef` + teste ON→OFF→ON ambos rejeitados, RED 1 failed → GREEN 13/13; re-review final PASS).

### Merge, deploy e verificação de produção (manager)
- Merge `cb0cca9c` (`Merge branch 'feat/series-monitor-toggle' (spec 69)`) pushado para `origin/main`; `git ls-remote origin main` = `cb0cca9c3f284aa5b510377855484bf3f0e5766f`.
- Pipeline `anideck` run 1174 (`mode=gated`, `ref=main`, commit `cb0cca9c`): `succeeded`; `checkout`/`gates`/`build`/`deploy` exit 0; deploy construiu `anime-tracker-api:local` e recriou o container com imagem `sha256:d1007b775ad9718ac1b38271c089ae7d2dd1967088cc752408fbfe2804b6a47e`. (A tentativa manual 1173 sem input gated falhou em `deploy: artifact-missing` antes de tocar o container; repetida com o input correto em 1174.)
- Container `anime2-anideck` `running`/`healthy` `RestartCount` 0 em `2026-12-25T03:22:41Z`; `/health` 200 `{"status":"ok","db":"ok","hub":"ok"}`; `/series/2` serve `/assets/index-D4yXqP87.js` (sha256 `e0fb7bea2329e8b8f573ea1a025ee5da8610bd57aeb6f38b23a627319a27e11b`) com «Pausada» 0, «Monitorar» 4, «Monitorando» 2, «Remover da biblioteca» 2, `situation:monitor` 1, ids antigos 0 (e «Automático» só no player vendorizado, 0 na tela).
- Chromium real 1920x1080 em produção `/series/2` (série «Kusuriya no Hitorigoto 3rd Season», `monitored=true`, sem clicar/PATCH): 1 `[data-chip-id]` = `situation:monitor`, texto/`aria-label` «Monitorando», `aria-pressed=true`, `data-active=true`; 1 `[data-tv-remove-series]` «Remover da biblioteca»; 0 «Automático»/«Pausada»; `overflowX=0`; 0 erros de página; print `/tmp/opencode/spec69-prod-series-2.png`.
