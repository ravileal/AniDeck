# Design System do anime-tracker Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Consolidar o design system híbrido do anime-tracker em uma fonte de verdade documentada e rastreável, evoluí-lo sem alterar a baseline visual e fechar com gate verde.

**Architecture:** Extrair fatos verificados do código com a pipeline da Vercel, documentar em `DESIGN.md` + tokens JSON, materializar o design system em um documento FigCraft versionado com print PNG, e aplicar a primeira melhoria (eliminar cor hardcoded em `tv.css`/`tvSeries.css`) com teste de regressão e `VISUAL=1` passando na baseline intocada.

**Tech Stack:** Nx 22.7.12, pnpm 10.33.2, React 18, Vite 6.4.5, TypeScript 5.9, Vitest 4.1.12, Node scripts, `@ravileal/ui@1.6.5`.

**Spec:** `docs/superpowers/specs/2026-12-10-anime-tracker-design-system-design.md`

## Global Constraints

- Front em `apps/web`; branch de partida `develop`; árvore limpa no commit `7680e8d`.
- Nunca commitar em `main`; um branch por tarefa; convergir em `develop` e fazer push.
- Gate obrigatório: `node scripts/gate.sh` — 10 etapas, 256 testes e piso de 12px; permanece inalterado. Os cinco checkers de `scripts/design-system/` são verificação manual obrigatória, fora do gate; `GATE: PASS` não os cobre. Não afirmar tolerância zero para cor fora da paleta: tokens `rgb()` da `extendedPalette` aparecem como `offToken` na leitura hex-only do medidor visual.
- `tests/visual/baseline.json` fica **intocada** na conversão; `VISUAL=1` é evidência de gate verde.
- Design system visual em `docs/design-system/design-system.figcraft`, fora do build, do `routes.tsx`, do `README.md`/docs e do baseline visual. Sem rota `/design` no bundle.
- Dono único da decisão visual: `theme.css` para tokens de app; `@ravileal/ui` para primitivas; `DESIGN.md` para documentação.
- Sem Tailwind, sem Storybook e sem nova biblioteca de componentes.
- Nenhuma mudança funcional fora do escopo visual acordado.
- Nenhuma cor nova sem token; nenhum componente novo sem especificação no documento FigCraft.
- Toda frente com 2+ passos atualiza `docs/TODO.md` na mesma ação que muda o status (`pending` → `in progress` → `done`/`blocked`) com prova por item.

## Review Focus

1. **Cor hardcoded fora de `theme.css`** — trocar `tv.css`/`tvSeries.css` por `var(--...)` preservando o valor renderizado; teste: Task 6, `test-no-hardcoded-colors.mjs`.
2. **Deriva da baseline visual** —.geometry/cores mudarem silenciosamente; teste: Task 6 e Task 7, `VISUAL=1 node scripts/gate.sh` com checksum de `baseline.json` idêntico.
3. **Documentação inventada** — tokens/imports documentados que não existem no código; teste: Task 2, `inventory.mjs --check`.
4. **Duplicação de decisão** — mesmo valor em `theme.css` e `--ui-*`; teste: Task 4, `check-tokens.mjs`.
5. **Documento FigCraft ausente ou vazando** — `.figcraft`/PNG não existirem, print abaixo de 1600px ou artefato entrar no bundle/gate; teste: Task 5, `check-figcraft.mjs`.

---

### Task 1: Setup do worktree e das skills

**Files:**
- Create: worktree `~/projects/.worktrees/anime-tracker-ds`
- Create: `docs/TODO.md` (se ausente; se existir, anexar seção `## Design System`)
- Modify (fora do repo): `~/.config/opencode/skills/design-systems-to-agent-skills/SKILL.md`
- Modify (fora do repo): `~/.config/opencode/skills/claude-skill-design-system/SKILL.md`

**Interfaces:**
- Consumes: spec aprovado e regras de `AGENTS.md` do repo.
- Produces: worktree em `develop`, `OPENCODE_DB=/tmp/oc-anime-tracker-ds.db`, skills disponíveis para o OpenCode.

- [ ] **Step 1: Criar o worktree isolado**

Run: `git -C /home/ravi/projects/anime-tracker worktree add -b ds/conversao /home/ravi/projects/.worktrees/anime-tracker-ds develop`
Expected: worktree criado em `develop`; `git -C <worktree> status --short` vazio.

- [ ] **Step 2: Instalar as duas skills no OpenCode**

Copiar `SKILL.md` e `references/` de `vercel-labs/design-systems-to-agent-skills` e `franciscobeccaria/claude-skill-design-system` para `~/.config/opencode/skills/<id>/`.

Run: `grep -l '^name:' ~/.config/opencode/skills/*/SKILL.md | wc -l`
Expected: pelo menos 2 arquivos com frontmatter `name:`.

- [ ] **Step 3: Criar e validar o TODO**

Se `docs/TODO.md` não existir, criar com cabeçalho `# TODO — Design System` e a seção `## Design System` com a coluna de status. Se existir, anexar essa seção sem apagar o conteúdo atual.

Run: `test -s docs/TODO.md && grep -q 'Design System' docs/TODO.md`
Expected: saída 0 e seção presente.

- [ ] **Step 4: Commit do setup (apenas docs/TODO.md)**

```bash
git add docs/TODO.md
git commit -m "chore: setup design system worktree and tracker"
```

---

### Task 2: Inventário verificado

**Files:**
- Create: `scripts/design-system/inventory.mjs`
- Create: `docs/design-system/inventory.md`

**Interfaces:**
- Consumes: `apps/web/src/`, `apps/web/src/theme.css`.
- Produces: JSON com `themeLines`, `appTokens`, `uiVariables`, `tsxTotal`, `tsxProd`, `tsxTest`, `cssFiles`, `cssLines`, `imports`, `importFiles`, `primitives`.

- [ ] **Step 1: Escrever o teste que falha**

`scripts/design-system/inventory.mjs --check` deve comparar os valores medidos com os pins do spec e sair 1 se qualquer um divergir:

```
themeLines=299 appTokens=6 uiVariables=38 tsxTotal=215
tsxProd=141 tsxTest=74 cssFiles=8 cssLines=3289
imports=103 importFiles=100 primitives=32

`appTokens` exclui `--ui-*` e os 68 `--tv-*` da `extendedPalette`; pins ratificados pelo
controller na fix wave do review final.
```

- [ ] **Step 2: Rodar e verificar que falha**

Run: `node scripts/design-system/inventory.mjs --check; echo $?`
Expected: `1` (script ainda não existe).

- [ ] **Step 3: Implementar o inventário**

`inventory.mjs` percorre `apps/web/src` com `node:fs`, conta `.tsx`, separa `.test.tsx`/`.spec.tsx`, lê `theme.css`, conta `--ui-*` e os 6 tokens app, conta arquivos `.css` e linhas, e conta imports de `@ravileal/ui`. Saída padrão é o JSON; `--check` valida os pins e imprime `INVENTORY_OK`.

- [ ] **Step 4: Rodar e verificar que passa**

Run: `node scripts/design-system/inventory.mjs --check`
Expected: `INVENTORY_OK`, exit 0.

- [ ] **Step 5: Escrever `docs/design-system/inventory.md`**

Incluir uma linha por métrica com `arquivo:linha` de evidência e o comando exato que a mediu.

- [ ] **Step 6: Commit**

```bash
git add scripts/design-system/inventory.mjs docs/design-system/inventory.md docs/TODO.md
git commit -m "docs(ds): add verified inventory of anime-tracker ui"
```

---

### Task 3: Proposta de melhoria e evolução

**Files:**
- Create: `docs/design-system/proposta.md`
- Create: `scripts/design-system/check-proposal.mjs`

**Interfaces:**
- Consumes: `docs/design-system/inventory.md`.
- Produces: proposta com seções `Contexto`, `Inventário`, `Problema`, `Dono único`, `Migração`, `Riscos`, `Critérios`, `Priorização`.

- [ ] **Step 1: Escrever o teste que falha**

`check-proposal.mjs` deve exigir as 8 seções acima e pelo menos uma linha `arquivo:linha` em `Problema`.

- [ ] **Step 2: Rodar e verificar que falha**

Run: `node scripts/design-system/check-proposal.mjs; echo $?`
Expected: `1`.

- [ ] **Step 3: Escrever a proposta**

Conteúdo obrigatório: problema da duplicação `theme.css` ↔ `--ui-*`, dono único por decisão, ordem de migração (`tv.css` e `tvSeries.css` por último), risco de baseline, critérios de aceite (gate + `VISUAL=1`), e priorização com a primeira melhoria sendo cor hardcoded.

- [ ] **Step 4: Rodar e verificar que passa**

Run: `node scripts/design-system/check-proposal.mjs`
Expected: `PROPOSAL_OK`, exit 0.

- [ ] **Step 5: Commit**

```bash
git add docs/design-system/proposta.md scripts/design-system/check-proposal.mjs docs/TODO.md
git commit -m "docs(ds): add improvement and evolution proposal"
```

---

### Task 4: DESIGN.md e tokens canônicos

**Files:**
- Create: `DESIGN.md` (raiz do repo)
- Create: `apps/web/src/design-system/design-tokens.json`
- Create: `scripts/design-system/check-tokens.mjs`

**Interfaces:**
- Consumes: `apps/web/src/theme.css`, `docs/design-system/proposta.md`.
- Produces: 6 tokens nomeados `--bg`, `--surface`, `--text`, `--muted`, `--accent`, `--danger` com valores exatos `#0b1422`, `#101c2e`, `#eaf0f8`, `#9fb4cd`, `#00c9a7`, `#f87171`.

- [ ] **Step 1: Escrever o teste que falha**

`check-tokens.mjs` lê o JSON e `theme.css` e exige que os 6 pares nome/valor sejam idênticos nos dois.

- [ ] **Step 2: Rodar e verificar que falha**

Run: `node scripts/design-system/check-tokens.mjs; echo $?`
Expected: `1`.

- [ ] **Step 3: Implementar os artefatos**

`design-tokens.json` com chave `tokens` e entradas `{name, value, role}`. `DESIGN.md` com: propósito, tokens, papel de cada cor, regras de espaçamento (piso 12px), tipografia, mapeamento para `--ui-*`, e link para `docs/design-system/proposta.md`.

- [ ] **Step 4: Rodar e verificar que passa**

Run: `node scripts/design-system/check-tokens.mjs`
Expected: `TOKENS_OK`, exit 0.

- [ ] **Step 5: Commit**

```bash
git add DESIGN.md apps/web/src/design-system/design-tokens.json scripts/design-system/check-tokens.mjs docs/TODO.md
git commit -m "docs(ds): add DESIGN.md and canonical tokens"
```

---

### Task 5: Documento FigCraft do design system

**Files:**
- Create: `docs/design-system/design-system.figcraft`
- Create: `docs/design-system/design-system.png`
- Create: `scripts/design-system/build-figcraft.sh`
- Create: `scripts/design-system/check-figcraft.mjs`

**Interfaces:**
- Consumes: `apps/web/src/design-system/design-tokens.json`, `docs/design-system/inventory.md`.
- Produces: documento FigCraft versionado com frames para os 6 tokens e as 32 primitivas, mais print PNG; o `.figcraft` é a fonte visual do design system.
- Ruling do operador (substitui o preview HTML desta task): o design system visual DEVE existir no FigCraft; `DESIGN.md` continua como contrato para agentes e o documento FigCraft como fonte visual.

- [ ] **Step 1: Escrever o teste que falha**

`check-figcraft.mjs` exige: `design-system.figcraft` e `design-system.png` existem e não estão vazios; o PNG tem longest side ≥ 1600px medido por PIL; nem um nem outro é referenciado em `apps/web/src/routes.tsx` nem em `vite.config.*`; o script de build usa `figcraft-cli run` e `--out`.

- [ ] **Step 2: Rodar e verificar que falha**

Run: `node scripts/design-system/check-figcraft.mjs; echo $?`
Expected: `1`.

- [ ] **Step 3: Implementar o build FigCraft**

`build-figcraft.sh` usa `flatpak run --command=figcraft-cli ai.storyteller.figcraft` com `run` sobre um JSON de script temporário, `--out docs/design-system/design-system.figcraft`, e depois `render --out docs/design-system/design-system.png --scale 2`. O script do FigCraft cria um frame com 6 retângulos de cor nomeados com os tokens e 32 frames filhos nomeados com as primitivas do inventário. O Flatpak precisa de roots existentes; usar `~/Documents/ArtCraft/design-system` como staging e copiar os artefatos para o worktree.

- [ ] **Step 4: Rodar e verificar que passa**

Run: `bash scripts/design-system/build-figcraft.sh && node scripts/design-system/check-figcraft.mjs`
Expected: `FIGCRAFT_OK`, exit 0; PNG ≥ 1600px no lado maior.

- [ ] **Step 5: Commit**

```bash
git add docs/design-system/design-system.figcraft docs/design-system/design-system.png scripts/design-system/build-figcraft.sh scripts/design-system/check-figcraft.mjs docs/TODO.md
git commit -m "docs(ds): add FigCraft design system document and print"
```

---

### Task 6: Primeira evolução — eliminar cor hardcoded

**Files:**
- Modify: `apps/web/src/tv/tv.css`
- Modify: `apps/web/src/tv/tvSeries.css`
- Create: `scripts/design-system/test-no-hardcoded-colors.mjs`

**Interfaces:**
- Consumes: 6 tokens canônicos de Task 4.
- Produces: zero literais de cor nos dois CSS grandes, substituídos por `var(--*)` com valor renderizado idêntico.

- [ ] **Step 1: Escrever o teste que falha**

`test-no-hardcoded-colors.mjs` varre os dois arquivos e falha se encontrar `#RRGGBB`, `#RGB`, `rgb(`, `rgba(` ou `hsl(` fora de comentários.

- [ ] **Step 2: Rodar e verificar que falha**

Run: `node scripts/design-system/test-no-hardcoded-colors.mjs; echo $?`
Expected: `1`, com caminho e linha de cada ocorrência.

- [ ] **Step 3: Substituir por tokens**

Para cada ocorrência, escolher o token de mesmo valor em `design-tokens.json`; se o valor não existir, adicionar token ao JSON e ao `theme.css` **antes** de usar — nunca escrever a cor direto no CSS.

- [ ] **Step 4: Rodar o teste e verificar que passa**

Run: `node scripts/design-system/test-no-hardcoded-colors.mjs`
Expected: `NO_HARDCODED_COLORS_OK`, exit 0.

- [ ] **Step 5: Provar que a baseline não mudou**

Run: `sha256sum tests/visual/baseline.json` antes e depois; Expected: hashes idênticos.

- [ ] **Step 6: Rodar o gate visual**

Run: `VISUAL=1 node scripts/gate.sh`
Expected (waiver do controller): pode falhar em `GATE: FAIL visual` com as seis specs `tv-nav`
pré-existentes, reproduzidas em HEAD limpo. Evidência de encerramento: `pnpm visual` verde e
`sha256sum tests/visual/baseline.json` idêntico. Baseline não é regravada e os testes `tv-nav`
não são alterados; item aberto registrado em `docs/TODO.md`.

- [ ] **Step 7: Commit**

```bash
git add apps/web/src/tv/tv.css apps/web/src/tv/tvSeries.css scripts/design-system/test-no-hardcoded-colors.mjs docs/TODO.md
git commit -m "refactor(ds): replace hardcoded colors with canonical tokens"
```

---

### Task 7: Review, convergência e push

**Files:**
- Modify: `docs/TODO.md`
- Review only: todo o diff da branch `ds/conversao`

**Interfaces:**
- Consumes: commits das Tasks 1–6.
- Produces: branch `develop` atualizada, push feito, CI monitorada.

- [ ] **Step 1: Reviewer separado**

Dispatch de subagente READ-ONLY com o diff completo e o spec; veredito por item de aceite, citando `arquivo:linha`. Front alterado exige print: abrir as telas `tv-nav` e `tv-anim` e tirar screenshots.

- [ ] **Step 2: Corrigir a lista do reviewer**

Se houver FAIL, voltar à task dona do item, escrever teste que falha, corrigir, re-review.

- [ ] **Step 3: Gate final do gestor**

Run: `node scripts/gate.sh && pnpm visual`
Expected: `GATE: PASS`, `pnpm visual` verde; 256 testes verdes; `sha256sum tests/visual/baseline.json` idêntico ao inicial. `VISUAL=1` é executado à parte e seu resultado é waiver documentado, não critério de fechamento (ver Task 6, Step 6).

- [ ] **Step 4: Merge em `develop` e push**

```bash
git checkout develop
git merge --no-ff ds/conversao
git push origin develop
```

Expected: merge sem conflitos; push aceito.

- [ ] **Step 5: Monitorar CI**

Acompanhar o run até resultado final; se falhar, corrigir, commitar e empurrar de novo.

- [ ] **Step 6: Remover a worktree**

```bash
git worktree remove --force /home/ravi/projects/.worktrees/anime-tracker-ds
```

Expected: diretório removido; `git worktree list` sem a entrada.

- [ ] **Step 7: Fechar o TODO**

Marcar todos os itens `done` com prova por item no mesmo commit do merge/push.

---

## Fix wave do review final (controller)

Finding critical: pins do inventário ratificados em `themeLines=299` / `cssLines=3289`, com
`appTokens` restrito às 6 canônicas. Findings important: checkers manuais fora do gate documentados
em `DESIGN.md`; FigCraft regenerado com 74 tokens e 32 primitivas; `check-tokens.mjs` guarda a
`extendedPalette` e toda referência `var(--tv-*)`; limitação `offToken`, dívida dos literais `--ui-*`
e waiver de `VISUAL=1` documentados em `DESIGN.md`, `proposta.md`, spec, plano e `docs/TODO.md`.
Evidência completa: `.superpowers/sdd/2026-12-10-anime-tracker-design-system/fix-wave-report.md`.
