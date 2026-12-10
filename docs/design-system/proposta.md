# Proposta de melhoria e evolução — design system do anime-tracker

Esta proposta consome o inventário verificado (`docs/design-system/inventory.md`): 32 primitivas, 6 tokens de app e 38 variáveis `--ui-*`. Todo número e toda evidência abaixo vem do código medido no worktree `ds/conversao`; nenhum valor é assumido.

## Contexto

O front hoje é um híbrido funcional: `@ravileal/ui@1.6.5` fornece 32 primitivas usadas em 103 imports e 100 arquivos, enquanto `apps/web/src/theme.css` define 6 tokens de app e os mapeia nas 38 variáveis `--ui-*`. O sistema funciona e a baseline visual (`tests/visual/baseline.json`) é a referência de comportamento. O que falta não é mais componente: é uma única fonte de decisão para cor, espaçamento e tipografia, expressa em `DESIGN.md` (contrato para agentes) e no documento FigCraft versionado (fonte visual, Task 5).

## Inventário

Os fatos vêm de `node scripts/design-system/inventory.mjs --check` → `INVENTORY_OK` (11/11 pins): 222 linhas de `theme.css`, 6 tokens app, 38 variáveis `--ui-*`, 215 `.tsx` (141 produção / 74 teste), 8 CSS com 3.282 linhas, 103 imports / 100 arquivos e 32 primitivas. `tv.css` (1.234 linhas) e `tvSeries.css` (1.454) concentram 82% do CSS. A tabela completa com `arquivo:linha` e o comando exato por métrica está em `docs/design-system/inventory.md`.

## Problema

A duplicação de decisão `theme.css` ↔ `--ui-*` aparece em três pontos medidos:

- `apps/web/src/theme.css:35` — `--ui-bg: var(--bg)`; `apps/web/src/theme.css:37` — `--ui-surface-2: #17273a` e `apps/web/src/theme.css:38` — `--ui-border: #24384f`: dois `--ui-*` guardam literal de cor em vez de derivar de um token, então mudar a paleta exige duas edições.
- `apps/web/src/tv/tv.css:194` — `var(--ui-surface-2, #17273a)`: a mesma cor reaparece como fallback; `apps/web/src/tv/tv.css:298` — `color: #04211c` está direto no CSS.
- `apps/web/src/tv/tvSeries.css:35` — `var(--bg, #0b0d12)` repete o valor do token como fallback; `apps/web/src/tv/tvSeries.css:77` — `rgb(5 7 11 / 92%)` é literal fora da paleta.

O resultado é o anti-goal do spec: `theme.css` e `--ui-*` decidem a mesma cor em lugares diferentes. Hoje os valores coincidem; amanhã uma edição em um dos lados gera deriva silenciosa que o jsdom não detecta — só o teste visual mede geometria e cor.

## Dono único

| Decisão | Dono único | Consumidores |
| --- | --- | --- |
| Token de app (6 cores) | `apps/web/src/theme.css` | `--ui-*`, CSS das telas, `design-tokens.json` |
| Primitivas e variantes | `@ravileal/ui@1.6.5` | imports JSX; nunca reimplementar a decisão |
| Contrato legível por agentes | `DESIGN.md` | spec, TODO, agentes |
| Fonte visual | `docs/design-system/design-system.figcraft` (Task 5) | revisão e print PNG; dev-only, fora do bundle |

Regra: nenhuma cor nova entra sem token canônico e nenhum componente novo entra sem frame no `.figcraft`. Os demais arquivos apenas consomem a decisão; se um valor precisar mudar, a edição acontece no dono e cascateia.

## Migração

1. Task 4 — publicar `DESIGN.md` e `design-tokens.json` com os 6 pares nome/valor idênticos a `theme.css`; `check-tokens.mjs` fecha a duplicação documental.
2. Task 5 — materializar tokens e as 32 primitivas no `.figcraft` e no PNG, fora de `routes.tsx`, build e baseline.
3. Task 6 — substituir literais por `var(--*)` nos dois CSS grandes; se um valor não existir, adicionar o token em `theme.css` e no JSON **antes** de usar, preservando o valor renderizado.
4. `tv.css` e `tvSeries.css` por último: são 82% do CSS e a maior fonte de cor hardcoded; só entram depois de tokens e dono único fechados, com baseline intocada.

Nada é regravado na conversão: `tests/visual/baseline.json` permanece como estava.

## Riscos

- **Deriva da baseline** — trocar literal por `var()` pode alterar a cor renderizada se um fallback diferente for resolvido; mitigação: `sha256sum` idêntico antes/depois e `VISUAL=1 node scripts/gate.sh` na baseline intocada.
- **Token órfão** — criar token para uma cor que só aparece uma vez gera dívida; mitigação: só criar token quando o valor for reutilizado ou exigido pelo contrato.
- **Duplicação persistente** — `--ui-*` com literal (`theme.css:37`) continua fonte paralela; mitigação: `check-tokens.mjs` e o teste de cor hardcoded cobrindo os dois CSS.
- **Documento FigCraft fora de sincronia** — print desatualizado vira fonte visual mentirosa; mitigação: `check-figcraft.mjs` valida existência e dimensão mínima do PNG.

## Critérios

- `node scripts/gate.sh` → `GATE: PASS` (10 etapas, 256 testes) em cada task.
- `VISUAL=1 node scripts/gate.sh` → exit 0 com `tests/visual/baseline.json` intocada na conversão.
- `node scripts/design-system/inventory.mjs --check` → `INVENTORY_OK` (11/11 pins).
- `node scripts/design-system/check-tokens.mjs` → `TOKENS_OK` (6 pares idênticos).
- `node scripts/design-system/check-proposal.mjs` → `PROPOSAL_OK` (8 seções + evidência em `Problema`).
- `node scripts/design-system/test-no-hardcoded-colors.mjs` → `NO_HARDCODED_COLORS_OK` em `tv.css` e `tvSeries.css`.
- Bug corrigido nasce com teste que falha antes e passa depois; estado medido com asserção positiva e negativa.

## Priorização

1. **Primeira melhoria — eliminar cor hardcoded em `tv.css` e `tvSeries.css` (Task 6).** É o maior volume de literais (82% do CSS) e o risco mais alto de deriva visual; ataca diretamente o problema medido, com teste de regressão e baseline provada.
2. Fechar tokens e `DESIGN.md` (Task 4) como pré-requisito imediato dessa migração.
3. Manter o documento FigCraft como fonte visual (Task 5): nenhuma primitiva nova sem frame versionado e print revisado; o `.figcraft` permanece dev-only, sem rota `/design` no bundle.
4. Só depois considerar migrações menores (os outros 6 CSS) e light theme; fora desta leitura.
