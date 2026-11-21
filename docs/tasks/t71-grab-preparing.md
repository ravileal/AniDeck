# T71 — Baixar um EP: loading até o torrent estar processado, sem erro de timeout no meio

Branch: `fix/grab-preparing`. Alvo: `apps/api/src/series/**`, `apps/api/src/player/**`, `apps/api/src/queue/**`, `apps/web/src/api/series.ts`, `apps/web/src/tv/TvSeriesPage.tsx`, `apps/web/src/pages/SeriesPage.tsx` (+ testes).

Queixa, verbatim:

> *"Ao tentar baixar um EP, ele fica em loading por um tempo depois aparece 'Sem conexão com o tracker' 'signal is aborted without reason'. Mas depois consigo tentar dar play e inicia. Então ele parece não estar carregando a tempo, mas verifique qual o motivo. Eu queria q ficasse em loading até resolver a parte de processar o início do torrent, depois iniciaria o download."*

## O que está acontecendo hoje (cadeia real, medida no código)

1. `POST /series/:id/episodes/:season/:number/watch` faz tudo **dentro da requisição**: `listTorrents` (≤8 s), `addTorrent` (≤4 s, e o player pode esperar até 60 s por metadados do lado dele), novo `listTorrents` (≤8 s) e `playbackFor` (≤8 s). Cada etapa tem teto próprio, mas a soma não tem: quando o player demora, a requisição passa dos **30 s** do orçamento do cliente (`WATCH_REQUEST_TIMEOUT_MS`, `apps/web/src/api/series.ts:291`).
2. Ao estourar, o cliente aborta e o UI mostra `error.status === 0` → **"Sem conexão com o tracker"** com a descrição sendo a mensagem crua do DOM: **"signal is aborted without reason"** (`series.ts:428-429`). O servidor continua e termina o add — por isso o play funciona depois.
3. Resultado percebido: loading → erro falso → depois funciona. O usuário não quer erro nenhum nesse caminho: quer loading até o início do torrent estar processado.

## Regra nova

- **A submissão não espera o player.** `watch` (e o download puro, se existir rota equivalente) responde **assim que a linha da fila existe**, devolvendo `202` com `{ queueItemId, state: 'preparing' }` (ou o payload atual de playback quando o torrent já está presente e tocável — o caminho "já baixado" continua instantâneo).
- O add do torrent + a resolução de playback seguem em **background**, atualizando o estado daquela linha da fila.
- A fila expõe fases explícitas e estáveis: `queued` → `preparing` (add do torrent / esperando metadados) → `downloading` → `importing` → `imported`, e `failed` com motivo. As fases aparecem tanto no stream/`GET /queue` quanto no episódio dentro de `GET /series/:id` (o TV já lê `data-pending`).
- **UI:** clicar em baixar/assistir entra em loading imediatamente e **permanece** enquanto a fase for `preparing`, passando a progresso de download quando a fase virar `downloading`. Só aparece erro quando a fase for `failed`, com o motivo da fila. Nada de "Sem conexão com o tracker" nem de mensagem crua de `AbortError` por tempo: `timeout` de submissão significa "ainda preparando", e a UI volta a consultar a fila.
- Se o player estiver de fato fora, o erro vem como `failed` com motivo (`player_unavailable`), não como timeout de cliente.

## Aceite medido

- `POST …/watch` num episódio sem arquivo responde em **< 500 ms** com `202` e `state: 'preparing'` (medir `time_total` real e colar).
- A linha da fila sai de `preparing` para `downloading` sozinha, e `GET /series/:id` reflete a fase no episódio (colar as duas leituras, com horário).
- Teste que falha hoje: com o add do player atrasado além de 30 s (player stubado), a rota responde 202 imediatamente, a fase fica `preparing`, e nenhum erro é emitido ao cliente; quando o add conclui, a fase vira `downloading`.
- Teste de UI: durante `preparing` não há erro na tela; a mensagem de aborto não aparece em nenhum caminho; `failed` mostra o motivo.

## Notas

- Não afrouxar os tetos internos do player (eles existem para o "Assistir" não travar); o que muda é a rota não bloquear no conjunto.
- `app/main.py` do player não precisa mudar.
