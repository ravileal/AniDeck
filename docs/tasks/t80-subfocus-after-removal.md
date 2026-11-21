# T80 — Depois da remoção, o foco tem de cair no botão que voltou

Branch: `fix/subfocus-after-removal`. Alvo: `apps/web/src/tv/TvSeriesPage.tsx` + testes de TV.

Reprovado pelo revisor na tela viva (três reproduções, 21/nov):

> A linha que sobra de uma remoção concluída mantém o sub-foco apontando para o `Excluir` que já desmontou: `→` é engolido pelo handler de captura e `OK` chama `deleteRow` numa linha sem arquivo (nada acontece), então o **`Baixar` que voltou é inalcançável no controle remoto** até apertar `←` e depois `→` (aí `data-download-focused` vira `true`). Ainda verdadeiro 7 s depois da janela fechar.

Medido: no fim da janela a linha fica `data-subfocus="true"` com `data-download-focused="false"`, e o botão `Excluir` não existe mais no DOM.

## Regra

- Quando a janela de desfazer fecha e o `Excluir` desmonta, o sub-foco **não pode ficar apontando para um controle inexistente**.
- O foco deve cair no controle que passou a existir naquela posição (o `Baixar`), de modo que um único `OK` já baixe — sem exigir `←` + `→`.
- O caminho `←`/`→` continua funcionando como hoje; nada de sequestrar a navegação normal.
- Enquanto a remoção está em voo (com anel no lixeira), o sub-foco permanece no lixeira, como está hoje.
- Se a linha, ao terminar, não tiver controle nenhum (não deveria acontecer), o sub-foco volta para a linha.

## Aceite medido

- Prova viva de 3 remoções reais na TV, com amostragem: no instante em que `data-removing` volta a `false`, `data-subfocus` aponta para o `Baixar` presente (`data-download-focused="true"`) — nenhuma amostra com sub-foco em controle inexistente.
- Um único `OK` nessa linha, depois da remoção, inicia o download (log/estado mostra a fase mudando) — sem `←` antes.
- Teste que falha hoje: ao fechar a janela de desfazer, o sub-foco é do download, não do lixeira removido.

## Nota

O revisor também apontou que a altura da linha varia 117→132→117 px por causa da faixa de desfazer (comportamento do T70, não bloqueante) e que fixtures S01E02/E06 estão corrompidas no sandbox (não é defeito do card). Nenhum dos dois entra nesta lane.
