# Spec 44 — tv-nav rápido (3): workers, pool no Enter, settle leve

Leia `~/AGENTS-DEVELOPMENT.md` inteiro antes de começar.

Tipo: executor, único escritor nesta worktree. Medir antes/depois. Sem push, merge, deploy.

## Contexto medido

- Após P0+P1+P2 (`791a576`, `a3eb628`): suite completa ~310 s wall (`workers: 2`, `playwright.tv-nav.config.ts:29`); setas já rápidas (tv 10,3 s; tv-season 13,5 s; tv-series 10,1 s; anilist 2,4 s; player 20,6 s).
- Maiores blocos restantes: Enter das interações (`tv` ~41 s, `tv-series` ~29–41 s; 72 ativações sequenciais, `tests/tv-nav/interactions/measure.ts:270`), play arrows 24,5 s, back ~12 s.
- `settleFocus` (`tests/tv-nav/harness.ts:300-330`) varre `querySelectorAll('*')` filtrando `scrollTop/scrollLeft` a cada frame rAF, chamado ~1.600×.

## Owner paths (escrita permitida)

- `playwright.tv-nav.config.ts` (workers)
- `tests/tv-nav/interactions/measure.ts` (pool de páginas nas ativações Enter)
- `tests/tv-nav/harness.ts` (somente `settleFocus` e o que ele chama)
- Evidência de tempo em `/tmp/opencode/tvnav-fast3-*.log` (fora do repo)

## Ban-list

- Não alterar código de produção (`apps/web/src/**`), grafos/baselines, tolerâncias ou asserts.
- Não usar `TV_NAV_UPDATE`.
- Manter documento fresco/remount por medição (pool usa páginas independentes, cada uma com sua medição completa).
- Sem commit, push ou merge.

## Critério de aceite

1. **Workers:** subir `workers: 2 → 4` no config do tv-nav (documentar o porquê no comentário do campo se houver).
2. **Pool no Enter:** as 72 ativações de `interactions/measure.ts` rodam com no máximo 4 páginas em paralelo, resultados montados na ordem original; cada ativação continua com documento fresco/remount próprio e a mesma verificação de approach. Se o pool introduzir flake que não existe serial, reduza para 2 e reporte.
3. **settleFocus leve:** trocar o `querySelectorAll('*')` por seletores explícitos dos scrollers conhecidos da TV + `document.scrollingElement`, mantendo o formato da assinatura. Provar equivalência: mesma assinatura/foco final numa tela comparada ao comportamento anterior (ou testes verdes cobrindo).
4. **Medição final:** rodar a suite completa cronometrada com porta isolada (`VISUAL_PORT=5333 pnpm tv-nav`, sem `TV_NAV_UPDATE`) e reportar wall time vs 310 s, pass/fail por tela nomeando falhas pré-existentes (Enter do play) e flakes de contenção separadamente.
5. `git diff --stat`/`git status --short` só nos owner paths; nenhum grafo alterado.

## Formato de saída

Curto: mudanças por arquivo:linha, tempo antes/depois da suite, resultado por tela, diff stat. Não declarar ganho sem o tempo medido.
