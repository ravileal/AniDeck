# Spec 08 — por que a amostra de progresso não chega ao front

Leia `~/AGENTS-DEVELOPMENT.md` inteiro antes de começar.

Tipo: discovery, read-only. Não edite arquivos, não commite, não mude branch.

## Contrato

Após o deploy do fix no anime2, o download real prosseguiu (torrent de 39% a 99,9%, 24,6 kB/s), mas o front da TV diz "Sem confirmação do cliente de download" e o botão segue sem `data-download-progress`. Descobrir onde a amostra `download.progress` deixa de chegar, com `arquivo:linha`, e separar causas de ambiente/config de causas de código. Não propor correção ainda.

## Owner paths (somente leitura)

- `apps/api/src/queue/**`, `apps/api/src/config/**`, `apps/api/src/db/**`
- `apps/web/src/api/queueStream.ts`, `apps/web/src/api/transfer.ts`, `apps/web/src/api/transferJoin.ts`, `apps/web/src/pages/queueStreamConnection.ts`
- `apps/web/src/tv/episode/**`, `apps/web/src/tv/series-screen/**`
- `infra/**`, `docs/runbook.md`, `docs/contracts.md`, `docs/architecture.md`, `fixtures/**`

## Ban-list

- Nenhuma edição de arquivo.
- Nenhuma conclusão sem `arquivo:linha` ou evidência de config deployada.
- Não repetir a hipótese já descartada do filtro de render (`state.ts`/`sampledDownloadStep`): ela foi corrigida e o spinner passou a existir.

## Critério de aceite

1. Cadeia da amostra no ambiente deployado com `arquivo:linha`: quem publica `download.progress`, com que periodicidade, quem assina no hub, como o evento entra na API, como sai no SSE e como o web indexa por `infoHash`.
2. Condições que fazem o front dizer "Sem confirmação do cliente de download" (veredito `undetermined`/`absent`),com o ramo exato em `transfer.ts` e `transferJoin.ts`.
3. Diferença entre sandbox e produção no publisher do tick — o que está em `infra/sandbox/events.json` e o que existe (ou falta) no anime2; citar config/deploy com evidência, não suposição.
4. Checagem de `infoHash`: o que a queue row traz e o que o torrent do Transmission reporta; se há normalização (lowercase, prefixo, `source.infoHash` nulo) que impeça o join.
5. Comando ou observação reproduzível que o outro agente pode executar no anime2 para confirmar ou refutar cada hipótese — entregável em uma mensagem curta.
6. Uma hipótese principal e uma alternativa, com o que cada uma explica e o que ainda não foi medido.

## Formato de saída

Curto: cadeia com `arquivo:linha`, hipótese principal, alternativa, e a lista de comandos/observações para o outro agente no anime2.
