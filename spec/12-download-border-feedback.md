# Spec 12 — Borda do botão de download preenchida com o progresso

Leia `~/AGENTS-DEVELOPMENT.md` inteiro antes de começar.

## Contrato

Durante o download, o botão de cancelar/downlod tem um anel interno que gira e preenche (`tvSeries.css:892-896`), mas a **borda do botão** não acompanha o progresso. O usuário pediu esse feedback visual de volta; ele foi removido quando revertemos o commit que também mudava a tag para “carregando player N%”.

1. Enquanto `data-download-progress` existe, pintar a borda do botão com o mesmo `conic-gradient` do progresso (`var(--download-progress)`), desenhado por um `::before` absoluto com `border-radius: inherit` e máscara radial (técnica do `.tv-series-orb-ring`) — `border-image` não arredonda e está descartado.
2. O anel interno continua girando; a borda é **adicional**, não substitui o anel. A regra atual que suprime a borda de foco extra durante o download (`tvSeries.css:908-925`) continua valendo: o `::before` é a única borda visível nesse estado.
3. Quando o cancelamento está armado (`data-cancel-confirm='true'`) ou em voo (`data-cancel-busy='true'`), a borda preenchida fica em `--danger`, nunca verde — mesma regra já aplicada ao anel interno (`:937-950`).
4. `prefers-reduced-motion` continua zerando a animação.
5. Não mexer na tag, no texto, no `aria-label`, na lógica de play/cancel nem em nenhum componente React — é só CSS + teste de contrato.

## Owner paths

- `apps/web/src/tv/tvSeries.css`
- `apps/web/src/tv/TvSeriesPage.test.tsx`

## Ban-list

- `apps/api/**`
- `packages/**`
- `docs/**`
- `apps/web/src/tv/episode/**`
- `apps/web/src/tv/series-screen/**`
- `apps/web/src/player/**`

## Critério de aceite

- Teste de regressão em `TvSeriesPage.test.tsx` falhando antes e passando depois: `cssRule('.tv-series-cancel[data-download-progress]::before')` contém `conic-gradient`, `var(--download-progress)` e `mask: radial-gradient`; e a regra danger para confirm/busy contém `var(--danger)`.
- Verificação real no navegador: abrir `/tv/series/3` com um episódio baixando e conferir via `getComputedStyle(button,'::before')` que `backgroundImage` tem o percentual e `mask` é radial, sem borda de foco duplicada.
- `NX_SKIP_NX_CACHE=true node scripts/gate.sh` → `GATE: PASS` com número real.
- UM commit em `fix/download-border-feedback`, mensagem convencional, `git add` de caminhos explícitos, `git status` limpo.
