# TODO — Design System

Plano: `docs/superpowers/plans/2026-12-10-anime-tracker-design-system.md`
Spec: `docs/superpowers/specs/2026-12-10-anime-tracker-design-system-design.md`

Status: `pending` → `in progress` → `done` / `blocked`. Todo item só vira `done` com a prova declarada na coluna Evidência.

## Design System

| # | Tarefa | Status | Evidência |
| --- | --- | --- | --- |
| 1 | Setup do worktree e das skills | done | Worktree `ds/conversao` em `7680e8d` verificado (não recriado); skills `design-systems-to-agent-skills` e `claude-skill-design-system` instaladas em `~/.config/opencode/skills/` e registradas; `grep -l '^name:' ~/.config/opencode/skills/*/SKILL.md \| wc -l` = 17 (≥ 2); `test -s docs/TODO.md && grep -q 'Design System' docs/TODO.md` = exit 0; plano e spec commitados nesta task por decisão do controller. |
| 2 | Inventário verificado | blocked | Pin divergente: `node scripts/design-system/inventory.mjs --check` → `primitives: measured=33 pin=26`, exit 1. Outros 10 pins reproduzem (ver `docs/design-system/inventory.md`). RED: `MODULE_NOT_FOUND`, `EXIT=1` antes da implementação. Gate: `node scripts/gate.sh` → `GATE: PASS`. Aguarda ratificação do controller: 26 → 33 (ou definição que produza 26) no spec/plano/brief; sem isso `--check` não fica verde. |
| 3 | Proposta de melhoria e evolução | pending | `node scripts/design-system/check-proposal.mjs` → `PROPOSAL_OK`, exit 0; 8 seções e `arquivo:linha` em `Problema`. |
| 4 | DESIGN.md e tokens canônicos | pending | `node scripts/design-system/check-tokens.mjs` → `TOKENS_OK`, exit 0; 6 pares nome/valor idênticos em JSON e `theme.css`. |
| 5 | Preview dev-only | pending | `node scripts/design-system/check-preview.mjs` → `PREVIEW_OK`, exit 0; sem URL externa e sem referência em `routes.tsx`/`vite.config.*`. |
| 6 | Primeira evolução — eliminar cor hardcoded | pending | `node scripts/design-system/test-no-hardcoded-colors.mjs` → `NO_HARDCODED_COLORS_OK`, exit 0; `sha256sum tests/visual/baseline.json` idêntico antes/depois; `VISUAL=1 node scripts/gate.sh` exit 0. |
| 7 | Review, convergência e push | pending | Reviewer read-only com veredito por aceite e screenshots de `tv-nav`/`tv-anim`; `node scripts/gate.sh` e `VISUAL=1 node scripts/gate.sh` exit 0; merge em `develop`, push aceito, CI verde, worktree removida. |

## Ambiente

- Worktree: `~/projects/.worktrees/anime-tracker-ds`, branch `ds/conversao`, base `develop` @ `7680e8d`.
- DB isolada para despachos: `OPENCODE_DB=/tmp/oc-anime-tracker-ds.db`.
- Gate obrigatório por tarefa: `node scripts/gate.sh` → `GATE: PASS`.
- Baseline visual `tests/visual/baseline.json` fica intocada até o review final.
