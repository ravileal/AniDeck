# Spec 17 — E2E final com comandos de controle pela API interna

Leia `~/AGENTS-DEVELOPMENT.md` inteiro antes de começar.

Tipo: executor, único escritor nesta worktree. Sem push, merge, edição de produção/nginx/hub, DELETE de arquivo ou restart de container.

## Contrato

O deploy do front corrigido já está no anime2 e a rota pública do SSE já foi consertada. O último E2E parou no precheck porque `GET /api/v1/series/3/releases` também passa pelo gate efêmero e deu 502 em 30 s, e porque o episódio 1:2 já tinha sido importado. Ajustar o script para usar a API interna do container (`docker exec anime2-anime-tracker node -e "fetch('http://127.0.0.1:8481/...')..."`) em TODOS os comandos de controle (precheck de `hasFile`, leitura de releases, POST /queue, polling da fila), mantendo o navegador na origem pública, que é onde o SSE importa.

Escolher um episódio **sem arquivo e já ao ar** com release aceita. Candidatos medidos: série 4, S01E01 (episódio 38) e série 2, S03E04 (episódio 17). Verificar a release aceita antes de disparar; se nenhuma servir, falhar com mensagem clara — nunca apagar arquivo.

## Owner paths (escrita permitida)

- `scripts/e2e-episode-download-progress.mjs` nesta worktree.
- Logs/prints em `/tmp/opencode/e2e4-*`.

## Ban-list

- Não editar `apps/**`, `packages/**`, nginx, media-stack, docs versionadas.
- Não apagar arquivo, não cancelar torrent, não reiniciar container, não commite/push/merge.
- Não iniciar outro hub; se o anúncio falhar, registrar e continuar.

## Critério de aceite

1. Precheck pela API interna confirma `hasFile=false` no episódio escolhido e uma release `verdict=accepted` que cobre o episódio; registrar `arquivo`/comando e saída.
2. POST pela API interna com `{releaseId, season, episodes}` retorna 202/200; registrar `queueItemId` e `infoHash`. Fila acompanhada pela API interna.
3. Página TV aberta DEPOIS da linha ativa existir (cenário do operador); `EventSource` instanciado uma vez e resposta 200 em `/api/v1/queue/stream`, com frames `queue` e `progress`.
4. DURANTE: polling de ~1 s por até 180 s no botão do episódio escolhido. Asserção positiva: `data-download-progress` > 0 e `.tv-series-cancel-progress`; negativa: com amostra, `data-download-busy` ausente. Print no primeiro instante com número.
5. Correlação explícita: amostra do hub (`percent`), frame SSE no navegador (`percent`), fase da fila e atributo do botão, com horários.
6. DEPOIS: fila terminal e progresso ausente; print final.
7. Veredito `E2E: PASS` apenas com número real no botão; senão `E2E: FAIL` com elo culpado e evidências.
8. Executar uma vez e reportar comando, veredito, linha do tempo, status do SSE, caminhos de logs/prints e `git status --short`.

## Formato de saída

Curto: veredito, linha do tempo, status SSE, elo culpado se falhar, evidências e git status.
