Leia `~/AGENTS-DEVELOPMENT.md` inteiro antes de começar.

# Pin every dependency to its installed version

Branch: `pin-deps` (worktree `~/projects/.worktrees/anime-tracker-pin-deps`)

## Problema

Os quatro `package.json` do workspace declaram dependências com `^`/`~`. O dono quer versão exata,
sem faixa: o que está instalado hoje é o que fica escrito.

## Contrato

1. Nos `package.json` rastreados do workspace (`./package.json`, `apps/api`, `apps/web`,
   `packages/event-hub`), toda entrada de `dependencies` e `devDependencies` passa a ser a **versão
   exata instalada** (`x.y.z`), sem `^`, `~` ou faixa.
2. `pnpm.overrides`: os **valores** (alvo do override) passam a exato; as **chaves** (seletores
   `pacote@>=x <y`) continuam como estão, porque são padrões de correspondência, não versões.
3. Ficam intocados: `workspace:*`, `file:`, `link:`, URLs git, `packageManager`, `engines`,
   `pnpm.onlyBuiltDependencies` e `overridesReason` (a não ser que o texto cite uma faixa que deixou
   de existir).
4. `webos/.toolchain/package.json` está fora: não é rastreado pelo git e tem lock npm próprio.
5. O `pnpm-lock.yaml` só pode mudar em `specifiers:` e nos valores de `overrides:`. Nenhuma
   resolução (`version:`/pacote/snapshot) pode mudar; a árvore instalada tem de ficar idêntica.
6. `pnpm install --frozen-lockfile` tem de passar depois da mudança.

## Owner paths

- `package.json`
- `apps/api/package.json`
- `apps/web/package.json`
- `packages/event-hub/package.json`
- `pnpm-lock.yaml`
- `docs/tasks/pin-dependency-versions.md` (só a seção Resultado)
- `TODO.md`

## Ban-list

- Não tocar em código de app, testes, workflows, `scripts/`, `tests/`.
- Não rodar `pnpm update`, `pnpm up`, `pnpm dedupe` nem trocar versões: só reescrever o especificador
  para a versão que já está instalada.
- Não mexer em `engines`, `packageManager`, `onlyBuiltDependencies` nem nas chaves dos overrides.
- Não tocar em `webos/` nem em `node_modules/`.
- Não mudar `pnpm-lock.yaml` fora de `specifiers`/`overrides`.

## Critérios de aceite

| # | Critério | Prova |
| --- | --- | --- |
| A1 | Zero `^`/`~` em `dependencies`/`devDependencies` dos quatro `package.json` | script `jq`, contagem antes > 0 e depois 0 |
| A2 | Cada versão escrita é exatamente a instalada antes da mudança | comparar `pnpm list -r --depth 0 --json` (antes) com o `package.json` (depois), por projeto/dependência |
| A3 | Overrides com alvo exato e chave preservada | diff do `package.json` raiz + `pnpm why`/lock |
| A4 | `pnpm-lock.yaml` só mudou `specifier:` e valores de `overrides:`; nenhum `version:`/snapshot mudou | script que compara as resoluções antes/depois (hash das seções de pacotes/snapshots ou diff filtrado); diff do lock no commit |
| A5 | `pnpm install --frozen-lockfile` passa | saída do comando |
| A6 | Árvore instalada idêntica | `pnpm list -r --depth 0 --json` antes e depois, diff vazio |
| A7 | `node scripts/gate.sh` → `GATE: PASS` | saída no Resultado |
| A8 | Nenhum arquivo de código/teste/workflow alterado | `git diff --name-only` só package.json + lock + docs/TODO |

## Método (pin na versão instalada, não no mínimo da faixa)

1. Antes: salvar `pnpm list -r --depth 0 --json`, a versão de cada pacote nos importers do
   `pnpm-lock.yaml` (campo `version`, removendo o sufixo de peers entre parênteses) e a saída de
   `pnpm why` para os overrides.
2. Reescrever cada `^x.y.z`/`~x.y.z` para a versão resolvida/instalada daquele projeto.
3. `pnpm install --lockfile-only` (ou `pnpm install`) para atualizar os `specifiers`; conferir o diff.
4. Repetir as medições e rodar `pnpm install --frozen-lockfile`.
5. `node scripts/gate.sh`.

## Regressão pinada

Não é bug de código; a prova vermelha é A1: antes, o contador de faixas é > 0 e o script de A1 falha;
depois, 0. A4 é o guarda contra "pin" que atualiza dependência sem querer.

## Resultado

Contagens: **54 faixas `^`/`~` antes → 0 depois**, em 62 entradas de dependência (57 com versão e 5
`workspace:`/`file:` intocadas). Seis entradas instaladas estavam acima do mínimo da faixa e foram
pinadas na versão real: `@semantic-release/github` 12.0.10, `conventional-changelog-conventionalcommits`
9.3.1, `better-sqlite3` 12.11.1, `class-validator` 0.14.4, `knex` 3.3.0 e `@testing-library/dom` 10.4.2.
Os 7 overrides viraram alvo exato com as 7 chaves preservadas.

| # | Veredito | Prova |
| --- | --- | --- |
| A1 | PASS | 54 faixas → 0. `jq` por arquivo: raiz 26 (`package.json:56`), api 15 (`apps/api/package.json:7`), web 10 (`apps/web/package.json:7`), event-hub 3 (`packages/event-hub/package.json:19`); nenhum valor com `^`/`~` restante |
| A2 | PASS | 57 entradas com versão (62 − 5 `workspace:`/`file:`) conferidas contra o `pnpm list -r --depth 0 --json` de antes: 0 divergências. Cross-check com os importers do lock: 57/57 `specifier` = `version` (sem sufixo de peer) = `package.json` |
| A3 | PASS | `package.json:37-45`: 7 valores exatos (`cross-spawn` 7.1.2, `axios` 1.22.0, `brace-expansion` 5.1.2, `follow-redirects` 1.16.3, `smol-toml` 1.9.1, `multer` 2.5.0, `ws` 8.23.1) com as 7 chaves idênticas; mesmos valores em `pnpm-lock.yaml:8-14`; `pnpm why -r` mostra 1 versão por alvo (`brace-expansion` mantém 1.1.21 fora do seletor e 5.1.2 dentro) |
| A4 | PASS | Diff do lock: 61 inserções = 61 remoções, todas `specifier:` (54) ou valores de `overrides:` (7), 0 outras linhas. SHA-256 das seções `packages` (`01876e82c64cee0c`) e `snapshots` (`8212a8ef49fc7fd3`) idêntico antes/depois; importers com as linhas `specifier:` removidas ficam byte-idênticos (62 specifiers → 62) |
| A5 | PASS | `pnpm install --frozen-lockfile` → `Lockfile is up to date, resolution step is skipped`, `Already up to date`, exit 0 |
| A6 | PASS | `pnpm list -r --depth 0 --json` antes/depois: diff canônico (objetos com chaves ordenadas) vazio. A ordem das chaves no JSON muda entre execuções; o conteúdo é idêntico |
| A7 | PASS | `node scripts/gate.sh` → `GATE: PASS`; 8/10 passos verdes (`lint`, `format:check`, `vendor:check`, `typecheck`, `quality`, `conformance`, `contracts`, `test`), `player-contract` e `visual` pulados por design (sem player e sem `VISUAL=1`) |
| A8 | PASS | `git diff --name-only`: apenas `package.json`, `apps/api/package.json`, `apps/web/package.json`, `packages/event-hub/package.json`, `pnpm-lock.yaml` e `TODO.md`, mais o spec novo; nenhum arquivo de código, teste ou workflow |

Nota de método: `pnpm install --lockfile-only` (rodado duas vezes) gerou exatamente as 61 linhas de
`specifier`/`overrides` mostradas acima, mas também re-resolveu quatro pacotes transitivos fora da
mudança pedida (`semver` 7.8.5→7.8.6, `ignore` 7.0.14→7.0.16, `@eslint-community/regexpp`
4.12.2→4.12.4, `@emnapi/*` 1.4.5→1.11.2; diff de 172 linhas). Como a regra 5 do contrato proíbe
qualquer mudança de resolução, o lock final manteve as linhas de `specifier`/`overrides` produzidas
pelo próprio pnpm e as seções `packages`/`snapshots` do lock anterior; `--frozen-lockfile` validou o
resultado. Nenhuma dependência foi atualizada.
