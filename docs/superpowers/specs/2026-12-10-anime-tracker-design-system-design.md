# Design — Design System do anime-tracker

## Intent

Converter o front do anime-tracker em um design system documentado e rastreável, e depois evoluir esse sistema. Hoje existe um híbrido funcional (`@ravileal/ui@1.6.5` + tokens locais em `theme.css`), mas sem fonte de verdade única: decisões de cor, espaçamento e tipografia vivem em dois lugares e o risco é duplicação de regra.

## Goals

1. Mapear o que já existe — tokens, componentes, padrões e imports — com fatos provados contra o código.
2. Produzir uma proposta de melhoria e evolução que elimine duplicação de decisão sem quebrar as telas atuais.
3. Estabelecer `DESIGN.md` como contrato legível por humanos e agentes e um documento FigCraft versionado (`docs/design-system/design-system.figcraft`) como fonte visual do design system, com print PNG para revisão.
4. Evoluir o sistema com mudanças incrementais, cada uma com regressão pinada e gate verde.

## Non-goals

- Recriar o UI kit do zero ou substituir `@ravileal/ui`.
- Introduzir Tailwind,Storybook ou nova biblioteca de componentes.
- Mudar comportamento funcional das telas fora do escopo visual acordado.
- Commitar em `main` ou abrir PR sem aprovação do diff completo.

## Anti-goals

- Documentação que contradiz o código.
- Token órfão: variável definida e nunca usada, ou cor hardcoded fora da paleta.
- Decisão duplicada: mudar um valor exigir duas edições em arquivos diferentes.

## Constraints

- Monorepo Nx/pnpm; front em `apps/web` (React 18, Vite 6.4.5, TypeScript 5.9).
- `theme.css`: 299 linhas, 6 tokens canônicos mapeados em 38 variáveis `--ui-*` do kit, mais 68 tokens `--tv-*` da `extendedPalette` (74 no total). Dark default, light via `[data-theme]`.
- 215 arquivos `.tsx` (141 produção, 74 teste); 32 primitivas do kit usadas em 103 imports/100 arquivos.
- Oito arquivos CSS, 3.289 linhas; `tv.css` (1.234) e `tvSeries.css` (1.454) concentram 82%.
- Sem `DESIGN.md`, sem Storybook, sem guidelines. `docs/` tem `architecture.md`, `quality-gates.md` e planos históricos.
- Branch atual `develop`, árvore limpa, commit `7680e8d`. `AGENTS.md` do repo exige gate verde e um branch por tarefa.
- Gate: `node scripts/gate.sh`, 10 etapas, 256 testes, tolerância zero para cor fora da paleta e piso de 12px.

## Approaches

Escolhido o **híbrido**:

1. **Extrair com Vercel** (`vercel-labs/design-systems-to-agent-skills`): pipeline de 7 estágios lê o código, prova tokens, ícones e imports contra arquivos reais e gera `SKILL.md` + referências por componente. É a única opção que evita documentação inventada.
2. **Evoluir com franciscobeccaria** (`claude-skill-design-system`): gera `DESIGN.md` mais uma página viva `/design`, com comandos `init/sync/update` para atualização cirúrgica.

Descartadas: `albertzhangz10` (só docs estáticos), `ItamarZand88` (não toca no código), `ECC` (instalação pesada, melhor como auditoria pontual), `nextlevelbuilder` (gera do zero, não extrai).

## Fases do trabalho

1. **Setup.** Instalar as duas skills em `~/.config/opencode/skills/`; criar worktree em `~/projects/.worktrees/anime-tracker-ds` a partir de `develop`, com `OPENCODE_DB` isolado.
2. **Mapear.** Inventariar tokens, componentes, variantes, estados e imports; medir contagens e provar cada afirmação com `arquivo:linha`. Saída: inventário verificado.
3. **Propor.** Escrever proposta de melhoria: dono único para cada decisão visual, mapeamento tokens app ↔ `--ui-*`, plano de migração dos CSS grandes, riscos e critérios de aceite. Saída: `docs/design-system/proposta.md`.
4. **Documentar.** Gerar `DESIGN.md` como contrato, `design-tokens.json` e um documento FigCraft versionado com os 6 tokens e as 32 primitivas, mais print PNG. O `.figcraft` é a fonte visual; nada entra em `routes.tsx`, build ou gate.
5. **Evoluir.** Aplicar melhorias prioritárias com teste de regressão antes do fix, prints dos estados afetados e reviewer separado. Regravação da baseline visual só nesta fase, com diff revisado e aprovação explícita.
6. **Validar e convergir.** `node scripts/gate.sh` verde, 256 testes, `pnpm visual` verde com a baseline **intocada** na conversão, diff revisado, merge em `develop`, worktree removida. `VISUAL=1` fica com waiver: seis specs `tv-nav` pré-existentes falham por ratchet de interação, inclusive em HEAD limpo, sem regravação da baseline.

## Decisões já tomadas

- Dono único da decisão visual: `theme.css` para tokens de app; kit para primitivas; `DESIGN.md` para documentação.
- Nenhuma cor nova entra sem token; nenhum componente novo entra sem especificação no documento FigCraft.
- Baseline visual `tests/visual/baseline.json` fica **intocada** na conversão; `VISUAL=1` é evidência de gate verde. Regravação apenas na evolução, com aprovação do diff.
- O documento FigCraft é **dev-only**: fora do build, do `routes.tsx`, do `README.md`/docs e do baseline visual. Não há rota `/design` no bundle.
- Cada fase com 2+ passos ganha `TODO.md` com status explícito e prova por item.
- Os cinco checkers de `scripts/design-system/` (`check-tokens.mjs`, `inventory.mjs`, `check-proposal.mjs`, `check-figcraft.mjs`, `test-no-hardcoded-colors.mjs`) são verificação manual obrigatória, fora do gate de 10 etapas; `GATE: PASS` não os cobre.
- `extendedPalette` (68) tem duplicação `theme.css` ↔ JSON coberta por `check-tokens.mjs`; literais `--ui-*` preexistentes no kit são dívida conhecida, fora do escopo. Tokens `rgb()` são lidos como `offToken` pelo medidor visual hex-only; não afirmar tolerância zero para cor fora da paleta.

## Fica para o builder

- Ordem exata de instalação das skills e comandos de extração.
- Estrutura de diretórios dos artefatos gerados dentro do repo.
- Quais melhorias da proposta entram na primeira leitura de evolução (priorização).
- Estratégia de migração de `tv.css`/`tvSeries.css` sem regressão visual.
