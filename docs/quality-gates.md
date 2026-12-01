# Gates de qualidade locais

Estes gates rodam **antes do push**, na máquina, sem servidor e sem serviço residente. Eles não
substituem o CI: o CI roda o gate completo (`scripts/gate.sh`), que agora inclui este passo.

## Onde roda

| onde | comando | o que roda |
|---|---|---|
| manual | `pnpm quality` | métricas do ESLint + duplicação do jscpd, comparadas com a baseline |
| gate local/CI | `node scripts/gate.sh` | `lint`, `typecheck`, **`quality`**, `test`, contrato do player |
| hook | `.husky/pre-push` | `pnpm -s quality` (só o passo barato, antes de cada push) |

O passo `quality` fica entre `typecheck` e `test` no `scripts/gate.sh`, então o critério local e o
do CI são o mesmo. O hook `pre-push` roda apenas ele porque é o passo mais rápido (~5 s) e o que
responde à pergunta "posso empurrar isto?".

## O que cada métrica pega

| métrica | ferramenta | teto para código novo | o que ela pega de verdade |
|---|---|---|---|
| linhas por arquivo * | `max-lines` (ESLint core) | 400 | arquivo que virou três arquivos dentro de um |
| linhas por função * | `max-lines-per-function` (core) | 120 | função que ninguém consegue ler de uma vez |
| complexidade ciclomática | `complexity` (core) | 12 | caminhos independentes dentro de uma função |
| complexidade cognitiva | `eslint-plugin-sonarjs` → `cognitive-complexity` | 15 | aninhamento e quebra de fluxo que custam leitura (a métrica não existe no core) |
| profundidade de aninhamento | `max-depth` (core) | 4 | `if` dentro de `for` dentro de `if` |
| parâmetros por função | `max-params` (core) | 5 | função que recebe o mundo em vez de um objeto |
| statements por função | `max-statements` (core) | 50 | função que faz demais antes de retornar |
| duplicação entre arquivos * | `jscpd` (`min-tokens` 70) | baseline + 0,5 p.p. | bloco copiado de outro arquivo (o `no-identical-functions` do sonarjs só olha dentro do arquivo) |

\* isentas em arquivos de teste (`*.spec.ts`, `*.test.ts`, `*.test.tsx`) — a regra exata está em
[Testes](#testes).

Código morto **não** é medido aqui: fica fora do escopo desta lane.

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

Com `max-lines` 400, **44 arquivos** já violam. Com `max-depth` 4, 2 arquivos; com `max-params` 5,
15; com `max-statements` 50, 12. A complexidade ciclomática passa de 12 em 71 arquivos (pior caso
56) e a cognitiva passa de 15 em 41 (pior caso 87, em `packages/indexers/src/profile.ts`). Isto é
estado herdado, não algo que se conserta num commit.

Por isso o gate é uma **catraca por arquivo** (`quality-baseline.json`, commitado):

- arquivo **na baseline**: não pode crescer nem piorar em nenhuma métrica; encolher é sempre
  permitido e o `--update` registra o valor menor;
- arquivo **fora da baseline** (código novo): tem de respeitar os tetos duros da tabela acima;
- **duplicação**: a porcentagem global não pode passar da baseline + 0,5 p.p., e **nenhum par novo**
  de arquivos duplicados é aceito — mesmo um bloco de 80 tokens num arquivo novo reprova, porque o
  0,5 p.p. sozinho não veria uma cópia pequena no meio de 60 mil linhas.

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

## Lendo a saída

`pnpm quality` imprime a tabela mesmo quando passa:

```
quality: 399 files measured in apps/api/src, apps/web/src, packages/domain/src, ...
  metric                 cap  over cap  worst  worst file  status
  file lines*            400        44   1610  apps/web/src/pages/ScoringGlobalPage.tsx  ok
  function lines*        120        31   1077  apps/web/src/pages/ScoringGlobalPage.tsx  ok
  ...
  * test files (*.spec.ts, *.test.ts, *.test.tsx) are exempt from file lines, function lines and
    duplication; complexity, cognitive complexity, depth, params and statements still apply.
  duplication            +0.5pp  20 clones, 282 files, 60911 lines duplicated: 0.52% (baseline 0.52%, +0.00 pp)
```

`over cap` é quantos arquivos passam do teto duro **hoje** (é o tamanho da dívida existente);
`status` é o que importa: `FAIL (n)` conta as regressões daquela métrica. O código de saída é 0 só
quando tudo passa; numa falha, cada violação é impressa com arquivo, métrica, valor atual e o valor
permitido (baseline, ou o teto quando o arquivo é novo).

## Atualizar a baseline

```sh
pnpm quality --update          # reescreve quality-baseline.json — só para baixo
pnpm quality --update --force  # aceita crescimento (use com motivo no corpo do commit)
```

`--update` sem `--force` é **shrink-only**: uma métrica que piorou continua registrada no valor
antigo, arquivos novos entram, arquivos apagados saem, e pares de duplicação que deixaram de existir
saem da lista. Aceitar duplicação nova ou crescimento exige `--force` explícito — é assim que o
commit mostra que alguém decidiu, e não que a catraca escorregou.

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

## Custo

Uma execução a frio leva ~7 s no total: ~5 s de ESLint (um único passe, com todos os máximos em zero
para colher o valor exato de cada função), ~0,2 s de jscpd e o resto é inicialização do Node/pnpm. O
cache do ESLint (`node_modules/.cache/quality`) derruba o passe repetido para menos de 2 s no comando
inteiro, que é o que o `pre-push` sente. Nada disso usa rede.

## Por que as regras de métrica não estão no `eslint.config.js`

O `pnpm lint` (e o `lint` do gate) continua sendo sobre correção: variável sem uso, `any`, regra do
TypeScript. As regras de métrica vivem só no `scripts/quality.mjs`, sobre o mesmo config base, porque
elas não são um sim/não — são uma comparação com a baseline. Deixá-las no config principal faria o
`lint` reprovar os 44 arquivos herdados e ninguém conseguiria rodar nada.
