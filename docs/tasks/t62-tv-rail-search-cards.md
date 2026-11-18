# T62 — Barra lateral da TV: busca em cards, sem seções da biblioteca, ícones alinhados

Branch: `fix/tv-rail-search-cards`. Alvo: `apps/web/src/tv/**` (você é o DONO de `tv.css`).

Queixas do usuário, verbatim:

1. *"ao realizar buscas de anime, os cards laterais deveriam refletir a busca e não termos uma lista abaixo do buscador"*
2. *"não deveríamos ter sessões na barra lateral sobre continuar assistindo e lançamentos recentes. Isso tudo devia apenas ficar na biblioteca."*
3. *"a barra lateral tá com ícone desalinhado quando comprimidas. Os ícones de itens da barra tbm estão se desenhando [errado]. É possível ver isso bem quando temos itens da barra selecionados."*

## 1. Resultados da busca como cards

Hoje o rail mostra uma lista textual de sugestões abaixo do campo. Regra: os resultados aparecem como **cards de capa** (mesma linguagem dos tiles da estante: pôster, título, status) numa faixa vertical dentro do rail expandido, navegáveis pelo controle (↑/↓ escolhe, Enter abre a prévia em `/tv/anilist/:id`, Escape limpa e volta ao foco do campo). O rail expande além dos 264px atuais quando há resultados (ou os cards entram numa coluna de largura fixa com rolagem própria **no painel de resultados**, nunca no rail inteiro).

## 2. O rail só tem navegação

A barra lateral perde "Continuar assistindo" e "Lançando recentemente" — elas continuam existindo **apenas** na Biblioteca (`TvShelfPage`). O rail fica com os destinos de navegação (Biblioteca, Lançamentos, Fila, Regras) e a busca. Nada de seções de conteúdo dentro do rail.

## 3. Ícones: alinhamento e desenho

Quando colapsado, os ícones estão desalinhados entre si e aparecem cortados/"desenhados pela metade", e isso fica evidente no item **selecionado** (o anel/realce come o ícone). Regra: cada ícone é um SVG de 24×24 dentro de uma caixa de 40×40 centralizada, com o mesmo `stroke-width` em todos; o realce de foco é desenhado **fora** da caixa do ícone (outline/anel com `outline-offset`), sem sobrepor nem recortar o glifo; o rótulo colapsado fica clipado só no texto, nunca no ícone. Provar com medição no DOM: para cada item, o retângulo do `svg` centralizado no do botão (diferença ≤ 1px) e o ícone inteiro dentro do botão em todos os estados (normal, hover, foco, ativo).

## Owner paths

`apps/web/src/tv/components/TvRail.tsx`, `TvRailSearch.tsx`, `TvRailIcons.tsx`, `TvShellPage.tsx` (só a lista de seções), `tv.css`, os `.test.tsx` correspondentes. Você é o dono do `tv.css`; outra lane pode estar mexendo em `TvSeriesPage.tsx`/`TvSeasonPage.tsx` — não toque nelas.

## Measured acceptance

- `node scripts/gate.sh` (cache off, `MemoryMax=6G`) → `GATE: PASS`.
- Teste que falha hoje: busca com 3 resultados renderiza 3 cards (não `<li>` de texto) dentro do rail; Enter abre `/tv/anilist/:id`; rail não contém os rótulos "Continuar assistindo"/"Lançando recentemente".
- Teste de geometria: para cada item do rail, `svg` centrado no botão e contido nele nos quatro estados.
- Prova no navegador (bundle servido, `/tv`): colapsar, focar cada item, medir `getBoundingClientRect()` do svg vs botão e colar os números.
