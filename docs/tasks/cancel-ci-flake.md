Leia `~/AGENTS-DEVELOPMENT.md` inteiro antes de começar.

# Hotfix — teste do cancelamento vermelho no CI

Branch: `fix/cancel-ci-flake` (worktree `~/projects/.worktrees/anime-tracker-cancel-ci-fix`).

## Problema

O teste `TvSeriesPage.test.tsx > cancelling in flight (T87 A8) > shows the wait on the button and
ignores a second OK until the answer lands` falha no CI integrado com `AssertionError: expected
'false' to be 'true'`. Passa localmente 5/5 e passava na lane antes do merge. Image e Release
passaram; só o CI (gate) está vermelho.

## Contrato

1. Diagnosticar **qual** asserção cai: `data-cancel-confirm`, `data-cancel-busy`, `aria-busy`,
   `.tv-series-cancel-ring`, o foco do corner ou a segunda escrita. Reproduzir sob carga (2 CPUs ou
   suíte web inteira com `--skip-nx-cache`) antes de corrigir.
2. Fazer o teste determinístico: esperar a escrita (`deletes.length === 1`) antes de assertar a UI,
   timeouts compatíveis com CI lento, e nenhuma asserção degenerada. Se o estado realmente some no
   caminho integrado, corrigir a implementação (pending/foco), não só o teste.
3. Provar vermelho antes (com o diagnóstico) e verde depois com ao menos 5 execuções locais do
   recorte e 2 da suíte web completa.
4. Não alterar outro comportamento, não re-gravar baselines nem grafos, não tocar em backend,
   player, stack ou event-hub.

## Owner paths

- `apps/web/src/tv/TvSeriesPage.test.tsx`
- `apps/web/src/tv/series-screen/useEpisodeActions.ts` (só se o estado cair de fato)
- `apps/web/src/tv/episode/episode-card/still/buttons.tsx` / `tvSeries.css` (só se necessário)
- `docs/tasks/cancel-ci-flake.md`, `TODO.md`

## Critérios de aceite

| # | Critério | Prova |
| --- | --- | --- |
| A1 | Asserção culpada nomeada e reproduzida antes do fix | log do diagnóstico |
| A2 | Teste espera a escrita antes da UI e não tem asserção degenerada | diff + teste |
| A3 | 5/5 execuções locais do recorte verdes | log |
| A4 | 2 suítes web completas verdes | `nx test web --skip-nx-cache` |
| A5 | `node scripts/gate.sh` → `GATE: PASS` | saída |

## Resultado

Diagnóstico: a asserção culpada é `data-cancel-confirm` em `TvSeriesPage.test.tsx:5231` (linha antes do fix) —
`expected 'false' to be 'true'`. Não é o `busy`, o `aria-busy`, o anel, o foco nem a segunda escrita.
O teste clicava assim que a linha pintava `downloading`, antes de o anel se assentar nela; o
assentamento é um movimento de anel real e, por desenho, limpa o subfoco e a pergunta
(`useRowSubfocus.ts:233-236`). A instrumentação descartou as outras hipóteses: no run que falhou,
`pre-click data-focused='false'`, `pressCancel` armou, `ring effect clear {ringKey:'4:1'}` apagou a
pergunta, `post-click confirm='false'`. O clique de um usuário real passa por `onPointerDown`, que
assenta o anel antes do `onClick`; o `fireEvent.click` do teste pulava essa etapa. Implementação
inalterada: o estado some por transição legítima, não por bug de `pending`.

| # | Veredito | Prova |
| --- | --- | --- |
| A1 | PASS | `node:22-slim --cpus=2`, recorte repetido: 1 falha em 20 em `:5231`, `expected 'false' to be 'true'` (`/tmp/opencode/cancel-ci-flake/stress-fail-12.log`); traço instrumentado em `/tmp/opencode/cancel-ci-flake/diag-fail2-7.log` |
| A2 | PASS | `:5230-5269`: espera `data-focused='true'` antes de armar (`:5230-5233`), `deletes.length === 1` antes da UI (`:5248`), timeouts compatíveis com CI (orçamento global do `setup.ts`), asserções ANTES/DURANTE/DEPOIS positivas e negativas; `git diff` só em teste + docs |
| A3 | PASS | recorte `5/5` (`A3-five-runs.log`) e `20/20` sob `--cpus=2` (`A3-stress20-after.log`) |
| A4 | PASS | 2 suítes completas, `138 files / 1750 passed` cada (`A4-suite-1.log` host, `A4-suite-2.log` `node:22 --cpus=2`) |
| A5 | PASS | `GATE: PASS` (`gate.log`), 8/10 passos. O checkout padrão do player está em 0.6.12 enquanto o repo embute 0.6.11 — deriva preexistente, fora do escopo; o gate foi rodado com `PLAYER_REPO` no tag `v0.6.11` exportado de `~/projects/torrent-play-poc`, que é a versão que este branch realmente vendoriza. Sem checkout (`PLAYER_REPO` vazio) o gate falha em `conformance`, que exige os arquivos do player. |
