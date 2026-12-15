# DL-13 — emissão de `downloading` pelo acompanhamento (fix)

Base: `f1cb07604b4242a51e02850d4a4d977d1a1b8ef4`
(`fix/web: fall back to the numeric placeholder when an episode thumb fails`),
branch `fix/queue-emit-downloading`.

## Seam (existente, sem mudança de lugar)

O `TorrentWatchdogService.runOnce` já sonda a saúde dos itens
`published`/`downloading` com infohash (`dueRows`), obtendo
`TorrentHealth {percent, rateDownload, idleSeconds, verdict}` por hash.
O `judge()` persistia a saúde e só transicionava em conclusão
(`isFinished` → `complete()`) ou falha/swap — nunca emitia
`published -> downloading`, embora o estado downstream já existisse
(o watchdog já julgava os dois estados). A emissão entra no
`judge()`, depois do caminho de conclusão e antes dos strikes:

- emite `queue.transition(id, 'downloading', {})` **uma vez** quando o
  estado atual é `published` e o probe testemunha progresso
  (`percent > 0 || rateDownload > 0`);
- o guarda de estado impede repetir por amostra e regredir; pausados não
  chegam (`dueRows` os exclui); sem progresso observado, nada emite;
- conclusão segue só no 100% + importação (`isFinished`/`complete`),
  intacta (DL-03): item que completa na primeira sonda vai
  `published -> importing` direto, como já permitia o contrato.

## Testes (RED → GREEN, medidos)

- RED: teste novo do spec do watchdog afirmando a emissão única —
  `expected transition called 1 times, got 0` (45 passam, 1 falha).
- GREEN: mesmo spec **46/46**; suíte completa do projeto api via
  `nx test api` verde. Duas expectativas existentes ajustadas de forma
  nomeada para a nova transição legítima (keep-probing S56 e teto de
  swaps), sem relaxar nenhuma outra asserção.
- Imagem e2e: `anideck-api:e2e-dl13-<sha7>` (nunca `latest`), digest
  registrado no relatório da frente no media-stack.
