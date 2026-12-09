# Spec 09 — diagnóstico somente leitura do stack anime2

Leia `~/AGENTS-DEVELOPMENT.md` inteiro antes de começar.

Tipo: discovery, read-only. Não edite arquivos, não reinicie serviço, não dispare tick, não commite, não faça push/merge.

## Contrato

Diagnosticar por que o anime2 não gera a amostra `download.progress` e produzir o plano mínimo de restauração. Operador autorizou a restauração, mas ESTA frente é somente leitura; a execução depende de plano aprovado pelo gestor.

Evidência já medida (não refazer como descoberta): zero frames SSE `progress` no front; zero eventos/deliveries no tópico `download.progress` no `nervature.db`; atividade `download-progress-tick` com `status=active`, `last_run_at=2026-12-08T20:21:21Z`, `next_run_at=null`; `download.progress.subscribers=[]` em `/opt/stacks/anime2/events.json`; sandbox declara o mesmo tick em `infra/sandbox/events.json:110-126,187-200`; sampler em `~/projects/media-stack/executor/scripts/anime-download-progress.sh:112-133,235-244`; queue row e torrent com o mesmo `infoHash`.

## Owner paths (somente leitura)

- `/opt/stacks/anime2/**` (compose, `events.json`, volumes de hub/API).
- `~/projects/media-stack/executor/scripts/anime-download-progress.sh`, `lib/anime-filter.jq`.
- `infra/sandbox/events.json`, `infra/sandbox/docker-compose.yml`, `docs/runbook.md`.
- `apps/api/src/queue/**`, `apps/web/src/api/queueStream.ts`.

## Ban-list

- Nenhuma escrita em arquivo, nenhum `docker compose up/down/restart`, nenhum POST em atividade, nenhum `curl` que dispare execução.
- Nenhuma leitura de segredo impressa; se encontrar token, cite só o caminho.
- Nenhuma conclusão sem comando executado e saída real.

## Critério de aceite

1. Estado atual do hub: atividade `download-progress-tick` (status, last/next run, runs_count), tópico `download.progress` (subscribers), últimos attempts com exit code e trecho de output.
2. Disco: espaço livre em `/opt/stacks/anime2` e mensões de `no space left`/`failed to rename` nos logs; dizer se a causa do tick parado foi disco, erro de delivery ou ambos, com saída.
3. Como o subscriber é declarado no sandbox e como o mesmo mecanismo deveria aparecer no anime2 — diferença exata, com `arquivo:linha` e/ou chave do compose.
4. Plano mínimo de restauração em passos numerados, cada um com: comando exato, efeito esperado, como verificar, e como reverter. Nenhum passo pode exigir push, merge, sudo, cron ou serviço de host fora do compose.
5. Risco: o que muda no comportamento do hub e da API ao restaurar o subscriber/tick, e o que pode voltar a parar.

## Formato de saída

Curto: estado medido, causa do tick parado, diferença sandbox×anime2, plano numerado com verificação e reversão, e risco. Não executar o plano.
