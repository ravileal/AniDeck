# Spec 12 — E2E no cenário do operador (página aberta após o download)

Leia `~/AGENTS-DEVELOPMENT.md` inteiro antes de começar.

Tipo: executor, único escritor nesta worktree. Ajustar e executar o E2E existente para reproduzir exatamente o cenário relatado: download iniciado primeiro, página TV aberta depois. NÃO corrigir código de produção nesta frente.

## Contrato

O E2E anterior (`spec/11`) falhou porque escolheu o episódio 1:12, que já tinha arquivo, e abriu a página antes do POST — com `anyDownloading=false`, a TV nunca assinou `/api/v1/queue/stream`. Agora usar o episódio 1:2 (sem arquivo, confirmado na API) e a release aceita 345 (Erai-raws, episódio 2), e abrir a página **depois** que a fila mostrar a linha ativa.

Além disso, quando o operador iniciou o download anteriormente, a primeira carga da página recebeu `502` em `/api/v1/queue/stream`. Registrar status e corpo/erro do stream no navegador para dizer se isso também impediu o progresso.

## Owner paths (escrita permitida)

- `scripts/e2e-episode-download-progress.mjs` (ajuste mínimo de constantes e ordem).
- `/tmp/opencode/e2e2-*.log`, `/tmp/opencode/e2e2-*.png` (evidências).

## Ban-list

- Nenhuma edição em `apps/**`, `packages/**`, `tests/**`, `infra/**`, docs versionadas.
- Nenhum DELETE de arquivo, cancelamento de torrent, restart, push, merge ou commit.
- Não iniciar hub local: `127.0.0.1:8097` está fora do ar. Se o anúncio no canal falhar, registrar no log e continuar sem ele.
- Não apagar o log do E2E anterior; usar prefixo `e2e2-`.

## Critério de aceite

1. Antes do POST, consultar `GET /api/v1/series/3` e confirmar que o episódio 1:2 tem `hasFile=false`; se tiver arquivo, falhar com mensagem clara e não apagar nada.
2. Abrir uma página apenas para medir o ANTES (card `1:2` sem arquivo, com botão de download e sem `data-download-progress`), fechá-la, disparar `POST /api/v1/queue` com `{releaseId:345, season:1, episodes:[2]}` e esperar a fila mostrar linha ativa (`queued`/`published`/`downloading`) com o `infoHash` da release.
3. Abrir uma página nova **depois** da linha ativa existir; verificar no navegador que `EventSource` foi instanciado para `/api/v1/queue/stream` e registrar o status HTTP da resposta (200/502) e os frames `queue`/`progress` recebidos.
4. DURANTE: polling de ~1 s por até 120 s no botão do card `1:2`. Asserção positiva: `data-download-progress` com valor > 0 e `.tv-series-cancel-progress`; negativa: com amostra, `data-download-busy` ausente. Guardar print no primeiro instante com progresso.
5. Correlacionar cada mudança do botão com: amostra do hub (`download.progress`), frame SSE do navegador e fase da fila. Dizer qual elo faltou se não aparecer progresso.
6. DEPOIS: quando a fila chegar a `importing`/`imported`, registrar que o progresso desapareceu e o card mudou; print final.
7. Veredito `E2E: PASS` apenas com número real no botão durante o download; senão `E2E: FAIL` com elo culpado e evidências.
8. Executar uma vez e reportar: comando, veredito, linha do tempo com horários e números, status do SSE, caminhos dos logs/prints e `git status --short`.

## Formato de saída

Curto: veredito, linha do tempo ANTES/DURANTE/DEPOIS, status SSE, elo culpado se falhar, evidências e git status. Não propor correção.
