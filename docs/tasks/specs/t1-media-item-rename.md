Leia `/home/ravi/AGENTS-DEVELOPMENT.md` inteiro antes de começar.

# T1 — Rename StillCard → MediaItemCard (mecânico)

Worktree `/home/ravi/projects/.worktrees/anime-tracker-media-item-card`, branch `feat/media-item-card`. Sem push.

## Leia
- `docs/tasks/media-item-card-plan.md`
- `apps/web/src/tv/episode/EpisodeCard.tsx`
- `apps/web/src/tv/episode/episode-card/still/StillCard.tsx` e o conteúdo da pasta `still/`

## Contrato
1. `still/StillCard.tsx` → `media-item/MediaItemCard.tsx` (componente `MediaItemCard`); toda a pasta `still/` vira `media-item/` via `git mv` (histórico preservado). Ajuste imports relativos internos se necessário (service fica em `episode-card/service/`, não mover).
2. `EpisodeCard.tsx` importa de `./episode-card/media-item/MediaItemCard`.
3. Comentários que nomeiam "still skin" atualizados para MediaItemCard/skin de mídia, sem reescrever textos além do nome.
4. Zero mudança de comportamento/DOM/classes CSS. Nenhum teste alterado.
5. `grep -rn "StillCard\|episode-card/still" apps/web/src` sem resultados (exceto docs históricos em docs/tasks, que ficam).

## Prova
Focados verdes: `pnpm -s exec nx test web --skip-nx-cache -- --run src/tv/episode/episode-card/service src/tv/episode/EpisodeCard.test.tsx src/tv/episode/statusTag.test.ts` + `pnpm -s exec nx run web:typecheck --skip-nx-cache`. Atualize TODO (T1 done). Commit com paths explícitos (`git add -A` proibido; use `git mv` + add dos paths). Reporte status/testes/commit.
