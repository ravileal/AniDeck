Leia /home/ravi/AGENTS-DEVELOPMENT.md inteiro antes de comecar.

# 65 — Matcher `.NNN.` do pack DBZ 1145 + dono único da temporada no grab

## Problema (medido em produção, 2026-12-24)

Usuário pediu download de S2E5/E6/E11 de Dragon Ball Z (série 9, `season_index=2`); a API gravou
o pack `1145` (`Dragon Ball Z.001..039.LEVELS...mkv`), o card voltou a "pronto para baixar" e,
após refresh, apareceu `pack_missing_episode:4`. Três causas raiz independentes:

1. **Matcher não lê `.NNN.`**: `fileNamesEpisode` (API), `episodesFromFileNames` (indexers) e
   `episode_file_indices` (executor) só conhecem `SxxEyy`, `E03`, ` - 03` e `第03話`. Os arquivos do
   pack `1145` são `Dragon Ball Z.001.LEVELS.1080p.x264-iKaos [v4] [CRC].mkv`, então a cobertura
   marca todos os episódios como `missing` e o executor falha o narrowing (`narrow-failed: no-file`).
2. **Temporada da fila vem do título, não da série**: `GrabService.grab` usa
   `seasonOverride ?? parsedSeason(release.parsed) ?? series.seasonIndex`. O título do `1145` diz
   `S01` (release `parsed.season = 1`), mas os episódios da série são `season=2`. O `WatchService`
   não passava `season`, então a row nasceu `season=1`; `findEpisodeDownload` filtra
   `item.season === season` e cai em row antiga cancelada → card `missing`.
3. **`pack_missing_episode:4` persistido**: rows antigas do `1147` guardam erro legado de quando o
   matching era estrito por temporada; não é bug atual do parser. Falta apenas copy humana no
   diálogo de falha para `pack_missing_episode`/`pack_ambiguous_episode`.

## Contrato da mudança

### 1. Marcador `.NNN.` (exatamente 3 dígitos entre pontos, valor > 0, season-agnóstico)

- Token válido: exatamente três dígitos ASCII delimitados por `.` dos dois lados, com valor > 0
  (`(?<=\.)(\d{3})(?=\.)`, descartando `000`). É season-agnóstico como `E03`/` - 03`: não compara
  com `season`. Continua valendo a ordem: `SxxEyy` primeiro (com checagem de season), depois `E`,
  ` - nn`, `第nn話` e o token `.NNN.`; o primeiro que casa decide.
- Negativos obrigatórios: `.05.` (2 dígitos), `.0005.`/`.1080p.`/`.2024.` (4 dígitos),
  `.000.` (zero), `x264` sem pontos, CRC entre colchetes, pasta do pack (quando o caller já opera
  sobre basename) não podem casar.
- **API**: `fileNamesEpisode` em `apps/api/src/scoring/scoring.preview.pack.ts` passa a casar
  `.NNN.`. `packFileForEpisode`, `classifyCoverage` e `selectedFileIndices` herdam pela função
  compartilhada; não duplicar regex nesses módulos.
- **Indexers**: `EPISODE_MARKERS` em `packages/indexers/src/file-coverage.ts` ganha o marcador;
  `episodesFromFileNames`/`withFileCoverage` herdam. `parseRelease` já devolve `[5]` para o título
  `Dragon Ball Z.005.LEVELS...`; pinar em teste de `episodeOfFile` que o arquivo `.005.` continua
  lendo 5 (sem mudar produção se já passa).
- **Executor (repo `media-stack`, spec 47 própria)**: `episode_file_indices` em
  `executor/scripts/lib/episode-files.sh` ganha a mesma regra no `jq`, sobre o basename; casos
  novos em `executor/tests/episode-files.test.sh`, preservando os 20+ casos existentes.

### 2. Dono único da temporada da row: `GrabService`

- `GrabService.grab` passa a usar `season = seasonOverride ?? series.seasonIndex`. O
  `parsedSeason(release.parsed)` sai da precedência (o título é evidência de scoring, não a
  temporada da fila). Remover o import e, se `parsedSeason` de `grab.helpers.ts` ficar sem
  consumidor, remover o helper morto; atualizar o comentário de contrato.
- Callers passam a temporada explícita (nenhum caller depende do fallback):
  - `WatchService.grab`: `season` da rota nos dois branches (pack e episódio único).
  - `DownloadAllService`: `season: series.seasonIndex` no `claim` (pack e episódio único);
    propagar `series.seasonIndex` até `claimEpisode`/`claim`.
  - `TorrentSwapService`: `season: item.season` nos três `grabs.grab` (`swap`, `swapForCoverage`,
    `swapForStall`).
  - `AiringGrabService.attemptEpisode`: `season: series.seasonIndex`.
- Regra genérica: nenhum hardcode de episódio, série, título, guid ou temporada em produção.

### 3. Copy de falha no TV (`apps/web`)

- `apps/web/src/tv/failure/tvFailureReason.ts`: adicionar em `FAILURE_SENTENCES`:
  - `pack_missing_episode`: `O torrent escolhido não tem o arquivo deste episódio.`
  - `pack_ambiguous_episode`: `O torrent escolhido tem mais de um arquivo para este episódio.`
- `failureSentence` já faz lookup pelo prefixo antes de `:`; `failureCode` mantém o código bruto.
- Criar `apps/web/src/tv/failure/tvFailureReason.test.ts` cobrindo as duas frases (com sufixo
  `:4`/`:18`), ausência do código cru no texto, `failureCode` preservado e fallback de código
  desconhecido. Adicionar um caso em `TvFailureDialog.test.tsx` renderizando
  `reason="pack_missing_episode:4"` e conferindo a frase, nunca o código.
- Antes de codar front, carregar a skill `web-design-guidelines`; a mudança é só de copy (sem
  layout/CSS/componente novo) — declarar isso no relatório e no review.

### 4. Fake Transmission e regressão ponta a ponta

- `tests/fake-transmission/scenario.mjs`: `episodeFileName` ganha o estilo `dot-number`
  (`${series}.${pad(episode, 3)}${variant}.${ext}`); o preset `own-season-pack-vs-batch` passa a
  usar o formato real do `1145`:
  `Dragon Ball Z.001.LEVELS.1080p.x264-iKaos [v4] [CRC].mkv` (39 arquivos, pasta própria, índice 3 =
  `.004.`). O batch `1147` continua `S01E01..S01E291`.
- `scripts/fake-transmission-scenarios.test.mjs`: atualizar a asserção do preset para `.001.` /
  `.004.` e adicionar o teste do estilo `dot-number`.
- `tests/fake-transmission/README.md`: atualizar a descrição do preset se citar nomes `S01E`.
- `apps/api/test/queue/own-season-grab.spec.ts` (spec 64): atualizar asserções do pack para
  `.001.`/`.004.` e `item.season` de `1` para `2` (dono único `series.seasonIndex`); caso 3 idem.
- `apps/api/src/queue/pack-coverage` e `transmission.wanted`: adicionar casos de regressão com os
  arquivos `.001..039` do `1145` provando cobertura `[5,6,11]` e seleção do índice correto; manter
  os casos de batch `S01` e multi-season estritos.

### 5. Testes unitários e RED/GREEN

- `apps/api/src/scoring/scoring.preview.spec.ts`: `fileNamesEpisode` e `packFileForEpisode` para
  `.005.` (positivo), season-agnóstico, e negativos `.05.`, `.0005.`, `.1080p.`, `.2024.`, `.000.`.
- `packages/indexers/test/file-coverage.spec.ts`: `episodesFromFileNames` lê `.001.`/`.005.` e
  recusa os negativos; `withFileCoverage` herda.
- `apps/api/src/importer/library-scan.rules.spec.ts`: `episodeOfFile` lê `Dragon Ball Z.005...` = 5.
- `apps/api/src/queue/grab.service.spec.ts`: caso novo — release com `parsed.season=1`, série
  `seasonIndex=2`, `grab({releaseId})` sem override grava `item.season === 2`; com
  `season: 3` grava `3` (override explícito vence). Antes do fix: primeiro caso grava 1 (RED).
- Callers: atualizar expectativas existentes para o campo `season` explícito e cobrir season não
  default em cada um (`WatchService` rota season 2, `DownloadAllService` série `seasonIndex=2`,
  `TorrentSwapService` item `season=2` nos três caminhos, `AiringGrabService` série `seasonIndex=2`).
- `apps/web/src/tv/failure/tvFailureReason.test.ts` e `TvFailureDialog.test.tsx`.
- Provar RED antes do fix nas fontes de produção (reverter temporariamente apenas os arquivos de
  produção alterados, rodar specs focadas, registrar falhas pelos motivos certos, restaurar) e
  GREEN depois. Provar RED/GREEN também no `media-stack` para `episode-files.test.sh`.

## Owner paths

- `spec/65-dot-episode-marker-and-season-owner.md` (este arquivo)
- `TODO.md`
- `apps/api/src/scoring/scoring.preview.pack.ts`
- `apps/api/src/queue/grab.service.ts`
- `apps/api/src/queue/grab.helpers.ts`
- `apps/api/src/watch/watch.service.ts`
- `apps/api/src/downloads/download-all.service.ts`
- `apps/api/src/queue/torrent-swap.service.ts`
- `apps/api/src/airing/airing.grab.ts`
- `apps/api/src/scoring/scoring.preview.spec.ts`
- `apps/api/src/queue/grab.service.spec.ts`
- `apps/api/src/watch/watch.service.spec.ts`
- `apps/api/src/downloads/download-all.service.spec.ts`
- `apps/api/src/queue/torrent-swap.service.spec.ts`
- `apps/api/src/airing/airing.grab.spec.ts`
- `apps/api/src/importer/library-scan.rules.spec.ts`
- `packages/indexers/src/file-coverage.ts`
- `packages/indexers/test/file-coverage.spec.ts`
- `apps/api/test/queue/pack-coverage.spec.ts`
- `apps/api/test/queue/own-season-grab.spec.ts`
- `apps/api/test/queue/grab/grab.spec.ts` (contrato de `POST /api/v1/queue`; a expectativa antiga afirmava `parsed.season` como season da row)
- `apps/api/test/queue/fake-transmission.safety.spec.ts` (só se precisar de caso novo de matcher)
- `apps/web/src/tv/failure/tvFailureReason.ts`
- `apps/web/src/tv/failure/tvFailureReason.test.ts` (novo)
- `apps/web/src/tv/failure-modal/TvFailureDialog.test.tsx`
- `tests/fake-transmission/scenario.mjs`
- `tests/fake-transmission/README.md`
- `scripts/fake-transmission-scenarios.test.mjs`

## Ban-list

- Proibido hardcode de `Dragon Ball Z`, `1145`, `1147`, guid, episódio ou temporada em código de
  produção; fixtures DBZ só em testes/preset.
- Proibido afrouxar ou remover testes existentes, usar `.skip`/`.only` ou mudar tolerâncias.
- Proibido tocar `media-stack` neste worktree (mudança do executor vai na spec 47 do próprio repo).
- Proibido `git add -A`; commits locais só com caminhos explícitos; proibido commitar na `main`,
  push, merge ou deploy.
- Proibido `docker build`/`docker compose up`/deploy manual; deploy só pela pipeline do hub, após
  ok do gestor.
- Proibido declarar `GATE: PASS` sem rodar `node scripts/gate.sh` e registrar a saída real.
- Proibido declarar RED sem registrar a falha observada antes do fix.

## Critérios de aceite

- [x] Matcher `.NNN.` (3 dígitos exatos, > 0, season-agnóstico) implementado em
      `fileNamesEpisode` e `EPISODE_MARKERS`; positivos `.001.`/`.005.` e negativos `.05.`,
      `.0005.`, `.1080p.`, `.2024.`, `.000.`, `x264`, CRC cobertos.
- [x] `classifyCoverage`/`selectedFileIndices`/`packFileForEpisode`/`episodesFromFileNames` e
      `episodeOfFile` cobertos com os arquivos `.001..039` do `1145`; casos SxxEyy e multi-season
      preservados.
- [x] `GrabService` usa `seasonOverride ?? series.seasonIndex`; `parsedSeason` fora da precedência;
      callers (`Watch`, `DownloadAll`, `TorrentSwap` ×3, `AiringGrab`) passam a temporada explícita;
      testes cobrem override e season não default.
- [x] Copy `pack_missing_episode`/`pack_ambiguous_episode` em `tvFailureReason.ts` com testes de
      unidade e do diálogo, sem código cru na frase.
- [x] Fake preset `own-season-pack-vs-batch` usa `Dragon Ball Z.001..039.LEVELS...` (estilo
      `dot-number`), índice 3 = `.004.`; `own-season-grab.spec.ts` atualizado (`item.season === 2`)
      e verde; README/script de cenários atualizados.
- [x] RED observado e registrado antes do fix; GREEN depois; specs focadas e
      `node scripts/gate.sh` → `GATE: PASS`; diff restrito aos owner paths; commit local na branch
      com caminhos explícitos; reviewer read-only separado em PASS item a item.

## Resultado medido

- Branch/worktree: `fix/dot-episode-and-season-owner` em
  `/home/ravi/projects/.worktrees/AniDeck-dot-episode-season`; `media-stack` não tocado (spec 47).
- RED (9 arquivos de produção revertidos temporariamente para o HEAD e restaurados via patch):
  - API (`vitest run` nas 9 specs focadas): 8 arquivos falharam / 1 passou; 35 testes falharam /
    160 passaram (195). Falhas: `pack-coverage` (cobertura e índices do pack `.001..039`),
    `own-season-grab` (casos 2 e 3), `grab.service` (`series.seasonIndex=2` virou `1`),
    `scoring.preview` (`.NNN.` em `fileNamesEpisode`/`packFileForEpisode`), `airing.grab`,
    `download-all.service`, `torrent-swap.service` e `watch.service` (season explícita ausente).
  - Indexers (`vitest run test/file-coverage.spec.ts`): 1 arquivo / 2 testes falharam, 16
    passaram (18): `episodesFromFileNames` devolveu `[]` em vez de `[1,99]` e
    `withFileCoverage` não herdou o marcador (esperado `[1,5,11]`).
  - Web (`vitest run src/tv/failure/tvFailureReason.test.ts
    src/tv/failure-modal/TvFailureDialog.test.tsx`): 2 arquivos / 3 testes falharam, 6 passaram
    (9): copy caía no fallback `O servidor informou “pack_missing_episode:4”` (e ambíguo).
  - `library-scan.rules.spec.ts` (pin `.005.` do `episodeOfFile`) já passava antes, como previsto.
- GREEN focado após restaurar produção: API 9/9 arquivos e 195/195 testes; indexers 18/18; web
  9/9; `node --test scripts/fake-transmission-scenarios.test.mjs` 8/8.
- `node scripts/gate.sh` → `GATE: PASS` (8/10 steps green: lint, format:check, vendor:check,
  typecheck, quality, conformance, contracts, test; `player-contract` pulado com player fora do
  ar; `visual` pulado com `VISUAL` não definido). `QUALITY: PASS`; testes do gate: API 2289
  passaram + 1 skip (2290), web 1548/1548, indexers 832 passaram + 1 skip (833), domain 51/51,
  event-hub 39/39.
- Owner path adicional transparente: `apps/api/test/queue/grab/grab.spec.ts` afirmava a
  precedência antiga `parsed.season`; atualizado para season da série (`1`) + override do body
  (`3`), sem remover ou afrouxar asserções.
- Front: skill `web-design-guidelines` carregada; mudança somente de copy em
  `tvFailureReason.ts` (sem layout, CSS ou componente novo).

- Reviewer read-only separado: PASS item a item (matcher `.NNN.`, cobertura/seleção, dono único da
  temporada e callers, copy do TV, fake preset/own-season, owner paths/ban-list, RED/GREEN e gate).
  Medição própria do reviewer: API 10 arquivos/204 testes, indexers 18/18, web 9/9, fake scenarios
  8/8, `NX_SKIP_NX_CACHE=true node scripts/gate.sh` → `GATE: PASS` (8/10 steps; API 2289+1 skip,
  web 1548/1548, indexers 832+1 skip, domain 51/51, event-hub 39/39). Waiver de screenshot
  declarado por mudança somente de copy no front.
