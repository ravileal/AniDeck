# Spec 16 — deploy do front corrigido e E2E final

Leia `~/AGENTS-DEVELOPMENT.md` inteiro antes de começar.

Tipo: executor, único escritor nesta worktree. Operador autorizou o deploy no anime2 e as duas correções. Sem push e sem merge.

## Contrato

Levar o bundle com a correção do front ao anime2 e rodar o E2E novamente, com o nginx já corrigido, para provar que o progresso numérico aparece no botão no cenário do operador (download iniciado antes da página abrir).

## Owner paths (ação permitida)

- Build da imagem a partir de `/home/ravi/projects/.worktrees/anime-tracker-ep-download-progress`.
- Compose do stack anime2 em `/opt/stacks/anime2/docker-compose.anime.yml` (serviço `anime-tracker`, imagem `anime-tracker-api:local`).
- Script `scripts/e2e-episode-download-progress.mjs` nesta worktree (já ajustado para release 345 / episódio 1:2 e página aberta após o POST).
- Logs/prints em `/tmp/opencode/e2e3-*`.

## Ban-list

- Não editar código de produção, nginx, media-stack ou config do hub.
- Não apagar arquivo de episódio, não cancelar torrent alheio, não reiniciar outros containers, não fazer prune, push ou merge.
- Não iniciar outro hub. O anúncio do gatilho no canal `anime-tracker` é feito pelo próprio script; se o hub estiver fora, registrar e continuar.
- Não apagar logs das execuções anteriores.

## Plano

1. Verificar `git status --short --branch` e confirmar que a worktree contém a correção do front (`useSeriesScreen.ts` com assinatura desde o mount).
2. `docker build -f apps/api/Dockerfile -t anime-tracker-api:local .` a partir da worktree; capturar saída e EXIT.
3. Reaplicar o serviço com o compose existente do anime2 (usar o mesmo comando/arquivo de ambiente já em uso no stack); capturar health da API e conferir que o container não foi recriado com imagem diferente da recém-buildada.
4. Confirmar que a rota pública `/api/v1/queue/stream` responde 200 com frames (o nginx já foi corrigido).
5. Rodar `node scripts/e2e-episode-download-progress.mjs` uma vez e capturar a saída completa.

## Critério de aceite

1. Build e deploy com EXIT=0 e health ok; nenhum outro container afetado.
2. E2E com veredito `E2E: PASS`: com download real, o botão do card `1:2` passa a ter `data-download-progress` numérico > 0 e `.tv-series-cancel-progress`, com `data-download-busy` ausente quando há amostra.
3. Linha do tempo ANTES/DURANTE/DEPOIS com horários e números: amostra do hub, frame SSE no navegador, fase da fila e atributo do botão.
4. Prova de que o stream no navegador respondeu 200 (não 502) e recebeu frames `queue`/`progress`.
5. Prints em `/tmp/opencode/e2e3-{before,during,after}.png` e log em `/tmp/opencode/e2e3-operador.log`.
6. `git status --short` final com só os arquivos já presentes na worktree.

## Formato de saída

Curto: build/deploy, veredito E2E, linha do tempo, status do SSE, caminhos das evidências e git status. Não declarar sucesso sem o veredito medido.
