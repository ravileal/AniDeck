# Spec 26 — diagnóstico do 100% na barra/tag e do texto "processando"

Leia `~/AGENTS-DEVELOPMENT.md` inteiro antes de começar.

Tipo: discovery, read-only. Não edite arquivos, não commite.

## Contrato

Achar a causa exata de dois sintomas relatados pelo operador:

1. Com o download ainda em andamento (inclusive com play funcionando), a tag e a barra mostram **100%**. Se for arredondamento, o valor exibido durante o download deve ficar no máximo **99%**; 100% só quando o download realmente terminou (`arrived`/`importing`/`imported`).
2. Antes do download começar, a tag diz **"processando"**; o correto é **"Iniciando download"**.

Não investigar a tag de cancelamento — frente do outro agente.

## Owner paths (somente leitura)

- `apps/web/src/api/transfer.ts`, `apps/web/src/api/queueStream.ts`, `apps/web/src/api/download.ts`
- `apps/web/src/tv/episode/**`, `apps/web/src/tv/tvSeries.css`
- `apps/web/src/pages/components/**`, `apps/web/src/pages/queue-screen/**`
- `packages/domain/**`, `docs/contracts.md`, `docs/quality-gates.md`
- Testes desses caminhos.

## Ban-list

- Nenhuma edição, download, restart, push ou merge.
- Nenhuma conclusão sem `arquivo:linha`.
- Não propor mudança na tag de cancelamento.

## Critério de aceite

1. Cadeia do percentual exibido: amostra crua → arredondamento → estado do card → valor no atributo/barra/tag, com `arquivo:linha` em cada elo.
2. Ponto exato onde 99,x vira 100 enquanto ainda há bytes, e o que distingue "concluído" de "arredondado" no modelo de dados (`leftBytes`, `status`, veredito `arrived`).
3. Origem literal do texto "processando" e das variantes de fase (`queued`, `preparing`, `not_started`), com `arquivo:linha`; dizer se a troca deve ser só de texto ou também de condição.
4. Testes existentes que fixam 100% ou "processando" e que precisarão mudar, com `arquivo:linha`.
5. Uma hipótese mínima por sintoma, com risco de regressão (especialmente não transformar 100% real em 99%) e testo de regressão proposto com ANTES/DURANTE/DEPOIS.

## Formato de saída

Curto: cadeia com `arquivo:linha`, causas, testes afetados e hipótese mínima de cada sintoma.
