# 82 — Sistema de layout mobile/desktop (TV) compartilhado

## Objetivo

Definir um contrato único de layout para que qualquer tela do AniDeck (TV/web) seja adaptada ao
mobile sem reinventar navegação, voltar, espaçamento ou tokens. Mobile e desktop/TV são modos do
mesmo shell, não telas separadas.

## Modos

| Modo | Condição | Base |
| --- | --- | --- |
| **Desktop/TV** | default (`> 640px`) | layout base dos arquivos `apps/web/src/tv/*.css` |
| **Mobile** | `@media (max-width: 640px)` | overrides no mesmo arquivo da tela, sem duplicar componente |

Breakpoint único: `640px` (coerente com specs 79/81). Não criar breakpoints novos sem medida.

## Shell compartilhado (obrigatório)

Toda tela usa os componentes do shell; não reimplementar.

- **Top nav / pill inferior:** `TvTopNav` (`apps/web/src/tv/components/TvTopNav.tsx`).
  - Renderiza marca/gear/top bar e os destinos (Biblioteca, Lançamentos, Buscar).
  - Em mobile, os destinos viram a **bottom pill fixa** (vidro, 3 abas com ícone+rótulo, safe-area).
  - Variantes por rota: `tv-topnav--home` (`/`, `/season`), `tv-topnav--detail` (`/series/:id`, `/anilist/:id`), `tv-topnav--logs` (`/logs`).
- **Voltar:** `TvBackButton` (`apps/web/src/tv/components/TvBackButton.tsx`).
  - Ícone `ArrowLeftIcon` compartilhado; aceita `className`, `iconClassName`, `label`, `buttonRef` e props de foco TV.
  - Usado em: `TvTopNav` (logs), `PreviewBackPill` (preview/anilist), `SeriesBackdrop` (detalhe da série).
  - Telas novas que precisarem de voltar devem usar `TvBackButton`, não SVG/texto inline.

## Regras mobile (aplicar em toda tela nova/adaptada)

- Adicionar bloco `@media (max-width: 640px)` no CSS da própria tela (não criar arquivo paralelo).
- **Sem cores literais** (hex/rgb/hsl) nas regras novas; usar tokens de `theme.css`.
- **Fonte mínima 12px** (nunca abaixo).
- **Safe-area:** conteúdo com `padding-bottom` que limpe a bottom pill (`calc(104px + env(safe-area-inset-bottom))` ou equivalente medido); overlays fixos usam `env(safe-area-inset-bottom)`.
- **Sem `:hover`** como único affordance; toque/teclado/foco devem funcionar.
- **Sem overflow horizontal** no viewport (medir `scrollWidth - clientWidth === 0`).
- Layout em 1 coluna quando o desktop for multi-coluna; ações/filtros empilhados; alvos de toque >= 36px.
- Bottom pill é o padrão de navegação mobile; não duplicar navegação no conteúdo.

## Padrões por tipo de tela

- **Home/shelf (`/`, `/season`):** top bar em fluxo, bottom pill fixa, conteúdo com respiro inferior.
- **Detalhe/preview (`/series/:id`, `/anilist/:id`):** nav detail overlay fixa no topo (gear), voltar compartilhado no conteúdo, bottom pill fixa, arte/backdrop preservado (spec 80).
- **Config/logs (`/logs`):** top bar em fluxo com voltar + gear, sem campo de busca no top bar mobile, conteúdo 1 coluna, sidebar oculta, bottom pill fixa.

## Checklist para agente (por tela)

1. Reusar `TvTopNav` + `TvBackButton`; não criar botão de voltar novo.
2. Adicionar `@media (max-width: 640px)` com layout 1 coluna/empilhado.
3. Garantir safe-area bottom acima da pill.
4. Conferir: sem overflow horizontal, sem fonte < 12px, sem cor literal, sem `:hover`-only.
5. Validar com print mobile (436x780 ou 390x844) e gate `node scripts/gate.sh`.

## Fora do escopo

- Redesenho do layout desktop/TV.
- Mudança de rotas ou comportamento de navegação.
- Unificar a posição do voltar entre nav-flow e overlay (diferença intencional por tipo de tela).
