# Spec 20 — desenho da correção do travamento em 100%

Leia `~/AGENTS-DEVELOPMENT.md` inteiro antes de começar.

Tipo: discovery, read-only. Não edite arquivos, não commite, não reinicie container, não mude hub/n/nginx.

## Contrato

Propor a correção mínima, no código do repo, para o download que fica preso em 100%. Evidência já medida (não refazer):

- O webhook `download.completed` falhou 5 vezes e virou `permanent_failure` numa janela de indisponibilidade da API (~04:54–04:58Z), com erro `error sending request for url (http://anime-tracker:8481/api/v1/events/download.completed)`.
- O torrent já estava 100% Finished no Transmission; não faltavam bytes.
- O `torrent-watchdog-tick` deu `fetch failed` e ficou `paused`, `next_run_at=null`, às 04:58Z.
- No código, o watchdog em processo chama `events.complete()` mas **não republica** o evento do hub; linhas `queued` não são elegíveis (`torrent-watchdog.rows.ts:34`).
- Correções antigas cobrem torrent já completo no probe, mas não completion perdido com watchdog parado.

## Owner paths (somente leitura)

- `apps/api/src/queue/**` (watchdog, subscriber, events, reconcile, Transmission)
- `apps/api/src/importer/**`, `apps/api/src/main.ts`, `apps/api/src/app.module.ts`
- `infra/sandbox/events.json`, `/opt/stacks/anime2/events.json` (somente leitura)
- `docs/architecture.md`, `docs/runbook.md`, `docs/contracts.md`
- Histórico das branches `fix/watchdog-complete-already-done`, `fix/torrent-missing-regrab`

## Ban-list

- Nenhuma edição, deploy, restart, push ou merge.
- Nenhuma conclusão sem `arquivo:linha`.
- Não propor mudança no hub/nginx sem dizer explicitamente que exige autorização separada.

## Critério de aceite

1. Explicar por que o watchdog parou (`paused`) e se isso é decidido pelo hub ou pelo código da API, com `arquivo:linha`/config.
2. Avaliar três caminhos: (a) tornar o watchdog tolerante a `fetch failed` e auto-rearmar; (b) recuperar na API, ao receber uma consulta/stream, torrents concluídos sem completion; (c) republicar/retry no hub de deliveries `permanent_failure`. Dizer qual é mínimo, qual exige infra e qual cobre o caso medido.
3. Escolher UMA hipótese de correção com comportamento observável: com completion perdido e watchdog parado, a linha precisa avançar para importação sem intervenção manual.
4. Propor teste de regressão que falha antes e passa depois, com ANTES/DURANTE/DEPOIS e asserção positiva e negativa, nomeando arquivo de teste.
5. Listar riscos: dupla importação, import de torrent incompleto, corrida com `download.completed` retardatário, e como o teste protege cada um.
6. Comandos de verificação ao vivo para o outro agente no anime2 após o deploy.

## Formato de saída

Curto: por que parou, comparação dos três caminhos, hipótese escolhida com `arquivo:linha`, teste proposto, riscos e comandos de verificação.
