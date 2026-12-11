# Spec 43 — tv-nav rápido (2): paralelismo, remount e grafos

Leia `~/AGENTS-DEVELOPMENT.md` inteiro antes de começar.

Tipo: executor, único escritor nesta worktree. Medir cada passo. Sem push, merge, deploy.

## Contexto medido

- P0 entregue (`791a576`): `/tv` caiu de 251 s para **98 s** com splash `settled` + `reload()` condicional (`tests/tv-nav/harness.ts:47-58`).
- A tela `/tv` **já falha** por 15 diffs de caixa pré-existentes (drift do remodel da top nav): `recent:series:2` y 153→199, `library:*` y 426→520 / 827→921.
- Máquina: 16 cores. Config atual: `workers: 2`, um teste monolítico por tela (`tests/tv-nav/tv-nav.spec.ts`).

## Owner paths (escrita permitida)

- `tests/tv-nav/harness.ts`, `tests/tv-nav/tv-nav.spec.ts`, `tests/tv-nav/interactions/measure.ts` (se o remount entrar)
- `playwright.tv-nav.config.ts` (workers)
- `tests/tv-nav/graph/*.json` **somente** na re-gravação final (passo 3)
- `TODO.md`

## Ban-list

- Não alterar código de produção (`apps/web/src/**`) — reset tem de ser via navegação SPA real, sem hook novo só para teste.
- Não afrouxar tolerâncias/ratchet nem pular telas; não usar `TV_NAV_UPDATE` antes dos passos 1–2.
- Excluir `/tv/play` do remount (estado de módulo/localStorage do player).
- Sem commit, push ou merge.

## Passo 1 — paralelismo por controle (medir `/tv`)

 Paralelizar as medições dentro de `measureScreen` com um pool de páginas (concorrência limitada, ex. 4), mantendo documento fresco por medição e a montagem/assert do grafo iguais. Ajustar `workers` na config só se necessário para o ganho aparecer. Rodar a tela `/tv` cronometrada: esperado bem abaixo de 98 s, com **os mesmos 15 diffs** (nenhum novo). Se o pool quebrar determinismo (caixas diferentes por contenção), reduza a concorrência ou pare e reporte.

## Passo 2 — reset por remount SPA (probe antes de adotar)

Trocar o reload por medição por remount via navegação SPA (ir para outra rota e voltar, limpando `sessionStorage` de foco como `interactions/harness.ts` já faz com `resetFocusMemory`), **exceto `/tv/play`**. Antes de adotar no suite inteiro, provar equivalência numa tela: as mesmas arestas medidas por reload e por remount devem produzir o mesmo grafo (caixas e destinos). Se divergir, parar, reportar a divergência e manter reload. Medir o ganho na mesma tela.

## Passo 3 — re-gravar grafos e suite verde

Com 1–2 aprovados, rodar `TV_NAV_UPDATE=1 pnpm tv-nav` uma vez, inspecionar o diff dos grafos (esperado: só caixas deslocadas pelo remodel, nenhum controle novo/sumido sem explicação), depois rodar `pnpm tv-nav` completo **sem** update: esperado PASS nas telas de setas. Rodar `node scripts/gate.sh` (sem VISUAL) PASS.

## Critério de aceite

1. Tempos por passo com comando e wall time real: P0 98 s → passo 1 → passo 2 → suite completa final.
2. Nenhum diff novo de grafo além dos 15 pré-existentes até a re-gravação; depois dela, reexecução sem update verde.
3. `git diff --stat`/`git status --short` só nos owner paths; grafos só mudam no passo 3.
4. Se qualquer passo regredir determinismo/resultado, parar nesse passo, reverter só ele e reportar — não empilhar otimização sobre medição quebrada.

## Formato de saída

Curto por passo: tempo, resultado, diff stat. Veredito final com o tempo total da suite.
