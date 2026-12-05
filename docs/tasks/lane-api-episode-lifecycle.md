Leia `~/AGENTS-DEVELOPMENT.md` inteiro antes de começar.

# Lane — API episode lifecycle

Branch: `lane/api-episode-lifecycle` (worktree `~/projects/.worktrees/anime-tracker-api-episode-lifecycle`).
Base: `feat/episode-refresh`.

## Problema

Apagar o arquivo de um EP hoje limpa o arquivo e parte do progresso, mas o pedido do dono é mais
forte: **todos os dados do EP** devem sair, e um novo download deve nascer zerado, sem nada stale no
card. O monitoramento por EP já existe (`PATCH .../episodes/:season/:number`, campo `monitored`);
falta garantir que ele está correto e coberto para EPs futuros.

## Contrato

1. Ao apagar o arquivo de um EP (`DELETE .../episodes/:season/:number/file`), remover na mesma
   operação: `episode_files`, `episode_progress`, o flag de assistido/posição, o veredito/cache de
   playback, a linha de fila/torrent atribuída ao EP, o histórico/blocklist que impediria o próximo
   grab — e deixar `episodes.has_file=0`, `watched=false` e progresso zerado. A linha do EP fica para
   o scan/redownload. Nada pode sobrar que faça o card mostrar progresso antigo.
2. O próximo download do mesmo EP começa em 0 e não herda `removedEpisodes`/`lastError`/`prepareError`
   do anterior.
3. `PATCH /api/v1/series/:id/episodes/:season/:number` aceita `monitored:true|false` para EP futuro e
   é a rota que a TV usa. Cobrir com teste de contrato; se faltar algum campo no DTO, completar.
4. Nada de mexer em código de web/TV/player.

## Owner paths

- `apps/api/src/series/series.removal*.ts`
- `apps/api/src/series/series.episode.update.ts`, `series.controller.ts`, `series.service.ts`
- `apps/api/src/db/repositories/episode*.ts`, `db/**` (só se a limpeza exigir)
- `apps/api/test/**`, specs ao lado
- `docs/tasks/lane-api-episode-lifecycle.md`, `TODO.md`

## Ban-list

- Não tocar em `apps/web`, `packages/player-*`, `tests/`, `/opt/stacks`.
- Não mudar o contrato de `DELETE .../file` para outro verbo nem criar rota nova se a existente serve.
- Não apagar a linha do EP (o scan precisa dela), só os dados.
- Não alterar progresso de watched além do que o contrato pede (a lane player-progress é dona disso).

## Critérios de aceite

| # | Critério | Prova |
| --- | --- | --- |
| A1 | Delete limpa arquivo, progresso, watched e playback | teste de API com asserts positivos e negativos |
| A2 | Delete limpa fila/torrent/histórico/blocklist do EP | teste com linha de fila e blocklist plantadas |
| A3 | Redownload do mesmo EP começa em 0 e sem erro antigo | teste de API: delete → novo grab → estado limpo |
| A4 | PATCH monitored funciona para EP futuro e é idempotente | teste de contrato |
| A5 | Nenhum dado stale volta na leitura do EP | teste de leitura após delete |
| A6 | `node scripts/gate.sh` → `GATE: PASS` | saída no Resultado |

## Regressão pinada

A1/A2 nascem vermelhos com o código atual (o assert negativo encontra o dado que sobrevive), depois
verdes. A4 falha antes se a rota não cobrir EP futuro.

## Resultado

| # | Veredito | Prova |
| --- | --- | --- |
| A1 | PASS | `nx test api -- episode-lifecycle episode.repository`: `16 passed`; antes com arquivo/progresso/watched, depois `existsSync=false`, `episode_files` nulo, `episode_progress` nulo e `watched=false` em `episode-lifecycle.spec.ts:139-146`; a escrita é uma transação em `episode.repository.ts:142-146` |
| A2 | PASS | `episode-lifecycle.spec.ts:171` (linha `imported` + 5 transições + blocklist somem, refuso de outro hash fica, `:204-208`), `:216` (pack `[1,2]` vira `[2]`, transições intactas), `:236` (`failed/cancelled/swapped` purgados com a linha e as transições) e `:260` (linha viva `queued/published/downloading/importing` do mesmo EP sobrevive); predicado em `series.removal.episode.queue.ts:15-48`, apagar por hash em `queue-purge.store.ts:13` |
| A3 | PASS | `episode-lifecycle.spec.ts:288-330`: blocklist plantada com o **mesmo hash** do torrent antigo; delete → `POST /api/v1/queue` real com release desse mesmo hash responde 202 (sem `409 release_blocked`) e devolve `attempts:0`, `lastError:null`, `prepareError:null`, `removedEpisodes:[]`, id novo; reimport na mesma linha lê `progress:null`, `watched:false` |
| A4 | PASS | `nx test api -- episode-monitored`: `2 passed`; EP 12 de série `RELEASING` (ar futuro) alterna `monitored` idempotente e relê `upcoming`/`untracked` em `episode-monitored.spec.ts:60`, limites 400/404 em `:107`. Rota já existente (`series.controller.ts:164`), DTO já expunha `monitored` (`series.dto.ts:86`) e o writer já persistia (`series.episode.update.ts:60-73`): cobertura, sem mudança de contrato |
| A5 | PASS | Leitura após delete em `episode-lifecycle.spec.ts:152-168`: lista e detalhe da série com `file:null`, `progress:null`, `watched:false`, `playback:{state:'no_file'}`, `download:null`; fila vazia (`GET /queue` → `[]`) e `GET /queue/:id` → 404 em `:204-211` |
| A6 | PASS | `nx test api --skip-nx-cache`: `155 passed \| 1 skipped`, `1905 passed \| 1 skipped`; `pnpm -s quality`: `QUALITY: PASS`; `node scripts/gate.sh` → `GATE: PASS` (8/10 passos verdes; player-contract e visual pulados por ausência de player/`VISUAL=1`) |

## Notas da correção do reviewer

- **`watched` é escopo do delete do EP.** `removeFile` ganhou a opção explícita `clearWatched`
  (`apps/api/src/db/repositories/episode.repository.ts:142-148`), passada só por
  `series.removal.episode.ts:109`; o cancel de fila chama sem a opção e preserva o ✓ do usuário
  (`apps/api/test/queue/cancel-file-removal.spec.ts:186-210`, que falhava antes do flag).
- **`playback.reason` após o delete é `no_download`, não `no_file`.** A linha de fila do EP é
  apagada pelo contrato A2, então o resolver não tem mais produtor para consultar e responde
  `no_download` (`delete-truth.spec.ts:172-183`). Preservar `no_file` exigiria manter uma linha
  tombstone ou mudar o resolver do player — ambos fora desta lane (ban-list: sem código de
  player/web). O `file.removed` continua sendo a prova de que o arquivo saiu.
