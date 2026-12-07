Leia `/home/ravi/AGENTS-DEVELOPMENT.md` inteiro antes de começar.

# T2 — Bloqueio a nível de botão (MediaItemCard)

Worktree `/home/ravi/projects/.worktrees/anime-tracker-media-item-card`, branch `feat/media-item-card` (T1 rename já feito: `media-item/MediaItemCard.tsx`). Sem push.

## Leia antes
- `docs/tasks/media-item-card-plan.md`
- `apps/web/src/tv/episode/episode-card/media-item/MediaItemCard.tsx`
- `apps/web/src/tv/episode/episode-card/media-item/double-button/DoubleButton.tsx`
- `apps/web/src/tv/episode/episode-card/service/facade.ts`, `slotSpec.ts`, `stateActionConfig.ts` (em double-button/)
- `apps/web/src/tv/episode/episode-card/media-item/ActionButton.tsx` (prop disabled)
- `apps/web/src/tv/tvSeries.css` (regra do wrapper removing, ~linha 438)
- `apps/web/src/tv/episode/EpisodeCard.test.tsx` (padrões de teste existentes)

## Contrato
1. `SlotSpec` ganha `blocked: boolean`: true quando mode é 'bloqueado'|'visual'|'ausente'; false para 'liberado' (inclusive phase 'pending' — press recusado pelo evaluator, botão continua habilitado visualmente). Marcador de remoção (removing secondary) blocked=true.
2. `DoubleButton`: slot secondary com `blocked=true` renderiza `ActionButton` com `disabled` (e mantém data-*/ring do spec). Slot liberado/pending: comportamento atual intocado.
3. `MediaItemCard`: clique no card roteia pela fachada — `onClick` chama `facade.press('primary', flatState, { play: onClickDaTela, retry: onClickDaTela })` quando há onClick; sem onClick da tela, clique é no-op. Remover o `cancelOwnsCard ? undefined :` do onClick (manter `data-card-cancel-busy/confirming` e derivar `aria-disabled` de `config.primary.blocked` quando aplicável, sem quebrar asserções atuais).
4. CSS: remover `.tv-series-item-wrap[data-removing='true'] { pointer-events: none; }` (manter o atributo e o restante do bloco de comentários ajustado em 1 linha se ficar mentiroso).
5. Testes novos em `EpisodeCard.test.tsx` (append, sem alterar testes existentes): renderizar card `removing` com `onClick` spy → fireEvent.click no card → spy não chamado; `downloading` + focus.confirming=true → clique não chama; `downloaded` → clique chama 1×. Secondary bloqueado: em removing, o botão do marcador está `disabled`.
6. `EpisodeMediaAction` já não existe; não recriar lógica no componente além de rotear press. Teclado (tela) e handlers de confirmação não mudam.

## Prova
Focados verdes (service + EpisodeCard + statusTag, incluindo testes novos) + typecheck + `pnpm quality` nos tocados. Atualize TODO (T2 done). Commit paths explícitos. Reporte status/arquivos/testes/commit/preocupações.
