# Spec 25 — corrigir o deploy para o stack anime2

Leia `~/AGENTS-DEVELOPMENT.md` inteiro antes de começar.

Tipo: executor. Operador autorizou deploy **no anime2**, nunca no projeto `plex`. O deploy anterior foi aplicado no container errado; esta frente restaura o estado e aplica no destino correto.

## Estado medido

- `anime-tracker` (projeto `plex`, service `anime-tracker`) foi recriado com a imagem nova `sha256:4df10fb2…`.
- `/opt/stacks/plex/.env:29` foi alterado de `sha256:6029021fada4…` para `sha256:4df10fb2…`; backup em `/opt/stacks/plex/.env.bak-api-20261209-103235`.
- `anime2-anime-tracker` (projeto `anime2`) segue com a imagem antiga; `.env:46` do anime2 já aponta `ANIME_IMAGE=anime-tracker-api:local`, e essa tag agora é `4df10fb2…`.

## Owner paths (ação permitida)

- Restaurar `/opt/stacks/plex/.env` pelo backup e recriar o service `anime-tracker` do projeto `plex` com compose, usando os 5 arquivos rótulo do container atual.
- Recriar o service `anime-tracker` do projeto `anime2` com os 8 arquivos rótulo do container atual; nenhuma mudança de `.env` do anime2 é necessária.
- Anúncio no canal `anime-tracker` com o horário corrigido.

## Ban-list

- Não editar código, nginx, hub, watchdog, segredo, topologia.
- Não recriar outros services além desses dois, não fazer prune, push, merge, download.
- Não apagar backups.

## Critério de aceite

1. `anime-tracker` do plex volta à imagem `sha256:6029021f…` e fica `healthy`; `.env` do plex igual ao backup (diff vazio).
2. `anime2-anime-tracker` passa a usar `anime-tracker-api:local` / `4df10fb2…`, fica `healthy`, e `/health`, `/api/v1/queue`, `/api/v1/queue/stream` respondem 200.
3. Demais containers inalterados por ID/startedAt; watchdog segue `paused` sem alteração.
4. Mensagem no canal com horário da correção e pedido para o outro agente repetir capturas.
5. Relatório com comandos, saídas, IDs antes/depois e diff do `.env` do plex.

## Formato de saída

Curto: restauração do plex, deploy correto no anime2, health/stream, horário anunciado e estado do watchdog.
