# TODO — Design System

Plano: `docs/superpowers/plans/2026-12-10-anime-tracker-design-system.md`
Spec: `docs/superpowers/specs/2026-12-10-anime-tracker-design-system-design.md`

Status: `pending` → `in progress` → `done` / `blocked`. Todo item só vira `done` com a prova declarada na coluna Evidência.

## Design System

| # | Tarefa | Status | Evidência |
| --- | --- | --- | --- |
| 1 | Setup do worktree e das skills | done | Worktree `ds/conversao` em `7680e8d` verificado (não recriado); skills `design-systems-to-agent-skills` e `claude-skill-design-system` instaladas em `~/.config/opencode/skills/` e registradas; `grep -l '^name:' ~/.config/opencode/skills/*/SKILL.md \| wc -l` = 17 (≥ 2); `test -s docs/TODO.md && grep -q 'Design System' docs/TODO.md` = exit 0; plano e spec commitados nesta task por decisão do controller. |
| 2 | Inventário verificado | done | `node scripts/design-system/inventory.mjs --check` → `INVENTORY_OK`, exit 0; 11/11 pins (inclui `primitives=32` ratificado pelo controller). RED inicial `MODULE_NOT_FOUND`, exit 1; RED da ratificação `primitives: measured=33 pin=32`, exit 1. Evidência por métrica em `docs/design-system/inventory.md`; gate `node scripts/gate.sh` → `GATE: PASS`. |
| 3 | Proposta de melhoria e evolução | done | RED `node scripts/design-system/check-proposal.mjs; echo $?` → `ENOENT`, exit 1 (proposta ainda não existia); GREEN → `PROPOSAL_OK`, exit 0; negativos: seção removida → `seção ausente: Dono único`, exit 1, evidência removida → `Problema: falta pelo menos uma referência arquivo:linha`, exit 1; 8 seções e 7 referências `arquivo:linha` em `Problema`; gate `node scripts/gate.sh` → `GATE: PASS` (9/10, visual skip sem `VISUAL=1`). |
| 4 | DESIGN.md e tokens canônicos | done | RED `node scripts/design-system/check-tokens.mjs; echo $?` → `ENOENT`, exit 1 (JSON ainda não existia); GREEN → `TOKENS_OK`, exit 0 (6 pares idênticos em JSON e `theme.css`); negativos com fixtures temporárias: valor divergente → `--accent = #00c9a8 (esperado #00c9a7)`, exit 1; token ausente no CSS → `theme.css: --danger ausente`, exit 1; token extra no JSON → `token inesperado --extra`, exit 1; gate `node scripts/gate.sh` → `GATE: PASS` (9/10, visual skip sem `VISUAL=1`). |
| 5 | Documento FigCraft do design system | done | RED `node scripts/design-system/check-figcraft.mjs; echo $?` → artefatos/build ausentes, exit 1 (esperado: nada existia). Negativos com fixture temporária: PNG 400px, referência em `routes.tsx`/`vite.config.ts` e build sem `run`/`--out`/`render` → 7 erros, exit 1. GREEN `bash scripts/design-system/build-figcraft.sh && node scripts/design-system/check-figcraft.mjs` → `FIGCRAFT_BUILD_OK`, `FIGCRAFT_OK (3328x1624px)`, exit 0; PIL mede 3328×1624 (lado maior 3328 ≥ 1600). Estrutura convertida para JSON: frame raiz com 6 retângulos nomeados (`--bg` … `--danger`, cores dos tokens) e 32 frames filhos com os nomes exatos do inventário; print revisado com os 6 swatches e a grade 8×4 legíveis. Ausência em `routes.tsx`/`vite.config.*` e build `figcraft-cli run`/`--out` provados pelo checker verde. `DESIGN.md` aponta para o `.figcraft` e o PNG existentes; baseline visual intocada (`git diff` vazio). Gate `node scripts/gate.sh` → `GATE: PASS`, exit 0 (9/10, visual skip sem `VISUAL=1`). Fix round 1: checker passou a ignorar linhas de comentário e a exigir linhas reais de invocação; negativos reais contra o build com comentários preservados: remover só `figcraft-cli run` → `build-figcraft.sh: falta chamada \`figcraft-cli run\``, exit 1; remover só `figcraft-cli render` → `build-figcraft.sh: falta chamada \`render\` para o print`, exit 1; restauração → `FIGCRAFT_OK (3328x1624px)`, exit 0. Gate após o fix → `GATE: PASS`, exit 0. |
| 6 | Primeira evolução — eliminar cor hardcoded | pending | `node scripts/design-system/test-no-hardcoded-colors.mjs` → `NO_HARDCODED_COLORS_OK`, exit 0; `sha256sum tests/visual/baseline.json` idêntico antes/depois; `VISUAL=1 node scripts/gate.sh` exit 0. |
| 7 | Review, convergência e push | pending | Reviewer read-only com veredito por aceite e screenshots de `tv-nav`/`tv-anim`; `node scripts/gate.sh` e `VISUAL=1 node scripts/gate.sh` exit 0; merge em `develop`, push aceito, CI verde, worktree removida. |

## Ambiente

- Worktree: `~/projects/.worktrees/anime-tracker-ds`, branch `ds/conversao`, base `develop` @ `7680e8d`.
- DB isolada para despachos: `OPENCODE_DB=/tmp/oc-anime-tracker-ds.db`.
- Gate obrigatório por tarefa: `node scripts/gate.sh` → `GATE: PASS`.
- Baseline visual `tests/visual/baseline.json` fica intocada até o review final.
