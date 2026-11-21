# T81 — O sub-foco tem de sobreviver a TODA troca de controle, não só à remoção

Branch: `fix/subfocus-follows-control`. Alvo: `apps/web/src/tv/TvSeriesPage.tsx` + testes de TV.

O T80 corrigiu o caso da remoção (o sub-foco cai no `Baixar` quando o lixeira desmonta). O mesmo agente que corrigiu observou que **a mesma forma de bug continua em outro caminho**:

> depois que um download enfileirado transforma `Baixar` em `Cancelar`, o sub-foco do download fica apontando para o ícone que desmontou.

E o revisor anterior já tinha visto o caso irmão: linha sem arquivo com download em voo mostra `Cancelar`, e o sub-foco precisa acompanhar.

## Regra (uma só, para todos os controles)

- O sub-foco de uma linha **nunca aponta para um controle que não está no DOM**: se o controle daquele slot mudou (Baixar → Cancelar, Excluir → Baixar, Cancelar → Baixar), o foco passa para o controle que ocupou o lugar, na mesma frame.
- Se o slot ficou vazio, o sub-foco volta para a linha (e a linha continua acionável pelo OK).
- Se o controle mudou mas a linha perdeu aquele slot (por exemplo `Cancelar` some porque o download terminou e virou arquivo), o foco vai para o verbo principal que existir (play/baixar/excluir), nunca para o nada.
- Nada de mover o foco para um controle **destrutivo** por acidente: a regra só vale dentro do mesmo slot; um download pendente nunca deve herdar o foco de um lixeira.

## Aceite medido

- Prova viva com amostragem (MutationObserver + ~25 ms) em TRÊS transições reais, cada uma com o seu POST:
  1. `Baixar` → `Cancelar` (download aceito),
  2. `Excluir` → `Baixar` (remoção concluída — regressão do T80),
  3. `Cancelar` → `Baixar` (download cancelado).
- Em nenhuma amostra de nenhuma das três: sub-foco em controle ausente, ou OK sem efeito.
- Um único OK em cada transição executa o verbo do controle novo.
- Testes que falham hoje: as três transições acima, no nível do componente.

## Nota

Se a implementação do T80 já generalizar isso, diga no relatório qual parte era redundante e reduza a duas transições em vez de manter código duplicado.
