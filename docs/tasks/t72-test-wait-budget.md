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

## Medido depois (implementado)

**Mecanismo:** `apps/web/src/test/setup.ts` roda em toda spec (`setupFiles` do `vite.config.ts`) e
chama `configure({ asyncUtilTimeout: 4000 })`: `waitFor` e todo `findBy*` sem `timeout` próprio
passam a ter 4 s, sem tocar em assert nenhum. O `testTimeout` do vitest subiu de 5 s (padrão) para
15 s no mesmo arquivo — ele não é orçamento de espera, só o teto por spec, que precisa caber mais de
uma espera encadeada. Sem retry.

**Prova de que o orçamento vale no app inteiro** (teste descartável, não commitado): promessa que
resolve em ~1,5 s, achada por `findByText` e por `waitFor` sem `{ timeout }`.

| corrida | config | resultado | duração do teste |
|---|---|---|---|
| `findByText` | 1 s (padrão) | falha, `Unable to find an element` | 1012 ms |
| `waitFor` | 1 s (padrão) | falha | 1004 ms |
| `findByText` | 4 s (novo) | passa | 1512 ms |
| `waitFor` | 4 s (novo) | passa | 1509 ms |

**Falha real continua falhando:** o controle (esperar um texto que nunca aparece) falha em
4010 ms — o orçamento é gasto provando a falha, não convertido em verde, e nada é repetido.

**Testes alinhados ao orçamento único** (não eram `waitFor` no padrão de 1 s, e sim band-aids abaixo
do novo orçamento, que na prática *reduziam* o tempo de espera): `LibraryPage.test.tsx` — seis
`findBy*` com `{ timeout: 3000 }` e dois tetos de spec de `10_000` removidos; `ScoringGlobalPage.test.tsx`
— dois `waitFor` com `{ timeout: 2000 }` removidos. O único teto próprio que sobrou é o `30_000` do
spec do stepper em `ScoringPage.test.tsx`: são 340 cliques com re-render completo, trabalho síncrono,
não espera assíncrona — o comentário no código diz isso.

**Nenhum teste passava por acaso.** Para responder à Nota do spec, a suíte inteira rodou com o
orçamento forçado a 15 s sob 6 núcleos ocupados (12 no host): 39 arquivos, 774 testes, tudo verde —
se algum teste dependesse de ler estado intermediário dentro de uma janela curta, ele apareceria
aqui. Também rodaram 4× cada, sob a mesma carga, `TvSeasonPage`, `ScoringGlobalPage` e `ScoringPage`
(20, 22 e 22 testes): todas verdes.

**Gate, três vezes seguidas** (`NX_SKIP_NX_CACHE=true NX_DAEMON=false`, sem aviso de "flaky task"):

| corrida | lint | typecheck | indexers | domain | event-hub | api | web | linha final |
|---|---|---|---|---|---|---|---|---|
| 1 | ok | ok | 44 | 39 | 631 (+1 skip) | 1361 (+1 skip) | 774 | `GATE: PASS` |
| 2 | ok | ok | 44 | 39 | 631 (+1 skip) | 1361 (+1 skip) | 774 | `GATE: PASS` |
| 3 | ok | ok | 44 | 39 | 631 (+1 skip) | 1361 (+1 skip) | 774 | `GATE: PASS` |
