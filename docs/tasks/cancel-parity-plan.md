# Cancel ≈ Remove — paridade de comportamento (plano)

## Objetivo
Cancelar com comportamento quase igual ao remover, tudo a nível de botão:
1. `cancel-pending`: secondary bloqueado+pending (spinner danger, `disabled` no DOM) como o marcador de remoção.
2. `cancel-confirming`: ícone de check ao armar (como o delete troca lixeira→check).
3. Timer de desarme da confirmação de cancelar: mesmo `DELETE_ARM_MS` (3000ms) do delete — passou a janela, volta a idle.
4. CSS: remover `pointer-events: none` residual do card em cancel-busy/confirming e a exceção `pointer-events: auto` do botão de cancelar.

## Arquivos
- `apps/web/src/tv/episode/episode-card/media-item/double-button/stateActionConfig.ts` — mode do cancel-pending
- `apps/web/src/tv/episode/episode-card/service/slotSpec.ts` — blocked/ícone do armed
- `apps/web/src/tv/episode/episode-card/media-item/double-button/DoubleButton.tsx` — ícone armed do cancel (se aplicável)
- `apps/web/src/tv/episode/useRowSubfocus.ts` — timer da pergunta
- `apps/web/src/tv/tvSeries.css` — regras de pointer-events do cancel
- Testes: service (config/evaluator/facade), EpisodeCard, TvSeriesPage (asserções CSS), subfocus/ring se existirem

## Prova
Focados do card/serviço + TvSeriesPage verdes, typecheck, quality. Push: merge fast-forward na `develop` a partir do checkout original + gatilho gated pinado.
