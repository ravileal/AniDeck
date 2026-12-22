# E2E da fila de download

Prova de ponta a ponta, contra um cliente BitTorrent **real**, que o episódio em
espera aparece como **Fila de download**, que **Furar fila** o leva ao topo da
fila do cliente, que ele começa quando a vaga abre, que a operação é idempotente
e que **Remover da fila** tira só aquele item.

Não roda no gate normal (`node scripts/gate.sh`): ele precisa de daemon Docker,
de um tracker local e de ~360 MiB de fixture, que a CI não tem. Por isso é
opt-in explícito.

## Fake Transmission vs Transmission real

Há dois clientes de teste para a fila, com papéis distintos e complementares:

| | `tests/fake-transmission/` (double) | `scripts/e2e-queue.sh` (real) |
| --- | --- | --- |
| O que simula | O **RPC** do Transmission: metadados, `files`/`fileStats`, progresso, swarm, fila | Um cliente BitTorrent de verdade + tracker local + bytes reais |
| Velocidade | Milissegundos, determinístico, roda no gate (`contracts` + testes da API) | Segundos, precisa de Docker/fixture, opt-in |
| Prova | Contrato da API sobre socket HTTP real (`TransmissionClient`, rotas de fila, watchdog/cancel/retry) sem rede | O fio inteiro: grab → hub → executor → Transmission → done hook → import |
| Limite | Não move bytes nem fala tracker/BitTorrent | Não cobre a matriz de configurações de torrent (pack faltando/duplicado, metadata atrasada, falhas de RPC) |

O double **não substitui** o E2E real: ele cobre a superfície de configurações e falhas que o
Transmission real não reproduz de forma determinística. O E2E real continua sendo a prova de fio.
Detalhes, schema de cenário, presets e a API de controle: [`tests/fake-transmission/README.md`](../tests/fake-transmission/README.md).

## Como rodar

```bash
QUEUE_E2E=1 bash scripts/e2e-queue.sh
```

Rode com `bash` (o script usa arrays e `set -euo pipefail`; zsh sem aspas não
divide variáveis do mesmo jeito). O script imprime `ok:` por prova, e termina em
`QUEUE_E2E: PASS` ou `QUEUE_E2E: FAIL <passo> (<motivo>)`.

Variáveis úteis:

| variável | padrão | para quê |
| --- | --- | --- |
| `QUEUE_E2E_DIR` | `/tmp/anime-queue-e2e` | diretório da execução (precisa ficar sob `/tmp`) |
| `QUEUE_E2E_KEEP` | `0` | `1` guarda o diretório (e os logs) mesmo em sucesso |
| `QUEUE_E2E_BASE_COMMIT` | `99194a1^` | commit sem a feature, usado no passo "bite" |
| `QUEUE_E2E_API_PORT` | `19099` | porta da api |
| `QUEUE_E2E_HUB_PORT` | `19100` | porta do hub/tracker SSE |
| `QUEUE_E2E_WEB_PORT` | `18580` | Vite desta branch |
| `QUEUE_E2E_BITE_PORT` | `18581` | Vite do commit base |
| `QUEUE_E2E_TRACKER_PORT` | `18582` | tracker HTTP (publicado pelo sandbox) |
| `QUEUE_E2E_TX_PORT` | `18595` | RPC do Transmission cliente |
| `QUEUE_E2E_SEED_PORT` | `18696` | RPC do Transmission semeador |

As sete portas são conferidas livres **antes** de qualquer container subir e
conferidas livres de novo no teardown.

## O que ele monta

Tudo nasce sob `QUEUE_E2E_DIR` e morre no trap, inclusive quando o run falha:

- **client** — Transmission 4.1.3 real, `download-queue-enabled=true`,
  `download-queue-size=1`: um download por vez, o resto na fila do cliente;
- **seed** — outro Transmission com os três torrents completos (120 MiB cada);
- **sandbox** — tracker HTTP mínimo (os peers só se acham por ele: DHT, PEX e
  LPD estão desligados) e o SSE `download.progress`, amostrado do RPC do cliente
  real, no mesmo contrato que o hub de produção usa;
- **api** — a api compilada deste checkout, servindo a fixture criada no SQLite
  da execução;
- **web** — o Vite desta branch e, no passo "bite", o do commit `99194a1^`.

## As provas

Todas são de **estado** — RPC do Transmission, JSON da api ou DOM do Chromium —
e nunca de `grep` no log:

1. o cliente deixa um torrent baixando (status 4, posição 0) e dois na fila
   (status 3, posições 1 e 2);
2. `GET /api/v1/queue` carrega `queuePriority`/`jumpedAt`; o SSE da api relaya
   status 3 para as linhas em espera (o fato de que a tag depende);
3. no Chromium, E02/E03 mostram **Fila de download**, **Furar fila** e
   **Remover da fila**; E01, que está baixando, não mostra nenhum dos três e
   mantém os controles normais (**Opções de download** e **Cancelar o download**);
4. o mesmo spec rodado contra `99194a1^` falha **na asserção da tag**, com a
   mensagem `episode N must wear the "Fila de download" tag: this build
   classifies no download as waiting` — a asserção morde. O script lê o
   relatório JSON do Playwright e só aceita essa falha: exatamente um teste, uma
   tentativa, falho, com essa mensagem. Timeout, `TypeError`, browser que não
   abriu ou spec que não rodou reprovam o passo (`FAIL bite`) em vez de contar
   como mordida;
5. clicar em **Furar fila** (na UI) leva o torrent a `queuePosition 0` no
   cliente e a linha volta aos controles normais;
6. repetir o `POST /jump` mantém o mesmo `jumpedAt`/prioridade e não mexe no
   cliente (idempotência);
7. liberar a vaga (parar E01) faz o torrent furado começar (status 4) e o outro
   seguir em espera (status 3);
8. clicar em **Remover da fila** tira só aquele torrent do cliente: ele some do
   RPC, o que está baixando continua status 4 com o mesmo progresso (bytes à
   esquerda não aumentam) e a linha da api fica `cancelled`.

## Limpeza

O trap remove containers, rede docker, worktree temporário e o diretório da
execução, e espera as sete portas voltarem a ficar livres. Em sucesso o diretório
some; em falha ele também some, a menos que `QUEUE_E2E_KEEP=1` seja definido —
aí o caminho é impresso para inspeção dos logs. Duas execuções seguidas devem
passar: é o teste de idempotência do próprio script.

## Quando falhar

- `QUEUE_E2E: FAIL ports` — alguma das sete portas está ocupada; troque a
  variável correspondente ou derrube o processo antigo.
- `QUEUE_E2E: FAIL peers` — o cliente não recebeu bytes: confira se o tracker do
  sandbox subiu (`docker logs queue-e2e-sandbox`) e se as imagens
  `lscr.io/linuxserver/transmission` estão em cache.
- `QUEUE_E2E: FAIL ui` — o log do Playwright está em `ui-current.log`,
  `ui-jump.log`, `ui-remove.log` ou `ui-bite.log` dentro do diretório da
  execução (use `QUEUE_E2E_KEEP=1` para mantê-lo). No passo da mordida o mesmo
  diretório guarda `ui-bite.json`, o relatório que o script checou.
- `QUEUE_E2E: FAIL bite` — a ref de `QUEUE_E2E_BASE_COMMIT` não existe neste
  repositório (validada antes de qualquer container subir), o commit escolhido
  já tem a tag, o bundle antigo **passou** a asserção (o spec não morde), ou a
  falha antiga não foi a asserção da tag (o motivo aparece entre parênteses).
  Nenhum desses casos conta como mordida.
