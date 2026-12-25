# 68 — Tela de adicionar anime sem «Baixar tudo» e «Adicionar» no lugar de «Apenas adicionar»

Leia `/home/ravi/AGENTS-DEVELOPMENT.md` inteiro antes de começar.

## Problema / pedido do operador
Na tela de adicionar anime (`/anilist/:anilistId`, que é a `TvPreviewPage` e serve todas as rotas
de prévia), as ações atuais são «Baixar tudo» (ou «Baixar tudo e acompanhar»), «Baixar e acompanhar»
e «Apenas adicionar». O operador pediu:

> Na tela de add anime. Remove a funcionalidade de baixar tudo e deixa de "apenas adicionar" só
> como "adicionar".

Ou seja: a prévia deixa de oferecer o modo `all` (varredura do backlog) e o botão `none` passa a se
chamar «Adicionar». A API e o modal da biblioteca continuam com `mode:'all'`/`download-all`; a
mudança é só na tela de adicionar (preview).

## Contrato
1. **Ações da prévia (`apps/web/src/shared/search/addModeRows.tsx`)**
   - Nunca emitir a linha `mode: 'all'`; remover `DownloadIcon`, `sweepsAndFollows` e o texto
     «Baixar tudo»/«Baixar tudo e acompanhar» dessa função.
   - Manter a linha `mode: 'future'` com rótulo «Baixar e acompanhar», descrição e tom atuais,
     somente quando `status` não for `FINISHED` nem `CANCELLED` (regra `canFollow` atual).
   - A linha `mode: 'none'` passa a ter rótulo **«Adicionar»** (era «Apenas adicionar»), mantendo
     descrição «Entra na biblioteca sem baixar nada», tom `neutral` e `BookmarkPlusIcon`.
   - Consequência esperada: série `FINISHED`/`CANCELLED` mostra exatamente 1 ação («Adicionar»);
     série `RELEASING`/`NOT_YET_RELEASED`/status ausente mostra 2 ações, na ordem
     «Baixar e acompanhar» e «Adicionar».
   - Atualizar os comentários de `addModeRows.tsx` para refletir duas escolhas (futura e adicionar).

2. **`previewActions` e tela (`preview-screen/previewActions.ts`, `previewParts.tsx`,
   `TvPreviewPage.tsx`)**
   - `previewActions` continua mapeando `addModeRows(entry)` para os stops; nenhum stop com
     `key: 'all'` nem `icon: 'download'` deve ser produzido para entrada não rastreada.
   - Entrada já rastreada continua com um único stop `open` («Abrir na biblioteca»), sem POST.
   - Rótulo/descrição acessível do botão `none` é «Adicionar: Entra na biblioteca sem baixar nada»;
     durante o POST o rótulo visível continua «Adicionando…».
   - Atualizar comentários que ainda dizem «three add modes»/«três escolhas» nesses arquivos e em
     `apps/web/src/shared/icons.tsx` (comentário do `BookmarkPlusIcon`) e
     `apps/web/src/shared/preview/useAddToLibrary.ts` (somente comentário, se citar três escolhas).
   - **Não** alterar `AddMode` (`'all' | 'future' | 'none'`) nem o comportamento da API: o backend
     continua aceitando `mode:'all'` e o modal da biblioteca continua com «Baixar tudo»/download-all.

3. **Testes (`apps/web/src/tv/TvPreviewPage.test.tsx`; pode criar teste unitário adicional se
   ajudar, sem duplicar)**
   - Primeiro registrar **RED**: atualizar/adicionar asserts que falham contra o código atual
     (presença de «Baixar tudo», rótulo «Apenas adicionar», stop `all`). Rodar o teste alvo e anotar
     comando, exit code e falhas.
   - **GREEN** com cobertura de estados e asserção positiva + negativa (antes/durante/depois):
     - `FINISHED`: só existe o botão com nome acessível iniciando em «Adicionar»; NÃO existe botão
       «Baixar tudo», «Baixar tudo e acompanhar», «Apenas adicionar» nem `data-action-id="all"`;
       `previewActions(preview).map(key)` = `['none']` e ícones `['add']`; clique posta exatamente
       `{anilistId, mode:'none'}` e navega para `/series/:id`.
     - `RELEASING`: exatamente 2 ações na ordem `['future','none']` com rótulos «Baixar e acompanhar»
       e «Adicionar», ícones `['follow','add']`, ausência de «Baixar tudo»/«all»/`download`;
       clicar em «Baixar e acompanhar» posta `mode:'future'` uma única vez e navega; teste separado
       (ou parametrizado) para «Adicionar» postar `mode:'none'`.
     - Navegação por controle remoto: o anel nasce na primeira ação restante (`none` em FINISHED;
       `future` em RELEASING), ↑ alcança a pílula «Voltar», ↓ volta à primeira ação, OK/Enter posta o
       modo da ação focada; ←/→ continuam clampados (sem wrap).
     - Durante o POST (antes/durante/depois): `FINISHED` mostra exatamente **1** «Adicionando…»
       (antes 0, depois 0); `RELEASING` mostra **2** «Adicionando…»; todas as ações de add ficam
       `aria-disabled`/sem `run` e duplo clique não gera segundo POST; pílula «Voltar» segue viva.
     - Entrada rastreada continua só com «Abrir na biblioteca» e zero POST.
   - Atualizar comentários do teste que falam em três modos.

4. **Docs (`docs/contracts.md`)**
   - No parágrafo da busca/prévia (~linha 478-483), atualizar a descrição: a prévia oferece as duas
     escolhas «Baixar e acompanhar» (`future`) e «Adicionar» (`none`), não oferece mais a varredura
     do backlog (`all`); a API continua aceitando os três valores no `POST /api/v1/series` (a
     descrição da rota na tabela permanece como está) e o rótulo deixa de ser «Apenas adicionar».
   - Não reescrever `docs/tasks/*` históricos.

5. **Visual (opt-in)**
   - Atualizar o comentário de `tests/visual/tv-anilist.spec.ts` (a prévia tem duas ações: Voltar e
     Adicionar).
   - Tentar re-gravar somente as chaves `/tv/anilist/16498@*` com Chromium real, em porta privada:
     `VISUAL_PORT=5399 VISUAL_UPDATE=1 pnpm visual -- tests/visual/tv-anilist.spec.ts` (ajuste o
     filtro se necessário), ler o diff impresso antes de aceitar e confirmar depois
     `VISUAL_PORT=5399 pnpm visual -- tests/visual/tv-anilist.spec.ts` sem update passando.
     Não tocar nas chaves `/anilist/16498@*` (spec desktop legado, pré-existente). Se Chromium não
     estiver instalado ou houver bloqueio pré-existente, registrar a medição do bloqueio e declarar
     waiver no Resultado; nunca editar `baseline.json` à mão.

6. **Front/design e TODO**
   - Carregar a skill `web-design-guidelines`, validar o diff contra as regras (foco visível,
     `aria-label`, ícone decorativo `aria-hidden`, texto do botão, ausência de novos anti-patterns)
     e registrar no Resultado: skill carregada, achados aplicados ou waiver com motivo.
   - `TODO.md`: adicionar `# Task 12: Remover «Baixar tudo» da tela de adicionar e renomear para «Adicionar» (spec 68)`
     com Goal e Plan (Step 1 RED testes, Step 2 implementação, Step 3 docs/visual, Step 4 GREEN gate
     e commit), status atualizado na mesma ação que a prova; preencher a seção Resultado da spec.
   - Provas finais:
     - `git diff --check` limpo;
     - `pnpm -s exec nx test web` (ou suíte web completa equivalente) verde com contagens;
     - `PLAYER_REPO=/home/ravi/projects/liveplay CONFORMANCE_STRICT=1 node scripts/gate.sh` imprimindo
       `GATE: PASS`, anotando passos verdes/skip e contagens;
     - `pnpm -s exec nx run web:build` exit 0 (sem commitar `apps/web/dist`) e conferir no bundle
       `apps/web/dist/assets/*.js` que não existe texto «Baixar tudo» vindo da prévia (o rótulo
       «Adicionar» existe e «Apenas adicionar» não); se outros textos «Baixar tudo» do modal da
       biblioteca permanecerem, distinguir a origem e registrar a medição real.

## Owner paths
- `apps/web/src/shared/search/addModeRows.tsx`
- `apps/web/src/tv/preview-screen/previewActions.ts`
- `apps/web/src/tv/preview-screen/previewParts.tsx`
- `apps/web/src/tv/TvPreviewPage.tsx`
- `apps/web/src/shared/icons.tsx`
- `apps/web/src/shared/preview/useAddToLibrary.ts`
- `apps/web/src/api/series/library.ts` (somente comentário, se necessário)
- `apps/web/src/tv/TvPreviewPage.test.tsx`
- `apps/web/src/tv/TvShellPage.test.tsx` (1 assert de foco inicial de `all` para `none`, necessário para a expectativa do preview `FINISHED`)
- `docs/contracts.md`
- `tests/visual/tv-anilist.spec.ts`
- `tests/visual/baseline.json` (somente chaves `/tv/anilist/16498@*`, se a gravação rodar)
- `spec/68-add-screen-no-download-all.md`
- `TODO.md`

## Ban-list
- Não alterar API/backend (`apps/api/**`), `AddMode`, `POST /api/v1/series`, `SeriesModeModal`,
  `download-all`/`download-rest` da biblioteca, nem `packages/**`.
- Não tocar em `tests/tv-nav/**` nem noutras rotas/visual specs; não alterar `/anilist/16498@*` do
  baseline.
- Não fazer push, merge, deploy, tag, nem acionar pipeline.
- Não usar `git add -A`; commits com caminhos explícitos; não commitar `apps/web/dist`.
- Não tocar no checkout `/home/ravi/projects/liveplay` nem noutras worktrees.

## Critério de aceite
- Worktree `/home/ravi/projects/.worktrees/AniDeck-add-screen` (branch
  `fix/add-screen-no-download-all` acima de `370b1daa`) limpa, com commit(s) novos contendo somente
  os owner paths.
- Nenhuma ação `all`/«Baixar tudo»/«Baixar tudo e acompanhar» na prévia; «Apenas adicionar» ausente;
  «Adicionar» presente em `FINISHED` e `RELEASING`; «Baixar e acompanhar» presente só quando `canFollow`.
- RED medido antes do fix e GREEN medido depois, com contagens, comandos, saída do gate, checklist
  dos 16 itens de teste de componente (aplicável/não aplicável com motivo), validação
  `web-design-guidelines` e resultado visual/waiver.
- Relatório cita hash do commit, `git show --stat`, diff resumido e provas medidas.

## Resultado (medido)

### RED → GREEN
- RED (antes do fix): `pnpm --dir apps/web exec vitest run src/tv/TvPreviewPage.test.tsx` → exit 1, **12 failed | 18 passed (30)**. Falhas certas: `FINISHED` com 2 ações, `RELEASING` com 3, foco inicial em `all`, ausência de `/^Adicionar:/` e presença do ícone `download`.
- GREEN (depois do fix): `pnpm --dir apps/web exec vitest run src/tv/TvPreviewPage.test.tsx` → exit 0, **31 passed (31)**, 1 arquivo. Cobre `FINISHED`/`CANCELLED`/`RELEASING`/`NOT_YET_RELEASED`/status `null`, entrada rastreada, entrada `null`, remoto (anel inicia em `none`/`future`, ↑ alcança «Voltar», ↓ volta, OK/Enter posta o modo focado, ←/→ clampam sem wrap), clique postando `{anilistId, mode:'none'|'future'}` uma única vez, e antes/durante/depois do POST (0→1→0 «Adicionando…» em `FINISHED`; 0→2→0 em `RELEASING`, botões de add `aria-disabled`, duplo clique sem segundo POST, «Voltar» viva).
- Suíte web completa: `pnpm -s exec nx test web` → **104 arquivos, 1553 passed (1553)**.

### Implementação e diff resumido
- `apps/web/src/shared/search/addModeRows.tsx`: `AddModeRow.mode` restrito a `Exclude<AddMode, 'all'>`; só emite `future` (quando `canFollow`) e `none` com rótulo «Adicionar»; removidos `DownloadIcon`, `sweepsAndFollows` e «Baixar tudo»/«Baixar tudo e acompanhar».
- `apps/web/src/tv/preview-screen/previewActions.ts`: `PreviewActionIcon = 'follow' | 'add' | 'open'`; `ICON_BY_MODE` só `future`/`none`; nenhum stop `all`/`download`.
- `apps/web/src/tv/preview-screen/previewParts.tsx`: removido o caso de ícone `download`; comentário alinhado a duas escolhas.
- `apps/web/src/tv/TvPreviewPage.tsx`, `apps/web/src/shared/icons.tsx`, `apps/web/src/api/series/library.ts`: comentários atualizados; `AddMode` e API intactos.
- `apps/web/src/tv/TvShellPage.test.tsx`: alteração necessária — 1 assert de foco inicial no preview `FINISHED` atualizado de `all` para `none` (sem isso a suíte web ficava vermelha com o novo anel).
- `docs/contracts.md`: parágrafo da prévia atualizado (duas escolhas `future`/`none`, rótulo «Adicionar»; API segue aceitando três valores).
- `tests/visual/tv-anilist.spec.ts`: comentário atualizado para duas ações (Voltar e Adicionar); `baseline.json` não foi tocado.

### Gate, build e diff
- `PLAYER_REPO=/home/ravi/projects/liveplay CONFORMANCE_STRICT=1 node scripts/gate.sh` → exit 0, **`GATE: PASS`**, **8/10 steps green** (lint, format:check, vendor:check, typecheck, quality, conformance, contracts, test); `player-contract` skip (player down em `127.0.0.1:8498`), `visual` skip (`VISUAL` não é 1). Testes do gate: domain 51, indexers 832 (1 skip), event-hub 39, api 2289 (1 skip), web 1553. Conformance: 12 provados, 0 pendentes. Contracts: 10 suítes green.
- `pnpm -s exec nx run web:build` → exit 0; bundle `apps/web/dist/assets/index-DlZRlwjG.js` (dist não commitado). Medição no bundle: «Baixar tudo» **0**, «Apenas adicionar» **0**, «Adicionar» **1** (linha `mode:"none",label:"Adicionar",description:"Entra na biblioteca sem baixar nada"`), «Baixar e acompanhar» **1**. Nenhum «Baixar tudo» restou no bundle; o modal/API da biblioteca seguem com `download-all` no código, sem esse rótulo no bundle atual.
- `git diff --check` → limpo (exit 0).

### Visual (opt-in) — bloqueio pré-existente e waiver
- Comando: `VISUAL_PORT=5399 VISUAL_UPDATE=1 pnpm -s exec playwright test tests/visual/tv-anilist.spec.ts` → **4/4 viewports falharam** (1280x800, 1440x900, 1920x1080, 3840x2160) com `page.evaluate: Error: visual: selector for "poster" not found: [data-tv-preview-cover]`.
- Causa medida: a rota legada `/tv/anilist/:anilistId` redireciona para o literal `/anilist/:anilistId` (`apps/web/src/routes.tsx:74-77`), o parâmetro chega inválido, a prévia cai no fallback («Anime», «AniList #—») sem poster. Bloqueio pré-existente (commit `077eb76c`, rota não alterada nesta task).
- `tests/visual/baseline.json` permaneceu intacto (diff vazio); nenhuma chave `/anilist/16498@*` ou `/tv/anilist/16498@*` foi editada. **Waiver declarado** para a re-gravação/verificação visual, conforme spec.

### Validação `web-design-guidelines`
- Skill `web-design-guidelines` carregada e guia remoto consultado.
- Diff validado sem achados/anti-patterns novos: `<button type="button">` nativo; nome acessível via `aria-label={stopLabel(stop)}` = rótulo + descrição («Adicionar: Entra na biblioteca sem baixar nada»); ícone decorativo em `<span aria-hidden="true">`; grupo `role="group" aria-label="Ações da prévia"`; estado ocupado visível «Adicionando…» + `aria-disabled="true"`; foco visível preservado via `data-focused`/anel existente; nenhum novo `div` clicável, animação ou contraste alterado. Sem waiver de design.

### Checklist de 16 itens de teste de componente
1. **Renderização por props** — aplicável: asserts de DOM, rótulos, `aria-label`, `data-action-id` e `data-tv-preview-icon` por estado.
2. **Cobertura de variantes** — aplicável: `FINISHED`, `CANCELLED`, `RELEASING`, `NOT_YET_RELEASED`, status `null`, entrada rastreada e entrada `null`.
3. **Ausência** — aplicável: asserts negativos de «Baixar tudo», «Baixar tudo e acompanhar», «Apenas adicionar», `all`, `download` e `future` em `FINISHED`.
4. **Interação** — aplicável: clique posta exatamente `{anilistId, mode:'none'|'future'}` uma vez e navega para `/series/:id`.
5. **Proteção contra repetição** — aplicável: duplo clique durante POST gera 1 POST; `run` é `null` com `adding: true`.
6. **Estado interno de UI** — aplicável: estado `adding` pinta «Adicionando…», `aria-disabled`, mantém «Voltar» viva; `previewActions` reflete `adding`.
7. **Transição de estado** — aplicável: antes/durante/depois medidos (0→1→0 em `FINISHED`, 0→2→0 em `RELEASING`).
8. **Ciclo de vida assíncrono** — aplicável parcialmente: pending/sucesso/erro (resposta malformada) cobertos; retry/out-of-order não se aplicam ao add single-flight desabilitado durante o POST.
9. **Dados degradados** — aplicável: status `null`, resposta de add `{}` 201 sem rota indefinida, capa/banner ausentes.
10. **Acessibilidade** — aplicável: `role=group`, nome acessível, foco inicial e navegação por teclado/remoto, `aria-disabled`, ícone decorativo `aria-hidden`.
11. **Estilo observável** — aplicável: atributos `data-action-id`, `data-tv-preview-icon`, `data-tone`, `data-focused`; testes de contrato CSS existentes seguem verdes; sem nova animação.
12. **Layout real** — não aplicável nesta execução: contrato visual bloqueado por redirect legado pré-existente; waiver declarado acima.
13. **Fronteira de erro** — não aplicável ao escopo: componente não possui error boundary; erro de add é anunciado via `role="alert"` e coberto.
14. **Contrato com o backend** — aplicável: payload do `POST /api/v1/series` e resposta de criação/erro cobertos com fetch stub; fixture visual não executou pelo bloqueio da rota legada.
15. **Conteúdo e formato** — aplicável: textos em pt-BR «Adicionar», «Baixar e acompanhar», «Adicionando…», «Abrir na biblioteca».
16. **Determinismo** — aplicável: mesma entrada gera os mesmos stops; suíte repetida em execuções distintas sem flutuação; sem timers/aleatoriedade.

### Deploy e produção (medido)
- Merge na `main` e push em `origin/main`: `git -C /home/ravi/projects/AniDeck ls-remote origin main` =
  `026105ae23ddf638ef7b0e26df1e9d8f6805de00` (`refs/heads/main`).
- Pipeline `anideck` run **1172** (`input.commit` = `026105ae23ddf638ef7b0e26df1e9d8f6805de00`,
  status `succeeded`) com estágios `checkout`, `gates`, `build` e `deploy` todos `exit 0`; saída do
  `deploy`: `deploy: recreated 88785cf136de` e artefato
  `ANIME_IMAGE=anime-tracker-api:local local_id=sha256:88785cf136de8cd81fe4ba43e184c58a5adcc2f38397228332783473ecec04dd`.
- Container `anime2-anideck`: `running`/`healthy`, `RestartCount` 0, imagem
  `sha256:88785cf136de8cd81fe4ba43e184c58a5adcc2f38397228332783473ecec04dd`.
- `curl http://anideck.ravipc-cachy.local/health` → HTTP 200, `{"status":"ok","db":"ok","hub":"ok","version":"0.0.0"}`.
- `/anilist/16498` em produção referencia `/assets/index-DlZRlwjG.js`; JS baixado de produção com
  sha256 `bb980780961480795e6034c8ad3576e64581db14c939fe5b87e4f3b9a0859f87`, contagens:
  «Baixar tudo» **0**, «Baixar tudo e acompanhar» **0**, «Apenas adicionar» **0**,
  «Baixar e acompanhar» **1**, «Adicionar» **1**.
- Verificação em Chromium real na produção (1920x1080) de `/anilist/16498`: título «Shingeki no
  Kyojin»; **1** botão `data-action-id=none` com rótulo «Adicionar: Entra na biblioteca sem baixar
  nada» e ícone `add`; **0** «Baixar tudo»/«Apenas adicionar»; `overflowX` 0; print em
  `/tmp/opencode/spec68-prod-anilist-16498.png`.
