# T54 — Excluir como na Netflix: ícone, ação direta e animação (sem confirmação em texto)

Branch: `fix/delete-ux`. Alvo: `apps/web/src/tv/**` e `apps/web/src/pages/**` (as duas superfícies).

Queixa do usuário, palavra por palavra: *"bota de excluir ainda é texto em vez de ícone e ainda tem confirmação em texto em vez de agir igual motao de remover da biblioteca. Pode fazer algo tipo Netflix."*

## Medido hoje

- Na linha do episódio do **desktop** já existe ícone (`EpisodeRow.tsx:422`, `TrashIcon`), mas no **TV** o controle ainda é rótulo/label e a confirmação é `Excluir o arquivo? OK` com tom de perigo (`TvSeriesPage.tsx:1601-1609`, `tvSeries.css:725`).
- A remoção da série anima o `<section>` inteiro, não o item (`TvSeriesPage.tsx:932-949`), e a confirmação troca o rótulo do botão.

## Regra nova (as duas superfícies, mesmo padrão)

1. Excluir é **ícone** (lixeira) com `aria-label`/`title` nomeando episódio e série — nunca texto.
2. Um OK/clique **executa** a exclusão na hora: o item sai com animação (fade + colapso de altura, ~220ms), o foco vai para o vizinho natural, e aparece um aviso discreto de **desfazer** por ~5 s com o nome do episódio. Sem label vermelha, sem segundo passo de confirmação.
3. "Desfazer" dentro da janela recoloca o estado anterior (a API precisa aceitar o desfazer: reimportar/desmarcar a remoção) — se não houver caminho barato no servidor, o desfazer chama o download de novo e diz isso claramente em vez de fingir.
4. Remover anime da biblioteca segue o mesmo padrão (animação no card, sem bloco de confirmação), mantendo a escolha de apagar ou não os arquivos, que é decisão de dados e continua explícita.
5. Mesmo componente/estilo nas duas superfícies: um só comportamento, não duas implementações divergentes.

## Owner paths

`apps/web/src/tv/TvSeriesPage.tsx`, `apps/web/src/tv/tvSeries.css`, `apps/web/src/pages/components/EpisodeRow.tsx`, `apps/web/src/pages/SeriesPage.tsx`, `apps/web/src/pages/components/SeriesCard.tsx`, um componente compartilhado novo (ex.: `apps/web/src/components/UndoToast.tsx`) se ajudar, os `.test.tsx` correspondentes, `apps/api/src/series/*.controller.ts` só se precisar de rota de desfazer.

## Measured acceptance

- `GATE: PASS` sem cache sob `MemoryMax=6G`.
- Testes: o controle de excluir é `<button>` com `aria-label` e sem texto visível; um OK dispara `DELETE` sem passo intermediário; o item ganha `data-removing`/`data-undo` e o foco passa ao vizinho; a janela de desfazer existe e expira; remover série também anima o card.
- Nenhum texto de perigo (`data-tone="danger"`) sobra na confirmação de exclusão de episódio.
