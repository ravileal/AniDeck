# Spec 22 — E2E determinístico do 100% travado

Leia `~/AGENTS-DEVELOPMENT.md` inteiro antes de começar.

Tipo: executor, único escritor nesta worktree. Depende de `spec/21` pronto (código corrigido). Sem push, merge, mudança no anime2 sem autorização.

## Contrato

Reproduzir o travamento em 100% de forma determinística no sandbox e verificar que a correção o destrava. Não depender de indisponibilidade aleatória da API nem de um Download real externo.

Estratégia desenhada: usar o fixture de torrent 100% do `docs/runbook.md:411-500`; forçar a falha do webhook `download.completed` com `HUB_SUBSCRIBER_SECRET` divergente **apenas no container da API do sandbox** (5 tentativas → `permanent_failure`, como medido no anime2); pausar `torrent-watchdog-tick` via `POST /activities/torrent-watchdog-tick/pause` no hub do sandbox. Reverter segredo e atividade ao final, mesmo se o teste falhar.

## Owner paths (escrita permitida)

- `scripts/e2e-stall-100.sh` (novo; idempotente, com trap de reversão).
- `docs/runbook.md` somente para documentar o comando, se necessário.
- Logs em `/tmp/opencode/stall100-*.log`.

## Ban-list

- Não editar `apps/**`, `infra/**`, nginx, media-stack, hub do anime2.
- Não apagar dados do sandbox fora do próprio fixture; não tocar no stack anime2 sem autorização explícita.
- Não usar `it.skip`, não esconder falha, não trocar o fixture por valor inventado.
- Não commitar, fazer push ou merge.

## Critério de aceite

1. Script executável com `bash scripts/e2e-stall-100.sh`, usando os scripts existentes de sandbox e traps para restaurar segredo/atividade.
2. **ANTES:** linha em `published` com torrent 100%; delivery de `download.completed` em `permanent_failure`; watchdog `paused` com `next_run_at=null`; zero `media.imported`; zero chamada de import. Asserção positiva e negativa.
3. **DURANTE:** uma leitura da fila (ou abertura da TV) dispara a recuperação; linha entra em `importing`; importer acionado uma vez; watchdog continua `paused` — prova de que a recuperação é em processo, não do relógio.
4. **DEPOIS:** linha `imported`; arquivo na biblioteca; exatamente um `media.imported` por episódio; nenhum `download.completed` novo; segunda leitura não gera novo import; nenhum strike/swap.
5. Reversão automática medida: segredo original restaurado, watchdog voltado ao estado inicial, sandbox saudável.
6. Executar o script uma vez com o código corrigido e reportar saída real, tempos e contagens; se falhar, nomear o elo.
7. Plano de validação ao vivo no anime2 (sem alterar segredo): localizar linha presa com torrent 100% e watchdog paused, capturar fila/deliveries/SQL/print, abrir página da série para disparar a leitura e repetir capturas conferindo o mesmo ANTES/DURANTE/DEPOIS. Não executar sem autorização.
8. `git status --short` com só os arquivos autorizados.

## Formato de saída

Curto: comando, veredito `E2E: PASS|FAIL`, linha do tempo ANTES/DURANTE/DEPOIS com números, reversão, plano ao vivo e git status.
