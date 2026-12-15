# Spec 02 — rastrear o fluxo de dados do progresso de download

Leia `~/AGENTS-DEVELOPMENT.md` inteiro antes de começar.

Tipo: discovery, read-only. Não edite arquivos, não commite, não rode gate.

## Contrato

Rastrear o valor de progresso de download desde sua origem (fila/Transmission/API) até o botão do item de EP no front, e encontrar o primeiro elo onde o valor some, fica zero ou fica obsoleto. O sintoma é ausência de progresso no botão, não necessariamente ausência de download.

## Owner paths (somente leitura)

- `apps/api/**`
- `apps/web/**`
- `packages/domain/**`, `packages/event-hub/**`, `packages/indexers/**`
- `fixtures/**`, `tests/**`, `docs/contracts.md`, `docs/contract-drift.md`, `docs/architecture.md`

## Ban-list

- Nenhuma edição de arquivo.
- Nenhuma mudança de branch/worktree.
- Nenhuma conclusão sem `arquivo:linha`.

## Critério de aceite

1. Cada elo do fluxo com `arquivo:linha`: origem do progresso → estado persistido → contrato HTTP/evento → hook/selector no web → props do botão → render.
2. Identificação do PRIMEIRO elo onde o valor de progresso deixa de estar disponível ou deixa de ser atualizado, com evidência.
3. Verificação de polling/refresh/evento: com que frequência o valor é reconsultado e se há condição que impede o update (ex.: estado terminal, cache, query key, filtro).
4. Contrato real: trecho de fixture gravada que contém progresso de download e o mapeamento correspondente no front; dizer se a fixture tem ou não o campo.
5. Distinção explícita entre "o dado não chega" e "o dado chega mas não é renderizado", com a evidência que separa as duas hipóteses.

## Formato de saída

Resumo curto em português com a cadeia completa (cada elo com `arquivo:linha`), o primeiro elo suspeito e a distinção dado-ausente vs render-ausente.
