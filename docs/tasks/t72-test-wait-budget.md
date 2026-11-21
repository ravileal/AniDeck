# T72 — O gate não pode falhar por espera curta em teste

Branch: `fix/test-wait-budget`. Alvo: `apps/web/src/**` setup de testes (e, se necessário, `apps/web/vitest.config.*`), mais os testes que usam `waitFor` para esperar resposta de API.

Fato: o gate desta rodada falhou três vezes pelo mesmo motivo, sempre num teste diferente e sempre passando quando rodado sozinho:

- `ScoringGlobalPage.test.tsx > creates a description criterion with built-in marks and saves them (T14.1)` — `await waitFor(() => expect(callsTo(calls, 'PATCH', '/api/v1/scoring')).toHaveLength(1))` (`ScoringGlobalPage.test.tsx:546`), com o `waitFor` no tempo padrão de **1000 ms**.
- Antes: `TvSeasonPage.test.tsx > opens on the first poster…` e `ScoringPage.test.tsx > … stepper buttons` (timeout de 30 s).
- Rodado isolado: `npx vitest run src/pages/ScoringGlobalPage.test.tsx` → **22/22 três vezes seguidas**.

Sob o gate, `api`, `web` e `indexers` rodam em paralelo; 1 s de espera não é orçamento suficiente para a resposta de uma promessa em máquina ocupada. O Nx chega a marcar "flaky task" e às vezes o processo sai vermelho antes do retry.

## Regra

- Um único ponto de configuração eleva o orçamento de espera assíncrona de todos os testes de `apps/web` (por exemplo `configure({ asyncUtilTimeout: 4000 })` no setup do testing-library, ou o equivalente no `vitest.config`), em vez de remendar teste por teste.
- Nenhum teste pode depender de `waitFor` no padrão de 1 s para esperar rede/promessa: ou herda o orçamento global novo, ou passa `{ timeout }` explícito.
- Se algum teste tiver timeout próprio de 30 s por causa de animação, alinhar ao novo orçamento e explicar no código por que aquele caso precisa de mais.
- Não mascarar falha real: um teste que **deve** falhar continua falhando; o que muda é só quanto tempo ele espera antes de concluir. Nada de `retry` global no vitest.

## Aceite medido

- Rodar o gate **três vezes seguidas** com `NX_SKIP_NX_CACHE=true NX_DAEMON=false` e as três terminarem `GATE: PASS`, sem aviso de "flaky task" do Nx.
- Prova de que o orçamento vale em todo o app: um teste novo (temporário, não commitado) que resolve a promessa em ~1,5 s passa sem `{ timeout }` explícito.
- Colar as três saídas do gate com as contagens de teste.

## Nota

Se o orçamento maior revelar algum teste que só passava por acaso (esperando 1 s e lendo estado intermediário), corrigir esse teste e dizer qual era — isso é ganho, não regressão.
