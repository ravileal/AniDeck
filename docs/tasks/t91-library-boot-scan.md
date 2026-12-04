# T91 — Scan da biblioteca no boot

Branch: `bootscan`.

## Problema

Relato do dono: *"ao add a stack num dir que já tem animes, ela deveria já ler os animes e reconhecer
os eps que ele tem hoje"*. Medido: **não existia scan no boot.** O único caminho era
`POST /api/v1/library/scan`, chamado à mão — o único `onModuleInit` do api era o do
`queue/torrent-watchdog.service.ts`. Consequência numa instância real (pasta com três séries de 9, 6 e
2 arquivos): as séries só apareceram porque um operador rodou o scan; uma stack nova apontada para
uma pasta cheia subia sem episódio nenhum, e `▶ Assistir` respondia "nada para assistir" sobre
arquivos que estavam ali.

O caminho existia e era bom — o que faltava era um gatilho.

## Desenho

1. **`importer/library-boot-scan.service.ts`** (novo) — o gatilho. `onApplicationBootstrap` chama
   `void start()`; `start()` é memoizado (`this.run ??= this.scanOnce()`), então uma segunda chamada
   espera a corrida em voo em vez de iniciar outra. Uma única `scan({ adopt: true })` no
   `LibraryScanService` — **não** existe segunda implementação da varredura.
2. **Não trava o boot.** O hook do Nest roda *antes* do servidor começar a escutar, então ele apenas
   dispara e retorna; a varredura segue em paralelo e `/health` responde durante ela. Um erro
   (`library_path_missing` numa instalação nova, pasta ilegível, falha de banco) vira uma linha de
   `warn` — nunca um boot falho.
3. **Serializado.** `LibraryScanService.scan()` encadeia as corridas (`tail`): boot e
   `POST /api/v1/library/scan` nunca varrem a mesma árvore ao mesmo tempo. Contra o importador, a
   escrita passou a ser um insert condicional (`EpisodeRepository.saveFileIfAbsent` →
   `onConflict(episode_id).ignore()`): linha que o importador escreveu enquanto o scan andava não é
   sobrescrita, e o arquivo conta como `skipped`.
4. **Ligado por padrão, desligável.** `LIBRARY_SCAN_ON_BOOT` (default `1`) entra no `AppConfig` pelo
   mesmo leitor `0`/`1` dos outros switches (`config.switch.ts`). `0` mantém a rota manual como único
   caminho.
5. **Log com números.** Ao terminar:
   `library boot scan finished in <ms>: N file(s) scanned, N linked, N skipped, N ambiguous, N series
   adopted (N with metadata pending)`; ao falhar, `library boot scan did not run (<motivo>)`; desligado,
   `library boot scan disabled by LIBRARY_SCAN_ON_BOOT=0`.
6. **Idempotente em restart.** O scan em si já era (segunda passada é toda `skipped`, `adopt`
   reencontra a série criada pela chave normalizada e pelo índice único); o teste de boot duplo prova
   que a segunda subida não cria série nem vínculo novo.

Refatorações necessárias para caber no ratchet de qualidade (nenhum comportamento muda): o write do
scan saiu do serviço para `library-scan.link.ts` (`LibraryLinker`), o literal da linha de
`episode_files` foi para `db/rows/episode-file.row.ts`, e `readApiPort` passou a usar o `readInteger`
compartilhado.

## Aceite (provar)

1. `apps/api/src/importer/library-boot-scan.service.spec.ts` — unitário do gatilho: dispara uma vez e
   retorna antes de terminar; segunda chamada não inicia outra corrida; `LIBRARY_SCAN_ON_BOOT=0` não
   varre; falha não rejeita; e o **segundo boot** sobre a mesma pasta registra `0` e não duplica série
   nem vínculo.
2. `apps/api/test/importer/library-boot-scan.spec.ts` — ponta a ponta: `AppModule` real, banco vazio,
   `LIBRARY_PATH` com duas pastas (3 arquivos) → após o boot `GET /api/v1/series` devolve as duas
   séries e `GET /api/v1/series/:id/episodes` devolve os episódios com `file.path` igual ao caminho no
   disco — **sem nenhum POST manual**. O segundo spec prova o boot order: com um scan que não termina
   sozinho, `/health` responde 200 com a varredura em andamento.
3. `apps/api/test/db/episode.repository.spec.ts` — `saveFileIfAbsent` devolve `true` uma vez e `false`
   depois, sem substituir a linha existente.
4. `node scripts/gate.sh` → `GATE: PASS`.
