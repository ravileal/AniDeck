# T67 — TV: o loading da remoção dura até o episódio voltar a aceitar ação

Branch: `fix/tv-delete-loading`. Alvo: `apps/web/src/tv/TvSeriesPage.tsx`, `tvSeries.css`, `apps/web/src/api/series.ts` e, se o estado do servidor for a causa, `apps/api/src/series/**`.

Queixa, verbatim:

> *"ao deletar um EP, ele ainda fica travado um pouco até ficar disponível pra dar play de novo. Deveríamos manter o loading da remoção até o EP estar disponível novamente pra alguma outra ação."*

## O que acontece hoje

Depois do DELETE confirmar, o card volta/atualiza e o anel de progresso **desaparece antes** de o episódio estar utilizável: por um instante o play e o download continuam bloqueados (ou aceitam clique e não fazem nada), e só depois o item responde. É esse intervalo morto que o usuário sente como "travado".

## Regra

O indicador de remoção é o **único** estado visível do card enquanto o episódio não estiver utilizável. Ele termina exatamente quando o episódio voltar a aceitar uma ação válida: `play` liberado se ainda houver arquivo, ou `download` liberado quando não houver — o que o servidor devolver para aquele episódio. Critérios:

- O anel/borda de progresso continua até o card ter respondido "pronto" (estado reconsultado do episódio: `hasFile`, playback e disponibilidade de download coerentes entre si).
- Nada de card clicável-e-mudo: enquanto o estado não estiver coerente, o item fica `data-removing`/`aria-busy` e qualquer OK é ignorado (sem parecer que funcionou).
- Se a remoção falhar, o card sai do estado de loading com o motivo e a ação anterior volta.
- Sem espera artificial: o loading acaba no instante em que a resposta chega; o que não pode é acabar antes.
- O mesmo vale para a tela desktop (`SeriesPage`/`EpisodeRow`) se ela tiver o mesmo intervalo.

## Como medir (é isso que fecha a task)

Instrumentar com amostragem de ~25 ms na tela real e registrar a linha do tempo de um delete: quando o card entra em `removing`, em que instante ele deixa de estar `removing` e em que instante o play/download voltam a funcionar. Aceite: **não pode existir amostra em que o card já não está em `removing` e a ação ainda está bloqueada.** Colar a série de amostras no relatório.

## Owner paths

`apps/web/src/tv/TvSeriesPage.tsx`, `tvSeries.css`, `apps/web/src/api/series.ts`, `apps/web/src/pages/SeriesPage.tsx`/`components/EpisodeRow.tsx` se o intervalo existir lá, e `apps/api/src/series/**` se o estado do servidor for incoerente. Você NÃO toca `tv.css`, `TvRail*`, `TvShelfPage*` (outra lane).

## Measured acceptance

- `node scripts/gate.sh` (cache off, `MemoryMax=6G`) → `GATE: PASS`.
- Teste que falha hoje: ao resolver o DELETE, o card permanece em estado de remoção até a leitura do episódio chegar coerente; e um OK durante esse intervalo não dispara ação nenhuma.
- Prova viva com a amostragem acima, no sandbox, usando `curl` de leitura (não reinicie containers).
