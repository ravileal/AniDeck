# T45 — A linha do episódio diz a verdade e se controla pelo ícone

Branch: `feat/episode-row`.

Cinco queixas sobre a lista de episódios da página da série (desktop). Todas em
`apps/web/src/pages/SeriesPage.tsx` e nos componentes de linha que ela usa; nada aqui toca o modo TV.

## 1. "o botão de excluir no item do EP devia ser um ícone"

Hoje o "Excluir" é um botão de texto ao lado do estado (`SeriesPage.tsx:434-451`, ação `:793-800`).
Regra: vira um ícone (lixeira) com `aria-label` e `title` "Excluir arquivo do episódio", mesmo peso
visual dos outros ícones da linha; a confirmação continua existindo (`:1180-1196`) e o texto dela
nomeia episódio e série.

## 2. "o timing de assistido continua aparecendo depois do EP excluído; deveria aparecer o ícone de play"

Depois de excluir o arquivo, a linha continua mostrando o marcador de progresso/tempo assistido.
Regra: sem arquivo não há o que retomar — a linha volta ao ícone de play ("Assistir"/"Baixar"), e o
progresso do episódio é limpo junto com o arquivo (o `removedEpisodes` da fila não deve alimentar
barra de progresso de um episódio sem `has_file`).

## 3. "ao excluir o EP, ainda consigo acessar o EP pelo player em vez de ter a opção de baixar ou assistir enquanto baixa"

O botão de assistir continua liberado imediatamente após excluir (o player carrega um arquivo que não
existe mais). Regra: a exclusão invalida o acesso ao player para aquele episódio — a linha passa a
oferecer **Baixar** e **Assistir enquanto baixa**, e qualquer `GET …/playback` do episódio responde
"sem arquivo" até um novo import. Isso inclui o caso em que o arquivo é apagado por fora (player
falhando): o estado vem do servidor (`has_file`), nunca de cache do cliente.

## 4. "marcar EP como assistido e desmarcar"

Não existe controle hoje. Regra: a linha ganha a ação de marcar/desmarcar assistido, persistida no
servidor (não em `localStorage`), refletida no ícone e disponível também para episódio sem arquivo
(assistido não é o mesmo que baixado). Uma série sem episódio assistido não mostra progresso.

## 5. "não monitorar um EP individualmente usando o ícone de cronômetro"

`PATCH /api/v1/series/:id/episodes/:season/:number` com `{monitored:boolean}` já existe
(`series.controller.ts:163-171`). Regra: o ícone de cronômetro da linha alterna o monitoramento do
episódio (com estado visual claro: ligado/desligado), para de disparar download daquele EP e sobrevive
ao reload; o chip global da série continua como está.

## Owner paths

- `apps/web/src/pages/SeriesPage.tsx` — ícone de excluir, estado após exclusão, ações da linha
- `apps/web/src/pages/components/EpisodeRow.tsx` (ou o componente de linha usado por essa tela) —
  ícones, marcar assistido, cronômetro
- `apps/web/src/api/series.ts` — helpers de progresso/assistido e `patchEpisodeMonitored`
- `apps/web/src/api/types.ts` — campos de assistido na linha (aditivo)
- `apps/web/src/pages/SeriesPage.test.tsx` — casos novos e o teste do botão de texto reescrito
- `apps/api/src/series/series.controller.ts`, `series.service.ts`, `series.episodes.ts` — marcador de
  assistido e a leitura de progresso por episódio
- `apps/api/src/db/migrations/20261116000004_episode_watched.ts` (novo) + `migrations/index.ts`
  (+ contagens hardcoded de `apps/api/test/db/migrations.spec.ts` e `lifecycle.spec.ts`)
- `docs/contracts.md` — a rota de assistido e a regra "sem arquivo não há player"
- este arquivo

Não tocar em `apps/web/src/tv/**` (lane tv-shell), `LibraryPage.tsx` (lane shell-and-season) nem no
repo do player.

## Measured acceptance

- `GATE: PASS` cache-less com contagens por projeto.
- Prova viva no sandbox: excluir o arquivo de um episódio importado → `GET …/episodes` traz
  `hasFile:false` e o progresso zerado; `GET /episodes/<id>/playback` deixa de liberar o player
  (comparar as duas respostas antes/depois com o mesmo id, colando os JSONs).
- Marcar assistido → desmarcar: o valor sobrevive a um reload (ler a API, não só a tela).
- Cronômetro: `PATCH monitored=false` no episódio e o `POST …/download` daquele EP responde 409/404 com
  motivo, provando que o flag é lido pelo caminho de download.

## Medido

- `node scripts/gate.sh` → `GATE: PASS` (lint, typecheck, test, player-contract).
- `api`: 1257 testes passando, 1 pulado; `web`: 607 testes passando.
- O PATCH de assistido é exercitado por HTTP: marcar, ler a lista e desmarcar devolvem o mesmo
  `watched` do servidor; um valor não booleano responde `400 watched must be a boolean`.
- O caminho de download lê o cronômetro: um episódio com `monitored=false` é pulado pelo download em
  lote e o `POST …/watch` responde `409 {error:'not_monitored'}` em vez de enfileirar.
- Playback após exclusão: com `hasFile:false` e uma linha de fila `imported`, a leitura responde
  `mode:"none", reason:"no_file"` mesmo que o player ainda liste o torrent.
