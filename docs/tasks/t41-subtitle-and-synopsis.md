# T41 — A faixa PT-BR é a principal e a sinopse também fala português

Branch: `feat/subtitle-and-synopsis`.

Duas queixas com a mesma raiz: o tracker sabe mais do que entrega. Ele já detecta legenda PT-BR
embutida e guarda a sinopse — mas joga fora a faixa escolhida, não tem veredito para arquivo de
biblioteca e nunca traduz a descrição.

## 1. "Se o anime já tem legenda PT-BR, ela deve ser principal e nada de tradução"

Medido (API viva em 8481):

- `GET /api/v1/episodes/14|15|16/playback` responde `subtitle:{state:"ptbr",source:"embedded"}` para
  arquivos MultiSub com faixa `por`. A fila de tradução também acerta: linhas com
  `translation:{status:"skipped",reason:"ja tem PT: eng,por,…"}`.
- **A API descarta o probe.** `PlayerService.decideSubtitle` (`player.service.ts:336`) lê apenas
  `.ptbr` de `subtitleInfo` (`:344`; parse em `player.client.ts:220` — `ptbr: record.ptbr === true`).
  Os `tracks` e o `default_index` que o engine calcula (`torrent-play-poc/app/stream.py:1597-1603`)
  nunca chegam ao cliente, embora a API saiba exatamente qual ordinal é PT-BR.
- **Ninguém escolhe a faixa.** A superfície da lib só aceita booleano (`translate`,
  `apps/web/src/player/liveplay-player.d.ts:24-26`); a escolha real é `defaultId()` dentro do bundle,
  que prefere `track.translated`, depois `isPortuguese(lang)` **só pelo tag** (`player-ui.js:16727`),
  senão a primeira faixa (`:16731`). Uma faixa PT com tag `und` e título "Português" cai na primeira
  faixa (inglês) como principal, mesmo com a API dizendo `ptbr`.
- **Divergência de predicado:** o engine considera lang **e** título (`stream.py:_is_portuguese`,
  `:1528-1545`); o bundle só o tag.
- **Modo arquivo não tem veredito:** `PlayerService.filePlayback` (`player.service.ts:489-509`) fixa
  `subtitle:{state:'none'}` em `:504` sem probe nenhum, então a tela mostra badge "sem legenda"
  (`playback.ts:123`) mesmo com PT-BR dentro do arquivo — embora o engine tenha
  `/api/local/subtitle-info` (`torrent-play-poc/app/main.py:1170`).
- **Não existe regra negativa no tracker:** `decideSubtitle` pede tradução live e permanente sempre
  que `ptbr=false` (`player.service.ts:363-367`); "não traduzir quando já há PT-BR" hoje só existe no
  engine (`stream.py:1448-1454`) e no tradutor (`media-stack/translator/app.py:250-251`). O tracker não
  tem a própria regra, então quem garante é um serviço de fora.

Regra: o veredito de legenda passa a carregar a **faixa escolhida** (ordinal + `lang` + origem) e a API
a entrega no `PlaybackDTO`; `mode:"file"` (biblioteca) ganha o mesmo probe, com cache curto por
arquivo+mtime; e a decisão de traduzir ganha regra negativa explícita no tracker — com PT-BR presente,
nada de tradução (nem live nem permanente), registrado no veredito para não ser recalculado a cada
leitura. A escolha da faixa pelo bundle usa o mesmo predicado lang+título do engine.

## 2. "A sinopse deve ser em PT-BR na página dos animes"

Medido: `GET /api/v1/series` responde `description:"Sequel to Tokyo Revengers: Tenjiku-hen."` — texto
do AniList, em inglês, e a web **nem exibe**: o tipo do DTO web não tem o campo
(`apps/web/src/api/types.ts:94-123`) e o hero da série imprime título, "Também conhecido como", meta,
season e relations, sem sinopse (`SeriesPage.tsx:1026-1060`).

Caminho atual da descrição: `Media.description` (`metadata/documents.ts:27`) → `plainText()`
(`metadata/mapper.ts:66`, usado em `:102`) → coluna `series.description`
(`db/migrations/20261113000005_series_description.ts`) → `SeriesDTO.description`
(`series/series.dto.ts:196-204`, `series/series.mapper.ts:114`). Não há coluna nem etapa PT.

Regra: nova coluna `description_pt` (+ `description_translated_at`) preenchida por um passo de tradução
que reaproveita o tradutor da stack (`/translate`, mesmo contrato de cues que o pipeline de legenda já
usa) e é reexecutado pelo refresh de metadados existente (`POST /series/refresh-metadata`,
`docs/contracts.md:345`) quando a descrição muda; quando não houver tradução, o DTO entrega a original.
A web ganha o campo no tipo e um bloco de sinopse no hero (texto completo, sem cortar no meio de uma
palavra), e a página de preview (`/anilist/:id`) mostra a mesma coisa.

## Owner paths

- `apps/api/src/player/player.service.ts` — `decideSubtitle` com faixa + regra negativa + probe de arquivo
- `apps/api/src/player/player.client.ts` — ler `tracks`/`default_index`/probe local
- `apps/api/src/player/player.port.ts` — porta com o probe de arquivo
- `apps/api/src/player/dto/playback.dto.ts` — faixa escolhida, `translated:false` explícito
- `apps/api/src/metadata/mapper.ts` — descrição original preservada
- `apps/api/src/series/series.dto.ts`, `series.mapper.ts`, `series.refresh.ts` — `descriptionPt`
- `apps/api/src/db/migrations/20261116000002_series_description_pt.ts` (novo) + `migrations/index.ts`
  (+ contagens hardcoded de `test/db/migrations.spec.ts` e `test/db/lifecycle.spec.ts`)
- `apps/api/src/player/*.spec.ts`, `apps/api/src/series/*.spec.ts` (casos novos)
- `apps/web/src/api/types.ts` — `descriptionPt` e a faixa no playback
- `apps/web/src/pages/SeriesPage.tsx` — bloco de sinopse no hero
- `apps/web/src/pages/AnimePreviewPage.tsx` — sinopse na prévia
- `docs/contracts.md` — contrato de playback e do refresh
- este arquivo

Não tocar em `apps/web/src/tv/**` (outra lane, T40) nem no repo do player: a escolha de faixa do
bundle é uma lane separada no `torrent-play-poc` e este spec entrega o dado que ela vai consumir.

## Measured acceptance

- Gate cache-less `GATE: PASS` com contagens por projeto.
- Prova viva com o sandbox: `GET /api/v1/episodes/<id>/playback` de um arquivo MultiSub responde a faixa
  PT-BR com ordinal e `lang`; o mesmo endpoint para um arquivo de biblioteca (modo `file`) responde
  `state:'ptbr'` quando a faixa existe — comparar antes/depois com o `id` do episódio citado.
- `GET /api/v1/series` respondendo `descriptionPt` em português para uma série já traduzida, e a
  página renderizando (teste de componente).
- Linha da fila de tradução com `status:'skipped'` e motivo por PT-BR embutido, citada do banco.
