# T74 — O loading da remoção é no botão, não no card

Branch: `fix/removal-ring-on-button`. Alvo: `apps/web/src/tv/TvSeriesPage.tsx`, `apps/web/src/tv/tvSeries.css`, testes de TV. (Uma lane de api está aberta em `apps/api/**`; não toque nela. `apps/api` não é seu.)

Queixas, verbatim:

1. *"o ícone de remoção tá girando o próprio card em vez de ter loading apenas na borda do ícone de remoção"*
2. *"ao remover, todos os itens aparecem como se não tivessem baixados."*

## 1. Anel só no botão

Hoje (T70) o card inteiro ganhou um anel cônico (`[data-tv-removal-ring]`, `.tv-series-removal-ring`) porque o botão de excluir desaparece quando o arquivo sai. O usuário quer o contrário: **card parado** e o loading só na borda do **botão de remoção**.

Regra: durante a remoção (escrita em voo **e** enquanto o episódio não estiver pronto de novo), o card fica visualmente intacto — sem anel, sem girar, sem escurecer o pôster — e o botão de excluir **permanece no lugar**, não interativo, com a borda girando/preenchendo (o mesmo tratamento circular que o botão já tinha). Quando o servidor confirma e o episódio está pronto para baixar, o botão vira/some para dar lugar ao `Baixar`, como hoje. Nada de dois indicadores: um só, no botão.

## 2. Ninguém mais pode parecer "não baixado"

Medi na TV viva e não consegui reproduzir o "todos aparecem sem download": durante um delete, `playable` caiu de 3 para 2 e `Baixar` subiu de 5 para 6 — só a linha removida mudou. Mesmo assim, a garantia tem de existir e ficar cravada:

- Nenhuma linha que não seja a removida pode perder seu estado de "baixado/tocável" durante a remoção, em nenhum frame.
- Se hoje existir um caminho que reescreve a lista inteira com playback nulo (por exemplo um `reload` que zera `playbacks` antes de repovoar), ele deve preservar o último estado conhecido das outras linhas até a nova resposta chegar.
- Teste de regressão: com 3 linhas tocáveis, disparar o delete de uma e amostrar (no teste, por asserção) que as outras duas continuam `data-playable="true"` e sem botão `Baixar` do início ao fim.

## Aceite medido

- `node scripts/gate.sh` (cache off, `MemoryMax=6G`) → `GATE: PASS`.
- Prova viva no navegador, ~25 ms por ~8 s: por amostra, o card removido tem altura > 0, **sem** `[data-tv-removal-ring]` e sem anel no card, o botão de excluir presente com anel (`aria-busy`), e as outras linhas mantendo `data-playable` e o ícone de play. Colar os grupos.
- Se o indicador do botão não puder ficar visível (porque o `Baixar` toma o lugar cedo demais), ajustar a ordem: o botão só vira `Baixar` quando o episódio estiver pronto, e o loading vive nesse meio-tempo.

## Regra de reversão

O que o T70 acertou continua valendo: **o card não some** e o estado dura até o episódio estar pronto para baixar. O que muda é só *onde* o loading é desenhado.
