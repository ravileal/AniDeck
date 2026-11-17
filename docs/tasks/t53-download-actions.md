# T53 — Baixar e baixar-e-assistir funcionam, e o erro diz o motivo

Branch: `fix/download-actions`. Alvo: `apps/web/src/tv/TvSeriesPage.tsx`, `apps/web/src/tv/tvSeriesApi.ts`, `apps/web/src/pages/**` (caminho de download) e `apps/api/src/queue/**` se o 409 estiver errado.

Queixa do usuário, palavra por palavra: *"baixar não tá sendo possível ainda. Sempre aparece erro 'não foi possível baixar'. Assistir direto tbm da erro 'a fila já tem este download'."*

## Os dois defeitos, medidos

1. **Mensagem genérica na TV.** `apps/web/src/tv/TvSeriesPage.tsx:828` ainda cai em `'não foi possível baixar'`. O desktop já tem `episodeFailureNotice` (`apps/web/src/api/series.ts:331-374`) com motivo por código; a TV não usa. Regra: a TV usa o mesmo mapeamento, e todo motivo tem texto próprio e ação (`no_release` → "procurar de novo"; `release_blocked` → motivo da blocklist; `not_monitored` → dizer que o EP está desmarcado; `indexers_unavailable` (502) → "os indexadores não responderam"; `player_disabled` (503) → "o player está fora do ar"). O texto genérico não pode existir em nenhuma superfície.
2. **409 "a fila já tem este download" para um episódio sem arquivo.** Causa: a fila trata linha terminal (`imported`/`importing`) como "já na fila". Consequência real: excluir um episódio e pedir de novo é impossível — exatamente o que o usuário está tentando fazer. Regra: **um episódio sem arquivo nunca pode ser bloqueado por uma linha terminal antiga.** O grab deve reciclar/reabrir a linha terminal daquele episódio (mesma linha, novo estado, novo release) ou criar uma nova; 409 só quando existe download **ativo** (queued/downloading/paused) para o mesmo episódio. Corrigir no servidor (fonte da verdade) e refletir na UI, que hoje mostra "Na fila de downloads" para `imported`.

## Escopo funcional a provar (as duas portas)

- Biblioteca (card → episódios → Baixar) e TV (linha do EP → Baixar): os dois criam o download e a linha passa a mostrar progresso real.
- "Baixar e assistir": quando o arquivo já existe, abre o player; quando não existe, enfileira e abre o player assim que ficar disponível, sem duplicar linha.
- Baixar um episódio **sem monitoramento**: hoje "Baixar" ignora o flag e "Baixar e assistir" recusa com `409 not_monitored`. Regra única: baixar explícito (ação do usuário) sempre vale e, se possível, reativa o monitoramento daquele EP — ou recusa com texto claro nas duas portas, igual para os dois verbos.

## Owner paths

`apps/web/src/tv/TvSeriesPage.tsx`, `apps/web/src/tv/tvSeriesApi.ts`, `apps/web/src/api/series.ts` (mensagens e helpers), `apps/web/src/api/queue.ts`, `apps/web/src/pages/components/SeriesCard.tsx` e `LibraryPage.tsx` só na parte do download, `apps/api/src/queue/*.controller.ts`, `queue.service.ts`, `db/repositories/queue.repository.ts`, `apps/api/src/watch/watch.service.ts`, os `.spec.ts` correspondentes, `docs/contracts.md`.

## Measured acceptance

- `GATE: PASS` sem cache sob `MemoryMax=6G`.
- Teste de servidor: linha `imported` para S1E1 + grab do mesmo episódio → **não** 409; linha `downloading` + grab → 409 com motivo `already_active`; EP sem monitoramento + grab explícito → comportamento único definido acima.
- Teste de web (TV e biblioteca): cada motivo produz texto próprio; nenhum caminho renderiza "não foi possível baixar".
- Prova viva no sandbox: excluir um episódio e baixar de novo pelo caminho que o usuário usa (log da fila com id e estado).
