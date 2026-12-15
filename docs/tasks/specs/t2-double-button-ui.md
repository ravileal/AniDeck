Leia `/home/ravi/AGENTS-DEVELOPVELOPMENT.md` inteiro antes de começar.

# T2 — DoubleButton na UI consumindo a fachada

Trabalhe no worktree `/home/ravi/projects/.worktrees/anime-tracker-tv-action-service` (branch `feat/tv-action-service`). Não mude de branch. Não faça push (o gestor empurra para `develop`).

## Leia antes
- `docs/tasks/tv-action-service-plan.md`
- `apps/web/src/tv/episode/episode-card/service/facade.ts` (getCardConfig/press prontos do T1)
- `apps/web/src/tv/episode/episode-card/service/state.ts`
- `apps/web/src/tv/episode/episode-card/still/StillCard.tsx` (uso atual de EpisodeMediaAction)
- `apps/web/src/tv/episode/episode-card/still/corners.tsx`, `buttons.tsx`, `info.tsx`, `glyphs.tsx` (DOM atual a preservar)
- `apps/web/src/tv/episode/episode-card/still/EpisodeMediaAction.tsx`
- `apps/web/src/tv/episode/EpisodeCard.test.tsx` (contrato de DOM — não alterar)

## Entregáveis
- `apps/web/src/tv/episode/episode-card/still/double-button/DoubleButton.tsx` (novo): renderiza os 2 slots (primary+secondary) a partir de `EpisodeActionService.getCardConfig(state)`; clique chama `facade.press(slot, state, handlers)`.
- `StillCard.tsx`: monta o estado único via `deriveActionState` e renderiza `DoubleButton` no lugar de `EpisodeMediaAction`.
- Remover `EpisodeMediaAction.tsx` e os corners do still (`corners.tsx`, partes de `buttons.tsx`/`info.tsx` que ficarem mortas) — só remova o que ficar sem uso comprovado por grep; se `StillButton(elements)` ainda for usado em outro lugar, mantenha.
- `docs/tasks/tv-action-service-todo.md`: marcar T2.

## Contrato
1. DOM idêntico ao atual nos estados cobertos pelos testes: mesmos `data-action`, `data-*-id/focused/busy/error/progress`, classes, aria-labels/titles, `tabIndex=-1`, `stopPropagation`, handlers chamados 1×. `EpisodeCard.test.tsx` passa SEM alteração.
2. Primary slot: quando a config tem ação play/retry liberada, o card continua sendo o play (o slot primary pode ser o próprio card — não crie um segundo botão de play). Quando bloqueado/visual/ausente, nenhum botão novo aparece fora do comportamento atual.
3. Secondary slot: renderiza via `ActionButton`/`ConfirmActionButton` existentes alimentados pelo spec da fachada (ícone, ring, data-*). `removing` mantém o marcador atual.
4. Nenhuma lógica de regra no componente: sem `actionsFor`, sem cálculo de fase/ring/label — tudo vem de `getCardConfig`/`press`.
5. Sem mudar testes existentes; sem tocar `actionsFor`, handlers da tela, hooks de confirmação.

## Prova
`pnpm -s exec nx test web --skip-nx-cache -- --run src/tv/episode/episode-card/service src/tv/episode/EpisodeCard.test.tsx src/tv/episode/statusTag.test.ts` verde + `pnpm -s exec nx run web:typecheck --skip-nx-cache` verde. Commit com paths explícitos (nunca git add -A). Reporte status/arquivos/testes/commit/preocupações.
