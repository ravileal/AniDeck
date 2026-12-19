# 59 — Copiar Logs: fallback fora de contexto seguro (HTTP/LAN/celular)

Leia `/home/ravi/AGENTS-DEVELOPMENT.md` inteiro antes de começar. Carregue a skill
`web-design-guidelines` antes de codar.

O endpoint `/api/v1/logs/export` responde 200; no celular via `http://anime2...local` o
`navigator.clipboard` não existe/é bloqueado (contexto não seguro), então o botão `Copiar Logs`
falha silenciosamente/“não funciona”. Implementar fallback robusto e feedback claro.

## Escopo (`apps/web`)
- Criar helper puro `apps/web/src/tv/logs/clipboard.ts` (`copyTextToClipboard(text)`):
  1. tenta `navigator.clipboard.writeText(text)` quando disponível (com catch);
  2. se indisponível/rejeitado, tenta cópia legada com `<textarea readonly>` temporário
     (fora da tela, `focus`/`select`/`setSelectionRange`, `document.execCommand('copy')`,
     cleanup em `finally`), retornando `true/false` sem lançar;
  3. nunca consola/loga segredo; sem dependências novas.
- `useLogsActions`: usar helper; sucesso → `Logs copiados!`; falha total → expor
  `copyFallbackText` (texto exportado vindo de `/api/v1/logs/export`) e `closeCopyFallback`,
  com feedback `Não foi possível copiar automaticamente. Selecione o texto e copie.` (ou
  equivalente curto em pt-BR); falha de fetch mantém `Não foi possível copiar os logs.`.
  Guarda de clique duplo/busy continua; copiar nunca chama rota mutante.
- `TvLogsPage`: quando `copyFallbackText !== null`, mostrar painel/modal acessível
  (`role="dialog"`, título/instrução, `<textarea readonly aria-label="Logs para copiar">`
  com o texto, foco/select automático, botão `Fechar`, fecha com Escape/clique em Fechar e
  devolve foco ao botão `Copiar Logs`). Conteúdo longo rolável; funciona bem no celular
  (long-press/seleção) e desktop; estilos só com tokens existentes/`color-mix` (sem cor nova).
- Atualizar testes de `TvLogsPage.test.tsx` cobrindo: clipboard rejeitando e `execCommand`
  funcionando (sucesso, textarea limpo); clipboard ausente + `execCommand=false` → dialog
  manual com o texto exato e fechamento; `execCommand` lançando → dialog; sucesso/falha
  existentes preservados; acessibilidade (label do textarea, foco, botão fechar) e
  proteção de repetição; determinismo.
- Atualizar `TODO.md` e este spec com medições reais; `spec/56-logs-ui.md`/runbook se
  necessário. Rode `pnpm -s exec nx test web -- --run src/tv/TvLogsPage.test.tsx
  src/tv/TvLogsRoute.test.tsx src/tv/logs/logsModel.test.ts`, `tsc --noEmit`, `pnpm -s
  quality`, `format:check`/lint focados e `git diff --check`; prints/visual só se a tela
  mudar visualmente (o dialog pode ser validado em teste de componente; opcionalmente
  print em `docs/evidence/`). Commit local explícito na branch `fix/logs-copy-fallback`
  criada a partir de `feat/hub-log-forwarding`; sem push/merge/deploy neste despacho.
- BAN-LIST: não tocar backend/Nest, `/opt/stacks`, segredos, `~/projects/nervature`, remover
  o botão/rota/export, ou usar `document.execCommand` para outro fim.

## Critérios de aceite
- [x] Em HTTP/LAN sem `navigator.clipboard`, `Copiar Logs` tenta `execCommand('copy')`; se
      funcionar mostra `Logs copiados!`; se não, abre o dialog manual com o texto exportado
      selecionado e botão Fechar (Escape/foco devolvido).
- [x] `navigator.clipboard` que rejeita também cai no fallback; erros nunca escapam.
- [x] Nenhum POST/PATCH/DELETE; export continua vindo de `/api/v1/logs/export`.
- [x] Testes focados verdes com números reais, quality/format/typecheck/diff-check limpos.


## Resultado (medido)

- Helper puro `apps/web/src/tv/logs/clipboard.ts` com Clipboard API → fallback textarea
  `readonly` + `execCommand('copy')` + cleanup/finally e restauração de foco; sem logs/segredos.
- `useLogsActions.ts`: fallback manual expõe `copyFallbackText`/`closeCopyFallback`,
  mensagem `Não foi possível copiar automaticamente. Selecione o texto e copie.`; falha de fetch
  mantém `Não foi possível copiar os logs.`; clique duplo/busy continua bloqueado.
- Dialog acessível (`CopyFallbackDialog` via portal): `role="dialog"`, `aria-modal="true"`,
  título/instrução associados, textarea readonly `aria-label="Logs para copiar"` com foco e seleção
  automáticos, `Fechar`, Escape, focus trap e retorno ao botão `Copiar Logs`; CSS tokens/color-mix,
  `user-select:text`, `overscroll-behavior:contain`, `touch-action:manipulation`.
- Provas: nx test web (3 arquivos) 41 testes + clipboard spec = 4 arquivos / 47 testes verdes;
  `tsc --noEmit` web limpo; eslint focado limpo; `pnpm -s quality` QUALITY: PASS (baseline
  forçado para o dialog/helper/novas specs, justificado no commit); `format:check` ok;
  `git diff --check` EXIT=0. `docs/runbook.md` atualizado; backend/export não alterados.

## Produção (anime2, 2026-12-19)

- Deploy pela pipeline do hub, run `999`, commit `a165b7b0`; `anime2-anideck` saudável,
  `/health` ok, `/api/v1/logs/status` com `live:true` e `/api/v1/logs/export` 200.
- Chromium real contra a produção em contexto HTTP inseguro (`isSecureContext=false`,
  `navigator.clipboard` indefinido): `Copiar Logs` exibiu `Logs copiados!` via fallback;
  com `document.execCommand` forçado a retornar `false`, abriu o diálogo com 4.132 caracteres
  de log exportado, fechou com Escape e devolveu o foco ao botão `Copiar Logs`.
