# Spec 10 — restaurar o tick `download-progress` no anime2

Leia `~/AGENTS-DEVELOPMENT.md` inteiro antes de começar.

Tipo: executor, único escritor de estado nesta frente. Operador autorizou explicitamente a restauração no anime2. NÃO editar arquivos do repo, NÃO fazer push/merge, NÃO criar serviço/cron/sudo.

## Contrato

Retomar a atividade `download-progress-tick` no hub do anime2 e provar que voltam a existir amostras `download.progress`. Diagnóstico prévio (medido): disco com 47 GB livres; tick `active` mas `last_run_at=2026-12-08T20:21:21Z`, `next_run_at=NULL`; duas deliveries antigas `permanent_failure` por `no space left on device` no containerd; `download.progress.subscribers=[]` e relay da API com 1 listener SSE.

## Owner paths (ação permitida somente aqui)

- Estado do hub anime2 via API HTTP em `127.0.0.1:8095` dentro do container `anime2-hub`.
- Leitura de logs/DB do stack anime2 e do container da API.

## Ban-list

- Editar qualquer arquivo em `/opt/stacks/anime2/**`, no repo ou em outra worktree.
- `docker compose up/down/restart`, `docker system prune`, recriação de container, push, merge, sudo, cron.
- Apagar deliveries/attempts antigos ou alterar topologia/subscriber.
- Encerrar o listener de chat ou mexer em outro agente.

## Plano (executar em ordem; parar se qualquer verificação falhar)

1. `df -h /` e `docker exec anime2-hub curl -fsS http://127.0.0.1:8095/activities/download-progress-tick` — confirmar disco ≥ 5 GB livres e capturar status/last/next antes.
2. `docker exec anime2-hub curl -fsS -X POST http://127.0.0.1:8095/activities/download-progress-tick/resume` — capturar HTTP status e corpo. Se o endpoint não existir (404/405), NÃO inventar outro: listar rotas disponíveis via documentação/health do hub e reportar ao gestor.
3. Verificar: `GET .../activities/download-progress-tick` com `next_run_at` não nulo; `GET /stream/stats` com `topics.download.progress >= 1`.
4. Esperar até ~45 s (sem `sleep` longo em foreground: usar comando com timeout curto e checar novamente) e verificar `GET /deliveries?topic=download.progress` com contagem > 0 e ao menos uma tentativa recente sem `permanent_failure`; verificar eventos no tópico via SQLite somente leitura.
5. Abrir `curl -N .../stream?topic=download.progress` por ~10 s dentro do hub e confirmar que aparece frame com `info_hash`, `percent` e `status` — prova decisiva de que a amostra volta a existir.

## Critério de aceite

1. Antes/Durante/Depois medidos com saída real: status e `next_run_at` antes, resposta do `resume`, status e contagens depois.
2. Pelo menos um evento `download.progress` novo no hub e um frame SSE com percentual > 0, com `arquivo:linha`-equivalente (comando + trecho da saída) como prova.
3. Nenhuma mudança em arquivos: `git -C /home/ravi/projects/anime-tracker status --short` e `git -C ~/projects/.worktrees/anime-tracker-ep-download-progress status --short --branch` inalterados.
4. Se o `resume` não rearmar o relógio, NÃO escalar para restart/prune: reportar o bloqueio com as saídas e aguardar decisão do gestor.
5. Reversão documentada: `POST .../activities/download-progress-tick/pause` volta a parar o tick (com o efeito colateral de deixar `status=paused`).

## Formato de saída

Curto: antes/depois, comando do `resume`, contagens de deliveries/eventos/frame SSE, e veredito — amostra restaurada ou bloqueio nomeado.
