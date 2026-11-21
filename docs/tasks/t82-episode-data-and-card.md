# T82 — Ondas 3 e 4: dados com invalidação única e o card apresentacional na tela

Branch: `refactor/episode-data-and-card`. Alvo: `apps/web/src/tv/**`.

Plano: `docs/plans/episode-item-refactor.md`. As ondas 1-2 já estão na `main`
(`apps/web/src/tv/episode/state.ts`, `actions.ts`, `EpisodeCard.tsx`, 90 testes) e **não
podem ser reescritas**: esta lane consome o que existe e ajusta somente o que faltar
para a tela funcionar (documente cada ajuste).

## Onda 3 — `useEpisodeData`

Extrair do `TvSeriesPage.tsx` para `apps/web/src/tv/episode/useEpisodeData.ts`:

- Busca de série/episódios e de respostas de playback, com a **identidade** que já existe
  em `apps/web/src/tv/episodePlayback.ts` (`episodeId` + `hasFile` + estado da fila):
  uma resposta só vale enquanto a identidade do episódio for a mesma; leitura que falha
  preserva a última resposta; resposta de identidade vencida é descartada.
- Mutação (baixar, cancelar, excluir, desfazer) invalida a entrada afetada e **só** ela.
- Um único ponto de verdade do estado por linha: `deriveEpisodeCardState` da onda 1.

## Onda 4 — trocar a renderização

- A linha da tela passa a ser `EpisodeCard` (onda 2), alimentado por `state` + `actions`.
  Nada de booleano solto decidindo botão fora de `actions.ts`.
- Preservar, com prova, tudo o que já foi aprovado:
  1. **Foco/teclado da TV** — `←`/`→` por canto, OK acionando o controle focado, e a regra
     do T81: o sub-foco **segue a troca de controle no mesmo slot** (`Baixar⇄Cancelar`,
     `Excluir→Baixar`, `Cancelar→Baixar`), nunca fica apontando para controle ausente e
     nunca é apagado em silêncio.
  2. **Remoção** — o card não sai da lista; anel no botão de excluir; faixa "desfazer";
     ao fechar a janela, o foco cai no controle que voltou.
  3. **Nada de card mudo** — toda linha tem um controle e uma explicação; episódio não
     estreado mostra "Em breve" com a data.
  4. **Arquivo apagado não oferece play** mesmo com resposta antiga de playback.
  5. **Progresso do episódio** ("1 de 24 min") continua igual.

## Testes obrigatórios

- `useEpisodeData.test.ts`: identidade, invalidação por mutação, leitura falha preserva as
  outras linhas, resposta vencida descartada.
- Integração (`TvSeriesPage.test.tsx` ou `EpisodeList.test.tsx`): fluxo completo
  baixar → preparando → baixando → baixado → excluir (2 toques) → removendo → baixar de
  novo; e o caso de arquivo apagado voltando a oferecer `Baixar` sem recarregar.
- Nenhum teste existente pode ser apagado sem que o novo cubra o mesmo comportamento;
  listar os substituídos no relatório.

## Aceite

- `node scripts/gate.sh` verde (com a unidade única do systemd).
- `TvSeriesPage.tsx` com **menos linhas** que as 2.295 de hoje (informe o número) e
  nenhuma decisão de botão fora de `actions.ts`.
- Prova viva no sandbox: 13 linhas de `/tv/series/4` conferidas contra a API, 3 remoções
  amostradas a 25 ms, 3 trocas de controle amostradas, player abrindo com a duração total.
- Se algo do comportamento aprovado não puder ser mantido, **pare e relate** em vez de
  entregar uma regressão.
