# Spec 30 — tag de cancelamento só após confirmação

Leia `~/AGENTS-DEVELOPMENT.md` inteiro antes de começar.

Tipo: executor, único escritor nesta worktree, logo após specs 27 e 28. TDD. Sem push, merge, deploy.

## Contrato

O badge do episódio passa a dizer "Cancelando" no **primeiro** clique do botão de cancelar, enquanto a pergunta de confirmação está aberta. O correto: o badge só muda depois da confirmação (2º clique), quando nasce `pending {action:'cancel', phase:'queuing'}`.

Causa medida: `apps/web/src/tv/episode/statusTag.ts:73` inclui `context.confirming === true` no OR que devolve "cancelando". A confirmação efetiva já é aceita em `:74` (`pending`). A tag é pintada por `display.ts:151-155` → `StatusTag.tsx`, não pela tabela de `stateActionConfig.ts`.

## Owner paths (escrita permitida)

- `apps/web/src/tv/episode/statusTag.ts` (ramo `:72-75` e comentário `:61-64` apenas)
- `apps/web/src/tv/episode/episode-card/media-item/double-button/stateActionConfig.ts` somente se a 2ª fonte de tag passar a ser pintada; justificar por `arquivo:linha`
- Testes: `apps/web/src/tv/episode/statusTag.test.ts`, `apps/web/src/tv/TvSeriesPage.test.tsx`, `apps/web/src/tv/episode/EpisodeCard.test.tsx`, `apps/web/src/tv/episode/episode-card/service/facade.test.ts`
- `TODO.md`

## Ban-list

- Não alterar a pergunta de confirmação, o botão, o timeout, o duplo clique, o texto de confirmação, `Iniciando download`, o arredondamento 99%, CSS, backend ou infra.
- Não enfraquecer teste: os que hoje fixam "cancelando" no primeiro clique devem ser atualizados para o comportamento correto, com justificativa.
- Não commite, faça push ou merge.

## Critério de aceite (TDD)

1. **RED:** teste de unidade e de tela com o 1º clique aberto esperando a tag de download original; contra o código atual deve falhar com `cancelando` encontrado — não erro de import.
2. ANTES: sem interação, tag de download/card (com `Iniciando download` ou `baixando N%`) e `aria-label` coerente.
3. DURANTE (1º clique, pergunta aberta): badge **continua** com a tag de download; asserção negativa: não contém "Cancelando" no badge nem no `aria-label`. O botão continua em modo de confirmação normal.
4. DEPOIS (2º clique confirmado): badge passa a "Cancelando"; `pending {action:'cancel'}`, uma única vez; sem duplo clique.
5. Negativos: `stalled`/`absent`/`arrived` não ganham tag de cancelamento; o timeout da pergunta não altera a tag.
6. Constante `INICIANDO_DOWNLOAD_COPY` e o limite de 99% seguem intactos; nenhuma regressão nos testes de specs 27/28.
7. Suíte web completa e `node scripts/gate.sh` com `GATE: PASS` (skips conhecidos), números reais.
8. `git diff --stat`/`git status --short` com só os arquivos autorizados.

## Formato de saída

Curto: RED com trecho da falha, GREEN, suíte/gate com números, diff stat.
