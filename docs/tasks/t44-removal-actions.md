# T44 — Remover anime da biblioteca e apagar episódio, de onde o usuário está

Branch: `feat/removal-actions`.

Queixa: "deveria ter forma de deletar EP e remover anime da biblioteca". A API já cobre as duas
coisas; a interface esconde uma atrás de um controle que anuncia o contrário e não tem a outra.

## Medido

**A API existe e está correta:**

- `DELETE /api/v1/series/:id?deleteFiles=false` (`series.controller.ts:140-147`).
- `DELETE /api/v1/series/:id/episodes/:season/:number/file` (`:174-182`) — desvincula o arquivo, publica
  `file.removed` com `torrent_action` pack-aware e derruba as recusas `target_exists` da série
  (`series.service.ts:433-442`).
- `DELETE /api/v1/queue/:id/file` (`queue.controller.ts:85-90`) — payload do torrent (caller é a lane T43).

**A interface não alcança:**

- `removeSeries` (`apps/web/src/api/series.ts:100`) só é chamada em `SeriesModeModal.tsx:270-272`
  ("Remover da lista"); `api.deleteSeries` direto só em `SeriesPage.tsx:905-930`. Ou seja: remover o
  anime existe **apenas na tela de detalhe**.
- Na biblioteca, a remoção está atrás do ícone de marcador rotulado `Monitorar {título}`
  (`components/SeriesCard.tsx:95-107` → `LibraryPage.tsx:86-92`) — um controle que anuncia o oposto do
  que faz quando a série já está monitorada.
- `deleteEpisodeFile` (`api/series.ts:129-138`) só é usado em `SeriesPage.tsx:793-800`, com o botão
  "Excluir" restrito a `status === 'imported'` (`:434-451`) e confirmação em `:1180-1196`.
- `TvShelfPage.tsx` e `TvSeriesPage.tsx` não têm **nenhuma** ação de remoção (grep vazio).
- Não existe rota para apagar a linha do episódio: o máximo é `PATCH monitored=false`
  (`series.controller.ts:163-171`), e um episódio `ready`/`upcoming`/`downloading` não sai da lista.

## Regra

1. **Biblioteca:** cada cartão ganha um menu de ações explícito com "Remover da biblioteca" (com a
   escolha de apagar os arquivos), separado do marcador de monitoramento. O marcador continua
   monitorando; remover deixa de morar atrás dele.
2. **Episódio:** o "Excluir" deixa de exigir `status === 'imported'` — vale para qualquer episódio com
   arquivo (o `204` já é idempotente com ENOENT), e continua com confirmação que diz o que será apagado.
   "Remover da lista" (linha do episódio) fica de fora desta lane: exige rota nova e o usuário pediu
   deletar o EP, que é o arquivo.
3. **Modo TV:** a tela de série ganha a ação de excluir o episódio e a de remover a série, com
   confirmação em dois passos (OK → confirma → OK), porque não há mouse.
4. **Nada de remoção silenciosa de payload:** a série só é apagada com `deleteFiles` explícito, e o
   texto da confirmação nomeia a série e quantos episódios vão junto.

## Owner paths

- `apps/web/src/pages/components/SeriesCard.tsx` — menu de ações do cartão
- `apps/web/src/pages/LibraryPage.tsx` — handler de remoção (chamada explícita, não o marcador)
- `apps/web/src/pages/SeriesPage.tsx` — "Excluir" sem a restrição de status
- `apps/web/src/pages/components/SeriesModeModal.tsx` — se o fluxo de remoção migrar para o menu
- `apps/web/src/tv/TvSeriesPage.tsx` — ações de excluir EP / remover série com confirmação em dois passos
- `apps/web/src/tv/tvSeriesApi.ts` — helpers de remoção
- `apps/web/src/api/series.ts` — expor `removeSeries`/`deleteEpisodeFile` às telas novas
- `apps/web/src/pages/LibraryPage.test.tsx`, `SeriesPage.test.tsx`, `apps/web/src/tv/TvSeriesPage.test.tsx`
- `docs/contracts.md` — só se algum texto de contrato citar a restrição por status
- este arquivo

Não tocar em `apps/api/**` (a API já faz o que é preciso), nem em `apps/web/src/pages/components/AnimeSearchPanel.tsx`
(outra lane).

## Measured acceptance

- `GATE: PASS` cache-less com contagens por projeto.
- Prova viva (API já existente, exercitada pela UI): excluir o arquivo de um episódio importado → `204`,
  `episode_files` sem a linha e `episodes.has_file = 0`; a tela deixa de mostrar "Excluir" e passa a
  mostrar "Pronto para baixar". Citar o par antes/depois dos dois campos.
- Remover uma série de teste da biblioteca pelo cartão: `DELETE …/series/:id?deleteFiles=false` → 204,
  a série sai da grade e a tela não recarrega em estado inconsistente.
- Confirmação em dois passos na TV coberta por teste (primeiro OK pede confirmação, segundo executa,
  ESC/anterior cancela).
