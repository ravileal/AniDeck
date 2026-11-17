# T51 — A barra lateral da TV vira navegação de verdade (com busca e lançamentos)

Branch: `fix/tv-sidebar`. Alvo: `apps/web/src/tv/**`.

Queixa do usuário, palavra por palavra: *"barra lateral tá horrível e não expansível e sem barra de pesquisa migrada pra lá"*, *"a biblioteca devia ter tudo q tem hoje. Os lançamentos, na barra lateral, deviam ter apenas animes q estão lançando na temporada, independente de termos eles add ou não"*, *"splash screen aparece depois de 'conectando a IP...'"*.

Estado medido: `TvShellPage.tsx` pinta hoje um `<nav class="tv-sidebar">` só com rótulos de texto (brand "at" + lista), `width: 232px` fixo, `overflow-y: hidden`, sem ícones, sem colapso, sem busca; a busca de animes só existe na casca desktop (`AppSidebar.tsx`).

## 1. Barra lateral expansível, com ícones

Regra: colapsada por padrão (só ícone + tooltip), expande por foco do controle, hover do mouse ou tecla dedicada, e volta a colapsar. Cada item tem ícone e rótulo. A largura anima entre ~88px e ~264px, e o conteúdo **não** deve ser empurrado em cada passagem de mouse (o rail pode sobrepor com fundo opaco em vez de reflow).

## 2. A busca migra para dentro da barra lateral

Regra: campo de busca dentro do rail expandido (não numa barra no topo da tela), com o mesmo comportamento do desktop: sugestões enquanto digita, Enter abre o primeiro, botão/tecla de limpar. No modo TV, escolher um resultado abre a prévia em `/tv/anilist/:id` (já existe) — nunca a página desktop.

## 3. "Lançamentos" lista a temporada, não a biblioteca

Regra: um item "Lançamentos" abre a temporada atual com **todos** os animes em exibição hoje (independente de estarem na biblioteca), com alternador para a próxima temporada e ação de adicionar; os que já estão na biblioteca aparecem visualmente distintos e sem o botão de adicionar. **Não** filtrar por popularidade nem cortar em 20: paginar/rolar a lista completa (a rota `/api/v1/metadata/season` já existe).
E a aba "Biblioteca" continua mostrando **tudo o que ela mostra hoje** (continuar assistindo, grid completo, filtros, ações de card). Nada do que existe hoje pode sumir.

## 4. Splash antes de qualquer texto de conexão

Regra: a splash é o **primeiro** frame do `/tv`; o texto de conexão/carregamento ("conectando a IP…" e afins) não pode aparecer antes dela. Medir a ordem real no DOM/tempo e provar com teste (a splash existe antes do primeiro texto de status; some quando a primeira listagem responde; não volta em navegação interna). Corrigir também o inicializador impuro da flag (`useState(() => {...})` mutando módulo) que sob StrictMode pode engolir a splash.

## 5. Sem barra lateral com scroll

Regra mantida: o rail nunca ganha scroller visível; com mais seções que o espaço, paginar.

## Owner paths

`apps/web/src/tv/TvShellPage.tsx`, `apps/web/src/tv/tv.css`, `apps/web/src/tv/TvShelfPage.tsx` (só a ligação das seções), `apps/web/src/tv/TvSeasonPage.tsx` (novo, se precisar), `apps/web/src/tv/seriesNavigation.ts`, componentes novos em `apps/web/src/tv/components/`, os testes `.test.tsx` correspondentes e `apps/web/src/routes.tsx` (só rotas `/tv/**`).

## Measured acceptance

- `node scripts/gate.sh` com `GATE: PASS` (máx 6G de RAM: `systemd-run --user --scope --property MemoryMax=6G -- node scripts/gate.sh`).
- Testes que provam: rail colapsa/expande por teclado; a busca existe dentro do rail e leva a `/tv/anilist/:id`; "Lançamentos" lista item que **não** está na biblioteca e omite o botão de adicionar para o que está; biblioteca mantém continuar-assistindo + grid; splash aparece antes do primeiro texto de status.
- Nada de `querySelectorAll` para ordenar paradas; sem scroll no rail.
