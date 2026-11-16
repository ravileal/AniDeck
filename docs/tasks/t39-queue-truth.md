# T39 — A fila nunca mente sobre uma transferência parada

Branch: `feat/queue-truth`.

O sintoma que o usuário descreve como "o download do EP está sempre bugando" tem duas causas
medidas no sandbox, e as duas fazem a fila **mentir**: uma transferência morta fica `published`
para sempre, e um release recusado por falta de peers no momento errado vira recusa permanente.

## Causa 1 — um torrent pausado é lido como saudável

Fato medido (15/nov, sandbox): a linha `fea93416-a795-4656-a559-26daef245a0b` (série 3, S1E1) foi
criada em `2026-11-08T00:44:49Z`, e oito dias depois continua `state='published'`, com

```
health_verdict: stopped
health_details: {"percent":0,"peersConnected":0,"status":0,"statusName":"stopped",
                 "idleSeconds":695038,"reason":"status stopped, not downloading"}
strikes: 0
```

O watchdog roda a cada 60 s (11.262 ticks entregues até 15/nov) e **nunca** fecha essa linha, porque
`BAD_TORRENT_HEALTH_VERDICTS` (`apps/api/src/queue/dto/torrent-health.dto.ts`) é
`['no_peers', 'idle', 'missing']`: `stopped` não está lá, então `judge()`
(`apps/api/src/queue/torrent-watchdog.service.ts`) trata o veredito como bom, **zera os strikes** e a
linha volta a ser julgada no minuto seguinte, para sempre.

Por que o torrent está `stopped`: `executor/scripts/transmission-add.sh` adiciona o torrent pausado e
só inicia depois de selecionar os arquivos; quando a metadata não chega dentro de
`TRANSMISSION_ADD_METADATA_TIMEOUT` (40 s) ele deixa o torrent **pausado** de propósito (T31.2). No
client isso é `status 0` / `stopped`, indistinguível de "usuário pausou" — mas nunca é saúde: um
torrent parado e incompleto não vai baixar nada.

Regra que passa a valer: **`stopped` só é saudável quando o download está completo**
(`percent >= 100`; nesse ponto o comando já responde `complete`, então na prática `stopped` é sempre
ruim). `stopped` incompleto passa a acusar, somar strike, e na exaustão da cadeia a linha vai para
`failed` — a transferência morta deixa de ser invisível.

## Causa 2 — `no_healthy_peers` na blocklist é recusa permanente

Fato medido: a tabela `blocklist` tem **12 linhas, todas com `reason='no_healthy_peers'`**, escritas
entre 7 e 14/nov. `GrabService` responde `409 release_blocked` para um infohash bloqueado
(`apps/api/src/queue/grab.service.ts`), e nada expira uma linha dessa tabela — só mão humana. Resultado:
um release que perdeu peers por alguns minutos não pode mais ser baixado nunca, e o usuário lê isso
como "não conseguiu baixar", mesmo com o torrent vivo no indexer.

"Sem peers agora" é a definição de transitório: os peers voltam. A regra passa a ser a mesma que já
vale para `download_dir_missing` (`apps/api/src/importer/importer.service.ts`): **não é motivo de
blocklist**. O `swap` continua bloqueando a cadeia daquele infohash pela tabela de swaps, que é o que
impede o loop, e a recusa à retentativa imediata continua sendo o `409` da cadeia — o que deixa de
existir é a recusa eterna.

As 12 linhas existentes são removidas por migration (`reason='no_healthy_peers'`, nada mais).

## Owner paths

- `apps/api/src/queue/dto/torrent-health.dto.ts` — o predicado que decide "veredito ruim" passa a
  receber o veredito inteiro (precisa de `percent`), não só a string
- `apps/api/src/queue/torrent-watchdog.service.ts` — `judge()` usa o predicado novo
- `apps/api/src/queue/torrent-watchdog.service.spec.ts` — casos novos (e o caso antigo que afirma
  `stopped` saudável é reescrito com a regra medida, nunca apagado)
- `apps/api/src/queue/torrent-swap.service.ts` — para de escrever `no_healthy_peers` na blocklist
- `apps/api/src/db/migrations/20261116000001_blocklist_transient_peers.ts` (novo) + `migrations/index.ts`
- `test/db/migrations.spec.ts` e `test/db/lifecycle.spec.ts` — contagens e a lista de nomes de
  migration são **hardcoded**: subir junto, no mesmo commit
- `docs/contracts.md`, `README.md` — a política de blocklist com a regra nova
- este arquivo

Nada além disso: sem mudança de web, sem mudança de scorer, sem novo endpoint, sem tocar em
`executor/` (é o repo media-stack, outra lane — o executor continua correto ao reportar `stopped`).

## Testes

- `isBadHealth` / `judge()`: `stopped` com `percent: 0` acusa e incrementa strike; `stopped` com
  `percent: 100` não acusa; `no_peers`/`idle`/`missing` mantêm o comportamento atual; `healthy`
  continua zerando strikes.
- Na exaustão (`maxSwaps`), uma linha `stopped` incompleta termina `failed` com
  `lastError='no_healthy_peers'`.
- `TorrentSwapService`: depois do swap, não há linha nova em `blocklist` para o infohash descartado.
- Migration: `down()` restaura as linhas removidas? Não — `down()` recria a tabela como estava
  estruturalmente (nenhum dado é inventado); documente isso no arquivo.
- Gate cache-less verde (`node scripts/gate.sh` → `GATE: PASS`), contagens de teste citadas no
  `## Measured acceptance`.

## Measured acceptance (preencher com números reais)

- `GATE: PASS` com `Tests N passed` por projeto.
- Sandbox com a imagem reconstruída: a linha `fea93416-…` sai de `published` sozinha (watchdog fecha
  em ≤ `strikes` × 60 s) — citar `strikes`, `health_verdict` e o `state` final lidos no banco.
- `POST /api/v1/queue` para um infohash que estava nas 12 linhas antigas responde 2xx/409-de-cadeia,
  nunca `409 release_blocked` por blocklist; citar o par (antes/depois) com o mesmo `releaseId`.
