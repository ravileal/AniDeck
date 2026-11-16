# T42 — Busca: sugere enquanto digita, entende o texto todo e nunca adiciona sozinha

Branch: `feat/search-and-add`.

Três queixas, um mesmo fluxo: a busca é um passthrough de uma variável ao AniList, o resultado é um
grid sem sugestão, e o ato de "ver o anime" cria série em dois lugares.

## 1. "A busca deveria sugerir nomes enquanto digitamos"

Medido: o input vive no header da biblioteca (`LibraryPage.tsx:157-165`), o `termo` sobe para
`AnimeSearchPanel` (`:179-186`, montado só com termo não vazio), há debounce de 400 ms
(`AnimeSearchPanel.tsx:46`, `:224-248`) e `AbortController` (`:190-212`) → `searchAnime` →
`GET /api/v1/metadata/search?q=` (`api/client.ts:291-293`) → `MetadataController.search`
(`series/metadata.controller.ts:41-44`, limite fixo 10) → AniList
`Page(media(search:…, sort:[SEARCH_MATCH, POPULARITY_DESC]))` (`metadata/documents.ts:46-52`).

Não existe sugestão: nenhum combobox/listbox, nenhum `aria-autocomplete`, nenhuma navegação por
setas, Enter só refaz a busca (`AnimeSearchPanel.tsx:214-220`), nenhum mínimo de caracteres, e o
contrato da rota não tem `limit` (`docs/contracts.md:341`). O AniList tem fila de 700 ms entre
chamadas (`metadata/rate-limit.ts:11`), então sugestão por tecla precisa ser leve.

Regra: lista de sugestões (até 8) sob o input, alimentada por uma leitura leve (id, título romaji +
inglês, ano, formato, capa pequena) com mínimo de 2 caracteres, debounce curto, navegação por
setas/Enter e `aria-*` corretos; cache por prefixo no cliente e no api (chave normalizada já existe,
`metadata/cache.ts:127`). A rota ganha `limit` (default 10, teto 20) no contrato.

## 2. "A busca deveria considerar o texto completo"

Medido na API viva: `q="yagate kimi ni naru bloom into you"` → `[]`; `q="Shingeki no Kyojin Attack on
Titan"` → `[]`. Acertam `yagate`, `Kimi ni Naru`, `Bloom Into You`, `Tokyo Revengers (Sequel)` (sinônimo)
e `犬夜叉`. Ou seja: só casa trecho **contínuo** de **um** campo de **um** título.

Causa: `q` vira uma única variável `search` (`metadata/client.ts:151,158`; `documents.ts:49`), sem
tokenização e sem consulta local. O tracker guarda `series.synonyms` (`db/repositories/series.repository.ts:58`)
mas nenhum repositório faz `LIKE`/FTS sobre títulos; e as ferramentas prontas —
`normalizeTitle` (`packages/indexers/src/title-match.ts:78`) e `titleMatchScore` (`:483`) — só servem
importer/scoring.

Regra: tokenizar `q`; consultar o AniList com a consulta derivada e mesclar resultados; pontuar com
`titleMatchScore` sobre `titleRomaji`/`titleEnglish`/`titleNative`/`synonyms`; e cair para uma busca
local (FTS5 se disponível, senão `LIKE` por token nas quatro colunas) para termos que o `search:` do
AniList não indexa. Ordem final: match exato > prefixo > tokens todos > tokens parciais.

## 3. "A pesquisa deve apresentar o anime, não adicionar de cara"

Medido:

- **Desktop, quase certo:** clicar no cartão de resultado navega para a prévia
  (`AnimeSearchPanel.tsx:289`, `href=/anilist/:id`, teste `AnimeSearchPanel.test.tsx:242-254`). Mas o
  `+` do cartão (`:295-309` → `handlePickMode` `:268-272` → `onAdd` → `LibraryPage.tsx:134-142`)
  adiciona **dentro da busca**, sem passar pela página.
- **TV é onde a queixa acontece:** OK num resultado da busca da estante faz `POST /api/v1/series` só
  para obter um id local (`TvShelfPage.tsx:887 ensureInLibrary`, chamado por `openResult` `:925-938`,
  a partir de `activateCard` `:943-945`; o comentário em `:74-75` assume o desenho errado).
- **A prévia adiciona sem escolha de modo:** `AnimePreviewPage.tsx:128-142` (`handleAdd`) manda
  `POST {anilistId}` sem `mode`, e o api assume `monitored=true`, `autoDownload=true`,
  `sweepBacklog=true` (`series.service.ts:204-209`) — um clique cria a série **e** dispara o download
  do backlog inteiro.

Regra: o resultado da busca só abre; o verbo "adicionar" existe num lugar só — na página do anime — e
leva as três escolhas que a busca já sabe oferecer (`addModeRows`, `AnimeSearchPanel.tsx:68-104`: só
monitorar / monitorar e baixar o que falta / adicionar sem monitorar). A estante TV para de criar série
para rotear: abre a prévia (rota própria) e adiciona de lá quando o usuário mandar.

## 4. "Deveria ter uma seção ao lado da principal com os animes lançando na temporada"

Medido: o único scan existente é um **refresh dos já rastreados** — `POST /api/v1/airing/scan`
(`airing.controller.ts:16-20`, agendado pelo hub por `airing.subscriber.ts:26-33`) e
`isCandidate` exige `series.airingStatus === 'RELEASING'` no banco, cortando em 25
(`airing.service.ts:39-43`, `:70-75`). Não existe descoberta: a porta `AniListPort` só tem `getById`
e `search` (`series.providers.ts:17-19`), os únicos documentos são `SEARCH_QUERY` e `BY_ID_QUERY`
(`metadata/documents.ts:46`, `:54`), e as rotas candidatas (`/metadata/seasonal`, `/airing/season`)
respondem 404. Na web não há página, componente nem item de nav (`App.tsx:22-26`, `routes.tsx:43-59`) e
a biblioteca é coluna única (`LibraryPage.tsx:151`) — enquanto o próprio subtítulo promete
"Biblioteca, lançamentos e fila de downloads" (`:154`).

Regra: rota `GET /api/v1/metadata/season?season=&year=` (query `Page(season:, seasonYear:, sort:
POPULARITY_DESC)` no AniList, cache de 6 h, teto de 30 itens) e uma seção "Lançando agora" ao lado da
grade da biblioteca no desktop (uma coluna lateral, empilhada abaixo em telas estreitas), com o anime
abrindo a prévia — nunca criando série. Reaproveitar a temporada que o tracker já usa (`season`/`year`
da série corrente) como default.

## Owner paths

- `apps/api/src/series/metadata.controller.ts` — `limit` na rota de busca
- `apps/api/src/metadata/client.ts` — busca tokenizada, mescla e cache por prefixo
- `apps/api/src/metadata/documents.ts` — consulta derivada (sem remover as queries atuais)
- `apps/api/src/metadata/search-rank.ts` (novo) — tokenização, pontuação e ordem
- `apps/api/src/db/repositories/series.repository.ts` — fallback local por token sobre os quatro campos
- `packages/indexers/src/title-match.ts` — reuso de `normalizeTitle`/`titleMatchScore` (sem mudar regra
  de scoring)
- `apps/api/src/series/*.spec.ts`, `apps/api/src/metadata/*.spec.ts`
- `apps/web/src/pages/components/AnimeSearchPanel.tsx` — combobox de sugestões; remover o `+`
- `apps/web/src/pages/LibraryPage.tsx` — fluxo de resultado (só abrir), `onAdd` restrito à prévia e a
  coluna "Lançando agora"
- `apps/web/src/api/series.ts` — leitura da temporada
- `apps/web/src/routes.tsx`, `apps/web/src/App.tsx` — só se a temporada ganhar rota/nav próprios
- `apps/web/src/pages/AnimePreviewPage.tsx` — escolha de modo antes de adicionar
- `apps/web/src/tv/TvShelfPage.tsx` — abrir prévia em vez de criar série
- `apps/web/src/api/client.ts`, `apps/web/src/api/types.ts` — sugestão + `limit`
- `apps/web/src/pages/components/AnimeSearchPanel.test.tsx` (reescrever o caso do `+`, nunca apagar)
- `docs/contracts.md` — rota de busca com `limit` e a regra de adicionar só na página do anime
- este arquivo

Não tocar em `apps/web/src/tv/TvSeriesPage.tsx`, `apps/web/src/pages/SeriesPage.tsx` nem
`apps/web/src/player/**` (outras lanes).

## Measured acceptance

- `GATE: PASS` cache-less com contagens por projeto.
- Prova viva das duas buscas que hoje devolvem `[]`: `yagate kimi ni naru bloom into you` e
  `shingeki no kyojin attack on titan` passam a devolver o anime certo no topo — citar a lista
  (título, ano, score de match).
- `GET /api/v1/metadata/search?q=…&limit=3` respeitando o teto; sugestões com 2 caracteres e com 1
  caractere (a segunda não deve chamar o AniList).
- Teste de componente: clicar num resultado navega e **não** cria série; a prévia só cria depois da
  escolha de modo, com o `mode` explícito no corpo do POST.

## Implementado (T42)

- **Sugestão:** `AnimeSearchCombobox` (em `AnimeSearchPanel.tsx`) é um combobox WAI-ARIA completo
  (`role="combobox"`, `aria-autocomplete="list"`, `aria-expanded`/`aria-controls`/
  `aria-activedescendant`), com mínimo de 2 caracteres, debounce de 250 ms, ↑/↓/Home/End, Enter para
  abrir o destaque e Escape para fechar. O cache do componente é por prefixo normalizado (uma
  consulta mais longa já respondida serve a menor sem nova chamada) e o api compartilha a resposta
  pela consulta derivada, então o type-ahead e a grade não pagam duas chamadas ao AniList.
- **Busca completa:** `tokenizeQuery`/`deriveAniListQuery`/`rankSearchResults`
  (`apps/api/src/metadata/search-rank.ts`) tokenizam, derivam a janela de três tokens que o
  `search:` do AniList indexa, mesclam a página remota com o fallback local
  (`SeriesRepository.searchTitles`: todos os tokens sobre `title_romaji`, `title_english`,
  `title_native` e `synonyms`) e ordenam por exato > prefixo > todos os tokens > tokens parciais,
  pontuando com `titleMatchScore` sobre os quatro campos. A rota aceita `limit` (default 10, teto 20)
  e devolve `matchScore`.
- **Adicionar em um lugar só:** o `+` e o diálogo de modo saíram da busca; o cartão de resultado só
  abre `/anilist/:id`. A prévia abre as três escolhas (`addModeRows`) e só então posta
  `{anilistId, mode}`. A estante TV navega para a mesma prévia e não cria série para rotear; o chip
  «Adicionar» do overlay saiu junto.
- **Lançando agora:** `GET /api/v1/metadata/season?season=&year=&limit=` (`SEASON_QUERY`, cache de
  6 h, teto de 30) e a coluna lateral da biblioteca, empilhada abaixo em telas estreitas, com os
  cartões abrindo a prévia. O default é a temporada de calendário com o ano das séries em exibição.

## Prova viva (16/11/2026)

Medido com o cliente real contra `https://graphql.anilist.co`: as duas consultas devolvem **0**
resultados quando enviadas cruas ao `search:` do AniList e, pelo caminho novo, lideram com o anime
certo (`matchScore` = parte inteira do tier + `titleMatchScore`):

| `q` | AniList cru | topo do tracker |
|---|---|---|
| `yagate kimi ni naru bloom into you` | 0 | **Yagate Kimi ni Naru** (2018) — prefixo, 2.9 |
| `shingeki no kyojin attack on titan` | 0 | **Shingeki no Kyojin** (2013) — prefixo, 2.9; depois *The Final Season* (2021) e *OVA* (2013), todos os tokens, 1.0 |
