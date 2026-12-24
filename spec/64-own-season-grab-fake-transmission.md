Leia /home/ravi/AGENTS-DEVELOPMENT.md inteiro antes de comecar.

# 64 — Regressão ponta a ponta do DBZ 1145 (own-season + caminhada + seleção/grab) com fake Transmission

## Goal

A correção do DBZ `1145` (spec 63) já está na `main` (commits `903347a6`, `5ac91c70`, merge
`c68379e8`) e em produção (`1.15.0`), mas a suíte atual só cobre as peças isoladas: scorer
(`packages/indexers/test/score.spec.ts`), caminhada (`second-level.spec.ts`) e preview
(`scoring.preview.spec.ts`). Falta um teste de integração que prove o fluxo real desejado:

1. refresh busca `1145` e `1147` (e um candidato de temporada estrangeira `1148`), a caminhada lê a
   página silenciosa do `1147`, **continua** e lê a página do `1145` (`Subtitles: English`), e o
   `1145` fica à frente (`53` vs `53`, seeders `22` > `11`), com `season:own`/`page_subs:en`;
2. `POST /api/v1/series/:id/download-all` **seleciona e graba o `1145`**, nunca o `1147`, com a fila
   e os eventos (`download.queued`, `episode.grabbed`) carregando o hash do `1145` e os episódios
   cobertos pelo pack (`1..39`);
3. o fake Transmission server (`tests/fake-transmission/`) recebe o `torrent-add` simulado do
   executor com o magnet publicado, serve os arquivos do torrent `1145` em
   `GET/POST /api/v1/queue/:id/files`, aceita a seleção do arquivo do episódio 4 e mantém o torrent
   vizinho `1147` byte-a-byte intacto.

O fix já existe: esta task é TDD de **regressão**. O teste novo deve ser escrito primeiro e
**observado falhando** contra o snapshot de produção pré-fix (falhas pelos motivos certos), depois
ficar verde no código atual. **Nenhuma mudança de produção é esperada no diff final.**

## Requirements

### 1. Harness de teste da API (`apps/api/test/queue/helpers.ts`)

- Adicionar em `QueueTestOptions` uma opção opcional
  `descriptionFetcher?: ReleaseDescriptionFetcher` (importar o tipo e o token
  `RELEASE_DESCRIPTION_FETCHER` de `../../src/releases/release-descriptions.service.js`).
- Quando `descriptionFetcher` for informado, fazer
  `testing.overrideProvider(RELEASE_DESCRIPTION_FETCHER).useValue(options.descriptionFetcher)`
  antes do `compile()`. Sem a opção, o comportamento atual permanece idêntico.
- Mudança restrita a código de teste; não alterar `src/`.

### 2. Preset novo no fake Transmission (`tests/fake-transmission/scenario.mjs`)

- Adicionar em `RAW_PRESETS` o preset `own-season-pack-vs-batch` com dois torrents:
  - **pack** (o `1145`): `infoHash: seededInfoHash('own-season-pack-vs-batch-pack')`, nome
    `[iKaos] [SoM] Dragon Ball Z - S01 (001-039) v4 - [LEVEL SETS] Multi-Audio`, `present: false`
    (só aparece após `torrent-add`), `peersConnected: 22`, 39 arquivos de vídeo
    `S01E01..S01E39` (usar `episodeFileName`, pasta própria do pack; o índice `3` é o `S01E04`).
  - **batch** (o `1147`, vizinho): `infoHash: seededInfoHash('own-season-pack-vs-batch-batch')`,
    nome `[King Cold] Dragon Ball Z 1-291 English Dub 1080p Bluray x265`, `present: true`,
    `peersConnected: 11`, 291 arquivos `S01E01..S01E291` (usar `episodeFileName`, pasta própria).
- Atualizar `tests/fake-transmission/README.md` (tabela de presets) com uma linha para o preset.
- Opcional: adicionar em `scripts/fake-transmission-scenarios.test.mjs` uma asserção focada do
  preset novo (2 torrents; pack com 39 arquivos e `S01E04` no índice 3; batch com 291 arquivos;
  pack começa ausente e batch presente). O loop existente de normalização já cobre o preset.

### 3. Nova spec de integração (`apps/api/test/queue/own-season-grab.spec.ts`)

Usar o harness real: `createQueueTestApp` com `TRANSMISSION_URL` apontando para o fake server CLI
(`startFakeTransmissionServer({ scenario: 'own-season-pack-vs-batch' })`), `searchPort` fake
retornando as releases cruas, `descriptionFetcher` spy roteirizado e **sem** stub de
`TransmissionPort` (o `TransmissionClient` real deve falar TCP com o fake). Limpar tudo em
`afterEach` (`app.close()`, `server.stop()`, `vi.unstubAllEnvs()`, `vi.restoreAllMocks()`), como em
`fake-transmission.http.spec.ts`. Fazer `vi.stubEnv('TRANSMISSION_USER', '')` e
`vi.stubEnv('TRANSMISSION_PASS', '')` no `beforeEach`.

Fixtures (formato de produção da spec 63):

- **Série**: `db.series.create({ anilistId: <único>, titleRomaji: 'Dragon Ball Z',
  synonyms: ['DBZ', 'Dragonball Z'], format: 'TV', seasonIndex: 2, episodesTotal: 291,
  monitored: true, rootFolder: '/library/Dragon Ball Z' })`.
- **Episódios persistidos**: 291 linhas de temporada `2` (`number` 1..291, `monitored: true`),
  com `has_file = 1` nos episódios `40..291` (via `db.episodes.createMany` + update/knex ou
  `setHasFile`), deixando `1..39` sem arquivo. Isso mantém a forma de produção (291 episódios) e
  garante que o `download-all` só tenha episódios `1..39` faltando — exatamente a cobertura do
  `1145`, então o `1147` não deve ser gravado para nenhum episódio.
- **Releases cruas** (`ReleaseSearchPort` retorna
  `[{ indexer: 'nyaa', releases: [...], error: null }]`; registrar as chamadas de `search`):
  - `1145`: guid `https://nyaa.si/view/1478354`, título
    `[iKaos] [SoM] Dragon Ball Z - S01 (001-039) v4 - [LEVEL SETS] Multi-Audio [Broadcast JPN+ENG+Ocean Dubs][1080p][x264][8bit]`,
    categoria `Anime - English-translated`, seeders `22`, `infoHash` = hash do pack do preset,
    `size` > 0, `leechers: null`, `torrentUrl: null`, `trusted: false`, `link` = guid,
    `publishedAt` fixa, `raw: {}`.
  - `1147`: guid `https://nyaa.si/view/2186298`, título
    `[King Cold] Dragon Ball Z 1-291 English Dub 1080p Bluray x265`, categoria
    `Anime - English-translated`, seeders `11`, `infoHash` = hash do batch do preset, demais campos
    iguais.
  - `1148`: guid `https://nyaa.si/view/9999003`, título
    `[Group] Dragon Ball Z S03E04 [1080p][x264]`, categoria `Anime - English-translated`,
    seeders `30`, `infoHash` = hash qualquer (não existe no fake), demais campos iguais. Deve ser
    rejeitado por `season_mismatch` e sua página **nunca** pode ser pedida.
- **Páginas** (`descriptionFetcher` registra as URLs pedidas e devolve `ReleaseDescription`
  `{ url, text, files: [] }`):
  - `1147`: `'English dub only, no subtitles.'` (página silenciosa, sem classe de legenda);
  - `1145`: `'Subtitles: English'`;
  - `1148`: `'Subtitles: English'` (se pedida, o teste deve falhar);
  - qualquer outra URL: lançar erro (`throw new Error(...)`) para que um fetch inesperado falhe alto.
- **Fake Transmission**: estado inicial tem só o torrent batch (`1147`, presente), zero chamadas
  RPC (`calls` vazio), e o pack (`1145`) ausente até o `torrent-add` simulado do executor.
- Helper local `snapshot(torrent)` (como em `fake-transmission.safety.spec.ts`) para comparar o
  vizinho `1147` byte-a-byte antes/depois; helper para pegar `torrent` por hash no snapshot.

#### Caso 1 — refresh + caminhada (HTTP)

1. **ANTES**: `GET /api/v1/series/:id/releases` (sem refresh) responde `200 []`; nenhuma linha em
   `db.releases.listBySeries`; `publisher.calls` vazio; `descriptionFetcher` não chamado; fake com
   zero `calls` e só o torrent batch presente. Asserções positivas e negativas nesses pontos.
2. **AÇÃO**: `GET /api/v1/series/:id/releases?refresh=true&episode=4` responde `200`.
3. **DEPOIS**:
   - corpo ordenado: `[1145, 1147, 1148]`;
   - `1145`: `verdict: 'accepted'`, `rejectedReason: null`, `score: 53`, `parsed.subs: 'eng'`,
     `reasons` contém `season:own`, `subs:eng`, `category:english`, `page_subs:en`; **não** contém
     `season_mismatch` nem `season:match`;
   - `1147`: `verdict: 'accepted'`, `score: 53`, `parsed.subs: 'unknown'`, `reasons` **não** contém
     nenhum `page_subs:*`;
   - `1148`: `verdict: 'rejected'`, `rejectedReason: 'season_mismatch'`, `reasons` **não** contém
     `season:own`;
   - `descriptionFetcher` pediu exatamente `[GUID_1147, GUID_1145]`, nessa ordem (prova que a
     caminhada leu a página silenciosa do `1147` e **continuou** para o `1145`; a página do `1148`
     nunca foi pedida);
   - linhas persistidas em `db.releases.listBySeries(series.id)` refletem o mesmo (1145 accepted 53
     com `season:own`/`page_subs:en`; 1147 accepted 53; 1148 rejected `season_mismatch`);
   - `search` foi chamado uma vez com aliases contendo `'Dragon Ball Z'` e `season: 2`, `episode: 4`;
   - fake Transmission continua intocado (`calls` vazio, torrents iguais ao snapshot inicial) e
     `publisher.calls` continua vazio (refresh não graba nem toca o cliente).

#### Caso 2 — download-all + grab + fake Transmission (fluxo completo)

1. **ANTES**: mesmo estado inicial vazio (DB releases vazio, fila vazia, `publisher.calls` vazio,
   fake com zero chamadas e só o batch presente).
2. **DURANTE**: `GET /api/v1/series/:id/releases?refresh=true&episode=4` → `1145` primeiro
   (`accepted`, 53), `1147` segundo (53); `descriptionFetcher` pediu `[GUID_1147, GUID_1145]`;
   fila ainda vazia; `publisher.calls` ainda vazio; fake ainda sem chamadas e só com o batch.
3. **AÇÃO**: `POST /api/v1/series/:id/download-all` responde `200` com
   `{ seriesId, queued: 39, skipped: 252, episodes: [1..39], failed: [] }`.
4. **DEPOIS**:
   - `descriptionFetcher` continua com exatamente `[GUID_1147, GUID_1145]` (o segundo refresh lê
     do cache; nenhuma página nova e nunca a do `1148`);
   - `db.queue.list({})` tem exatamente 1 linha: `state: 'published'`, `releaseId` = id da release
     `1145`, `infoHash` = hash do pack, `episodes` = `[1..39]`; **nenhuma** linha com o hash do
     batch; `season` = `1` (temporada parseada do release, comportamento atual);
   - `publisher.calls` tem os tópicos `['download.queued', 'episode.grabbed']` (nessa ordem):
     - `download.queued`: `info_hash` = hash do pack, `magnet` contém o hash do pack, `episodes` =
       `[1..39]`, `narrow_to_episodes: false`, `season_agnostic` ausente, `download_id` = id da
       linha da fila, `idempotencyKey` = id da linha; nenhum evento/payload contém o hash do batch;
     - `episode.grabbed`: `event: 'Grab'`, `series_id` = série criada, `episodes` = `[1..39]`,
       `download_id` = id da linha; nenhum evento contém o hash do batch;
   - fake Transmission ainda com zero `calls` após o grab da API (o executor é o dono do
     `torrent-add`); torrents ainda só o batch.
5. **Simular o executor (add + seleção)**:
   - pegar o `magnet` de `download.queued` e chamar
     `fake.client.rpc('torrent-add', { filename: magnet, paused: true })`; resposta
     `result: 'success'` com `torrent-added` do hash do pack (não `torrent-duplicate`);
   - estado do fake agora tem os dois hashes; pack com 39 arquivos e o arquivo de índice 3 contendo
     `S01E04`; snapshot do batch (`1147`) inalterado;
   - `GET /api/v1/queue/${item.id}/files` → `200`, 39 arquivos do pack (primeiro `S01E01`, índice 3
     `S01E04`, `wanted: true`); **não** retorna os 291 arquivos do batch; no log de RPC do fake há
     `torrent-get` com `ids: [packHash]` e nenhum com o hash do batch;
   - `POST /api/v1/queue/${item.id}/files` com `{ wanted: [3] }` → `202`
     `{ downloadId: item.id, files: [3] }`; novo evento `download.files-selected` com payload
     `{ download_id: item.id, info_hash: packHash, files: [3] }` e
     `idempotencyKey: '${item.id}:files:3'`; nenhum evento contém o hash do batch;
   - simular o executor aplicando a seleção: `new TransmissionClient(loadConfig({
     TRANSMISSION_URL: fake.url })).selectFiles(packHash, [3])`; no estado final do fake o pack tem
     `fileStats` com `wanted: true` apenas no índice 3 (e `false` nos outros 38); o snapshot do
     batch continua byte-a-byte igual ao inicial; **nenhum** argumento de chamada RPC do fake
     menciona o hash do batch; nenhuma chamada `torrent-remove`.

#### Caso 3 — segundo `download-all` é idempotente

- Repetir o setup do caso 2 (refresh + `POST /download-all` + simular `torrent-add` do pack).
- Chamar `POST /api/v1/series/:id/download-all` de novo: resposta `200`
  `{ seriesId, queued: 0, skipped: 291, episodes: [], failed: [] }` (episódios `1..39` já em voo,
  `40..291` com arquivo).
- **Depois**: continua exatamente 1 linha na fila (mesmo id/hash/episódios); `publisher.calls` não
  cresce; `descriptionFetcher` continua exatamente `[GUID_1147, GUID_1145]`; fake Transmission sem
  chamadas novas e com o mesmo snapshot (batch intocado, pack com os mesmos arquivos).

### 4. Prova RED/GREEN (obrigatória)

- O diff final **não pode** conter alteração de produção (`packages/indexers/src/**`,
  `apps/api/src/**`). O fix já está na `main`.
- Para provar RED sem sujar o diff: depois de escrever a spec (e antes de commitar), rodar a spec
  contra o snapshot pré-fix das fontes de produção. Reverter temporariamente no worktree os
  arquivos tocados pelo fix da spec 63 para o commit pai do merge (`c38e9f75`), por exemplo
  `git checkout c38e9f75 -- packages/indexers/src/score/context.ts packages/indexers/src/score.ts apps/api/src/scoring/second-level.walk.ts apps/api/src/scoring/second-level.types.ts apps/api/src/scoring/second-level.evidence.ts apps/api/src/scoring/scoring.preview.pages.ts`,
  e rodar `cd apps/api && pnpm -s exec vitest run test/queue/own-season-grab.spec.ts`.
- O resultado RED deve falhar pelos motivos certos (ex.: `1145` `rejected`/`season_mismatch`,
  caminhada sem pedir a página do `1145`, `download-all` gravando o hash do batch/`1147` em vez do
  pack/`1145`). Registrar a saída medida (nomes dos testes que falharam e asserções).
- Restaurar as fontes com `git checkout HEAD -- <arquivos>` (ou `git restore --source=HEAD -- ...`),
  confirmar que `git status` não mostra fonte de produção alterada, e rodar de novo a spec focada
  → **PASS**.
- Rodar também as specs existentes do fake Transmission e da spec 63
  (`apps/api/test/queue/fake-transmission.http.spec.ts`,
  `apps/api/test/queue/fake-transmission.safety.spec.ts`,
  `apps/api/src/scoring/second-level.spec.ts`,
  `apps/api/src/scoring/scoring.preview.spec.ts`,
  `packages/indexers/test/score.spec.ts`) e depois `node scripts/gate.sh` → `GATE: PASS`.

## Owner paths

- `spec/64-own-season-grab-fake-transmission.md` (este arquivo)
- `TODO.md`
- `apps/api/test/queue/helpers.ts`
- `apps/api/test/queue/own-season-grab.spec.ts` (novo)
- `tests/fake-transmission/scenario.mjs` (preset `own-season-pack-vs-batch`)
- `tests/fake-transmission/README.md` (linha do preset na tabela)
- `scripts/fake-transmission-scenarios.test.mjs` (opcional: asserção focada do preset novo)

## Ban-list

- Proibido alterar qualquer arquivo de produção (`packages/indexers/src/**`, `apps/api/src/**`,
  `apps/web/**`, `infra/**`). Se o teste novo revelar um defeito real no código atual, parar e
  reportar com a evidência em vez de mexer na regra.
- Proibido hardcode de DBZ, episódio, guid, temporada ou título na regra de produção; os fixtures
  DBZ ficam restritos à spec de teste e ao preset do fake (como na spec 63).
- Proibido mudar pesos default, value sets, `HEALTH_ORDER_BONUS`, budgets, critérios ou regras de
  scoring.
- Proibido deletar, afrouxar ou marcar `.skip`/`.only` em testes existentes.
- Proibido tocar `media-stack`, compose, imagens, banco de produção, deploy ou pipeline.
- Proibido `git add -A`; commits locais apenas com caminhos explícitos; proibido commitar na
  `main`, push, merge ou deploy.
- Proibido declarar `GATE: PASS` sem executar `node scripts/gate.sh` e sem registrar a saída real.
- Proibido declarar RED sem registrar a falha observada antes do fix.

## Critérios de aceite

- [x] Harness `createQueueTestApp` aceita `descriptionFetcher` opcional e a spec usa o fetcher spy
      (sem rede), o `TransmissionClient` real e o fake server CLI via `TRANSMISSION_URL` (sem stub
      de `TransmissionPort`).
- [x] Preset `own-season-pack-vs-batch` criado no fake, normalizado pelo contrato existente,
      documentado no README do fake.
- [x] Caso 1 passa: `1145` accepted 53 com `season:own`/`subs:eng`/`category:english`/`page_subs:en`
      e `parsed.subs: 'eng'`; `1147` accepted 53 `subs: unknown` sem `page_subs:*`; `1148` rejected
      `season_mismatch`; páginas pedidas exatamente `[GUID_1147, GUID_1145]`; fake e publisher
      intactos no refresh; estado antes/durante/depois com asserções positivas e negativas.
- [x] Caso 2 passa: `download-all` responde `queued: 39`, `skipped: 252`, `episodes: [1..39]`,
      `failed: []`; 1 linha de fila para o `1145` (hash do pack, episódios `1..39`); eventos
      `download.queued`/`episode.grabbed` com hash do pack e nenhum com hash do batch; fake intocado
      pela API; `torrent-add` com o magnet publicado adiciona o pack (39 arquivos, `S01E04` no
      índice 3); `GET /files` devolve os 39 arquivos do pack; `POST /files [3]` publica
      `download.files-selected` com hash do pack, `files: [3]` e chave `${item.id}:files:3`;
      `selectFiles(packHash, [3])` deixa só o índice 3 `wanted` no pack e mantém o snapshot do batch
      byte-a-byte igual, sem RPC mencionando o hash do batch.
- [x] Caso 3 passa: segundo `download-all` responde `queued: 0`, `skipped: 291`, `episodes: []`,
      `failed: []`; fila com 1 linha, publisher e fetcher sem crescimento, fake com o mesmo snapshot.
- [x] RED observado e registrado contra `c38e9f75` com falhas pelos motivos certos; GREEN observado
      no código atual; specs focadas/existentes verdes; `node scripts/gate.sh` imprime
      `GATE: PASS`.
- [x] Diff final contém apenas os owner paths; nenhuma fonte de produção alterada; commit local na
      branch `test/own-season-grab-fake` com caminhos explícitos.

## Resultado medido

- **RED (c38e9f75)**: revertidos temporariamente `packages/indexers/src/score/context.ts`,
  `packages/indexers/src/score.ts`, `apps/api/src/scoring/second-level.walk.ts`,
  `apps/api/src/scoring/second-level.types.ts`, `apps/api/src/scoring/second-level.evidence.ts`,
  `apps/api/src/scoring/scoring.preview.pages.ts` com `git checkout c38e9f75 -- <6 arquivos>` e
  rodado `cd apps/api && pnpm -s exec vitest run test/queue/own-season-grab.spec.ts`:
  `Test Files 1 failed (1) / Tests 3 failed (3)`.
  - Caso 1 e Caso 2: ordem do corpo recebida `[1147, 1148, 1145]` em vez de `[1145, 1147, 1148]`
    (o `1145` não foi lido na caminhada e caiu atrás).
  - Caso 3: `item.infoHash` recebeu o hash do batch (`861fc9d7…`) em vez do hash do pack (`40be6357…`),
    provando que o `download-all` gravou o `1147` no lugar do `1145`.
- **Restauração**: `git checkout HEAD -- <6 arquivos>`; `git status --short` sem nenhuma fonte de
  produção alterada (somente owner paths: `TODO.md`, `helpers.ts`, `scenario.mjs`, README do fake,
  script de cenários, spec nova e esta spec).
- **GREEN (código atual)**: `own-season-grab.spec.ts` → `Test Files 1 passed (1) / Tests 3 passed (3)`.
- **Specs existentes**: `fake-transmission.http.spec.ts`, `fake-transmission.safety.spec.ts`,
  `second-level.spec.ts`, `scoring.preview.spec.ts` → `Test Files 4 passed (4) / Tests 88 passed (88)`;
  `packages/indexers/test/score.spec.ts` → `Test Files 1 passed (1) / Tests 114 passed (114)`;
  `node --test scripts/fake-transmission-scenarios.test.mjs` → `7 passed (7)`.
- **Gate**: `node scripts/gate.sh` (após `prettier --write` nos 3 arquivos de teste) →
  `gate: 8/10 steps green (lint, format:check, vendor:check, typecheck, quality, conformance, contracts, test); player-contract skipped (player down); visual skipped (VISUAL is not 1)` /
  `GATE: PASS`.
