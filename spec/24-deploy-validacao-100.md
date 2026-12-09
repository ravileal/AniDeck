# Spec 24 — deploy do fix do 100% no anime2

Leia `~/AGENTS-DEVELOPMENT.md` inteiro antes de começar.

Tipo: executor. Operador autorizou integrar, deployar e validar. Sem push e sem merge.

## Contrato

Levar o commit `f6048f2` da `develop` (equivalente ao commit desta branch) para o container `anime-tracker` do anime2 e anunciar o instante no canal para o outro agente capturar as evidências ao vivo.

## Owner paths (ação permitida)

- Build da imagem a partir de `/home/ravi/projects/anime-tracker` na `develop`.
- Compose existente `/opt/stacks/anime2/docker-compose.anime.yml`, serviço `anime-tracker`.
- Anúncio no canal `anime-tracker` via `nrv chat send` com token de `/home/ravi/.config/event-hub/mesh-token` exportado como `NERVATURE_TOKEN`.

## Ban-list

- Não editar código, nginx, hub, watchdog, segredo ou topologia.
- Não disparar download, não fazer pause/resume de atividade, não restart de outros containers, não prune, push ou merge.
- Não rodar o E2E de sandbox contra o anime2.

## Critério de aceite

1. `git rev-parse HEAD` na develop confirma o commit do fix antes do build; build EXIT=0 e ID da imagem registrado.
2. `docker compose --env-file .env up -d --no-build anime-tracker` EXIT=0; container com a imagem recém-buildada; `/health` 200 e `healthy`; demais containers inalterados.
3. Mensagem no canal com horário exato do deploy e aviso de que a janela de startup pode dar 502 transitório; pedir ao outro agente que repita as capturas ANTES/DURANTE/DEPOIS.
4. Sonda somente leitura: `GET /api/v1/queue` responde 200; `GET /api/v1/queue/stream` responde 200 com frames; watchdog continua no estado em que estava (não foi mexido).
5. Relatório com comandos, saídas, horários, ID da imagem e `git status --short` das duas worktrees.

## Formato de saída

Curto: build/deploy medidos, horário anunciado, health/stream, estado do watchdog e git status.
