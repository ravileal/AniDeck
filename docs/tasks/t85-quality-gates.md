# T85 — Quality gates locais (antes do CI, antes do push)

Branch: `chore/quality-gates`. Alvo: raiz do repo (`eslint.config.js`, `package.json`, `scripts/`, `.husky/`, `docs/`).

## Decisão de ferramenta (com os números medidos na `main`)

O repo já tem ESLint 9 flat config, Nx, husky, lint-staged e um `scripts/gate.sh`. Não vale
trazer SonarQube/SonarCloud (exige servidor, token e infra — o usuário rejeita serviço residente)
nem ferramenta paga. Stack:

| métrica | ferramenta | por quê |
|---|---|---|
| linhas por arquivo | `max-lines` (ESLint core) | já instalado, zero custo |
| linhas por função | `max-lines-per-function` | idem |
| complexidade ciclomática | `complexity` | idem |
| complexidade cognitiva | `eslint-plugin-sonarjs` → `cognitive-complexity` | única forma prática local; a cognitiva não existe no core |
| profundidade / parâmetros / statements | `max-depth`, `max-params`, `max-statements` | idem |
| deduplicação entre arquivos | `jscpd` | o `no-identical-functions` do sonarjs é intra-arquivo; jscpd compara o repo todo e sai com código de erro por limiar |
| código morto (bônus, opcional) | — | fora do escopo desta lane |

Medição de hoje (`apps/*/src` + `packages/*/src`, **287 arquivos**): p50=101, p75=253, p90=536,
p95=801, p99=1301, máx=1610. Com `max-lines` 400: **44 arquivos** já violam. Com `complexity` 12:
**116** violações. Com `max-lines-per-function` 120: **145**. Ou seja: ligar os limiares de uma vez
quebra o repo inteiro — a implantação tem de ser **ratchet**.

## Implantação: catraca por arquivo

- `quality-baseline.json` (commitado) guarda, por arquivo: linhas, maior função, maior
  complexidade e maior complexidade cognitiva de HOJE.
- Arquivo **na baseline**: não pode crescer nem piorar; encolher é permitido e `--update`
  reescreve para baixo.
- Arquivo **fora da baseline** (novo): tem de respeitar os tetos duros.
- Duplicação: número global comparado com a baseline (só pode cair).

Tetos duros para código novo (sem baseline):

| métrica | teto |
|---|---|
| linhas por arquivo | 400 |
| linhas por função | 120 |
| complexidade ciclomática | 12 |
| complexidade cognitiva | 15 |
| profundidade de aninhamento | 4 |
| parâmetros por função | 5 |
| statements por função | 50 |
| duplicação (jscpd, `min-tokens` 70) | baseline + 0,5 p.p. |

Testes (`*.spec.ts`, `*.test.ts`, `*.test.tsx`) ficam **fora** de `max-lines` e de duplicação
(setup de teste é repetitivo por natureza), mas continuam sob complexidade e profundidade.

## Onde roda

1. `pnpm quality` → `node scripts/quality.mjs` (eslint com as regras de métrica em JSON + jscpd em JSON, compara com a baseline, imprime tabela e falha só em regressão/teto).
2. `scripts/gate.sh` ganha o passo `quality` (depois de `typecheck`, antes de `test`) — CI e gate local passam a ter o mesmo critério.
3. `.husky/pre-push` roda `pnpm -s quality` (é o mais barato dos passos e o que o usuário pediu: qualidade antes do push). O `gate` completo continua no CI.
4. `--update` regenera a baseline; só reduz, a não ser com `--force` explícito (documentado).

## Aceite (com prova)

- `pnpm quality` na `main` → **PASS**, imprimindo a tabela das métricas e a baseline.
- Prova de que pega regressão: criar um arquivo descartável com função de ~300 linhas e complexidade >12 → `pnpm quality` **FAIL** nomeando o arquivo; apagar em seguida.
- Prova de que pega duplicação: duplicar um bloco de 80 tokens num arquivo descartável → FAIL com o par apontado.
- `node scripts/gate.sh` → `GATE: PASS` com o passo `quality` na lista.
- Hook pre-push existe, é executável e roda o quality (provar rodando o hook com `sh .husky/pre-push`).
- `docs/quality-gates.md` em português: o que cada gate pega, os números de hoje, como atualizar a baseline, como justificar uma exceção (comentário eslint-disable com motivo, nunca global).
