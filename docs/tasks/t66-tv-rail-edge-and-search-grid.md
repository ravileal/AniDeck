# T66 — TV: seta esquerda abre o rail, e a busca troca os cards da área principal

Branch: `fix/tv-rail-edge-and-search-grid`. Alvo: `apps/web/src/tv/**` (você é o DONO de `tv.css`).

Duas queixas, verbatim:

1. *"na tv, jogar pra esquerda na borda esquerda da biblioteca não abre o menu lateral."*
2. *"ao realizar a pesquisa os cards do lado deveriam mudar e não abrir uma lista abaixo da pesquisa."*

## 1. Borda esquerda leva ao rail

Medido hoje: na Biblioteca o foco começa no primeiro card (Yagate, S01E02) e quatro ← seguidas deixam o foco parado nesse card, com o rail colapsado (`data-expanded="false"`). Regra: em **qualquer** grade da TV (Biblioteca e Lançamentos), ← na coluna mais à esquerda move o foco para o rail — expandindo-o e pousando no último item do rail que teve foco (ou em "Biblioteca" na primeira vez) — e `→` a partir do rail devolve o foco à grade, na coluna mais à esquerda da linha em que o usuário estava. O mesmo vale para as listas de continuar assistindo/lançando dentro da Biblioteca. Nada de "preso" na borda.

## 2. Busca troca os cards principais, não abre lista dentro do rail

Medido hoje: digitar "bleach" renderiza `aside > .tv-rail-results` com 227 px de largura e duas colunas de cards; a área principal continua mostrando a estante da biblioteca. Na TV isso lê como "uma lista abaixo do campo de busca".

Regra nova: o rail fica só com o **campo** de busca. Os resultados aparecem na **área principal**, como os cards grandes da estante (mesmo componente `tv-tile`, capa grande), sob um título do tipo "Resultados para “bleach”", substituindo o conteúdo da estante enquanto a consulta estiver ativa. Navegação: setas andam por esses cards (grade, com as mesmas regras de linha/coluna da estante), Enter abre a prévia em `/tv/anilist/:id`, Escape limpa a busca e devolve o foco ao campo. Ao limpar, a estante volta no estado anterior (mesma rolagem/linha). Remover `.tv-rail-results` e seu estilo; nada de resultados dentro do rail.

## Owner paths

`apps/web/src/tv/TvShellPage.tsx`, `TvShelfPage.tsx`, `TvSeasonPage.tsx` (só a borda esquerda do grid — não mexa na listagem/rolagem infinita), `TvRail.tsx`, `TvRailSearch.tsx`, `useTvFocus.ts`, `tv.css`, `tvSeason.css` (só se precisar), testes correspondentes. Outra lane mexe em `TvSeriesPage.tsx`/`tvSeries.css` — não toque nelas.

## Measured acceptance

- `node scripts/gate.sh` (cache off, `MemoryMax=6G`) → `GATE: PASS`.
- Testes que falham hoje: (a) ← no card mais à esquerda foca o rail e o expande; → no rail volta para a grade na mesma linha; (b) digitar uma consulta faz a área principal conter os cards de resultado e o rail conter **zero** cards; Escape restaura a estante.
- Prova no navegador (bundle servido, `/tv`), colando: foco antes/depois de cada ←, `aside[data-expanded]`, contagem de `img` na área principal antes e depois de "bleach", e a ausência de `.tv-rail-results` no DOM.
