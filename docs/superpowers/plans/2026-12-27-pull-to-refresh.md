# Pull-to-Refresh Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Arrastar para baixo no topo de qualquer tela mobile atualiza os dados da rota atual sem reload.

**Architecture:** Um contexto/hook no shell expõe `registerRefresh` e um indicador acessível; o shell captura o gesto de toque a partir do scrollport ativo. Cada tela registra seu reload (biblioteca+episódios, lançamentos, logs, detalhe/preview) e desregistra no unmount.

**Tech Stack:** React 18, TypeScript, CSS tokens (`theme.css`), Vitest/jsdom.

**Spec:** `spec/83-pull-to-refresh.md`

## Global Constraints

- Mobile apenas; não alterar desktop/TV.
- Sem cores literais; usar tokens de `theme.css`.
- Fonte mínima 12px; safe-area preservada.
- Cache existente de biblioteca/episódios deve ser revalidado no refresh.

## Review Focus

- Gesto não pode bloquear scroll normal nem seleção/campos.
- Refresh em andamento não pode disparar duas vezes.
- Indicador deve desaparecer mesmo se o handler falhar/rejeitar.

### Task 1: Contexto e gesto no shell
**Files:**
- Create: `apps/web/src/tv/pullToRefresh.tsx` (contexto + hook + componente indicador)
- Modify: `apps/web/src/tv/TvShellPage.tsx`, `apps/web/src/tv/TvDetailShell.tsx`
- Test: `apps/web/src/tv/pullToRefresh.test.tsx`

- [x] Escrever testes de antes/durante/depois para o gesto (touchstart/touchmove/touchend); rodar e ver FAIL.
- [x] Implementar `TvRefreshProvider`, `useTvRefresh`/`registerRefresh`, indicador e detecção do gesto; só ativar com `scrollTop <= 0`, delta vertical positivo, sem campo editável.
- [x] Testar duplo disparo bloqueado durante promise e limpeza do indicador em erro.
- [x] Rodar testes e ver PASS.

### Task 2: Handlers por tela
**Files:**
- Modify: `apps/web/src/tv/TvShelfPage.tsx`, `apps/web/src/tv/shelf-screen/useShelfEpisodes.ts`
- Modify: `apps/web/src/tv/season-screen/useSeasonScreen.ts`, `apps/web/src/tv/season-screen/useSeasonWindows.ts`
- Modify: `apps/web/src/tv/logs/useLogsFeed.ts`, `apps/web/src/tv/TvLogsPage.tsx`
- Modify: `apps/web/src/tv/TvSeriesPage.tsx`, `apps/web/src/tv/TvPreviewPage.tsx`
- Test: testes existentes das telas + novos asserts de refresh.

- [x] Escrever testes que registram handler e verificam refetch ao acionar refresh.
- [x] Implementar refresh da biblioteca + episódios, janela de lançamentos, feed de logs, série/preview.
- [x] Rodar testes focados e ver PASS.

### Task 3: Gate, quality e polimento visual
- [x] `pnpm -s format`, `pnpm -s quality --update --force` somente se justificado.
- [x] `node scripts/gate.sh` → `GATE: PASS`.
