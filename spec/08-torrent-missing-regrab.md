# Spec 08 — Re-download após DELETE não pode retomar uma row sem torrent

Leia `~/AGENTS-DEVELOPMENT.md` inteiro antes de começar.

## Contrato

Sequência real no EP 10 de Super no Ura (pool de 4 séries):
1. DELETE do arquivo publica `file.removed` com `torrent_action:'remove'`; o executor remove o torrent do cliente.
2. A queue row antiga (`449fc9e4…`) **continua ativa** — `series.removal.episode.queue.ts:48` devolve `kept` para todo estado não-terminal.
3. `POST /watch` vê `isGrabActiveState(episode.download?.state)` (`watch.service.ts:85-87`) e chama `resume` (`watch.resume.ts:34-50`), que só prepara o player na row antiga; não publica `download.queued` novo nem re-adiciona o torrent.
4. O watchdog/reconciler encontra `queued|published` com hash v1 ausente em `listTorrentHashes` (`queue.reconcile.ts:65-70,100-109,143-147`) e marca `failed/torrent_missing` — o que o usuário vê.

Corrigir no repo anime-tracker:

1. **DELETE com `torrent_action:'remove'` precisa retirar a row do estado ativo.** Ela não pode continuar sendo o `download` ativo do episódio. Usar o campo `download_removed_at` (`queue-items.write.ts:177`) e/ou estado terminal, com nome honesto; a decisão deve ser observável via `/api/v1/series/:id` e via eventos. Um DELETE parcial não pode deixar o episódio “baixando” sem torrent.
2. **`POST /watch` após essa remoção deve re-grabar**, não retomar: novo queue item id, `download.queued` publicado com `episodes` contendo o episódio, `grabbed` não vazio, e nenhuma preparação/escrita na row antiga. A deduplicação do hub por id continua valendo (`grab.service.spec.ts:519-522`).
3. O reconciler continua honesto — `torrent_missing` deve continuar sendo o veredito quando o torrent realmente desaparece sem um DELETE. Não alterar `queue.reconcile.ts`.
4. Contratos HTTP inalterados: DELETE 204 no sucesso; `POST /watch` 202 com `state:'preparing'` no novo item.

## Owner paths (somente estes)

- `apps/api/src/series/series.removal.episode.queue.ts`
- `apps/api/src/series/series.removal.episode.ts`
- `apps/api/src/series/series.torrent.ts`
- `apps/api/src/watch/watch.service.ts`
- `apps/api/src/watch/watch.resume.ts`
- `apps/api/src/watch/watch.deps.ts`
- `apps/api/src/queue/grab.service.ts`
- `apps/api/src/queue/grab.extend.ts`
- `apps/api/test/series/episode-lifecycle.spec.ts`
- `apps/api/src/watch/watch.service.spec.ts`
- `apps/api/src/queue/grab.service.spec.ts`

## Ban-list

- `apps/web/**`
- `/home/ravi/projects/media-stack/**`
- `apps/api/src/queue/queue.reconcile.ts`
- `apps/api/src/player/**`
- `packages/**`
- `docs/**`

## Critério de aceite

- Teste falhando antes e passando depois: delete com `torrent_action:'remove'` → a row antiga não é mais o `download` ativo do episódio; asserção positiva (marca/estado novo) e negativa (sem `isGrabActiveState`).
- Teste falhando antes e passando depois: `POST /watch` após remoção → 202, id **novo**, `download.queued` publicado, `grabbed` não vazio, row antiga intocada. Reescrever a expectativa de `episode-lifecycle.spec.ts:260-285`, que hoje afirma o inverso.
- Teste confirmando que `torrent_missing` continua sendo emitido quando o torrent some sem DELETE.
- Fases ANTES/DURANTE/DEPOIS no observável da API (resposta, evento, linha no banco), com asserção positiva e negativa.
- `NX_SKIP_NX_CACHE=true node scripts/gate.sh` → `GATE: PASS` com número real.
- UM commit em `fix/torrent-missing-regrab`, mensagem convencional, `git add` com caminhos explícitos, `git status` limpo.
