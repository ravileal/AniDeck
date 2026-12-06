# TV episode action buttons — 7-layer plan

## Contexto
- UI atual: cantos de ação do card de episódio (`apps/web/src/tv/episode/episode-card/still/buttons.tsx`, `info.tsx`, `StillCard.tsx`, `tvSeries.css`).
- Ações reais: `download`, `cancel`, `delete`, `monitor`, `info` (cantos) + `RemovalCorner`; `play`/`retry` não viram canto (`play` = card/orb, `retry` = orb/card).
- Contratos que devem permanecer: `actionsFor(state)`, `useRowSubfocus`, atributos `data-*`, labels/ARIA atuais, navegação por teclado.

## Objetivo
Reduzir duplicação de markup/CSS/estado dos botões sem mudar comportamento visual/funcional, permitindo presets por tipo de ação e por estado do episódio.

## As 7 camadas

1. **`ActionButtonBase`** (genérico)
   - Props: `id`, `action`, `tone` (`default|danger`), `size` (`46`), `icon`, `ariaLabel`, `title`, `onPress`, `focused`, `disabled`, `busy`, `tabIndex=-1`, `className/data-*`.
   - `decoration`: `{ kind: 'none'|'spinner'|'progress', color: 'accent'|'danger', percent?: number|null }`.
   - Renderiza `<button>` + ícone + anel (`spinner`/`progress`).

2. **Presets simples**
   - `ButtonDefault`: `tone=default` (accent/foco padrão, fundo translúcido).
   - `ButtonDanger`: `tone=danger` (vermelho para armado/perigo), permite sobrescrever `size/icon/action/decoration`.

3. **`DoubleCheckButton`** (1 botão, 2 passos)
   - Estado: `idle | armed | pending`.
   - Config: `idleConfig`, `armedConfig`, `pendingConfig`, `onFirstPress`, `onSecondPress`, `isArmed`, `isBusy`.
   - Regra: `idle` → 1º clique arma; `armed` → 2º confirma; `pending` bloqueia e mostra loading.

4. **`DangerDoubleCheckButton`**
   - Preset do (3): `armed` = vermelho armado (sem spinner); `pending` = translúcido + anel vermelho; `idle` = default.
   - Usado por `cancel` e `delete`.

5. **`DoubleButton`** (container)
   - Props: `slots: [ButtonConfig|null, ButtonConfig|null]`, `layout` (`corner-pair|inline`), visibilidade/ordem.
   - Presets: `normal+check`, `normal+normal`.
   - Hoje quase sempre 1 slot preenchido; par real só se voltar a existir 2 cantos simultâneos.

6. **`MediaItemActionButton` / `MediaItemDoubleButton`** (mapeia estado do episódio)
   - Entrada: `EpisodeCardState + EpisodeDisplay + EpisodeCardFocus + handlers + seriesTitle`.
   - Mapeamento por `actionsFor(state)`:
     - `upcoming` `[monitor]` → `Monitor` (single).
     - `missing` `[download]` → `Download` (single).
     - `unavailable` `[]` → nenhum.
     - `preparing` `[cancel]`/`[play,cancel]` → `Cancel` (danger double-check) no canto; `play` no card.
     - `downloading` `[cancel]`/`[play,cancel]`/`[]` → `Cancel` (danger double-check) quando cancelável; `play` no card quando playable.
     - `downloaded` `[play,delete]` → `Delete` (danger double-check) no canto; `play` no card.
     - `unanswered` `[play,delete]` → `Delete` (danger double-check) no canto; `play` no card.
     - `failed` `[info,retry]` → `Info` (single) no canto; `retry` no orb/card.
     - `removing` `[]` → `RemovalCorner` especial (busy, disabled).

7. **`EpisodeMediaAction`** (chamada única no item)
   - Props: `{ state, display, focus, handlers, seriesTitle }`.
   - Seleciona preset por `actionsFor(state)` e renderiza. `removing` curto-circuita para `RemovalCorner`.
   - `StillCard` substitui `Corners` por `EpisodeMediaAction`.

## Configs concretas de preset

- **Download** (single, default): ícone download; busy só quando `pendingAction==='download'`; anel accent spinner.
- **Cancel** (danger double-check): idle = `StopGlyph` default; armed = `StopGlyph` vermelho (sem spinner); pending = translúcido + ring danger spinner; label `Cancelar o download de ${code}` (+ `%` quando houver).
- **Delete** (danger double-check): idle = `DeleteGlyph` default; armed = `ConfirmGlyph` vermelho; pending = translúcido + ring danger + disabled; labels excluir/confirmar com título/série.
- **Monitor** (single, default): ícone on/off por `monitored`; busy ring accent quando `pendingAction==='monitor'`; erro danger.
- **Info** (single, default): ícone `i`; sem busy.
- **RemovalCorner** (especial): trash + ring danger, disabled, `aria-busy`.

## CSS (unificar)
- Base comum `.tv-series-action` (box 46px, border-radius, transition, focus-visible reset).
- Variações por `data-tone`, `data-armed`, `data-busy`, `data-focused`, `data-variant`.
- Reuso de anel comum (`.tv-series-action-ring`) e keyframes; cor por `--action-ring-color`.
- Remover duplicações (ex.: bloco duplicado `.tv-series-monitor`).

## Ordem de migração segura
1. Extrair `ActionButtonBase` + unificar CSS sem mudar DOM/`data-*`.
2. Migrar `cancel/delete` para `DangerDoubleCheckButton` (cobrir com testes existentes).
3. Migrar `download/monitor/info`.
4. Criar `EpisodeMediaAction` e trocar `StillCard.Corners`.
5. Só criar `DoubleButton` com 2 slots se surgir caso real de dois cantos simultâneos.

## Riscos / cuidados
- Não quebrar `data-*` usados por testes e navegação (`useRowSubfocus`, TvSeriesPage tests).
- Manter `stopPropagation`, `tabIndex=-1`, labels/ARIA.
- Não mudar semântica de `actionsFor`/estado; componente só renderiza.
- Front alterado exige testes de regressão + revisão visual (prints) por AGENTS-DEVELOPMENT.md.
