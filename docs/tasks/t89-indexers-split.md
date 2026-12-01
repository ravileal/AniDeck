# T89 — Refatoração do `packages/indexers` guiada pelos quality profiles

Branch: `refactor/indexers-split`. Base: `8d9f0fb`.

Alvo: `packages/indexers/src/{parse.ts, score.ts, profile.ts}`. Teto do perfil `packages`: **350 linhas/arquivo, 120/função, complexidade 10, cognitiva 12, aninhamento 4, 4 parâmetros, 40 statements**.

## Estado medido (baseline de hoje)

| arquivo | linhas | maior função | complexidade | cognitiva | statements | aninhamento |
|---|---|---|---|---|---|---|
| `parse.ts` | 940 | 241 | 28 | — | 64 | 4 |
| `profile.ts` | 801 | 137 | 47 | 87 | 75 | 6 |
| `score.ts` | 517 | 164 | 48 | — | 81 | 4 |

## Objetivo

Cada um dos três arquivos cai **abaixo do teto do perfil** (350 linhas) e nenhuma função nova nasce acima de 120 linhas / complexidade 10 / cognitiva 12, quebrando-os em módulos coesos por responsabilidade, com o teste existente continuando verde e sem mudar a API pública do pacote.

## Regras duras

1. **API pública intacta:** tudo que `packages/indexers/src/index.ts` exporta hoje deve continuar exportado com o mesmo nome e assinatura. O `index.ts` pode ser reescrito para reexportar dos novos módulos, mas o conjunto de símbolos exportados não muda.
2. **Comportamento intacto:** os testes atuais (`packages/indexers/test/*.spec.ts`, `src/index.spec.ts`) passam **sem alteração de expectativa**. Se algum teste precisar mudar, é sinal de mudança de comportamento — pare e reporte.
3. **Extração por responsabilidade, não por tamanho:** nomes de módulo devem dizer o que ele faz (`parse/tokens.ts`, `parse/nyaa-table.ts`, `profile/rules.ts`, `score/weights.ts`) — não `parse-2.ts`, `helpers.ts`.
4. **Nada de reexport gigante:** um módulo novo não pode ser só um arquivo de 40 reexports para outro.
5. **Testes novos para as unidades extraídas** que tenham lógica própria (parser de token, tabela, regra de peso): teste de unidade pequeno e direto, no `test/` do pacote.
6. **Sem dependência nova** no `package.json` do pacote.

## Ordem de execução (commits separados)

1. `refactor(indexers): split parse into focused modules`
2. `refactor(indexers): split profile rules from profile assembly`
3. `refactor(indexers): split score weights from scoring`
4. `chore(quality): ratchet the indexers baseline down` — `pnpm quality --update` depois que os três estiverem verdes (o `--update` só encolhe).

## Aceite (provar, não afirmar)

1. `pnpm -s quality` → **PASS**, e a seção `[packages]` mostra `parse.ts`, `profile.ts` e `score.ts` **sem** aparecer como pior caso de arquivo, com `over cap` zerado para eles.
2. `pnpm test` do pacote (ou o runner do Nx que o repo usa) verde com a **mesma contagem** de testes anterior + os novos.
3. `node scripts/gate.sh` → `GATE: PASS` (5/5).
4. Depois do `--update`: a baseline não cresceu em nenhum arquivo; os três alvos aparecem com valores menores.
5. Relatório final com a tabela antes/depois por arquivo (linhas, maior função, complexidade).

## Fora de escopo

`values.ts`, `title-match.ts`, `xml.ts`, `nyaa*.ts` — só entram se forem dependência inevitável da extração do `parse.ts`.
