# Código morto (knip, modo relatório)

O `knip` responde a três perguntas que nenhum outro medidor deste repo responde: **qual arquivo
ninguém importa**, **qual export ninguém importa** e **qual dependência está declarada sem uso**. Ele
lê o grafo de módulos de verdade (`import`, `require`, `export … from`, entradas de `package.json`,
configs de vite/vitest/nest), então o que ele aponta é, na esmagadora maioria, código que o build de
fato não alcança.

**Só relatório.** O comando imprime os achados e sai com código 0. Ele **não** está no
`scripts/gate.sh`, **não** está no `.husky` e **não** está no CI — pelo mesmo motivo dos outros
medidores: medir primeiro, catraca depois. A catraca (baseline) é uma decisão separada.

## Como rodar

```sh
pnpm -s dead-code                              # o relatório, sempre exit 0
pnpm exec knip --include-entry-exports         # auditoria profunda: entra nos barrels públicos
pnpm exec knip --production                    # só código de produção (sem testes/devDeps)
pnpm exec knip --fix --fix-type exports         # remover exports mortos (NÃO usar ainda)
```

O exit 0 vem de `--no-exit-code`, e vale **só para achados**. Um `knip.json` inválido, um caminho de
config quebrado ou uma falha do próprio knip continuam saindo com erro — passar silenciosamente com
a configuração quebrada seria pior que falhar.

## Configuração: entradas por workspace

O knip deriva entradas de várias fontes sozinho (scripts do `package.json`, plugin do vite a partir do
`index.html`, plugin do vitest a partir do `include`, plugin do commitlint a partir do config). O
`knip.json` só declara o que ele **não** consegue deduzir, e o próprio knip avisa quando um padrão é
redundante (`Configuration hints`) — hoje a saída não tem nenhum hint.

| workspace | entrada declarada | por quê |
|---|---|---|
| `.` (raiz) | `scripts/change-coupling.mjs` | CLI de relatório invocada como `node scripts/change-coupling.mjs` na doc; nada a importa, então sem entrada explícita ele vira "arquivo morto" |
| `.` (raiz) | `scripts/probe-duplication-key.mjs`, `scripts/probe-migrations-exemption.mjs` | idem: sondas invocadas por linha de comando, documentadas em `docs/quality-gates.md` |
| `.` (raiz) | — (implícito) | `scripts/quality.mjs` é entrada pelo script `quality` do `package.json`; `commitlint.config.js` pelo plugin do commitlint. Declarar de novo só gera hint |
| `apps/api` | `src/main.ts` | bootstrap do Nest (`NestFactory.create(AppModule)`); é a raiz de todo o grafo da api |
| `apps/api` | `src/db/migrations/*.ts` | cada migração só é alcançada por **spread** dentro da lista `NAMED` de `migrations/index.ts`, e o knex chama `up`/`down` por reflexão. O grafo estático não prova esse uso; sem a entrada, as 56 funções aparecem como export morto (falso positivo estrutural) |
| `apps/web` | `index.html` | o plugin do vite segue o `index.html` até `src/main.tsx`; é a raiz do bundle |
| `packages/*` | — (implícito) | `src/index.ts` é o barrel público de cada pacote e o knip o resolve como entrada pelo `main`/paths do TypeScript |

Os `*.spec.ts` / `*.test.ts` / `*.test.tsx` entram como entradas pelo plugin do vitest, que lê o
`include` de `apps/api/vitest.config.ts`, `apps/web/vite.config.ts` e
`packages/indexers/vitest.config.ts`. Por isso um export usado **só por teste** não aparece como
morto.

## Configuração: as supressões, uma a uma

| opção | o que ela silencia | por quê |
|---|---|---|
| `ignoreExportsUsedInFile: true` | export cujo nome é usado **no próprio arquivo** | "export não importado por ninguém" e "símbolo vivo, mas com `export` desnecessário" são coisas diferentes; o knip reporta as duas juntas. Sem essa opção são 541 exports/tipos apontados; com ela, 237. Os 304 restantes eram só a palavra `export` sobrando |
| `ignoreDependencies: ["jscpd"]` | `jscpd` como devDependency não usada | `scripts/quality.mjs` não importa o pacote: ele **spawna** `node_modules/jscpd/run-jscpd.js` por caminho. O detector só enxerga `import`/`require`/bin no `PATH` |
| `ignoreDependencies: ["@semantic-release/commit-analyzer", "@semantic-release/release-notes-generator", "@semantic-release/github"]` | três plugins do semantic-release | eles estão no `.releaserc.json` em **forma de array** (`["plugin", {opções}]`). O plugin do semantic-release do knip só resolve a forma de string simples — `@semantic-release/changelog` e `@semantic-release/git`, que estão como string, são reconhecidos e **não** precisaram de exceção |
| `ignoreDependencies: ["conventional-changelog-conventionalcommits"]` | o preset | é referenciado como `preset: "conventionalcommits"`, um nome resolvido em runtime pelo semantic-release; nenhum arquivo o importa |
| `project` da raiz limitado a `scripts/**/*.mjs` | `webos/`, `infra/`, `vendor/`, `fixtures/` | não são workspaces pnpm nem módulos ES. `webos/config.js` é script clássico carregado por `<script src>` no `webos/index.html`, e `infra/` são shells: um analisador de grafo de módulos não tem o que medir ali. Escopar a raiz evita que eles entrem como "arquivo morto" |
| — (nenhum `ignoreFiles` de barril) | — | **decisão explícita**: os re-exports de barril **não** foram suprimidos. Eles aparecem no relatório e estão explicados em "Como ler os achados" |

Não há `ignoreUnresolved`, `ignoreBinaries` nem `ignoreFiles` no config: nada foi escondido para
"fazer o número baixar".

## Números de hoje (esta árvore)

| tipo | achados |
|---|---|
| arquivos sem importador | 2 |
| exports sem importador | 139 |
| tipos exportados sem importador | 98 |
| dependências não usadas | 0 |
| dependências não declaradas (`unlisted`) | 0 |
| exports duplicados (dois nomes, mesmo símbolo) | 1 |

Total: 237 achados de export + 2 arquivos + 1 duplicata.

## Como ler os achados

O knip reporta **a linha de export**, não o símbolo. Isso dá duas leituras bem diferentes, e vale
separar antes de apagar qualquer coisa:

- **19 declarações locais** nunca referenciadas em lugar nenhum — código morto no sentido literal:
  `StubImporter` (substituído pelo importer real; o próprio `app.module.ts` diz isso), `directoryExists`,
  `isApiPath`, `phaseOfState`, os cinco helpers de rótulo de `apps/web/src/api/releases.ts`
  (`verdictLabel`, `rejectedReasonLabel`, `verdictTone`, `resolutionLabel`, `groupLabel`),
  `setSeriesMonitored`, `QUEUE_SWAP_REASONS`, `allows`, `playerTitle`, `TV_SERIES_STOP_ROWS`,
  `ImportErrorCode`, `ImportPort`, `ApiClient`, `ReleaseVerdict` e `describe` (grab.helpers).
- **218 hops de re-export** — o símbolo vive e é usado, mas **por outro caminho**: quem consome importa
  do módulo de origem, não do barril. Exemplos: os 53 nomes (30 valores + 23 tipos) de
  `apps/api/src/metadata/index.ts`, os 7
  `Knex*Repository` de `apps/api/src/db/index.ts`, `mergeValueSets` em `packages/indexers/src/profile.ts`.
  A linha de re-export é redundante; o código por trás dela não é. Isso é dívida de superfície, não
  código morto — apagar exige conferir o barril inteiro, não a linha.
- **2 arquivos mortos**: `apps/api/src/config/index.ts` (barrel que nenhum arquivo importa — todos
  importam `./config/config.js` direto) e `apps/web/src/tv/tvNavigation.ts`, cujo próprio docstring
  já registra que o `open` não é mais chamado desde a T38.
- **1 duplicata**: `patchEpisodeMonitored|setEpisodeMonitored` em `apps/web/src/api/series/episodes.ts`
  — dois nomes para o mesmo símbolo.

## O que o detector não consegue ver

1. **A API pública dos pacotes.** `src/index.ts` de `domain`, `indexers` e `event-hub` é entrada, então
   seus exports são isentos por definição. Com `--include-entry-exports` aparecem **101 nomes** que
   ninguém importa — alguns são superfície pública legítima, outros podem ser resíduo. O modo
   relatório **não** audita isso; a auditoria profunda audita, ao custo de 135 exports e 35 tipos a
   mais no ruído.
2. **`up`/`down` das migrações.** Só são "vistos" porque a pasta é entrada. O knex os chama por
   reflexão depois do spread na lista `NAMED`; nenhuma ferramenta de grafo estático prova isso.
3. **Uso por caminho.** Qualquer coisa invocada como `node_modules/<pkg>/arquivo.js` (o `jscpd`) ou
   por `spawn` com string é invisível — daí a exceção explícita em vez de um falso "não usada".
4. **Dependência não declarada em workspace, mas hoisted na raiz.** `vitest` é importado nos
   `vitest.config.ts` de api, web, domain, indexers e event-hub, e está declarado **só** na raiz. O
   knip resolve pela raiz e não reclama; um `pnpm` estrito reclamaria. Hoje `unlisted` = 0 por esse
   motivo, não porque todo import esteja declarado no workspace certo.
5. **Barris e re-exports.** O knip não distingue "símbolo morto" de "hop de re-export redundante" —
   ambos saem como "unused export". As 19 declarações locais são a lista curta e segura.
6. **DI do Nest.** Não gerou falso positivo nenhum aqui: todo provider é importado no módulo e todo
   `@Inject(TOKEN)` é um import estático. As classes `@Injectable` não aparecem na lista.
7. **Carregamento dinâmico do `event-hub`.** Também não gerou ruído: o módulo registra os providers
   por referência (nada de `require` por string). Os únicos achados do pacote são re-exports de barril.

## O veredito sobre a confiabilidade

Confiável para **arquivos** e **dependências**: os 2 arquivos apontados são realmente inalcançáveis, e
as 5 dependências que o detector não vê estão documentadas acima com o motivo exato — não há falso
"não usada" escondido.

Confiável com ressalva para **exports**: dos 237, 19 são código morto de verdade e 218 são hops de
re-export redundantes. Nenhum dos 237 é falso positivo no sentido estrito ("o knip inventou"), mas a
maioria é dívida cosmética de superfície, não código inalcançável. Um baseline que conte os 237 como
"dívida" vai parecer pior do que é; um baseline só dos 19 e dos 2 arquivos descreve o problema real.

Não confiável para **auditar a API pública dos pacotes** — isso exige `--include-entry-exports`, e
o resultado precisa de leitura humana nome a nome.

Detecção apenas: nada foi apagado. A catraca e a limpeza são tarefas separadas.
