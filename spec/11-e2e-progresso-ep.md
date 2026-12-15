# Spec 11 — reproduzir em E2E a ausência de progresso no botão do EP

Leia `~/AGENTS-DEVELOPMENT.md` inteiro antes de começar.

Tipo: executor, único escritor nesta worktree. O operador relatou que, em um download iniciado por ele, o botão do item de EP **não mostrou progresso**. Fazer um E2E reproduzível com download real no anime2 e navegador, com ANTES / DURANTE / DEPOIS medidos. NÃO corrigir código de produção nesta frente: primeiro reproduzir e apontar o elo que falha.

## Contexto já medido (não refazer como descoberta)

- Fix commitado na branch: `state.ts` delega a `sampledDownloadStep.ts`, que consome `ringPercent(transfer)`; sem amostra, o botão mostra spinner.
- Tick `download-progress-tick` do anime2 foi rearmado e há eventos `download.progress` e frames SSE reais no hub.
- Release `311` (Erai-raws, episódio 12 de `Super no Ura de Yani Suu Futari`, série 3, temporada 1) é aceita e o episódio 1:12 está sem arquivo — usar `POST /api/v1/queue` com `{releaseId:311, season:1, episodes:[12]}`, sem DELETE de arquivo.
- API pública: `http://anime2.ravipc-cachy.local/api/v1/...` (nginx na porta 80); UI: `http://anime2.ravipc-cachy.local/tv/series/3`. Playwright/Chromium já estão no repo (`pnpm` workspace).
- Num download anterior, a primeira carga da página recebeu `502` em `/api/v1/queue/stream`; investigar se isso impede a amostra de chegar ao botão.

## Owner paths (escrita permitida)

- `scripts/e2e-episode-download-progress.mjs` (novo) — único arquivo de código permitido.
- `docs/runbook.md` — apenas se for documentar o comando de execução; preferir comentário no script.
- Logs e screenshots fora do repo: `/tmp/opencode/e2e-*.log`, `/tmp/opencode/e2e-*.png`.

## Ban-list

- Nenhuma edição em `apps/**`, `packages/**`, `tests/**`, `infra/**`, `quality-baseline.json`.
- Nenhum `DELETE` de arquivo, nenhum cancelamento de torrent alheio, nenhuma mudança de topologia/hub.
- Nenhum commit, push, merge, restart de container.
- Não usar dados inventados: o progresso observado deve vir do download real e do SSE real.

## Critério de aceite

1. Script executável com `node scripts/e2e-episode-download-progress.mjs`, usando API pública e Playwright headless.
2. ANTES: abre `/tv/series/3`, localiza `[data-card-id="1:12"]`, registra estado do card e atributos do botão; asserção positiva (botão de download existe) e negativa (sem `data-download-progress`, sem anel de progresso).
3. Gatilho: `POST /api/v1/queue` com a release 311; aceitar 202 (novo) ou 200 (idempotente); registrar o `queueItemId` e o `infoHash`. Se não houver release utilizável, falhar com mensagem clara — nunca apagar arquivo para forçar.
4. DURANTE: consultar a fila e o hub/SSE em paralelo e fazer polling do botão a cada ~1 s por até 120 s. Capturar o primeiro instante em que `percent > 0` aparece no hub e, em seguida, o estado do botão. Asserção positiva: `data-download-progress` com percentual > 0 e `tv-series-cancel-progress` presentes. Asserção negativa: quando há amostra, `data-download-busy` **não** deve estar presente.
5. Registrar o status HTTP do `/api/v1/queue/stream` visto pelo navegador e os frames recebidos (ou a ausência deles); se houver 502, dizer exatamente em qual janela e qual foi o efeito no botão.
6. Prints: `/tmp/opencode/e2e-before.png`, `/tmp/opencode/e2e-during.png`, `/tmp/opencode/e2e-after.png`; log com carimbo de tempo em `/tmp/opencode/e2e-progresso.log`.
7. DEPOIS: quando a fila chegar a `importing`/`imported`, registrar que o atributo de progresso desapareceu e o card mudou de estado — asserção positiva e negativa.
8. Veredito final do script: `E2E: PASS` apenas se o botão mostrou progresso numérico durante o download; caso contrário `E2E: FAIL` com o elo culpado (SSE 502, sem amostra no hub, filtro no front, etc.) e as evidências.
9. Executar o script uma vez e reportar a saída real, contagens e caminhos dos prints.Não propor correção nesta frente.

## Coordenação

O outro agente (`anime-tracker-agent`, canal `anime-tracker`) acompanha as evidências no anime2 em paralelo; não dispare você também o mesmo download. O gestor avisa o horário do gatilho.

## Formato de saída

Curto: comando, veredito `E2E: PASS|FAIL`, linha do tempo ANTES/DURANTE/DEPOIS com números medidos, status do SSE, elo culpado se falhar, caminhos dos logs/prints e `git status --short`.
