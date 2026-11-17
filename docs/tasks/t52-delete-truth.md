# T52 — Excluir apaga de verdade: arquivo, progresso e o torrent do player

Branch: `fix/delete-truth`. Alvo: `apps/api/src/**` + `apps/web/src/pages/SeriesPage.tsx` (só leitura de estado).

Queixa do usuário, palavra por palavra: *"ao excluir item, ele continua com marcação de tempo assistido em vez de voltar o ponto original. E quando dou play, ele inicia. Ou seja não deletou."*

## Causa já medida (não redescobrir, corrigir)

1. `apps/api/src/db/repositories/episode.repository.ts:151` — `removeFile()` apaga `episode_files` e zera `has_file` **mas não apaga `episode_progress`**. O método que fazia isso (`deleteFile()`, `:135`) virou código morto. Resultado: o tempo assistido (e o ✓ de assistido) sobrevive à exclusão e volta a aparecer quando o episódio é reimportado. `docs/contracts.md` afirma o contrário — o contrato está certo, o código não.
2. O torrent do **player** (`anime-sandbox-player`) não é removido em nenhum caminho: o evento de exclusão só oferece `keep`/`remove` para o Transmission do stack (`series.service.ts:461-479`). O player segue com a cópia e o HLS em cache, então "dar play e iniciar" continua possível mesmo com a linha sem arquivo. A única proteção hoje é o carimbo `removedEpisodes`, que é memória de linha e nunca é limpo (`queue.repository.ts:523`).

## O que implementar

- `removeFile()` numa transação única: apaga `episode_progress`, apaga `episode_files`, zera `has_file` — e o progresso some do enriquecimento (`episode-list.enricher.ts`) na mesma leitura.
- Porta nova para o player: apagar/parar a sessão e o cache HLS daquele arquivo (`DELETE`/`stop` no player), chamada no mesmo fluxo da exclusão; se o player estiver fora do ar, a exclusão **não** falha — registra e tenta de novo no próximo ciclo, mas o estado da API nunca pode dizer "pronto".
- `removedEpisodes`: precisa ser limpo quando o episódio volta a ter arquivo (import novo) e quando a linha que o carrega é reciclada; hoje só cresce.
- `GET …/episodes/<id>/playback` depois da exclusão: `enabled:false` com motivo, independentemente de o player ainda ter cache; e `enabled:true` só com verificação real do arquivo (não com URL montada do config — hoje `filePlayback` devolve `enabled: hls !== null` mesmo quando o player recusou).
- TV e desktop: depois de excluir, a linha recarrega do servidor e volta ao estado original (ícone de play + "Baixar"), sem tempo assistido e sem ✓.

## Owner paths

`apps/api/src/db/repositories/episode.repository.ts`, `apps/api/src/series/series.service.ts`, `apps/api/src/player/player.service.ts`, `player.client.ts`, `player.port.ts`, `apps/api/src/db/ports.ts`, `apps/api/src/queue/queue.repository.ts` (limpeza de `removedEpisodes`), `apps/api/src/series/series.episodes.ts`, migrações em `apps/api/src/db/migrations/` se precisar de coluna para o veredito persistido, os `.spec.ts` correspondentes, `apps/web/src/pages/SeriesPage.tsx` só se precisar forçar reload da linha, `docs/contracts.md`.

## Measured acceptance

- `GATE: PASS` sem cache (`NX_SKIP_NX_CACHE=true`), sob `MemoryMax=6G`.
- Teste com arquivo real em disco: excluir → arquivo ausente, `episode_progress` ausente, `has_file=0`, playback `enabled:false`; reimportar → progresso começa em zero.
- Teste do player com cache: simular player com a cópia (stub que responde ao ref) e provar que o playback recusa e que o stop do player foi chamado.
- Prova viva no sandbox permitida **só** com um episódio de fixture: colar os JSONs antes/depois.
