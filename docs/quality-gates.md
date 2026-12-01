# Gates de qualidade locais

Estes gates rodam **antes do push**, na máquina, sem servidor e sem serviço residente. Eles não
substituem o CI: o CI roda o gate completo (`scripts/gate.sh`), que agora inclui este passo.

## Onde roda

| onde | comando | o que roda |
|---|---|---|
| manual | `pnpm quality` | métricas do ESLint + duplicação do jscpd + ciclos do dependency-cruiser, comparadas com as baselines |
| gate local/CI | `node scripts/gate.sh` | `lint`, `typecheck`, **`quality`**, `test`, contrato do player |
| hook | `.husky/pre-push` | `pnpm -s quality` (só o passo barato, antes de cada push) |

O passo `quality` fica entre `typecheck` e `test` no `scripts/gate.sh`, então o critério local e o
do CI são o mesmo. O hook `pre-push` roda apenas ele porque é o passo mais rápido (~5 s) e o que
responde à pergunta "posso empurrar isto?".

## O que cada métrica pega

| métrica | ferramenta | o que ela pega de verdade |
|---|---|---|
| linhas por arquivo * | `max-lines` (ESLint core) | arquivo que virou três arquivos dentro de um |
| linhas por função * | `max-lines-per-function` (core) | função que ninguém consegue ler de uma vez |
| complexidade ciclomática | `complexity` (core) | caminhos independentes dentro de uma função |
| complexidade cognitiva | `eslint-plugin-sonarjs` → `cognitive-complexity` | aninhamento e quebra de fluxo que custam leitura (a métrica não existe no core) |
| profundidade de aninhamento | `max-depth` (core) | `if` dentro de `for` dentro de `if` |
| parâmetros por função | `max-params` (core) | função que recebe o mundo em vez de um objeto |
| statements por função | `max-statements` (core) | função que faz demais antes de retornar |
| duplicação entre arquivos * | `jscpd` (`min-tokens` 70) | bloco copiado de outro arquivo (o `no-identical-functions` do sonarjs só olha dentro do arquivo) |
| ciclos de import | `dependency-cruiser` (`no-circular`) | dois módulos (ou uma volta maior) que se importam, mesmo quando a volta é `import type` |

\* isentas em arquivos de teste (`*.spec.ts`, `*.test.ts`, `*.test.tsx`) e em migrações — a regra
exata está em [Testes](#testes) e [Migrações](#migrações).

Código morto **não** é medido aqui: fica fora do escopo desta lane.

## Perfis por contexto

O teto de cada métrica depende de **onde o arquivo vive**. O mesmo código é julgado de forma
diferente: uma função de 150 linhas reprova em `apps/api/src` (teto 80) e passa em `apps/web/src`
(teto 200). O perfil é resolvido por arquivo, tanto na coleta quanto na comparação com a baseline.

| contexto | glob | arquivo | função | ciclomática | cognitiva | depth | params | statements |
|---|---|---|---|---|---|---|---|---|
| **api** | `apps/api/src/**` | 300 | 80 | 10 | 12 | 4 | 5 | 40 |
| **web** | `apps/web/src/**` | 350 | 200 | 15 | 18 | 4 | 5 | 60 |
| **packages** | `packages/*/src/**` | 350 | 120 | 10 | 12 | 4 | 4 | 40 |
| **default** | resto | 400 | 120 | 12 | 15 | 4 | 5 | 50 |

O primeiro padrão que casa vence, e `default` fecha a lista: hoje ele pega qualquer fonte fora de
`apps/{api,web}/src` e `packages/*/src` — a tabela imprime a seção mesmo quando ela está vazia,
para o teto de fallback ficar visível.

### O que os números medidos dizem

Distribuição dos 287 arquivos de produção (sem testes) na baseline, em p50 / p90 / máx:

| métrica | api (176 arq.) | web (79 arq.) | packages (32 arq.) |
|---|---|---|---|
| linhas por arquivo | 71 / 373 / 1313 | 218 / 870 / 1610 | 90 / 583 / 940 |
| linhas por função | 12 / 72 / 163 | 66 / 317 / 1077 | 20 / 78 / 241 |
| complexidade | 3 / 15 / 24 | 9 / 32 / 56 | 6 / 21 / 48 |
| cognitiva | 2 / 14 / 35 | 8 / 27 / 52 | 4 / 42 / 87 |
| statements | 5 / 25 / 53 | 10 / 41 / 82 | 6 / 52 / 81 |
| params | 2 / 5 / 10 | 2 / 4 / 6 | 2 / 4 / 5 |

Um limite único pune o backend por ter método orquestrador e perdoa o frontend por ter componente
de 300 linhas. Cada contexto tem um teto diferente por um motivo diferente:

- **api**: um método de serviço de 80 linhas já esconde dois casos de uso; 200 nunca é legítimo.
  Parâmetros 5 porque, acima disso, o contrato precisa de um objeto nomeado. O teto de arquivo é
  mais generoso (300) porque controller + DTO + serviço no mesmo arquivo é o formato do NestJS, não
  um cheiro.
- **web**: o componente carrega JSX, estado e efeitos — o corpo cresce por motivo de render, não de
  regra de negócio. O p90 real é 317 linhas por função, então 200 é a meta de código novo (as telas
  antigas seguem na catraca, sem refatoração forçada). Complexidade 15 porque ramo de render não é
  ramo de negócio; um `switch` de estados visuais não deve reprovar como reprovaria uma regra.
- **packages**: código puro, sem framework e testável por unidade. Por isso o teto mais apertado de
  complexidade (10) e o único de parâmetros em 4: se a função precisa de cinco argumentos, ela
  deveria ser duas funções, e o teste unitário prova isso rapidamente.
- **default**: o fallback para o que não é serviço, tela nem pacote — scripts, tooling e código de
  borda. Mantém os tetos anteriores à mudança (400/120/12/15/5/50) para não mudar o contrato de
  quem nunca teve um contexto próprio.

## Por que catraca e não limiar

Os limiares acima, ligados de uma vez, quebrariam o repo hoje. A medição no dia em que isto foi
escrito, sobre os 287 arquivos de produção (`apps/*/src` + `packages/*/src`, sem testes):

| percentil | linhas por arquivo |
|---|---|
| p50 | 101 |
| p75 | 253 |
| p90 | 536 |
| p95 | 801 |
| p99 | 1301 |
| máx | 1610 |

Mesmo com tetos por perfil, a dívida é grande: 22 arquivos de `api` passam do teto de 300 linhas,
25 de `web` do de 350 e 6 de `packages`; na complexidade ciclomática são 40, 29 e 7 arquivos (10, 15
e 10). Isto é estado herdado, não algo que se conserta num commit.

Por isso o gate é uma **catraca por arquivo** (`quality-baseline.json`, commitado):

- arquivo **na baseline**: não pode crescer nem piorar em nenhuma métrica; encolher é sempre
  permitido e o `--update` registra o valor menor;
- arquivo **fora da baseline** (código novo): tem de respeitar os tetos **do seu perfil** — a
  comparação resolve o perfil por arquivo, não por execução;
- **duplicação**: a porcentagem global não pode passar da baseline + 0,5 p.p., e **nenhum par novo**
  de arquivos duplicados é aceito — mesmo um bloco de 80 tokens num arquivo novo reprova, porque o
  0,5 p.p. sozinho não veria uma cópia pequena no meio de 60 mil linhas.
- **ciclos**: `cycles-baseline.json` começa **vazio** e nenhum ciclo novo é aceito. O medidor é
  type-aware, então fechar a volta com `import type` não é saída.

### Testes

Arquivos de teste (`*.spec.ts`, `*.test.ts`, `*.test.tsx`) ficam fora das **duas métricas de
tamanho** — `max-lines` e `max-lines-per-function` — e da **duplicação**. Um bloco de teste cresce a
cada caso que ele prova, e setup repetido é a forma natural de um teste; nenhuma das três medidas
diz nada sobre a qualidade daquele arquivo.

Todo o resto continua valendo para teste: complexidade ciclomática, complexidade cognitiva,
profundidade de aninhamento, parâmetros e statements. Na prática, um `it` de 400 linhas passa, mas
uma função de teste com complexidade 20 reprova como qualquer outra.

A isenção vale nos quatro pontos onde a catraca decide — coleta, gravação da baseline, comparação e
tabela — e a baseline não registra `lines` nem `functionLines` para arquivo de teste. Por isso o
`--update` só remove chaves, sem precisar de `--force`.

### Migrações

`apps/api/src/**/migrations/**` — hoje `apps/api/src/db/migrations/` — fica fora das **duas métricas
de tamanho**, como os testes: são scripts datados e mecânicos, gerados uma vez e nunca refatorados, e
um deles de 500 linhas não diz nada sobre a saúde do código. O padrão casa migrações em **qualquer
profundidade** dentro de `apps/api/src/`, com o nome do diretório como âncora — mover
`db/migrations/` para outro lugar não reabre a isenção. O perfil continua sendo `api`, então
complexidade (10), cognitiva (12), profundidade (4), parâmetros (5) e statements (40) seguem valendo —
uma migração com complexidade 20 reprova.

Como nos testes, a isenção vale na coleta, na gravação da baseline, na comparação e na tabela, e a
baseline não registra `lines` nem `functionLines` para arquivo de migração: só as cinco métricas de
complexidade estrutural ficam gravadas.

## Lendo a saída

`pnpm quality` imprime uma seção por perfil, com o teto aplicável em cada linha, mesmo quando passa:

```
quality: 399 files measured in apps/api/src, apps/web/src, packages/domain/src, ... — profiles api, web, packages, default (112 test files and 29 migrations exempt from size gates)
  [api] 234 files — apps/api/src/**
  metric                 cap  over cap  worst  worst file  status
  file lines*            300        22   1313  apps/api/src/player/player.service.ts  ok
  function lines*         80        13    163  apps/api/src/config/config.ts  ok
  cyclomatic complexity   10        40     24  apps/api/src/config/config.ts  ok
  ...
  [web] 126 files — apps/web/src/**
  metric                 cap  over cap  worst  worst file  status
  file lines*            350        25   1610  apps/web/src/pages/ScoringGlobalPage.tsx  ok
  function lines*        200        17   1077  apps/web/src/pages/ScoringGlobalPage.tsx  ok
  ...
  [default] 0 files — **
  (no file matched this profile)
  * test files (*.spec.ts, *.test.ts, *.test.tsx) are exempt from file lines, function lines and
    duplication; complexity, cognitive complexity, depth, params and statements still apply.
  * migrations (apps/api/src/**/migrations/**) are exempt from file lines and function lines;
    complexity, cognitive complexity, depth, params and statements still apply.
  duplication            +0.5pp  20 clones, 302 files, 61657 lines duplicated: 0.51% (baseline 0.51%, +0.00 pp)
  cycles                   0  0 known, 0 found — 431 modules, dependency-cruiser, import type included
  baseline: 423 files, 16 known duplicate pairs, quality-baseline.json
  baseline: 0 known cycles, cycles-baseline.json
  timings: eslint 0.5s, jscpd 0.1s, depcruise 2.4s
QUALITY: PASS
```

`over cap` é quantos arquivos passam do teto **do próprio perfil** hoje (é o tamanho da dívida
existente); `status` é o que importa: `FAIL (n)` conta as regressões daquela métrica. O código de
saída é 0 só quando tudo passa; numa falha, cada violação é impressa com arquivo, métrica, valor
atual e o valor permitido (baseline, ou o teto do perfil quando o arquivo é novo).

## Atualizar a baseline

```sh
pnpm quality --update          # reescreve quality-baseline.json — só para baixo
pnpm quality --update --force  # aceita crescimento (use com motivo no corpo do commit)
```

`--update` sem `--force` é **shrink-only**: uma métrica que piorou continua registrada no valor
antigo, arquivos novos entram, arquivos apagados saem, e pares de duplicação que deixaram de existir
saem da lista. O mesmo vale para `cycles-baseline.json`: ciclo que deixou de existir sai, ciclo novo
não entra. Aceitar duplicação nova, ciclo novo ou crescimento exige `--force` explícito — é assim que
o commit mostra que alguém decidiu, e não que a catraca escorregou.

A baseline deve ser regravada no mesmo commit da refatoração que a justifica, nunca num commit
separado e nunca "só para o push passar".

## Justificar uma exceção

O gate é sobre tendência, não sobre perfeição. A saída legítima é **local e com motivo**:

```ts
// eslint-disable-next-line max-lines-per-function -- tabela de compatibilidade gerada a partir
// do perfil do AniList; quebrar em funções menores perderia a ordem que o upstream garante.
export function buildCompatibilityTable() { ... }
```

Regras:

- `eslint-disable-next-line <regra> -- <motivo>` na linha exata. O motivo é obrigatório na prática:
  sem ele ninguém revisa a exceção depois.
- Nunca `/* eslint-disable */` global, nunca no topo do arquivo, nunca desligar a regra no config.
- Exceção de **tamanho de arquivo** que vale para o repo inteiro não é exceção: é baseline.

## Duplicação em detalhe

O `jscpd` roda sobre os mesmos diretórios de fonte, com `--min-tokens 70`, ignorando `*.spec.ts`,
`*.test.ts`, `*.test.tsx` e `*.d.ts`. O relatório é JSON (`statistics.total.percentage` por linhas) e
o gate guarda duas coisas: a porcentagem e a lista de pares de arquivos que já duplicam. Um par novo
falha nomeando os dois trechos (`arquivo:linha-inicial-linha-final`), mesmo que a porcentagem global
suba menos de 0,5 p.p.

## Ciclos em detalhe

O `dependency-cruiser` roda sobre `apps/*/src` e `packages/*/src` com a config
[`.dependency-cruiser.cjs`](../.dependency-cruiser.cjs) e uma única regra: `no-circular` reprova
qualquer módulo que faça parte de uma volta. O relatório é JSON (`--output-type json`) e o
`scripts/quality.mjs` lê `summary.violations`, não a saída do reporter.

O ponto que faz o medidor valer: `tsPreCompilationDeps: true`. Sem ele o grafo só tem imports de
valor e os dois ciclos que existiam no repo — `domain/errors.ts` ↔ `domain/queue-state.ts` e
`indexers/http.ts` ↔ `indexers/port.ts` — eram **invisíveis**, porque a volta dos dois era
`import type`. Com ele, `import type` é aresta como qualquer outra: o acoplamento é o mesmo (o par
passa a ter dois motivos para mudar junto), então o gate trata igual. Prova: dois arquivos que se
importam com a volta por `import type` reprovam com
`FAIL cycles  new circular dependency: … (closes through import type)`; a mesma dupla, num grafo
só de valores, não acusa nada.

Cada ciclo é identificado pelos seus arquivos em ordem (`.dependency-cruiser.cjs` não influencia
na chave), então a rotação escolhida pela ferramenta não muda a entrada da baseline. A baseline é
`cycles-baseline.json`, separada da `quality-baseline.json` porque o ciclo é propriedade do grafo,
não de um arquivo:

```json
{
  "note": "Known circular dependencies, read by scripts/quality.mjs. Shrink-only: …",
  "cycles": []
}
```

- ciclo medido que não está na baseline → `FAIL cycles  new circular dependency: a.ts <-> b.ts` e
  código de saída 1;
- ciclo da baseline que sumiu → aviso `WARN cycles … (`pnpm quality --update` removes it)`, sem
  reprovar: dívida paga não pode manter o gate vermelho;
- `--update` remove entradas que deixaram de existir e **não** grava ciclo novo; gravar exige
  `--force`, com o motivo no corpo do commit.

A baseline começa em zero de propósito. Os dois ciclos originais foram corrigidos em vez de
tolerados:

- `packages/domain`: `QUEUE_STATES` e o tipo `QueueState` saíram para `queue-states.ts`, um módulo
  folha que não importa nada. `errors.ts` (que tipa a transição rejeitada) e `queue-state.ts` (que
  tem a tabela de arestas) passaram a depender dele, e `queue-state.ts` reexporta os dois nomes —
  o barrel de `packages/domain` não mudou;
- `packages/indexers`: já estava separado (`http-types.ts`, `port.ts` sem a classe de erro na volta);
- `apps/web`: `api/types.ts` reexportava `getPlayback`/`playbackPath` de `api/playback.ts`, que
  importa `api/client.ts`, que importa `api/queueSwap.ts`, que importa `api/types.ts` — três ciclos
  com uma causa só. A reexportação saiu (todo consumidor já importava de `./playback`) e o grafo
  ficou limpo.

## Custo

Uma execução a frio leva ~8 s no total: ~5 s de ESLint (um único passe, com todos os máximos em zero
para colher o valor exato de cada função), ~0,2 s de jscpd, ~1 s de dependency-cruiser (431 módulos,
type-aware) e o resto é inicialização do Node/pnpm. O
cache do ESLint (`node_modules/.cache/quality`) derruba o passe repetido para menos de 3 s no comando
inteiro, que é o que o `pre-push` sente. Nada disso usa rede.

## Por que as regras de métrica não estão no `eslint.config.js`

O `pnpm lint` (e o `lint` do gate) continua sendo sobre correção: variável sem uso, `any`, regra do
TypeScript. As regras de métrica vivem só no `scripts/quality.mjs`, sobre o mesmo config base, porque
elas não são um sim/não — são uma comparação com a baseline. Deixá-las no config principal faria o
`lint` reprovar os 44 arquivos herdados e ninguém conseguiria rodar nada.
