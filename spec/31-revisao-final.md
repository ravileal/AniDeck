# Spec 31 — revisão final das três correções de UI

Leia `~/AGENTS-DEVELOPMENT.md` inteiro antes de começar.

Tipo: reviewer separado, read-only. Não edite arquivo, não commite, não faça push/merge.

## Contrato

Auditar as três correções em `fix/ep-progress-copy` com evidência medida por você:

1. Enquanto há bytes pendentes, tag/barra mostram no máximo 99%; 100% só no término real.
2. Texto de início é "Iniciando download", não "processando".
3. Tag "Cancelando" só aparece após a confirmação (2º clique), não no 1º.

## Owner paths (somente leitura)

- Worktree `/home/ravi/projects/.worktrees/anime-tracker-ep-copy`, `git diff`, `spec/26`–`spec/30`, `TODO.md`.
- Testes e navegador; screenshots em `/tmp/opencode/ui-final-*.png`.

## Critério de aceite

1. Diff lido por inteiro: só os caminhos das specs 27/28/30; nada de CSS, backend, hub, infra; `Iniciando download` e 99% intactos após a 3ª correção.
2. Você executou `transfer.test.ts`, `statusTag.test.ts`, `EpisodeCard.test.tsx`, `TvSeriesPage.test.tsx` e a suíte web, com contagens e duração reais.
3. 100% real preservado: amostra com `leftBytes<=0`/`arrived` ainda imprime 100; 99,x com bytes imprime 99 e veredito `moving`/`stalled`.
4. Texto: nenhum "processando" nos ramos de início das duas fontes de tag; `Iniciando download` é constante única; `stalled`/`absent`/`arrived` não são rotulados como início.
5. Cancelamento: 1º clique mantém a tag de download e não tem "Cancelando" no badge/aria; 2º clique passa a "Cancelando"; pergunta, botão, timeout e duplo clique inalterados.
6. Browser: abrir a tela afetada e tirar prints dos estados relevantes — início, baixando 99%, concluído, 1º clique (sem "Cancelando") e 2º clique (com "Cancelando"). Pode usar stub de API controlado; citar caminhos e dizer explicitamente que são stubs se não houver download ao vivo.
7. `node scripts/gate.sh` executado por você, com `GATE: PASS` e 9/10 etapas.

## Formato de saída

Tabela curta item → PASS/FAIL → evidência (`arquivo:linha`, número, caminho do print); veredito final de uma linha.
