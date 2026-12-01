# T90 — Gate de referências circulares

Branch: `chore/cycle-gate`.

## Problema

O quality gate mede tamanho, complexidade e duplicação, mas nada impede **import circular**. Hoje o repo tem dois, medidos:

- `packages/domain/src/errors.ts` ↔ `queue-state.ts` (`errors` importa o tipo `QueueState`; `queue-state` importa a classe `InvalidQueueStateError`).
- `packages/indexers/src/http.ts` ↔ `port.ts` (`port` importa os tipos `FetchLike`/`IndexerLogger`; `http` importa a classe `IndexerUnavailableError`).

Nenhum quebra em runtime porque a volta é `import type`, mas o acoplamento é real: o par passa a ter dois motivos para mudar juntos.

## Ferramenta

**`dependency-cruiser`** como terceiro medidor do `pnpm quality`, no mesmo padrão do `jscpd`: roda, sai JSON, compara com baseline, imprime contagem e falha em ciclo novo.

Motivo: é a ferramenta feita para isto (resolução de `tsconfig` paths, `import type` vs import de valor, imports dinâmicos), roda em ~1 s no repo inteiro, e evita reimplementar resolução de módulo dentro do `scripts/quality.mjs`.

## Desenho

1. Dependência de dev `dependency-cruiser` no `package.json` da raiz.
2. Config `.dependency-cruiser.cjs` com:
   - `forbidden: [{ name: 'no-circular', severity: 'error', from: {}, to: { circular: true } }]`;
   - `doNotFollow` para `node_modules`, `dist`, `coverage`, `.nx`;
   - scan de `apps/*/src` e `packages/*/src`.
3. `scripts/quality.mjs` ganha um medidor `cycles`: chama `depcruise --config … --output-type json`, extrai os ciclos e compara com **`cycles-baseline.json`**:
   - ciclo que não está no baseline → `FAIL cycles new circular dependency: a.ts <-> b.ts`;
   - ciclo do baseline que sumiu → aviso de baseline sujo (o `--update` remove);
   - `--update` só encolhe, igual ao resto;
   - rodapé e tabela mostram `cycles 0 known, N found`.
4. Passo próprio no relatório final, ao lado de `duplication`, e a linha `QUALITY: PASS|FAIL` continua sendo o veredito.

## Corrigir os dois ciclos existentes

O baseline deve começar em **zero** — não em dois tolerados.

- `packages/domain`: mover a classe `InvalidQueueStateError` (ou o tipo `QueueState`, o que tocar menos arquivos) para um módulo próprio, de forma que `queue-state.ts` e `errors.ts` não se importem. Manter todas as exportações públicas de `packages/domain/src/index.ts` idênticas.
- `packages/indexers`: idem entre `http.ts` e `port.ts` (provavelmente mover `IndexerUnavailableError` para o lado do `port` ou para um `errors.ts` do pacote).

## Aceite (provar)

1. `pnpm -s quality` → `QUALITY: PASS` com `cycles 0 known, 0 found`.
2. Prova positiva do gate: criar dois arquivos descartáveis em `packages/domain/src` que se importem mutuamente → `FAIL cycles new circular dependency: …`; apagar.
3. Prova de que a volta por `import type` também é detectada (o gate não pode ser burlado com `type`): um dos dois arquivos descartáveis usa `import type` na volta → continua `FAIL`.
4. `quality-baseline.json` e `cycles-baseline.json` só encolhem no `--update`; nenhum valor de métrica anterior pode crescer.
5. Testes do repo verdes com a mesma contagem de antes da correção dos ciclos (nenhum comportamento muda).
6. `node scripts/gate.sh` → `GATE: PASS` 5/5, com o medidor de ciclos dentro do passo `quality`.
7. `docs/quality-gates.md` atualizado com a seção de ciclos, a ferramenta, o baseline e a saída de exemplo.
