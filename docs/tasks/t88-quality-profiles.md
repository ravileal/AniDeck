# T88 — Quality gates por contexto (api × web × packages)

Branch: `chore/quality-profiles`. Alvo: `scripts/quality.mjs`, `docs/quality-gates.md`, `quality-baseline.json` (só se necessário).

Hoje `scripts/quality.mjs` tem **um** objeto `LIMITS` (400/120/12/15/4/5/50) aplicado a todo arquivo de código. O usuário perguntou se os gates estão adaptados por contexto — não estão. E os dados dizem que o contexto importa.

## Distribuição medida (dos 287 arquivos de código, pela baseline de hoje)

| métrica | api (176 arq.) p50/p90/máx | web (79 arq.) p50/p90/máx | packages (32 arq.) p50/p90/máx |
|---|---|---|---|
| linhas/arquivo | 71 / 373 / 1313 | 218 / 870 / 1610 | 90 / 583 / 940 |
| linhas/função | 12 / 72 / 163 | 66 / 317 / 1077 | 20 / 78 / 241 |
| complexidade | 3 / 15 / 24 | 9 / 32 / 56 | 6 / 21 / 48 |
| cognitiva | 2 / 14 / 35 | 8 / 27 / 52 | 4 / 42 / 87 |
| statements | 5 / 25 / 53 | 10 / 41 / 82 | 6 / 52 / 81 |
| params | 2 / 5 / 10 | 2 / 4 / 6 | 2 / 4 / 5 |

Um limite único pune o backend por ter método orquestrador e perdoa o frontend por ter componente de 300 linhas. Cada contexto tem um teto diferente por um motivo diferente.

## Perfis (implementar exatamente assim)

| contexto | glob | arquivo | função | ciclomática | cognitiva | depth | params | statements |
|---|---|---|---|---|---|---|---|---|
| **api** (NestJS) | `apps/api/src/**` | 300 | 80 | 10 | 12 | 4 | 5 | 40 |
| **web** (React) | `apps/web/src/**` | 350 | 200 | 15 | 18 | 4 | 5 | 60 |
| **packages** (puro) | `packages/*/src/**` | 350 | 120 | 10 | 12 | 4 | 4 | 40 |
| **default** | resto | 400 | 120 | 12 | 15 | 4 | 5 | 50 |

Por quê (registrar no doc):

- **api**: um método de serviço de 80 linhas já esconde dois casos de uso; 200 linhas nunca é legítimo. Parâmetros 5 porque acima disso o contrato precisa de objeto nomeado.
- **web**: componente carrega JSX + estado + efeitos; o p90 real é 317 linhas por função, então 200 é a meta de código novo (as telas antigas seguem na catraca). Complexidade 15 porque ramo de render não é ramo de negócio.
- **packages**: código puro, sem framework, testável por unidade — o teto mais apertado de complexidade e de params (4), que é o que força extrair função.

## Exceções adicionais

- `apps/api/src/**/migrations/**`: **fora das métricas de tamanho** (igual a teste) — são scripts datados e mecânicos; continuam sob complexidade e aninhamento.
- Testes seguem como estão hoje (fora de tamanho e duplicação).

## Regra da catraca (não mudar)

Arquivo na baseline não pode **crescer nem piorar**; o teto do perfil vale para **arquivo novo**. Um arquivo antigo que já está acima do teto do seu perfil continua passando enquanto não piorar — e cai para o teto no dia em que for refatorado (o `--update` registra o valor menor).

## Relatório

A tabela do `pnpm quality` passa a mostrar **uma seção por perfil** (api, web, packages, default), com o teto aplicável em cada linha, mantendo o rodapé de duplicação e a linha final `QUALITY: PASS|FAIL`.

## Aceite (prova obrigatória)

1. `pnpm -s quality` → `QUALITY: PASS` na árvore atual, com a tabela por perfil.
2. Prova de que os contextos são diferentes: um arquivo descartável em `apps/api/src` com função de 150 linhas → **FAIL** (teto 80); a **mesma** função num arquivo descartável em `apps/web/src` → **PASS** (teto 200). Apagar depois.
3. Prova do `default`: arquivo descartável fora de `apps/*/src` não existe no scan — então prove o `default` com um arquivo em `packages/x/src` que viole o teto de packages (function 130 > 120) → FAIL.
4. Migração: um arquivo descartável em `apps/api/src/**/migrations/**` com 500 linhas → **PASS** (isento de tamanho), mas com complexidade 20 → **FAIL**.
5. `node scripts/gate.sh` → `GATE: PASS` (5/5).
6. `docs/quality-gates.md` com a tabela de perfis, os números medidos e o parágrafo do "por quê".
7. Baseline só muda se necessário; se mudar, explicar.
