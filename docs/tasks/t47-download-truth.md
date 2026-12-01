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

## Resultado (T47)

### O que mudou, camada por camada

1. **Exclusão.** `DELETE …/episodes/:season/:number/file` registra em `info` o caminho resolvido e o
   resultado do `unlink` (`unlinked` / `already gone (ENOENT)`), grava o `episode_files` e o
   `has_file=0` **numa transação** (`EpisodeRepository.removeFile`) e esquece o veredito e o probe
   do `path` e do `source_path` removidos. Um erro entre as duas escritas deixava o banco dizendo
   "existe"; agora elas commitam juntas.
2. **Veredito do player.** `PlayerService` guarda, por `realpath` + `mtime`, o resultado do último
   probe de cada arquivo (`PlayerFileVerdictPort`): `ok`, `player_unreachable`, `player_refused` ou
   `file_missing`. Um `has_file=false` e um arquivo que sumiu do disco invalidam o veredito na
   leitura; o `mtime` novo é uma chave nova.
3. **Playback sem arquivo.** Com `removedEpisodes` carimbado na linha da fila, o playback responde
   `mode:"none"`, `enabled:false`, `hls_url:null`, `reason:"file_missing"` **mesmo com o torrent
   completo ainda no player** — era esse o "player carrega instantaneamente". Um torrent ainda
   baixando (re-download) continua no caminho `live`.
4. **`enabled` é "tem algo para abrir".** Toda resposta sem `hls_url` utilizável sai
   `enabled:false`; o web esconde o `▶ Assistir` nela, então o player preto com "download parado"
   deixou de ser possível.
5. **Import × player.** Depois de colocar os bytes e antes de gravar as linhas, o importer pede ao
   player para abrir cada arquivo (`GET /api/local/subtitle-info?ref=…`) e guarda o veredito. O
   download não falha por isso (os bytes estão bons e o hub não re-entrega um `download.completed`),
   mas o episódio deixa de ser "pronto": `playback.state:"player_unavailable"` e `status:"failed"`.
   Uma pilha com `PLAYER_ENABLED=0` não julga nada.
6. **Estado derivado + tela.** `EpisodeDTO.playback` (`no_file` · `player_unavailable` · `ready`)
   vem de `series.episodes.ts` (arquivo × player). A linha mostra **Falha no preparo**, com o motivo
   no `title`, e a ação **Tentar novamente** refaz o probe (uma leitura de playback daquele
   episódio é a retentativa; um player que volta limpa o veredito).

### Prova viva (um episódio, player real 0.3.11)

Pilha descartável isolada: imagem `anime-tracker-api:t47`, `DB_PATH`/`LIBRARY_PATH`/`DOWNLOADS_PATH`
próprios, player real apontado para um cliente Transmission que lista **um** torrent completo
(`percentDone 1`, hash `abcdef…`). Nada da pilha do sandbox em execução foi tocado.

1. Import do E01 com o player no ar (`POST /api/v1/events/download.completed` → `{"ok":true,"imported":true}`):

   ```
   GET /api/v1/series/1/episodes   → {"number":1,"hasFile":true,"status":"imported","playback":{"state":"ready","reason":null}}
   GET /api/v1/episodes/1/playback → {"enabled":true,"mode":"file","hls_url":"…/hls/abcdef…/0/master.m3u8?token=…","reason":"live_translation_unavailable"}
   db → episodes.has_file=1, episode_files=1 linha
   ```

2. `DELETE /api/v1/series/1/episodes/1/1/file` → `204`; diretório da biblioteca vazio; log:
   `episode file delete: unlinked …/Yagate Kimi ni Naru - S01E01 - Episode 1.mkv (series 1 S1E1)`.

   ```
   db → episodes.has_file=0, episode_files=0 linhas
   GET /api/v1/series/1/episodes   → {"number":1,"hasFile":false,"status":"ready","playback":{"state":"no_file","reason":null}}
   GET /api/v1/episodes/1/playback → {"enabled":false,"mode":"none","hls_url":null,"reason":"file_missing"}
   player ainda listava:           [{"hash":"abcdef…","name":"Yagate Kimi ni Naru - 01","percentDone":1.0}]
   ```

3. Baixar de novo (linha de fila nova + `download.completed`) → o arquivo aparece; `GET …/episodes`
   volta a `{"hasFile":true,"status":"imported","playback":{"state":"ready"}}` e o playback a
   `{"enabled":true,"mode":"file","hls_url":"…"}`.

4. Player derrubado (`connection refused`), E02 importado (`{"ok":true,"imported":true}`; log
   `…is in place but the player could not open it: player_unreachable (episode 2)`):

   ```
   db → episodes.has_file=1, episode_files=1 linha
   GET /api/v1/series/1/episodes → {"number":2,"hasFile":true,"status":"failed","playback":{"state":"player_unavailable","reason":"player_unreachable"}}
   ```

5. Player religado: `GET /api/v1/episodes/2/playback` → `{"enabled":true,"mode":"file","hls_url":"…"}`;
   a lista seguinte responde `{"number":2,"hasFile":true,"status":"imported","playback":{"state":"ready"}}`.
   Um episódio que não foi retentado (E03) continua `failed/player_unavailable`, o que mostra que o
   veredito é por arquivo e só uma leitura de playback daquele episódio o limpa.

### Correção (w9a): o arquivo sumiu sem `DELETE`, e a lista continuava dizendo "pronto"

**Mecanismo.** `has_file` e a linha de `episode_files` são uma *afirmação* gravada; nada as revalida
até um `DELETE` ou um `library scan`. Quando os bytes somem por fora (pasta do pack apagada, mount
desmontado), a única revalidação existente — o port de veredito — não conseguia guardar o negativo:
`recordVerdict` exige um `mtime` (`mtime === 0 → return`), então um caminho que não é arquivo não
tinha onde ser lembrado, e `verdictFor` respondia `null` mesmo assim. `null` é "ninguém perguntou",
que `playerStateOf` pinta `ready`. Resultado: a lista (`GET …/series/:id/episodes`, que lê
`verdictFor` por linha) dizia `hasFile:true` + `playback:{state:"ready"}`, enquanto a rota de
playback — que faz `realpath` + `stat` na hora — respondia `mode:"none"`, `reason:"file_missing"`
para o mesmo episódio. Mesmo arquivo, duas evidências, duas respostas (divergência em
`player.probes.ts`, `verdictFor`/`recordVerdict`).

**Medido antes** (pílha do sandbox, `/tv/series/3`, pasta `Inuyasha` vazia, 171 linhas):

```
GET /api/v1/series/3/episodes  → 133 linhas hasFile:true, status:"imported", playback.state:"ready"
GET /api/v1/episodes/57/playback → enabled:false, mode:"none", reason:"file_missing"
episode_files                 → 142 linhas na série toda, 0 arquivos existindo no disco
```

**Mudança.** `verdictFor` responde `file_missing` para um caminho que não resolve (o mesmo `stat` da
rota de playback), sem lembrar nada e sem perguntar ao player; `verifyLibraryFile` deixa de tentar
gravar um veredito que não tem `mtime` para servir de chave. Um veredito positivo continua sendo
reusado enquanto o arquivo resolver com o mesmo `mtime` — "verificado há minutos" não é re-sondado.

**Medido depois** (mesma fixture, cópia do banco, api do worktree):

```
GET /api/v1/series/3/episodes  → 133 linhas playback:{state:"no_file", reason:"file_missing"},
                                 38 sem arquivo continuam {state:"no_file", reason:null}
GET /api/v1/episodes/57/playback → reason:"file_missing"   (as duas superfícies concordam)
com um arquivo real no lugar     → a única linha com arquivo responde {state:"ready"} (não dispara à toa)
```

**Prova por teste.** `player.service.spec.ts`: "answers file_missing for a path it cannot resolve,
the same refusal the playback route gives" e "stops advertising a verified file the moment it leaves
the disk (both views, one answer)" — os dois falham antes (`verdictFor` → `null`) e passam depois.
