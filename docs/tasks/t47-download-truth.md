# T47 — Excluir apaga de verdade, e um download falho não vira "pronto para assistir"

Branch: `feat/download-truth`.

Duas queixas que são o mesmo defeito visto de dois ângulos: o tracker acredita que existe um arquivo
que não existe (ou que não existe mais).

## 1. "ao remover o EP e colocar pra baixar/assistir de novo, o player carrega instantaneamente — nenhum arquivo foi realmente deletado"

Sintoma medido pelo usuário no sandbox: excluir o arquivo de um episódio e pedir de novo abre o player
na hora, com o arquivo antigo. Investigar nesta ordem, para cada camada, e **medir antes de mudar**:

1. `DELETE /api/v1/series/:id/episodes/:season/:number/file` (`series.service.ts`) — o unlink acontece
   de fato no caminho de biblioteca? (ENOENT conta como removido, mas o arquivo existe?) Registrar o
   caminho resolvido e o resultado do `unlink` no log em nível info.
2. `episode_files` + `episodes.has_file` — as duas escritas acontecem na mesma transação? Um erro
   posterior a uma delas deixa o banco dizendo "existe".
3. Cache do player: `PlayerService.filePlayback`/probe por arquivo (T41) guarda veredito por
   `arquivo+mtime` — se o veredito sobrevive à exclusão, o player abre com o hash antigo e o HLS em
   cache serve os segmentos velhos. Invalide por hash de arquivo inexistente e por `has_file=false`.
4. O cliente do player (Transmission) ainda tem o torrent do episódio? Se sim, o próximo
   "assistir enquanto baixa" encontra o torrent completo e reimporta em silêncio — o que explica "não
   foi deletado nada".

Regra: depois de excluir, o episódio não abre o player em nenhuma superfície até um novo import; a
leitura de playback responde "sem arquivo" (200 com `enabled:false` + motivo, nunca 5xx), e o estado
vem do servidor. Prove com o mesmo episódio: excluir → `GET …/playback` (antes/depois) → pedir para
baixar de novo → só então o arquivo aparece.

## 2. "ao baixar um EP e dar erro de conexão com o player, o EP aparece como baixado, com player liberado e sem thumb; ao abrir, fica preto com legenda de download parado"

Medido em Sakurasou. A linha anda para "importado/pronto" mesmo quando o hop do player falhou.
Investigação obrigatória (registrar o que mediu, com ids):

- O `download.completed` do hub chega e o importer grava `episode_files`/`has_file=1` **antes** de o
  player confirmar que consegue ler o arquivo? Separar "arquivo no lugar" de "player consegue abrir".
- `PlayerService` quando o player responde erro de conexão: qual estado devolve ao cliente
  (`enabled`, `hls_url`, `reason`)? Hoje parece devolver `enabled:true` sem `hls_url` válido.
- O card da série/estante usa `has_file` (que é verdade) para pintar "pronto" — precisa usar também o
  veredito do player quando o último probe falhou.
- Thumb ausente é consequência (sem arquivo legível não há frame), não causa: não inventar thumb.

Regra: um episódio cujo player não consegue abrir o arquivo aparece como **falha de preparo** (com
motivo e ação de tentar de novo), e nunca como "pronto"; o player que abre preto com "download parado"
deixa de ser possível porque a tela só abre com `hls_url` presente e verificado. Estados e textos
separados: `sem arquivo` · `arquivo no lugar, player não respondeu` · `pronto`.

## Owner paths

- `apps/api/src/series/series.service.ts` — exclusão (unlink, transação, `has_file`, invalidar veredito)
- `apps/api/src/series/series.episodes.ts` — estado do episódio derivado (arquivo × player)
- `apps/api/src/player/player.service.ts`, `player.client.ts`, `player.port.ts` — veredito de arquivo,
  erro de conexão, `enabled`/`reason`
- `apps/api/src/importer/importer.service.ts` — ordem entre import e disponibilidade no player
- `apps/api/src/db/repositories/*` — só o necessário para invalidar cache/veredito
- `apps/api/src/series/*.spec.ts`, `apps/api/src/player/*.spec.ts` — casos novos
- `apps/web/src/api/types.ts` — estado do episódio (aditivo)
- `apps/web/src/pages/SeriesPage.tsx` — só a leitura do estado novo na linha (sem redesenho)
- `docs/contracts.md` — "pronto" só com player verificado; playback sem arquivo
- este arquivo

Não tocar em `apps/web/src/tv/**`, `LibraryPage.tsx` nem no pacote do player.

## Measured acceptance

- `GATE: PASS` cache-less com contagens por projeto.
- Prova viva no sandbox com **um** episódio escolhido: colar as respostas de `GET …/episodes`,
  `GET …/playback` e o estado no banco antes e depois de excluir, e depois de re-baixar.
- Prova do caso de falha: derrubar o player (`docker stop anime-sandbox-player`), pedir um episódio e
  mostrar que a linha **não** diz "pronto" (estado + motivo medidos); religar o player e mostrar o
  caminho de retentativa funcionando.
