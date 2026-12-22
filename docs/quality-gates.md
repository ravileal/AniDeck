# Gates de qualidade locais

Estes gates rodam **antes do push**, na máquina, sem servidor e sem serviço residente. Eles não
substituem o CI: o CI roda o gate completo (`scripts/gate.sh`), que agora inclui este passo.

## Onde roda

| onde | comando | o que roda |
|---|---|---|
| manual | `pnpm quality` | métricas do ESLint + duplicação do jscpd + ciclos do dependency-cruiser, comparadas com as baselines |
| manual | `node scripts/contract-drift.mjs --strict` | deriva de contrato (DTO, rotas, call sites) contra `contracts-drift-baseline.json` |
| manual | `node --test scripts/*.test.mjs` | os próprios medidores (`check-player-contract`, `contract-drift`, `change-coupling`, `sandbox-env`) |
| manual | `pnpm visual` | contrato visual das telas (Playwright + Chromium), comparado com `tests/visual/baseline.json` |
| manual | `pnpm tv-nav` | navegação por setas do modo TV num Chromium real, comparada com `tests/tv-nav/graph/<tela>.json` |
| manual | `VISUAL=1 pnpm run gate` | o gate completo **com** os dois contratos de browser, quando o Chromium está instalado |
| gate local/CI | `node scripts/gate.sh` | `lint`, `format:check`, `vendor:check`, `typecheck`, `quality`, **`conformance`**, **`contracts`**, `test`, contrato do player, e `visual` **se** `VISUAL=1` |
| hook | `.husky/pre-push` | `pnpm -s quality` (só o passo barato, antes de cada push) |

Os passos ficam nesta ordem: `lint`, `format:check`, `vendor:check`, `typecheck`, `quality`,
`conformance`, `contracts`, `test`, `player-contract`, `visual` (opt-in).
O `conformance` roda **antes** do `contracts` de propósito: ele lê uma tabela markdown e verifica
caminhos, então custa menos de um segundo e falha com a linha exata que perdeu a prova
(`docs/conformance.md`).
O `contracts` roda **antes** do `test` de propósito: ele é mais barato (~5 s) e responde à pergunta
que o `test` não responde — "o contrato que os dois lados declaram ainda é o mesmo?".

## O passo `contracts`

Não é um script do `package.json`: é o único passo com runner próprio dentro do `scripts/gate.sh`, e
mede duas coisas na mesma passada.

1. **Os medidores se provam.** Todo `scripts/*.test.mjs` roda com `node --test
   --test-concurrency=1` e com heap limitado a 3 GB. Três suítes existiam e nunca executavam
   (`check-player-contract.test.mjs`, `contract-drift.test.mjs`, `change-coupling.test.mjs`): um
   teste que não roda é uma promessa que ninguém cobra. A coleta é por glob, então qualquer
   `scripts/*.test.mjs` novo entra sozinho — é o caso das três suítes do fake Transmission
   (`fake-transmission-scenarios.test.mjs`, `fake-transmission-server.test.mjs`,
   `fake-transmission-faults.test.mjs`), que provam o double de RPC em `tests/fake-transmission/`
   sem nenhum registro manual. O smoke do executor real **não** está aqui: ele precisa de Docker e
   roda opt-in (`tests/fake-transmission/executor-smoke.sh`).
2. **A deriva é uma catraca.** `node scripts/contract-drift.mjs --strict` sai `1` **só** para um
   achado que `contracts-drift-baseline.json` não registra. As 5 divergências que o repositório ainda
   carrega são deliberadas (justificadas em `contracts/README.md` §Deliberate loosening) e não pintam
   o gate de vermelho toda vez; uma divergência **nova** pinta.

O passo é *fail-closed*: nenhuma suíte encontrada, runner ausente (`contract-drift.mjs`), erro ao
iniciar o `node` ou saída diferente de zero são `GATE: FAIL contracts`, nunca um skip. A única coisa
que o gate pula, como nos outros passos, é um script ausente do `package.json` — e aí a linha final
mostra `4/6`, não `6/6`.

Memória: `--test-concurrency=1` mais o teto de 3 GB por processo deixam o passo inteiro em ~430 MB
de pico medido, com o gate completo rodando sob `MemoryMax=6G`. Sem o limite de concorrência, cada
suíte monta dois programas do TypeScript e doze núcleos viram doze programas ao mesmo tempo.

A baseline, o formato e a regra shrink-only estão em [contract-drift.md](contract-drift.md).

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
- **duplicação**: a porcentagem global não pode passar da baseline + 0,5 p.p., e **nenhum bloco
  novo** é aceito — mesmo um bloco de 80 tokens num arquivo novo reprova, porque o 0,5 p.p. sozinho
  não veria uma cópia pequena no meio de 60 mil linhas. O bloco é reconhecido pelo **conteúdo**
  (hash do fluxo de tokens normalizado), não pelo par de arquivos, então um clone novo reprova
  mesmo dentro de um par que já está na baseline.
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

### Migrações e duplicação

A mesma isenção vale para a **duplicação**: o `jscpd` não mede `apps/api/src/**/migrations/**`, e o par
`20261030000003_blocklist.ts <-> 20261116000001_blocklist_transient_peers.ts` — o único bloco que a
baseline já teve — é o caso que prova por quê.

`20261116000001_blocklist_transient_peers.down()` recria a tabela `blocklist` com a forma exata que
`20261030000003_blocklist.up()` criou — mesmas colunas, mesmos NOT NULLs, `info_hash` único — e isso é
deliberado: um `down()` tem de devolver o schema ao estado anterior à sua própria execução, e não pode
inventar as linhas que o `up()` apagou. Extrair esse `createTable` para um módulo compartilhado
"resolveria" o clone ao preço de tornar duas migrações **já aplicadas** dependentes de um arquivo que
qualquer commit futuro pode mudar: a migração deixaria de ser o snapshot datado do schema que ela
aplicou, e um `down()` de 2026 passaria a depender do código de 2027. Como remover a repetição aqui
exige editar um script datado que já rodou ou criar essa dependência entre dois snapshots, duplicação
entre migrações é **esperada**, não dívida — e o gate não deve cobrá-la.

O medidor (`scripts/quality.mjs`) implementa essa isenção: em `measureDuplication()`, a lista de
`--ignore` do `jscpd` inclui `**/migrations/**`, junto dos testes e dos `.d.ts` que já estão lá. O
arquivo ignorado sai do corpus inteiro, então nenhum par tem migração de um lado ou do outro.

O que a isenção abre mão de ver é exatamente isso, e vale dizer sem rodeio: qualquer clone que tenha
uma migração de **qualquer** um dos lados — migração contra migração, migração contra código de
produção, migração contra teste — deixa de ser reportado, e as linhas duplicadas das migrações saem do
denominador da porcentagem global, que passa a descrever o corpus sem elas. A troca é deliberada: o
lado datado do par não pode ser reescrito, então um clone que envolva uma migração é ou esperado
(dois `down()` que recriam a mesma tabela) ou não corrigível; cobrá-lo só produziria baseline
permanente. No resto do repo nada muda — os pares entre arquivos não-migração seguem medidos,
ratchetados por chave de conteúdo e capazes de reprovar o gate, e os tetos do perfil `api` continuam
valendo para migração em complexidade, cognitiva, profundidade, parâmetros e statements.

A baseline foi regravada com `--update` no mesmo commit: o par
`20261030000003_blocklist.ts <-> 20261116000001_blocklist_transient_peers.ts` saiu, a lista de blocos
ficou vazia e a porcentagem caiu de 0,012% para 0 — sem `--force`, porque remover bloco é o sentido em
que a catraca aperta. O par continua no histórico do git como a decisão documentada de não extrair
aquele `createTable`.

As duas direções estão provadas por `scripts/probe-migrations-exemption.mjs`: o par nas migrações não
aparece no relatório, e os mesmos dois arquivos copiados para fora da pasta aparecem e reprovam o
gate.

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
  * migrations (apps/api/src/**/migrations/**) are exempt from file lines, function lines and
    duplication; complexity, cognitive complexity, depth, params and statements still apply.
  duplication            +0.5pp  8 clones in 8 distinct blocks, 656 files, 73023 lines duplicated: 0.15% (baseline 0.15%, +0.00 pp)
  cycles                   0  0 known, 0 found — 431 modules, dependency-cruiser, import type included
  baseline: 863 files, 8 known duplicate blocks (content keys), quality-baseline.json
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
antigo, arquivos novos entram, arquivos apagados saem, e blocos de duplicação que deixaram de
existir saem da lista. Para duplicação é mais rígido que isso: um bloco medido que a baseline não
conhece **não entra**. Ele é impresso como `! … was NOT recorded` e o comando termina com código 1,
porque um `--update` que recusa não é um `--update` que aceitou — se ele saísse 0, um script
concluiria que a catraca absorveu o clone novo. O mesmo vale para `cycles-baseline.json`: ciclo que
deixou de existir sai, ciclo novo não entra. Aceitar duplicação nova, ciclo novo ou crescimento exige
`--force` explícito — é assim que o commit mostra que alguém decidiu, e não que a catraca escorregou.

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
o gate guarda duas coisas: a porcentagem e a lista de **blocos** duplicados conhecidos.

### A chave é o conteúdo, não o par de arquivos

Cada clone é identificado por um `sha256` do seu fluxo de tokens normalizado, em 16 caracteres hex —
nunca pelo par de arquivos onde ele vive. A diferença não é cosmética: com chave de par, todo par que
já estava na baseline virava um corredor livre, e qualquer segundo clone, de conteúdo completamente
diferente, passava calado. Foi o que aconteceu aqui: `ScoringPage.tsx` e `ScoringGlobalPage.tsx`
carregavam um bloco `PREVIEW_COLUMNS` de 28 linhas e um esqueleto de carregamento de 15 linhas
byte a byte idênticos, e nada foi reportado, porque aquele par já duplicava outra coisa. O vazamento
só apareceu quando uma pessoa leu os dois arquivos.

A normalização, e o motivo de cada passo:

| passo | efeito na chave | por quê |
|---|---|---|
| comentários e espaços fora | reindentar ou reescrever um comentário não muda a chave | comentário não é conteúdo copiado |
| identificador comum vira `$` | renomear `rows` para `records` não muda a chave | renomear local é o que toda refatoração faz |
| palavras-chave, nomes de membro (depois de `.` ou `?.`) e literais ficam | a chave ainda diz o que o bloco faz | são contrato do código, não nome local |
| linha e arquivo fora da chave | mover o bloco 40 linhas abaixo não muda a chave | posição é consultiva: aparece em `where`, só para o relatório ser legível |

Consequências, na ordem em que importam:

- **bloco novo reprova onde estiver**, inclusive dentro de um par de arquivos que já está na
  baseline — que é exatamente o furo que isto fechou;
- **bloco conhecido passa depois de movido, renomeado ou cercado de código novo**, porque nada disso
  entra na chave;
- **`--update` só remove chaves**: o bloco novo é impresso como `! … was NOT recorded`, não entra no
  arquivo, e o comando sai com código 1. Gravar um bloco novo é `--force`, decisão de uma pessoa,
  registrada no commit.

### O que a baseline guarda

```json
"duplication": {
  "keyVersion": 2,
  "percentage": 0.149,
  "clones": 8,
  "lines": 73023,
  "tokens": 377611,
  "blocks": [
    {
      "key": "504da4bfbcf90730",
      "tokens": 89,
      "lines": 11,
      "instances": 2,
      "where": "apps/api/src/airing/airing.service.ts:142-152 <-> apps/api/src/series/series.refresh.ts:168-178"
    }
  ]
}
```

`key` é a identidade. `where` e `instances` são **relatório**, não decisão: `where` é o par de
trechos ordenado (para o aviso ficar legível) e `instances` conta os trechos distintos que o `jscpd`
reportou para aquele conteúdo. Nenhum dos dois entra na comparação — um clone que se mudou mantém a
chave e reescreve o `where` no próximo `--update`.

### Migração da baseline antiga

A baseline anterior guardava `pairs` (pares de arquivos). `keyVersion` é o que separa os dois
formatos: com `keyVersion` ausente, o gate **reprova** com uma violação única pedindo a migração, em
vez de tratar todos os clones como novos. `--update` faz a migração uma vez — imprime uma linha
`migrate` por bloco e grava `keyVersion: 2`; depois disso volta a ser shrink-only. No repo, a
migração foi seis pares virando oito blocos: `tvSeries.css` sozinho contribui com três clones
distintos no mesmo par, que a chave de par colapsava numa linha só.

### Limites conhecidos

- **a mesma cópia, mais uma vez, pode passar.** Se um bloco já conhecido for copiado para um terceiro
  lugar com o mesmo conteúdo exato, a chave é a mesma e o gate não reprova. O `jscpd` reporta clones
  em pares e nem sempre enumera todas as instâncias (três arquivos idênticos podem virar dois pares;
  uma cópia a mais de um trecho já coberto pode não virar nenhum), então `instances` é um aviso
  (`WARN duplication  duplicate block … now spans N places`) e não uma reprovação — transformá-lo em
  regra produziria falha falsa nos clones sobrepostos de `tvSeries.css`.
- **mexer nos tokens exatamente na borda do clone muda a chave.** A borda é o que o `jscpd` casou;
  editar o vizinho sem tocar nos tokens do clone (o caso comum, e o que o probe B exercita) não muda
  nada, mas fazer o vizinho ficar idêntico (ou deixar de ser) encurta ou estica o trecho casado, e aí
  o bloco é outro. A saída é a mesma de sempre: extrair, ou `--update --force` com o motivo no
  commit — o relatório nomeia os dois trechos, então a revisão é curta.
- **qualquer coisa abaixo de 70 tokens não é medida**, por construção (`--min-tokens`); arquivos de
  teste e migrações ficam fora do `jscpd` inteiro.

### As provas

`scripts/probe-duplication-key.mjs` roda o gate de verdade sobre uma árvore descartável
(`node_modules/.cache/quality/probe-dup-key/`), com a cópia do `quality.mjs` verificada por hash para
o probe nunca medir uma implementação velha:

```sh
node scripts/probe-duplication-key.mjs          # 3/3 probes hold
node scripts/probe-duplication-key.mjs --keep   # deixa as árvores para inspeção
```

- **probe A**: um clone novo de 155 tokens entra nos dois arquivos de um par que já está na baseline
  → o gate reprova nomeando a chave e os dois trechos;
- **probe B**: o clone conhecido desce 40 linhas, tem os locais renomeados e o vizinho editado → a
  chave não muda e o gate passa;
- **probe C**: `--update` sobre a árvore do probe A → recusa (`was NOT recorded`, código 1), a
  baseline continua com uma chave só, e o gate segue vermelho.

`scripts/probe-migrations-exemption.mjs` faz o mesmo para a isenção de migração, com a mesma cópia
verificada por hash:

```sh
node scripts/probe-migrations-exemption.mjs          # 3/3 probes hold
node scripts/probe-migrations-exemption.mjs --keep   # deixa as árvores para inspeção
```

- **probe A**: os dois arquivos reais do par `blocklist`, na pasta de migrações → o controle (jscpd
  com a lista de ignore antiga) acha 1 clone de 84 tokens, o medidor reporta 0 clones e 0 blocos, o
  gate passa, e a baseline ainda grava `complexity` e `statements` dos dois arquivos;
- **probe B**: os **mesmos dois arquivos**, byte a byte, copiados para `apps/api/src/probe/` → o
  gate reprova nomeando a mesma chave do par de migração, ou seja, o que separa verde de vermelho é
  só o diretório;
- **probe C**: `--update` sobre a árvore do probe B → recusa (`was NOT recorded`, código 1) e a
  baseline continua com zero blocos.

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

## O contrato visual

O passo `visual` existe porque 1.350 testes de Vitest/jsdom aprovaram três regressões puramente
visuais na mesma semana: o jsdom não faz *layout*, então `getComputedStyle` devolve só o que veio
inline e uma grade pode cair de seis para cinco colunas sem quebrar nenhum teste. O contrato mede as
mesmas telas num Chromium de verdade e compara os números com uma baseline versionada.

O que é medido, por tela e por viewport (`1280x800`, `1440x900`, `1920x1080` e `3840x2160`):

- contagem de colunas e `gap` do grid principal;
- a caixa (`x/y/w/h`, arredondada a 1 px) de um conjunto de seletores estáveis — hero, título, card,
  linha da tabela, tile;
- `minFont` e quantos nós de texto visíveis estão abaixo de 12 px, por tamanho;
- `overflowX` (qualquer coisa acima de zero é barra horizontal);
- as cores pintadas que **não** são tokens — a lista de tokens é lida de `apps/web/src/theme.css` no
  momento da medição, nunca copiada à mão.

Não há pixel diff: um diff de pixel diz "37 pixels mudaram no meio da tela", não diz "a grade passou
de seis para cinco colunas", e quebra com hinting de fonte. Colunas, `gap`, `overflowX` e caixas são
comparados com tolerância **zero** (caixas já arredondadas a 1 px).

### Rodar

```
pnpm visual                      # 52 medições (13 rotas × 4 viewports)
pnpm visual --project 1280x800   # só um viewport
pnpm visual --project 3840x2160  # o painel 4K
VISUAL=1 pnpm run gate           # o gate completo, com o passo visual
```

O runner sobe o Vite (`apps/web`, porta 5300) sozinho e reaproveita um servidor já aberto. Toda
requisição é respondida por `tests/visual/fixtures/` via `page.route`: `/api/v1/series`,
`/api/v1/series/:id`, `/api/v1/metadata/season`, `/api/v1/queue`, `/api/v1/queue/swaps`,
`/api/v1/queue/files` e o frame SSE de `/api/v1/queue/stream`; o resto de `/api/v1/**` responde
`{items: []}` e qualquer origem que não seja o dev server é abortada — nenhuma requisição real escapa.
Os números são de um Chromium headless (scrollbars de overlay), então o viewport é a largura útil:
em 1440 a biblioteca resolve 7 colunas. O que importa é baseline e medição usarem o mesmo browser; em
1280 as seis colunas valem com ou sem scrollbar clássica.

### O painel 4K

O quarto viewport (`3840x2160`, `deviceScaleFactor: 1`) existe porque é o que um aparelho webOS
reporta na TV da sala: o navegador do controle recebe 3840 px de largura útil, não 1920. Medir só
até 1080p deixava a tela que o dono realmente vê fora do contrato, e foi ali que a splash podia
transbordar sem ninguém notar.

O que ele acrescenta, medido nesta árvore:

- a biblioteca resolve **8 colunas** a 3840 (6 a 1280/1440/1920), então a contagem de colunas ganha
  um valor de referência no tamanho da TV;
- `overflowX` é **0 nas 13 rotas** a 3840, igual às demais larguras — nenhuma tela ganha barra
  horizontal no painel 4K;
- as métricas de texto não mudam com a largura: `minFont` e `below12` são idênticos aos de 1280 (por
  exemplo `/scoring` 8 px e 28 nós abaixo de 12 px em todos os viewports) — o viewport novo mede
  layout, não escala tipografia.

A splash de `/tv` é medida fora da baseline, porque ela vive 3 s e desmonta: o contrato de geometria
mede a tela depois que os dados pintam. A prova dela é a medição do próprio frame, com o `pnpm
visual` ativo: em 1920x1080 o frame cobre 1920×1080 em `(0,0)` com `overflowX: 0`; em 3840x2160
cobre 3840×2160 em `(0,0)`, `overflowX: 0`, e o lockup fica centrado (x 924 + 1992/2 = 1920,
y 521,7 + 1120,5/2 = 1081,9 em 2160). O asset é vetorial (`logoNatural` 1600×900), então o mesmo
arquivo desenha em 1080p e em 4K sem perder borda.

### Atualizar a baseline

```
VISUAL_UPDATE=1 pnpm visual
```

Isso regrava **apenas** as chaves daquela execução e imprime o diff (`caminho: esperado vs medido`)
de cada uma. Sem a variável, uma divergência falha com a mesma lista, sem despejar JSON. A baseline
nunca é editada à mão: a mudança entra no commit junto com o motivo, e o revisor lê o diff de números
como leria um diff de código. Uma chave que não existe é falha, não primeiro registro — uma baseline
criada por conveniência fixa o estado quebrado do branch.

### Por que opt-in

É o único passo que precisa de um binário de browser (`npx playwright install chromium`) e de um dev
server. O gate também roda em clone limpo e em imagem de CI sem Chromium; transformar isso em falha
vermelha ensinaria a ignorar o gate. Com `VISUAL=1` e sem browser, o passo aparece como
`skipped (no chromium)` na linha final, nunca como sucesso silencioso.

Custo medido: ~5 s para as medições de um viewport — ~3,2 s de parede por viewport (as rotas de
baseline, 0,4–0,85 s cada, mais a inicialização do runner), depois do primeiro carregamento do Vite.
A execução dos 13 testes de baseline em 1920x1080 fecha em ~38 s; em 3840x2160 o mesmo conjunto
consome ~38 s, porque o custo dominante é o carregamento das fixtures, não a rasterização.

## O contrato de navegação da TV

O modo TV é operado só por controle: ←, ↑, →, ↓, Enter e Voltar. Os testes de tela existentes rodam
em **jsdom** e provam o *handler* — apertam `ArrowRight` e conferem qual ação disparou. Como o jsdom
não tem layout (`getBoundingClientRect` devolve zeros), eles não conseguem responder a pergunta que o
dono faz na sala: "estou no item X, apertei direita, fui parar em Z". Este contrato mede a mesma coisa
num Chromium a 1920×1080, com a API stubada pelas fixtures de `tests/visual/fixtures/` (o mesmo stub,
nunca um segundo).

Ele cobre as quatro telas de TV — `/tv`, `/tv/season`, `/tv/series/2` e `/tv/anilist/16498` —, os
controles que o motor de foco registra (`[data-tv-card]` e os itens do rail `[data-section-id]`) e,
para cada um deles, as quatro setas: 63 controles, 248 movimentos. Um controle `tabIndex={-1}` não é
descoberto por `[tabindex]` de propósito: o remote é o único caminho até ele.

### O que é medido

- **Um documento novo por (controle, tecla).** O motor não é sem estado (a coluna lembra a
  profundidade, o rail lembra o item, a lista abre no episódio retomado), então medir depois de um
  passeio qualquer fixaria o *histórico*. Cada medição recarrega, refaz o caminho canônico até o
  controle (`approach`, descoberto por BFS e guardado no grafo), confere que o foco está mesmo lá e
  só então aperta.
- **As caixas no momento do toque.** Antes de cada tecla a cena inteira é capturada: a lista de
  episódios centraliza o item focado e o `.tv-home` rola, então a caixa de quando a tela abriu é
  outro lugar. O veredito usa a cena viva; `fromBox`/`toBox`/`expectedBox` ficam no grafo.
- **A regra espacial.** Dentro de uma região (uma linha de cards, uma coluna de episódios) vale a
  regra estrita: o destino começa depois do fim do atual na direção da tecla (tolerância de 8 px,
  que absorve o `scale(1.04)` do anel), tem sobreposição no eixo perpendicular e é o mais próximo
  nesse eixo. Entre regiões, a região de destino tem de estar no semiplano da tecla e o pouso tem de
  ser o membro mais próximo da faixa que o ring deixou. Duas exceções declaradas: o **rail** é uma
  sidebar de destino (o membro é o último usado, então só se exige cair dentro dele, e só a partir
  das regiões que fazem o hand-over), e uma **ação in-place** (`Adicionar` dentro do tile, os cantos
  `Baixar`/`Excluir` do episódio) não move o ring — é registrada como `inPlace`, não como movimento.
- **Invariantes.** Todo controle tem destino para as quatro setas, exceto os terminais listados em
  `terminals` (fim de lista, borda da tela, ação in-place); depois de cada movimento o controle focado
  está inteiro no viewport e a página não ganhou barra horizontal; a mesma tecla duas vezes não volta
  ao ponto de partida nem trava enquanto existe vizinho; o foco inicial é o mesmo em duas aberturas.

### Baseline e catraca

`tests/tv-nav/graph/<tela>.json` é o contrato: controles, caixas, caminho de aproximação, cada
movimento (`de → tecla → para`, mais as caixas), os terminais e as violações conhecidas. Uma
divergência falha mostrando `antigo → novo` por linha — nunca o JSON inteiro.

- Movimento que não cai no vizinho espacial: falha com `tela · de "X" → direita esperava "Y" e foi
  para "Z"` e as três caixas. Se a dívida é real e o dono ainda não decidiu, ela é registrada em
  `knownViolations` com categoria e motivo; uma violação **nova** falha, e uma registrada que passa a
  acertar também falha (a catraca só gira na direção revisada).
- Terminal novo (beco sem saída) falha; terminal que deixou de ser terminal também. O mesmo para os
  problemas de invariante em `knownProblems`.
- `TV_NAV_UPDATE=1` regrava e imprime o diff. Nunca relaxa a tolerância nem remove um caso: a
  tolerância é uma constante do grafo e um controle removido aparece como nó removido no diff.

### Rodar

```
pnpm tv-nav                          # 4 telas, 2 workers (~2,5 min)
pnpm tv-nav --grep tv-series         # uma tela
TV_NAV_UPDATE=1 pnpm tv-nav          # regrava e imprime o diff
VISUAL=1 pnpm run gate               # gate completo: visual + tv-nav no mesmo passo opt-in
```

O runner sobe o Vite na 5300 e reaproveita o servidor que `pnpm visual` deixou. Custo medido em duas
execuções seguidas: 2 min 25 s e 2 min 40 s de parede com dois workers (a tela da temporada, com 25
controles e 96 movimentos, é a mais cara: ~2 min sozinha). É o preço de recarregar um documento por
medição em vez de medir histórico.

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
