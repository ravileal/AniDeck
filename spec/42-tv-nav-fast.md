# Spec 42 — tv-nav rápido: splash settled no harness (P0)

Leia `~/AGENTS-DEVELOPMENT.md` inteiro antes de começar.

Tipo: executor, único escritor nesta worktree. Medir antes/depois. Sem push, merge, deploy.

## Contrato

Diminuir o tempo do `pnpm tv-nav` sem perder prova. Baseline medido no estudo: `/tv` (setas) **253 s wall / 63 reloads (~4,0 s/ciclo)**, dos quais ~75% são os 3 s de splash pagos a cada reload nas telas com shell (`/tv`, `/tv/season`).

Implementar o P0 de menor risco: abrir as rotas do harness já com o hash `#splash`, para a splash do app entrar em modo `settled` (piso de 420 ms quando a shelf responde, `apps/web/src/tv/TvSplash.tsx:47,145`) em vez de pagar `SPLASH_MIN_MS=3000` a cada documento fresco. O relógio fake do harness (`page.clock.setFixedTime`) congela `Date.now()`, então o splash normal sempre paga os 3000 ms em tempo real.

## Owner paths (escrita permitida)

- `tests/tv-nav/harness.ts` (somente `openRoute` e o que ele chama para a URL)
- `tests/tv-nav/tv-nav.spec.ts` somente se a asserção da rota/hash precisar acompanhar
- Evidência de tempo em `/tmp/opencode/tvnav-fast-*.log` (fora do repo)

## Ban-list

- Não alterar código de produção (`apps/web/src/**`), grafos/baselines (`tests/tv-nav/graph/**`, `TV_NAV_UPDATE`) nem o comportamento da splash para usuário real.
- Não afrouxar tolerâncias, asserts ou o ratchet; não pular telas.
- Não implementar paralelismo por controle nesta frente (fica para depois da medição).
- Sem commit, push ou merge.

## Critério de aceite

1. Baseline já medido (não repetir a medição longa inteira): `/tv` 253 s/63 reloads. Registrar no relatório.
2. Com a mudança, rodar **uma** tela com splash cronometrada (`pnpm tv-nav --grep tv` ou o filtro equivalente da tela `/tv`, sem `TV_NAV_UPDATE`) e reportar wall time real, número de testes e pass/fail. A tela pode falhar pelos 15 diffs de caixa pré-existentes do grafo — isso é aceitável **desde que nomeado** e igual ao baseline; o que importa é o tempo e nenhum erro novo de harness/timeout.
3. A espera de splash no harness continua esperando a splash sumir (não remova a garantia); só muda o caminho de entrada (`#splash`).
4. Nenhum arquivo de grafo/baseline alterado (`git status` limpo neles); diff só nos owner paths.
5. Se a tela `/tv` ficar instável por causa do hash (rota/hash consumido por algum contrato), pare e reporte com a saída — não force outro caminho.

## Formato de saída

Curto: mudança feita (arquivo:linha), tempo antes/depois da tela medida, resultado (pass/fail e se é o drift pré-existente), diff stat.
