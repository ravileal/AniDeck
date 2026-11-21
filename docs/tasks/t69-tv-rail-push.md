# T69 — Abrir a barra lateral não pode cortar os cards

Branch: `fix/tv-rail-push`. Alvo: `apps/web/src/tv/tv.css`, `TvShellPage.tsx` (e o que o grid precisar), testes.

Queixa, verbatim:

> *"ao abrir a barra lateral, o espaço para mostrar os cards de anime é cortado, mas isso não deveria acontecer"*

## Medido (1920×1080, bundle atual)

| estado | rail | main.x | main.w | colunas | card mais à direita |
|---|---|---|---|---|---|
| colapsado | 88 | 88 | 1832 | 6 | 1857 |
| expandido | 264 | **88** | **1832** | 6 | 1857 |

O rail é `position: absolute` (`.tv-sidebar`, `tv.css:362`) e o slot do conteúdo reserva apenas os 88 px colapsados (comentário em `tv.css:341-345`: "reserves the **collapsed** width and never moves"). Ao expandir para 264 px ele passa a **cobrir** 176 px da área principal, que tem `overflow: hidden` — a primeira coluna de cards fica cortada/coberta.

## Regra

O conteúdo **acompanha** a largura atual da barra: quando ela abre, a área principal começa depois dela e o grid recalcula as colunas; quando fecha, volta. Nada de card por baixo do rail, nada de corte, e a transição acompanha os 180 ms da barra (sem salto). Vale para todas as telas da TV: biblioteca (com as três seções), resultados de busca na área principal, temporada e a página de série. O que **não** pode mudar: a barra continua sobrepondo com fundo opaco quando aberta (para não empurrar o layout com "salto" de pintura), o foco e as setas continuam indo para ela pela borda esquerda (T66), e nada de scroll horizontal novo.

## Aceite medido (colar no relatório)

- Expandido: `main.x == 264`, `main.w == 1920 − 264`, nenhum `.tv-tile` com `right > main.right`, e o número de colunas do grid coerente com a largura (as colunas vêm de `grid-template-columns`, `tv.css:133/141/147`).
- Colapsado: volta exatamente ao estado de hoje (88 / 1832 / 6 colunas).
- `document.documentElement.scrollWidth == innerWidth` nos dois estados (sem scroll horizontal).
- Busca ativa + rail expandido: os cards de resultado também reflowam, nenhum coberto.
- Um teste que falha hoje: com o rail expandido, a primeira coluna de tiles tem `x >= 264` e o último card cabe dentro do main.

## Owner paths

`apps/web/src/tv/tv.css`, `TvShellPage.tsx`, `tvSearch.tsx` (se o grid de resultados tiver largura própria), `TvShelfPage.tsx`/`TvSeasonPage.tsx` só se algum deles fixar largura, e os testes correspondentes. Nada de mexer em `TvSeriesPage.tsx`/`tvSeries.css` além do necessário para a página de série acompanhar.
