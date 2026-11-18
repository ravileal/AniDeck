# T64 — Controles do episódio: confirmação no botão, loading circular, play com progresso e cancelar como ícone

Branch: `fix/episode-controls`. Alvo: `apps/web/src/tv/TvSeriesPage.tsx`, `apps/web/src/tv/tvSeries.css`, `apps/web/src/pages/components/EpisodeRow.tsx`, `apps/web/src/pages/SeriesPage.tsx`, `apps/web/src/api/series.ts` e, se o servidor precisar, `apps/api/src/series/**`.

Queixas, verbatim:

1. *"ao deletar um EP, o card desaparece, mas se for apenas para aguardar a remoção, podemos add um loading no botão de seleção usando a borda em vez de sumir e voltar com o card."*
2. *"ao deletar um EP o card volta logo depois mas ainda consigo dar play no EP (acho q n deleta o EP ainda). Mas depois de sair do EP consigo baixar ele de novo. Seria importante liberar o EP pra baixar de novo somente quando a remoção terminar."*
3. *"o botão de remover EP agora tá removendo direto em vez de ter uma confirmação. A confirmação poderia ser algo visual no próprio botão, que mudaria quando fosse pressionado. Ao confirmar, aí sim removemos o EP."*
4. *"ao estar realizando download de um EP, em vez do botão de play, poderíamos apresentar um botão de play com a borda dele sendo preenchida de acordo com o percentual de progresso do download."*
5. *"ao estar baixando, o botão de cancelar poderia ser apenas um botão com ícone dentro dele, semelhante ao botão de remover."*

## Comportamento exigido

- **Confirmação de remoção em dois estágios no próprio botão.** Primeiro OK **arma** o botão: ele muda visualmente (anel/borda de perigo, ícone trocado — algo inequívoco, sem texto de confirmação), e volta ao normal depois de ~3 s sem segundo OK. Segundo OK **executa** a remoção. Um OK em qualquer outro item desarma.
- **Enquanto remove, o botão mostra progresso circular pela borda** (anel girando/preenchendo), o card **permanece** no lugar, e a linha fica não interativa para play/download até a resposta.
- **O card só some quando a remoção terminou de verdade** — e "terminou" inclui o servidor ter liberado o episódio (arquivo + progresso + sessão do player). Se a remoção falhar, o card volta ao estado anterior com o motivo, sem sumir.
- **Play não pode funcionar durante nem depois de uma remoção que o servidor ainda não concluiu.** Regra de ouro: o cliente não libera download/play por conta própria; ele consulta o estado que o servidor devolve depois do DELETE e só então decide. Se o DELETE responde ok, o episódio tem de estar sem arquivo (senão é bug do servidor: investigar por que o `has_file` volta ou por que o importador reimporta — incluir aqui o caso de o torrent continuar no Transmission e o scan reimporta em segundos).
- **Play com progresso de download:** durante o download, no lugar do play simples, o mesmo botão de play com a **borda preenchida pelo percentual** (arco de progresso), mantendo a ação "assistir enquanto baixa". Percentual vem do estado da fila já existente; sem polling novo se a stream já entrega.
- **Cancelar download é ícone dentro do botão** (X/stop), mesmo peso e caixa do botão de remover, com `aria-label` — sem rótulo de texto.

## Owner paths

`apps/web/src/tv/TvSeriesPage.tsx`, `apps/web/src/tv/tvSeries.css`, `apps/web/src/pages/components/EpisodeRow.tsx`, `apps/web/src/pages/SeriesPage.tsx`, `apps/web/src/pages/components/PlaybackButton.tsx`, `apps/web/src/api/series.ts`, `apps/web/src/components/undo.tsx` se o desfazer precisar acompanhar o novo fluxo, testes correspondentes. Se a causa do item 2 estiver no servidor (torrent remanescente/reimport), corrija em `apps/api/src/series/**` e `apps/api/src/importer/**`, com teste. NÃO toque em `tv.css`, `TvRail*`, `TvSeasonPage*` (outras lanes).

## Measured acceptance

- `node scripts/gate.sh` (cache off, `MemoryMax=6G`) → `GATE: PASS`.
- Testes: 1º OK arma e não chama DELETE; 2º OK chama; desarme por tempo e por mover o foco; durante a Promise o card continua no DOM com `data-removing` e o play desabilitado; depois de resolver, o card sai e o play não abre.
- Teste de servidor para o item 2: excluir → o episódio não pode voltar a `has_file=1` sem um import novo (cobrir o caso "torrent ainda no Transmission"), e o re-download só é aceito quando a remoção concluiu.
- Prova viva no sandbox (o agente pode rodar `curl` no api local, mas NÃO reinicia containers): colar `GET /episodes` antes, o DELETE, e o `GET /episodes` 2 s depois mostrando `hasFile:false` estável.
