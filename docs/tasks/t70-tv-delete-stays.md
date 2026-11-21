# T70 — TV: o card não pode sumir depois da remoção; fica em loading até estar pronto pra baixar

Branch: `fix/tv-delete-stays`. Alvo: `apps/web/src/tv/TvSeriesPage.tsx`, `tvSeries.css`, testes. (`TvSeriesPage`/`tvSeries.css` são seus; ninguém mais está mexendo.)

Queixa, verbatim:

> *"Quando temos o removes um EP, o card dele some por algum tempo depois do load de remoção terminar. Então o card do EP volta depois de alguns segundos. Deveríamos ter o card do EP em loading de remoção até o EP ficar ponto novamente pra baixar."*

## Medido agora (amostragem de 25 ms na TV viva, `/tv/series/2`, S04E01)

| janela | estado do card | `data-removing` | `data-undo` | altura |
|---|---|---|---|---|
| 676–1525 ms | presente, anel de remoção | true | false | cheia |
| 1801–6526 ms | **colapsado (some)** | false | true | **0** |
| ≥ 6577 ms | volta, `Baixar` habilitado | false | false | cheia |

O sumiço é a janela de desfazer (5 s) colapsando a linha — comportamento do T54/T68. O usuário não quer mais isso na TV: o card não pode desaparecer para depois voltar.

## Regra nova (esta substitui o colapso na TV)

- O card **nunca sai do fluxo** durante a remoção, nem depois dela.
- Enquanto a remoção está em voo (ou até o episódio estar pronto), ele permanece no lugar com o **anel de loading de remoção**, não interativo.
- O loading só termina quando o episódio estiver **pronto para baixar** de novo (o estado que libera o `Baixar`), e aí o card vira um card normal com `Baixar` habilitado — sem intervalo em que ele esteja ausente, colapsado ou invisível.
- O desfazer continua existindo, mas **sem esconder o card**: a affordance fica no próprio card (etiqueta/faixa "removido · desfazer") e/ou no toast já existente; durante a janela o card não responde a play/baixar, só ao desfazer.
- Nada de `max-height: 0`, `opacity: 0` ou `aria-hidden` na linha durante a janela. Atualizar os testes que afirmavam o colapso — eles passam a descrever o comportamento revertido, e isso deve ser dito no relatório.

## Aceite medido (colar)

Amostragem de 25 ms por ~8 s de um delete real na TV, com, por amostra: presença do card, altura (> 0), `data-removing`, `data-undo`, `aria-busy`, `pointer-events` e estado do `Baixar`. Critérios:

- **Zero** amostras com o card ausente ou com altura 0 entre o início e o fim da observação.
- Nenhuma amostra com o card não interativo e sem o indicador de loading (o anel é o que explica a espera).
- O `Baixar` só habilita no fim, e o loading termina no mesmo instante em que habilita.

## Owner paths

`apps/web/src/tv/TvSeriesPage.tsx`, `apps/web/src/tv/tvSeries.css`, testes de TV. A tela desktop pode manter o comportamento atual (não é o que o usuário descreveu); se você tocar nela, diga por quê.
