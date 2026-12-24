Leia /home/ravi/AGENTS-DEVELOPMENT.md inteiro antes de comecar.

# 63 — Own-season rescue + walk continues past a silent page (DBZ 1145 fix)

## Goal

Dois defeitos genéricos impedem o release `1145` do DBZ (Multi-Audio com legenda inglesa provada
pela página) de ser visto e selecionado:

1. **Gate de temporada:** a série Dragon Ball Z tem `season_index = 2` (posição na franquia
   AniList), enquanto o release se rotula `S01 (001-039)`. `isForeignSeason` rejeita com
   `season_mismatch` e o release some da lista de aprovados. Regra genérica nova: um release que
   nomeia uma temporada positiva **menor** que a da série e cujo título casa com um alias da série
   é a numeração própria da série (não outra cour): aceito, com o peso `seasonMatch` (+3) e motivo
   `season:own` no lugar de `season_mismatch`/`seasonMismatch` (−10). Vale só para
   `parsed.season < context.season` (estritamente menor), temporadas positivas inteiras e
   `titleMatchScore(raw.title, profile.aliases).score > 0`.
2. **Caminhada:** resgatado, o `1145` fica em 45 (subs `unknown` no título) contra 53 do `1147`
   (dublado, também `unknown`). A caminhada lê a página do `1147` ("English dub only, no subtitles",
   sem classe de legenda), o preço não muda e o antigo stop `unchanged` encerra a caminhada — a
   página do `1145`, que prova legenda inglesa (+6 `subsEng` + 2 `categoryEnglish` = 53), nunca é
   lida. Regra nova: página que não move o preço é zero de ganho para aquela linha; a caminhada
   continua para o próximo candidato não examinado enquanto o teto permitir
   (`next.score + maxPossibleGain > leader.score`). Para em `ceiling` quando o próximo não alcança o
   líder, em `budget` no teto de páginas e em `exhausted` quando todos foram examinados.
   `'unchanged'` sai de `SecondLevelStop`.

## Medido em produção (2026-12-24, DB `/opt/stacks/anime2/anime-data/sqld/dbs/default/data`)

- Série 9 `Dragon Ball Z`: `season_index=2`, `episodes_total=291`, aliases incluem `Dragon Ball Z`,
  `DBZ`, `Dragonball Z`.
- Release `1145` `[iKaos] [SoM] Dragon Ball Z - S01 (001-039) v4 - [LEVEL SETS] Multi-Audio [Broadcast JPN+ENG+Ocean Dubs][1080p][x264][8bit]`, seeders 22, categoria
  `Anime - English-translated`, guid `https://nyaa.si/view/1478354`: hoje `rejected` com
  `season_mismatch`, score 32; página em cache (parser v4, 39 arquivos) responde
  `{subs:'eng', reasons:['page_subs:en']}`.
- Release `1147` `[King Cold] Dragon Ball Z 1-291 English Dub 1080p Bluray x265`, seeders 11,
  categoria `Anime - English-translated`, guid `https://nyaa.si/view/2186298`: hoje `accepted`,
  score 53; página diz "English dub only, no subtitles", sem classe de legenda (`subs:unknown`).
- Simulado com o perfil padrão (`seasonMatch=3`, `seasonMismatch=-10`, `subsEng=6`,
  `categoryEnglish=2`, seeder 10–49 = 12) e contexto `{season:2, episode:4, episodesTotal:291}`:
  - `1145` hoje: 32, `rejected` `season_mismatch`.
  - `1145` com resgate own-season (sem página): **45**, `accepted`, motivo `season:own`.
  - `1145` com página + resgate: **53**, `accepted`, `subs:eng`, `category:english`,
    `page_subs:en`.
  - `1147`: **53**, `accepted`, `subs:unknown`.
  - Desempate: ambos com `HEALTH_ORDER_BONUS=32` (seeders ≥ 10) → 85; seeders 22 > 11 → `1145`
    primeiro.
- Varredura da regra nas 57 linhas de produção com `parsed.season < series.season_index`: resgata
  `1145`/`1165` (DBZ) e 10 linhas S01 da série 1 Tokyo Revengers (`season_index=4`); mantém
  rejeitadas as 40 linhas S02 da série 2 Kusuriya (`season_index=3`, aliases não casam) e todo o
  resto (Dragon Ball/Super/outros, DBZ S3+).

## Requirements

### 1. Resgate own-season (`packages/indexers/src/score/context.ts`)

- Função exportada (nome a critério, ex.: `isOwnSeason`) ou lógica equivalente dentro de
  `scoreWithContext`: `true` somente quando `context.season` e `parsed.season` são inteiros
  positivos, `parsed.season < context.season`, e `titleMatchScore(raw.title, profile.aliases).score
  > 0`. Sem aliases (lista vazia) não há resgate.
- Em `scoreWithContext`, antes do gate `isForeignSeason`: se own-season, pontuar com a temporada
  efetiva `parsed.season` (ou mecanismo equivalente) para que o peso `seasonMatch` do perfil (+3
  default) seja aplicado em vez de `seasonMismatch` (−10), e trocar o motivo `season:match` por
  `season:own` no mesmo índice (ordem de motivos estável). A linha não é rejeitada pelo gate de
  temporada; o veredito segue a tabela aditiva (ex.: `episodes: []` com `episode` no contexto vira
  `unsure` `episode_missing`, não `accepted`).
- Preservados exatamente:
  - `parsed.season === context.season` → `season:match` +3 (inalterado);
  - `parsed.season > context.season` → gate `season_mismatch` continua, exceto o resgate de
    continuidade T18.3 (`continuesSeason`), que mantém o −10 e troca o motivo por `season:absolute`
    (Frieren S02E05, SAO S02E12, Kusuriya S02 continuam rejeitados; Inuyasha S2 `[28..54]` com
    total 167 continua resgatado por continuidade com `season:absolute` e −10);
  - `parsed.season < context.season` sem casamento de alias → continua `season_mismatch`;
  - `parsed.season === null` → intocado; sem `context.season` → intocado.
- Atualizar o comentário de contrato em `packages/indexers/src/score.ts` (regra 7) e
  `docs/contracts.md` (linha da rota `/series/:id/releases` e seção de scoring/walk).

### 2. Caminhada continua após página silenciosa (`apps/api/src/scoring/second-level.walk.ts`)

- Remover o break/stop `unchanged`: quando `updated.scored.score === next.scored.score`, a linha
  examinada apenas não ganhou nada; o loop continua para o próximo candidato não examinado.
- O teto existente (`ceilingBlocks`: líder `accepted` e
  `next.score + maxPossibleGain(next, evidence) <= leader.score`) continua decidindo antes de cada
  leitura; página `null`/erro continua sendo "sem evidência" e não interrompe; `budget` continua
  limite rígido (20 refresh / 10 preview; nenhum novo budget).
- `'unchanged'` sai de `SecondLevelStop` em `second-level.types.ts` e dos textos de contrato em
  `docs/contracts.md`, `second-level.walk.ts` e `scoring.preview.pages.ts`.
- `sweepMultiPages` não é alterado e continua com seus testes próprios.
- Em `apps/api/src/scoring/second-level.evidence.ts`, o branch de fallback de `applyPageEvidence`
  (linha `unknown` → classe nomeada pela página) deve decidir pelo subs do **título** (parse sem
  página), nunca por `row.parsed.subs`, para continuar idempotente na dupla aplicação da mesma
  página e anexar `pageVerdict.reasons` (`page_subs:en`); teste de dupla aplicação em linha
  `unknown` (perfil default e perfil com critério `description`) deve provar score e motivos
  estáveis, com `page_subs:` uma única vez.

### 3. Testes (RED antes do fix, PASS depois, commitados juntos)

- `packages/indexers/test/score.spec.ts`:
  - DBZ `1145` (título exato acima, seeders 22, categoria English, aliases `['Dragon Ball Z']`,
    contexto `{season:2, episode:4, episodesTotal:291}`): `accepted`, `rejectedReason` nulo, score
    **45** com o perfil default, `reasons` contém `season:own`, não contém `season_mismatch` nem
    `season:match`; asserção negativa: o mesmo título com contexto `{season:2, episode:4}` mas
    perfil sem alias (ou título `[Group] Dragon Ball Super - S01 ...`) continua rejeitado
    `season_mismatch` e sem `season:own`.
  - Tokyo Revengers-shaped: série `season_index=4`, `S01E01` com alias casando → `accepted`,
    `season:own`.
  - Kusuriya-shaped: série `season_index=3`, `Kusuriya no Hitorigoto S02...` com aliases
    `['Kusuriya no Hitorigoto 3rd Season', 'The Apothecary Diaries Season 3']` → não `accepted`,
    sem `season:own`.
  - Temporada maior continua rejeitada: Frieren `S02E05` (contexto season 1, total 28) e
    `Sword Art Online S02E12` (contexto season 1) → `rejected` `season_mismatch`, sem `season:own`.
  - Regressão T18.3 preservada: Inuyasha `S2 (028-054)` contexto `{season:1, episodesTotal:167}`
    continua `season:absolute`, score −10 (testes existentes devem ficar verdes sem reescrita).
  - Temporada igual continua `season:match` +3.
- `apps/api/src/scoring/second-level.spec.ts`:
  - Caso DBZ completo: `1147` (título/seeders/guid/categoria acima, página
    `English dub only, no subtitles.`) e `1145` (título acima, seeders 22, página com
    `Subtitles: English`), evidência `{season:2, episode:4, episodesTotal:291}` com aliases
    `['Dragon Ball Z']`. Asserções: antes da caminhada `1145` é `accepted` score 45; após a
    caminhada `rows[0]` é `1145` com score **53**, `parsed.subs === 'eng'`, `reasons` contêm
    `season:own`, `subs:eng`, `category:english`, `page_subs:en`; `rows[1]` é `1147` com score 53 e
    `subs:unknown` (sem `page_subs:`); `walked`/`asked` = `[1147, 1145]`; `pageReads === 2`;
    `stoppedBy === 'exhausted'`; `1147` não é reescrito com legenda.
  - Atualizar deliberadamente o teste existente "settles an unknown title from the page and never
    punishes it for a silent page": página `Subtitles: French` não muda o preço; a caminhada agora
    segue para o próximo candidato (`asked` = `['a','b']`, `stoppedBy: 'exhausted'`, `b` sem
    evidência e com score intacto) em vez de parar em `unchanged`.
  - Novo negativo: página silenciosa do líder seguida de candidato que **não** alcança o líder pelo
    teto → `stoppedBy: 'ceiling'`, leitor chamado só no líder.
  - Testes existentes de teto, budget, página falha e `sweepMultiPages` continuam verdes (ajustar
    apenas o que afirmava o stop `unchanged`).
- Integração API (em `apps/api/src/scoring/scoring.preview.spec.ts` ou spec de preview equivalente):
  duas linhas armazenadas no formato `1145`/`1147`, contexto da série 9 (`season:2, episode:4,
  episodesTotal:291`, aliases `['Dragon Ball Z']`), serviço de páginas roteirizado: `readPreviewPages`
  + `buildPreview` → `rows[0].id` é o `1145` com score 53 e motivos `season:own`/`subs:eng`/
  `category:english`/`page_subs:en`; `rows[1]` é o `1147` com score 53; duas páginas lidas; e um
  release de temporada maior (ex.: `S02`) continua rejeitado e sua página nunca é pedida.

### 4. Docs

- `docs/contracts.md`: descrever o resgate own-season (linha de `/releases` e seção de scoring) e o
  novo stop da caminhada (sem `'unchanged'`; página silenciosa continua; teto/budget/exhausted).
- Comentários de `score.ts`, `score/context.ts`, `second-level.walk.ts`, `second-level.types.ts`,
  `scoring.preview.pages.ts`, `second-level.evidence.ts` coerentes com a regra nova; manter os
  docblocks de contrato de `score/context.ts` (entrada única `scoreWithContext`, ausência de
  inferência em `continuesSeason`, explicação da troca de motivo em ordem estável), apenas
  estendendo-os para o resgate own-season.

## Owner paths

- `packages/indexers/src/score/context.ts`
- `packages/indexers/src/score/tally.ts` (somente se necessário para o resgate; sem novo peso)
- `packages/indexers/src/score.ts` (comentário de contrato e exports)
- `packages/indexers/test/score.spec.ts`
- `apps/api/src/scoring/second-level.walk.ts`
- `apps/api/src/scoring/second-level.types.ts`
- `apps/api/src/scoring/second-level.evidence.ts` (somente o gate do fallback em `applyPageEvidence`: derivar o fallback do título, sem a página, para manter idempotência e anexar `page_subs:en`; comentário coerente)
- `apps/api/src/scoring/second-level.spec.ts`
- `apps/api/src/scoring/scoring.preview.pages.ts` (comentário; sem mudar budget)
- `apps/api/src/scoring/scoring.preview.spec.ts` (ou spec de preview equivalente)
- `docs/contracts.md`
- `TODO.md`, `spec/63-own-season-rescue-and-walk.md`

## Ban-list

- Proibido hardcode de DBZ, título, guid ou série específica na regra.
- Proibido mudar pesos default, value sets, `DEFAULT_SCORING_WEIGHTS`, `HEALTH_ORDER_BONUS`,
  `PREVIEW_DESCRIPTION_FETCHES`, `DESCRIPTION_FETCH_LIMIT` ou criar critério/peso novo.
- Proibido afrouxar `continuesSeason`/T18.3 ou o gate de temporada para `parsed.season > context.season`.
- Proibido mexer em `sweepMultiPages` ou reintroduzir sweep na caminhada.
- Proibido alterar `apps/web/**`, `infra/**`, `media-stack`, banco de produção, compose, imagens ou deploy.
- Proibido apagar/afrouxar testes existentes; só a atualização deliberada do stop `unchanged` é permitida, nomeada no commit.
- Proibido push, merge, deploy ou commit em `main`; commits locais apenas com caminhos explícitos.
- Proibido declarar `GATE: PASS` sem executar `node scripts/gate.sh`; proibido declarar fix sem teste que falha antes e passa depois.

## Critérios de aceite

- [ ] Testes RED escritos e executados antes do fix (falham pelos motivos certos), depois verdes.
- [ ] Own-season resgata `1145` (45 sem página, 53 com página) e Tokyo Revengers S01; mantém
      rejeitados Kusuriya S02, Frieren S02, SAO S02, títulos sem alias e temporada maior; T18.3
      (`season:absolute`, −10) intacto.
- [ ] Caminhada lê a página do `1145` mesmo após a página silenciosa do `1147`; `1145` vira líder
      (53 vs 53, seeders 22 > 11); `'unchanged'` não existe mais em `SecondLevelStop`.
- [ ] Teto, budget, página falha e `sweepMultiPages` preservados.
- [ ] `docs/contracts.md` e comentários atualizados; nenhum arquivo fora dos owner paths tocado.
- [ ] `node scripts/gate.sh` imprime `GATE: PASS`; commit local na branch
      `fix/own-season-rescue-and-walk` com caminhos explícitos.
