# Spec 15 — revisão final independente das duas correções

Leia `~/AGENTS-DEVELOPMENT.md` inteiro antes de começar.

Tipo: reviewer separado dos executores, somente leitura. Não edite arquivo, não commite, não faça push/merge, não reinicie container.

## Contrato

Auditar como evidência, não como alegação, as duas correções: front (`anime-tracker` worktree `fix/ep-download-progress`) e nginx (`media-stack` worktree `fix/anime2-sse-direct`). Veredito por item, com `arquivo:linha` e números medidos por você.

## Owner paths (somente leitura)

- `/home/ravi/projects/.worktrees/anime-tracker-ep-download-progress/**`
- `/home/ravi/projects/.worktrees/media-stack-anime2-sse/**`
- `/opt/stacks/anime2/nginx/nginx.generated.conf`, backup em `/tmp/opencode/nginx-anime2-original.conf`
- Saídas de testes e navegador; screenshots em `/tmp/opencode/review-final-*.png`.

## Critério de aceite

1. Front: a assinatura do stream deixa de depender de download ativo no mount e continua com um único `EventSource`, sem timer/poll/refetch novo; `arquivo:linha`.
2. Front: teste de regressão novo usa frame real, mede ANTES/DURANTE/DEPOIS com asserção positiva e negativa, e não foi enfraquecido; você executou o teste e a suíte web e reportou contagens.
3. Nginx: rota exata `/api/v1/queue/stream` aponta direto para a API, com `proxy_buffering off`, e não vaza para outros paths; `arquivo:linha` nas duas configs (fonte e gerada). Nenhum `server_name` perdido em relação ao backup.
4. Nginx: você executou o curl pelo host com `Host: anime2.ravipc-cachy.local` por >35 s e mediu 200 contínuo com frames, sem 502; reporte duração e trecho.
5. Nenhuma mudança fora dos specs: CSS, `state.ts`, `sampledDownloadStep.ts`, `ephemeral.rs`, hub/API não alterados; nenhum container reiniciado.
6. UI: abrir `/tv/series/3` em navegador e tirar prints de um estado sem download e de um com anel de progresso (pode usar o harness E2E existente ou stub de API); citar caminhos. Se não houver download ativo no momento, usar o print do E2E como evidência e dizer explicitamente que foi gerado por E2E, não por inspeção ao vivo.

## Formato de saída

Tabela curta: item → PASS/FAIL → evidência; veredito final de uma linha.
