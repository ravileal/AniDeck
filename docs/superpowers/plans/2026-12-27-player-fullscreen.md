# Player Fullscreen Button Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Adicionar botão de fullscreen do host no player para todos os layouts.

**Architecture:** Componente/hook pequeno no host de `TvPlayPage` (`.tv-play`) usa Fullscreen API no container da rota e sincroniza o estado por `fullscreenchange`. A biblioteca continua em modo `tv: true`.

**Spec:** `spec/84-player-fullscreen.md`

### Task 1: Botão e estado de fullscreen
**Files:**
- Create/Modify: `apps/web/src/tv/TvPlayChrome.tsx` (ou componente dedicado)
- Modify: `apps/web/src/tv/TvPlayPage.tsx`, `apps/web/src/tv/tvPlay.css`
- Test: `apps/web/src/tv/TvPlayPage.test.tsx` (+ teste unitário se extrair hook)

- [ ] Escrever testes falhando: clique entra/sai, evento sincroniza rótulo, ausente no aviso.
- [ ] Implementar botão com fallback webkit, aria-label dinâmico, safe-area e foco visível.
- [ ] Rodar testes focados → PASS.

### Task 2: Gate
- [ ] `pnpm -s format`, `node scripts/gate.sh` → `GATE: PASS`.
