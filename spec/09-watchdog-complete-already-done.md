# Spec 09 — Watchdog completa download cujo torrent já estava 100%

Leia `~/AGENTS-DEVELOPMENT.md` inteiro antes de começar.

## Contrato

Bug ao vivo no EP 11 de Super no Ura: o torrent do pack (hash `7345fecf…`) já estava 100%/Seeding antes do `POST /watch`. O `on-torrent-done` do Transmission não se repete para torrent já concluído, então `download.completed` nunca é publicado. O item `b57f4a94…` fica `published` para sempre; o card diz “Sem confirmação do cliente de download” e a thumb carrega do torrent.

O watchdog já tem todos os fatos: a cada 60 s consulta o health e vê `verdict:'complete'`, `percent:100`, `found:true` — mas `isBadHealth` devolve `false` e o único efeito é `updateHealth({strikes:0})`. O reconcile também vê o hash e faz `continue`. Nenhum dos dois chama o import.

Corrigir:

1. Quando o health do watchdog diz que o torrent está completo (`verdict:'complete'` ou `stopped` a 100%, `found:true`) e a linha está `published` com `state` ativo, chamar **`QueueEventService.complete()`** — a reentrada segura, com `completionState` e resolução por `download_id`/hash. **Não** republicar `download.completed` (isso fere `docs/architecture.md:265`).
2. Injetar `QueueEventService` no `TorrentWatchdogService` e atualizar o wiring do módulo. O `complete()` é idempotente: se o item já foi importado, não duplica import nem evento.
3. O veredito `torrent_missing` continua intacto para hash ausente sem DELETE; strikes/swap continuam como estão para os demais vereditos.
4. O caminho do `watch`/player que trata “100%” como `phase:'ready'` (`watch.preparer.ts:82-107`) fica registrado como contribuidor, mas **fora do escopo** — não injetar publisher no watch.

## Owner paths (somente estes)

- `apps/api/src/queue/torrent-watchdog.service.ts`
- `apps/api/src/queue/torrent-watchdog.service.spec.ts`
- `apps/api/src/queue/queue.module.ts`
- `apps/api/src/queue/queue.events.ts` (só se precisar de helper de payload)

## Ban-list

- `apps/web/**`
- `packages/**`
- `docs/**`
- `apps/api/src/watch/**`
- `apps/api/src/player/**`
- `/home/ravi/projects/media-stack/**`

## Critério de aceite

- Teste falhando antes e passando depois: linha `published`, health `verdict:'complete'`, `percent:100`, `found:true` → `complete()` chamado, importer acionado, linha transiciona para `importing|imported`; asserção positiva e negativa (não há novo `download.completed`, não há strikes, não há swap).
- Idempotência: segunda chamada com a linha já `imported` não importa de novo.
- `torrent_missing` com hash ausente sem DELETE continua gerando `failed`.
- Fases ANTES/DURANTE/DEPOIS no observável da API (linha, importer, eventos).
- `NX_SKIP_NX_CACHE=true node scripts/gate.sh` → `GATE: PASS` com número real.
- UM commit em `fix/watchdog-complete-already-done`, mensagem convencional, `git add` com caminhos explícitos, `git status` limpo.
