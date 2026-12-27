# 83 — Pull-to-refresh (arrastar para baixo para atualizar)

## Objetivo

No app mobile, arrastar o conteúdo para baixo quando a tela está no topo deve atualizar os dados
da rota atual, sem recarregar a página, sem perder o shell montado e sem voltar ao splash.

## Decisões

- **Gesto no shell:** o shell (`TvShellPage` e `TvDetailShell`) detecta o arrasto vertical para
  baixo a partir do topo do scrollport ativo; não dispara se o scroll não estiver em `scrollTop === 0`,
  se o gesto for horizontal, ou se o alvo for campo editável/seleção.
- **Limiar:** puxar além de ~72px e soltar dispara o refresh; durante o gesto o indicador segue o
  dedo com resistência e mostra “Solte para atualizar”; após soltar mostra “Atualizando…” até o
  handler resolver. Sem handler registrado, o gesto não faz nada visível.
- **Coreografia:** o conteúdo desloca levemente para revelar o indicador; ao soltar, volta e o
  indicador gira; erro/sucesso apenas encerra o indicador (sem alerta bloqueante).
- **Contrato das telas:** contexto no shell (`registerRefresh(handler: () => Promise<void> | void)`)
  registra o reload da tela montada e desregistra no unmount. Cada tela implementa seu refresh:
  - Biblioteca (`/`): refaz a biblioteca (`useApi` refresh) e os episódios por série.
  - Lançamentos (`/season`): refaz a página/janela ativa.
  - Logs (`/logs`): refaz o feed.
  - Detalhe (`/series/:id`) e preview (`/anilist/:id`): refaz os dados da tela.
  - Rotas sem dados (`*`, `/play`): sem handler (no-op).
- **Mobile apenas:** gesto ativo só em pointer/touch (e com `max-width: 640px` ou runtime app quando
  aplicável); desktop com mouse/teclado não muda.
- **Acessibilidade:** indicador com `role="status"`/`aria-live="polite"`, sem cor literal fora dos
  tokens de `theme.css`.

## Critério de aceite

- Testes de componente/hook cobrem: antes (topo, sem indicador), durante (puxando abaixo do limiar /
  acima do limiar), depois (refresh chamado uma vez, indicador visível durante promise, some ao
  resolver); scroll fora do topo não dispara; gesto horizontal não dispara; campo editável não
  dispara; duplo disparo durante refresh não chama handler duas vezes.
- `TvShellPage.test.tsx`/testes novos verdes; `node scripts/gate.sh` → `GATE: PASS`.
